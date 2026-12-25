const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const artifactPath = path.resolve(
  __dirname,
  "../artifacts/contracts/UniV4WooFiHub.sol/UniV4WooFiHub.json"
);
const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
const alchemyKey = process.env.ALCHEMY_API_KEY || "alch_3jpuY0GSX3_0xtlxij6mB";

(async () => {
  const polyP = new ethers.JsonRpcProvider(
    `https://polygon-mainnet.g.alchemy.com/v2/${alchemyKey}`,
    137,
    { staticNetwork: true }
  );
  const polyRcpt = await polyP.getTransactionReceipt(
    "0x17b16c056be4abded2a499cf710eada0ade7c05a1f770e0ceaf25f448c897e73"
  );
  console.log("Polygon UniV4WooFiHub deployed at:", polyRcpt.contractAddress);

  const deployed = {
    arbitrum: "0xD2BD2fbe5A35DFe1143f5c941882F001EffD65E4",
    base: "0xA34a223af708e2c670D9a14CfF68B89cc31E7237",
    polygon: polyRcpt.contractAddress
  };

  // Verify Polygon
  const polyWallet = new ethers.Wallet(process.env.PRIVATE_KEY, polyP);
  const polyHub = new ethers.Contract(polyRcpt.contractAddress, artifact.abi, polyWallet);
  const polyArb = new ethers.Contract(
    "0xd93A7040De542611970A8547C8452dF024718721",
    [
      "function executeFlashLoanArbitrage(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params) external"
    ],
    polyWallet
  );
  const polyV4_501 = await polyHub.getPool(
    "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
    "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    501
  );
  try {
    await polyArb.executeFlashLoanArbitrage.staticCall({
      hops: [
        {
          router: "0xE592427A0AEce92De3Edee1F18E0157C05861564",
          routerType: 0,
          tokenIn: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
          tokenOut: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
          poolFee: 500
        },
        {
          router: polyV4_501,
          routerType: 0,
          tokenIn: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
          tokenOut: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
          poolFee: 0
        }
      ],
      loanAmount: ethers.parseUnits("50", 6),
      minProfit: ethers.parseUnits("0.04", 6)
    });
  } catch (e) {
    const msg = e.reason || e.shortMessage || e.message || "";
    console.log(
      msg.toLowerCase().includes("insufficient profit")
        ? "   ✅ POLYGON ON-CHAIN SWAP VERIFIED [UniV4_ERC20_5bps]!"
        : `   ⚠️ Polygon: ${msg.slice(0, 90)}`
    );
  }

  // Deploy Optimism
  console.log("\n🚀 Deploying UniV4WooFiHub on Optimism Mainnet (10)...");
  const optP = new ethers.JsonRpcProvider(
    `https://opt-mainnet.g.alchemy.com/v2/${alchemyKey}`,
    10,
    { staticNetwork: true }
  );
  const optWallet = new ethers.Wallet(process.env.PRIVATE_KEY, optP);
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, optWallet);
  const optContract = await factory.deploy(
    "0x9a13F98Cb987694C9F086b1F5eB990EeA8264Ec3",
    "0x5520385bFcf07Ec87C4c53A7d8d65595Dff69FA4",
    "0x4200000000000000000000000000000000000006",
    "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58"
  );
  console.log(`   Tx Hash: ${optContract.deploymentTransaction().hash}`);
  await optContract.waitForDeployment();
  const optAddr = await optContract.getAddress();
  console.log(`   ✅ Deployed Optimism UniV4WooFiHub: ${optAddr}`);
  deployed.optimism = optAddr;

  const optWoo25 = await optContract.getPool(
    "0x4200000000000000000000000000000000000006",
    "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    25
  );
  const optArb = new ethers.Contract(
    "0x7BF9B41d359637F44DBE16e1C02F7480BD75b701",
    [
      "function executeFlashLoanArbitrage(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params) external"
    ],
    optWallet
  );
  try {
    await optArb.executeFlashLoanArbitrage.staticCall({
      hops: [
        {
          router: "0xE592427A0AEce92De3Edee1F18E0157C05861564",
          routerType: 0,
          tokenIn: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
          tokenOut: "0x4200000000000000000000000000000000000006",
          poolFee: 500
        },
        {
          router: optWoo25,
          routerType: 0,
          tokenIn: "0x4200000000000000000000000000000000000006",
          tokenOut: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
          poolFee: 0
        }
      ],
      loanAmount: ethers.parseUnits("100", 6),
      minProfit: ethers.parseUnits("0.05", 6)
    });
  } catch (e) {
    const msg = e.reason || e.shortMessage || e.message || "";
    console.log(
      msg.toLowerCase().includes("insufficient profit")
        ? "   ✅ OPTIMISM ON-CHAIN SWAP VERIFIED [WooFi_PMM]!"
        : `   ⚠️ Optimism: ${msg.slice(0, 90)}`
    );
  }

  fs.writeFileSync(
    path.resolve(__dirname, "v4_woofi_addresses.json"),
    JSON.stringify(deployed, null, 2),
    "utf8"
  );
  console.log("\nSaved scripts/v4_woofi_addresses.json:", deployed);
  process.exit(0);
})();
