const { ethers } = require("ethers");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const QUOTER_ADDRESS = "0xb27308f9F90D607463bb33eA1BeBb41C27CE5AB6";
const QUOTER_ABI = [
  "function quoteExactInputSingle(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint160 sqrtPriceLimitX96) external returns (uint256 amountOut)"
];

async function main() {
  const provider = new ethers.JsonRpcProvider("https://arb1.arbitrum.io/rpc");
  const quoter = new ethers.Contract(QUOTER_ADDRESS, QUOTER_ABI, provider);

  const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
  const WETH = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
  const ARB  = "0x912CE59144191C1204E64559FE8253a0e49E6548";

  console.log("Testing Arbitrum One Triangular Quote: USDC -> WETH -> ARB -> USDC");
  const initialUSDC = ethers.parseUnits("1000", 6); // 1,000 USDC

  // 1. USDC -> WETH (500 = 0.05%)
  const amountOutWETH = await quoter.quoteExactInputSingle.staticCall(
    USDC,
    WETH,
    500,
    initialUSDC,
    0
  );
  console.log("1. 1000 USDC =>", ethers.formatEther(amountOutWETH), "WETH");

  // 2. WETH -> ARB (500 = 0.05%)
  const amountOutARB = await quoter.quoteExactInputSingle.staticCall(
    WETH,
    ARB,
    500,
    amountOutWETH,
    0
  );
  console.log("2. WETH =>", ethers.formatEther(amountOutARB), "ARB");

  // 3. ARB -> USDC (500 = 0.05%)
  const amountOutUSDC = await quoter.quoteExactInputSingle.staticCall(
    ARB,
    USDC,
    500,
    amountOutARB,
    0
  );
  console.log("3. ARB =>", ethers.formatUnits(amountOutUSDC, 6), "USDC");

  const diff = Number(ethers.formatUnits(amountOutUSDC, 6)) - 1000;
  console.log(`Loop Net Spread: ${diff >= 0 ? "+" : ""}${diff.toFixed(4)} USDC`);
  console.log("✅ Quoter test passed cleanly!");
}

main().then(() => process.exit(0)).catch((err) => {
  console.error("Test error:", err);
  process.exit(1);
});
