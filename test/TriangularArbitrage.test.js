const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("TriangularArbitrage - Atomic Multi-Hop Zero-Risk Engine", function () {
  let owner, trader, attacker;
  let usdc, weth, arb;
  let vault;
  let routerA, routerB, routerC;
  let triangularArb;

  const LOAN_AMOUNT = ethers.parseUnits("10000", 6); // 10,000 USDC (6 decimals)
  const MIN_PROFIT = ethers.parseUnits("50", 6);     // 50 USDC minimum profit

  beforeEach(async function () {
    [owner, trader, attacker] = await ethers.getSigners();

    // 1. Deploy Mock Tokens
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    usdc = await MockERC20.deploy("USD Coin", "USDC", 6);
    await usdc.waitForDeployment();
    weth = await MockERC20.deploy("Wrapped Ether", "WETH", 18);
    await weth.waitForDeployment();
    arb = await MockERC20.deploy("Arbitrum", "ARB", 18);
    await arb.waitForDeployment();

    // 2. Deploy Mock Balancer Vault
    const MockVault = await ethers.getContractFactory("MockBalancerVault");
    vault = await MockVault.deploy();
    await vault.waitForDeployment();

    // Fund Vault with 1,000,000 USDC
    await usdc.mint(await vault.getAddress(), ethers.parseUnits("1000000", 6));

    // 3. Deploy Mock Routers
    const MockRouter = await ethers.getContractFactory("MockDexRouter");
    routerA = await MockRouter.deploy(); // Uniswap v3
    await routerA.waitForDeployment();
    routerB = await MockRouter.deploy(); // Camelot
    await routerB.waitForDeployment();
    routerC = await MockRouter.deploy(); // SushiSwap
    await routerC.waitForDeployment();

    // Fund Routers with liquidity
    await weth.mint(await routerA.getAddress(), ethers.parseEther("1000"));
    await arb.mint(await routerB.getAddress(), ethers.parseEther("1000000"));
    await usdc.mint(await routerC.getAddress(), ethers.parseUnits("1000000", 6));

    // 4. Deploy TriangularArbitrage Contract
    const TriangularArbitrage = await ethers.getContractFactory("TriangularArbitrage");
    triangularArb = await TriangularArbitrage.deploy(
      await vault.getAddress(),
      owner.address
    );
    await triangularArb.waitForDeployment();
  });

  describe("1. Profitable 3-Hop Triangular Flash Loan Arbitrage", function () {
    it("Should execute 3-hop loop (USDC -> WETH -> ARB -> USDC), repay flash loan, and transfer pure net profit to owner", async function () {
      // Configure rates to create an arbitrage opportunity:
      // Hop 1 (Router A, Uniswap v3): USDC -> WETH (1 USDC = 0.0004 WETH -> 10,000 USDC = 4.0 WETH)
      // Rate scaled by 1e6: 0.0004 * 1e6 = 400
      await routerA.setRate(await usdc.getAddress(), await weth.getAddress(), 400);

      // Hop 2 (Router B, Camelot): WETH -> ARB (1 WETH = 4500 ARB -> 4 WETH = 18,000 ARB)
      // Rate scaled by 1e6: 4500 * 1e6 = 4,500,000,000
      await routerB.setRate(await weth.getAddress(), await arb.getAddress(), 4500000000n);

      // Hop 3 (Router C, SushiSwap): ARB -> USDC (18,000 ARB -> 10,250 USDC -> rate = 10250/18000 = 0.569444 USDC per ARB)
      // Overall triangle multiplier: 10,000 USDC -> 10,250 USDC (2.5% gross profit)
      // Rate scaled by 1e6: (10250 * 1e6) / 18000 = 569444
      await routerC.setRate(await arb.getAddress(), await usdc.getAddress(), 569444);

      const hops = [
        {
          router: await routerA.getAddress(),
          routerType: 0, // UNISWAP_V3
          tokenIn: await usdc.getAddress(),
          tokenOut: await weth.getAddress(),
          poolFee: 500,
        },
        {
          router: await routerB.getAddress(),
          routerType: 0, // UNISWAP_V3 (Camelot v3)
          tokenIn: await weth.getAddress(),
          tokenOut: await arb.getAddress(),
          poolFee: 3000,
        },
        {
          router: await routerC.getAddress(),
          routerType: 1, // UNISWAP_V2 (SushiSwap)
          tokenIn: await arb.getAddress(),
          tokenOut: await usdc.getAddress(),
          poolFee: 0,
        },
      ];

      const ownerBalanceBefore = await usdc.balanceOf(owner.address);

      // Execute flash loan triangular arbitrage
      const tx = await triangularArb.connect(owner).executeFlashLoanArbitrage({
        hops: hops,
        loanAmount: LOAN_AMOUNT,
        minProfit: MIN_PROFIT,
      });

      const receipt = await tx.wait();

      const ownerBalanceAfter = await usdc.balanceOf(owner.address);
      const profitReceived = ownerBalanceAfter - ownerBalanceBefore;

      // Verify profit received is greater than minProfit (50 USDC)
      expect(profitReceived).to.be.gte(MIN_PROFIT);
      console.log(`\n  💰 Realized Net Profit delivered to Owner: ${ethers.formatUnits(profitReceived, 6)} USDC`);

      // Verify contract balance is 0 (all profit forwarded to owner, 0 dust left)
      expect(await usdc.balanceOf(await triangularArb.getAddress())).to.equal(0);
    });
  });

  describe("2. Zero-Loss Revert Protection Guard", function () {
    it("Should automatically revert when triangle is unprofitable, losing 0 principal", async function () {
      // Set rates so 10,000 USDC returns only 9,800 USDC (loss)
      await routerA.setRate(await usdc.getAddress(), await weth.getAddress(), 400);
      await routerB.setRate(await weth.getAddress(), await arb.getAddress(), 4000000000n);
      await routerC.setRate(await arb.getAddress(), await usdc.getAddress(), 500000);

      const hops = [
        {
          router: await routerA.getAddress(),
          routerType: 0,
          tokenIn: await usdc.getAddress(),
          tokenOut: await weth.getAddress(),
          poolFee: 500,
        },
        {
          router: await routerB.getAddress(),
          routerType: 0,
          tokenIn: await weth.getAddress(),
          tokenOut: await arb.getAddress(),
          poolFee: 3000,
        },
        {
          router: await routerC.getAddress(),
          routerType: 1,
          tokenIn: await arb.getAddress(),
          tokenOut: await usdc.getAddress(),
          poolFee: 0,
        },
      ];

      const ownerBalanceBefore = await usdc.balanceOf(owner.address);

      // Execution MUST revert with Insufficient profit
      await expect(
        triangularArb.connect(owner).executeFlashLoanArbitrage({
          hops: hops,
          loanAmount: LOAN_AMOUNT,
          minProfit: MIN_PROFIT,
        })
      ).to.be.revertedWith("TriangularArbitrage: Insufficient profit, reverting to protect capital");

      // Verify Owner suffered ZERO loss of funds
      const ownerBalanceAfter = await usdc.balanceOf(owner.address);
      expect(ownerBalanceAfter).to.equal(ownerBalanceBefore);
    });

    it("Should revert if loop is not closed (first tokenIn != last tokenOut)", async function () {
      const invalidHops = [
        {
          router: await routerA.getAddress(),
          routerType: 0,
          tokenIn: await usdc.getAddress(),
          tokenOut: await weth.getAddress(),
          poolFee: 500,
        },
        {
          router: await routerB.getAddress(),
          routerType: 0,
          tokenIn: await weth.getAddress(),
          tokenOut: await arb.getAddress(),
          poolFee: 3000,
        },
        {
          router: await routerC.getAddress(),
          routerType: 1,
          tokenIn: await arb.getAddress(),
          tokenOut: await weth.getAddress(), // Ending in WETH instead of USDC!
          poolFee: 0,
        },
      ];

      await expect(
        triangularArb.connect(owner).executeFlashLoanArbitrage({
          hops: invalidHops,
          loanAmount: LOAN_AMOUNT,
          minProfit: MIN_PROFIT,
        })
      ).to.be.revertedWith("Loop mismatch: First tokenIn must equal last tokenOut");
    });
  });

  describe("3. Access Control & Security", function () {
    it("Should prevent non-owner from executing arbitrage", async function () {
      const hops = [
        {
          router: await routerA.getAddress(),
          routerType: 0,
          tokenIn: await usdc.getAddress(),
          tokenOut: await weth.getAddress(),
          poolFee: 500,
        },
        {
          router: await routerB.getAddress(),
          routerType: 0,
          tokenIn: await weth.getAddress(),
          tokenOut: await arb.getAddress(),
          poolFee: 3000,
        },
        {
          router: await routerC.getAddress(),
          routerType: 1,
          tokenIn: await arb.getAddress(),
          tokenOut: await usdc.getAddress(),
          poolFee: 0,
        },
      ];

      await expect(
        triangularArb.connect(attacker).executeFlashLoanArbitrage({
          hops: hops,
          loanAmount: LOAN_AMOUNT,
          minProfit: MIN_PROFIT,
        })
      ).to.be.revertedWithCustomError(triangularArb, "OwnableUnauthorizedAccount");
    });

    it("Should reject receiveFlashLoan callback from unauthorized caller", async function () {
      const dummyTokens = [await usdc.getAddress()];
      const dummyAmounts = [1000];
      const dummyFees = [0];

      await expect(
        triangularArb.connect(attacker).receiveFlashLoan(dummyTokens, dummyAmounts, dummyFees, "0x")
      ).to.be.revertedWith("Caller must be Balancer Vault");
    });
  });
});
