const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const BALANCER_VAULT = "0xBA12222222228d8Ba445958a75a0704d566BF2C8";

const CHAINS = [
  {
    key: "arbitrum",
    name: "Arbitrum One",
    chainId: 42161,
    rpc: "process.env.RPC_URL || "https://rpc.ankr.com/eth"",
    explorer: "https://arbiscan.io/address/"
  },
  {
    key: "base",
    name: "Base Mainnet",
    chainId: 8453,
    rpc: "process.env.RPC_URL || "https://rpc.ankr.com/eth"",
    explorer: "https://basescan.org/address/"
  },
  {
    key: "polygon",
    name: "Polygon PoS",
    chainId: 137,
    rpc: "process.env.RPC_URL || "https://rpc.ankr.com/eth"",
    explorer: "https://polygonscan.com/address/"
  },
  {
    key: "optimism",
    name: "Optimism Mainnet",
    chainId: 10,
    rpc: "process.env.RPC_URL || "https://rpc.ankr.com/eth"",
    explorer: "https://optimistic.etherscan.io/address/"
  }
];

async function main() {
  const artifactPath = path.resolve(__dirname, "../artifacts/contracts/TriangularArbitrage.sol/TriangularArbitrage.json");
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const deployedAddresses = {};

  console.log("======================================================================");
  console.log("🚀 TRIANGULAR ARBITRAGE V4 (PURE YUL + TSTORE + ZERO-COPY) DEPLOYMENT");
  console.log("======================================================================");

  for (const chain of CHAINS) {
    console.log(`\n⚡ Deploying to ${chain.name} (Chain ID: ${chain.chainId})...`);
    const net = new ethers.Network(chain.key, chain.chainId);
    const provider = new ethers.JsonRpcProvider(chain.rpc, net, { staticNetwork: net });
    const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);

    const balBefore = await provider.getBalance(wallet.address);
    console.log(`   Wallet Balance Before: ${ethers.formatEther(balBefore)} native`);

    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);

    if (chain.maxDeployCostEth) {
      const deployTxReq = await factory.getDeployTransaction(BALANCER_VAULT, wallet.address);
      const [estGas, feeData] = await Promise.all([
        provider.estimateGas({ ...deployTxReq, from: wallet.address }),
        provider.getFeeData()
      ]);
      const gasPrice = feeData.gasPrice || feeData.maxFeePerGas || ethers.parseUnits("1", "gwei");
      const estCostWei = estGas * gasPrice;
      console.log(`   Estimated L1 Deploy Cost: ${ethers.formatEther(estCostWei)} ETH (gas=${estGas}, price=${ethers.formatUnits(gasPrice, "gwei")} Gwei)`);
      if (estCostWei > ethers.parseEther(chain.maxDeployCostEth)) {
        console.log(`   ⏭️ Skipping Ethereum L1 redeploy to preserve L1 ETH balance (existing L1 v3 contract 0xdE2F5e733D40eEB5B20d426E355956B5e9C9bf19 remains active).`);
        deployedAddresses[chain.key] = "0xdE2F5e733D40eEB5B20d426E355956B5e9C9bf19";
        continue;
      }
    }

    const contract = await factory.deploy(BALANCER_VAULT, wallet.address);
    console.log(`   Deploy Tx Hash:        ${contract.deploymentTransaction().hash}`);
    await contract.waitForDeployment();

    const address = await contract.getAddress();
    deployedAddresses[chain.key] = address;
    console.log(`   ✅ Deployed V4 Addr:   ${address}`);
    console.log(`   Explorer:              ${chain.explorer}${address}`);

    if (chain.configureBribe) {
      console.log(`   ⚙️ Configuring L1 Builder Bribe (${chain.configureBribe.bribeBps / 100}% to block.coinbase)...`);
      const txBribe = await contract.configureBribe(
        chain.configureBribe.bribeBps,
        chain.configureBribe.weth,
        chain.configureBribe.router
      );
      await txBribe.wait();
    }

    const balAfter = await provider.getBalance(wallet.address);
    const spent = balBefore - balAfter;
    console.log(`   Wallet Balance After:  ${ethers.formatEther(balAfter)} native (Spent: ${ethers.formatEther(spent)})`);
  }

  console.log("\n======================================================================");
  console.log("✅ V4 CONTRACT ADDRESSES:");
  console.log(JSON.stringify(deployedAddresses, null, 2));
  console.log("======================================================================");

  fs.writeFileSync(path.resolve(__dirname, "v4_addresses.json"), JSON.stringify(deployedAddresses, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error("Deployment failed:", err);
  process.exit(1);
});
