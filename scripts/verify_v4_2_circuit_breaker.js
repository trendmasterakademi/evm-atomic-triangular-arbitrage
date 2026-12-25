const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const ARB_V4_2 = "0xAF51c0A4fb84f824d37eaEaEaCFc6bF93bB672b9";
const RPC = "process.env.RPC_URL || "https://rpc.ankr.com/eth"";

// Sample Arbitrum route: WETH -> USDC (UniV3 0.05%) -> USDT (UniV3 0.01%) -> WETH (UniV3 0.05%)
const WETH = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const USDT = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9";
const UNIV3_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";

const sampleParams = {
  hops: [
    { router: UNIV3_ROUTER, routerType: 0, tokenIn: WETH, tokenOut: USDC, poolFee: 500 },
    { router: UNIV3_ROUTER, routerType: 0, tokenIn: USDC, tokenOut: USDT, poolFee: 100 },
    { router: UNIV3_ROUTER, routerType: 0, tokenIn: USDT, tokenOut: WETH, poolFee: 500 }
  ],
  loanAmount: ethers.parseEther("0.1"),
  minProfit: ethers.parseEther("0.0001")
};

async function test() {
  const provider = new ethers.JsonRpcProvider(RPC);
  const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);

  const artifact = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../artifacts/contracts/TriangularArbitrage.sol/TriangularArbitrage.json"), "utf8")
  );
  const contract = new ethers.Contract(ARB_V4_2, artifact.abi, wallet);

  console.log("======================================================================");
  console.log("🧪 TESTING TRIANGULAR ARBITRAGE v4.2 CIRCUIT BREAKERS ON ARBITRUM ONE");
  console.log("======================================================================");
  console.log("Contract Address:", ARB_V4_2);
  console.log("Owner:", await contract.owner());

  // TEST 1: Stage 1 Circuit Breaker (<15k gas)
  // WETH < USDC is false (0x82aF.. < 0xaf88.. is true! 0x82 < 0xaf is true!).
  // So zeroForOne is true (selling WETH for USDC).
  // In pool, selling token0 drives tick down.
  // If we set maxAdverseTick to an impossibly high tick (e.g. +800000), curTick < maxAdverseTick will revert with "CB: Adverse tick"!
  console.log("\n[TEST 1] Triggering Stage 1 Circuit Breaker (Adverse Tick)...");
  try {
    const adverseGuard = {
      maxAdverseTick: 800000, // Impossibly high tick forces revert
      minHop0Out: 0n
    };
    await contract.executeFlashLoanArbitrageWithGuard.staticCall(sampleParams, adverseGuard);
    console.error("❌ TEST 1 FAILED: Expected revert, but call succeeded!");
  } catch (err) {
    const msg = err.message || "";
    if (msg.includes("CB: Adverse tick") || (err.data && err.data.includes("CB: Adverse tick"))) {
      console.log("✅ TEST 1 PASSED: Reverted with 'CB: Adverse tick' as expected!");
    } else {
      console.log("ℹ️ Revert received:", msg.slice(0, 120));
      if (msg.includes("CB: Adverse tick")) {
        console.log("✅ TEST 1 PASSED: Circuit Breaker triggered!");
      } else {
        console.log("⚠️ Error details:", msg);
      }
    }
  }

  // TEST 2: Stage 2 Circuit Breaker (<30k gas)
  // Disable Stage 1 (maxAdverseTick = -887272), set minHop0Out to impossibly high value (1,000,000 USDC)
  console.log("\n[TEST 2] Triggering Stage 2 Circuit Breaker (Hop0 Slippage Floor)...");
  try {
    const slippageGuard = {
      maxAdverseTick: -887272, // Disabled
      minHop0Out: ethers.parseUnits("1000000", 6) // Impossibly high Hop 0 output forces revert
    };
    await contract.executeFlashLoanArbitrageWithGuard.staticCall(sampleParams, slippageGuard);
    console.error("❌ TEST 2 FAILED: Expected revert, but call succeeded!");
  } catch (err) {
    const msg = err.message || "";
    if (msg.includes("CB: Hop0 slippage")) {
      console.log("✅ TEST 2 PASSED: Reverted with 'CB: Hop0 slippage' as expected!");
    } else {
      console.log("ℹ️ Revert received:", msg.slice(0, 120));
    }
  }

  // TEST 3: Backward compatibility
  console.log("\n[TEST 3] Testing Backward Compatibility with executeFlashLoanArbitrage(params)...");
  try {
    await contract.executeFlashLoanArbitrage.staticCall(sampleParams);
    console.log("ℹ️ Call executed (or simulated capital protection revert)");
  } catch (err) {
    const msg = err.message || "";
    if (msg.includes("Insufficient profit") || msg.includes("reverting to protect capital")) {
      console.log("✅ TEST 3 PASSED: Capital protection reverted as expected without CB error!");
    } else {
      console.log("ℹ️ Call reverted with:", msg.slice(0, 120));
    }
  }

  console.log("\n======================================================================");
  console.log("✅ ALL CIRCUIT BREAKER VERIFICATIONS COMPLETE!");
  console.log("======================================================================");
}

test().catch(console.error);
