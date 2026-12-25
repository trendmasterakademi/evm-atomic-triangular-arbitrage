const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const BALANCER_VAULT = "0xBA12222222228d8Ba445958a75a0704d566BF2C8";

const CHAINS = [
  {
    key: "ethereum",
    name: "Ethereum L1 (Mainnet)",
    chainId: 1,
    rpc: "https://ethereum-rpc.publicnode.com",
    explorer: "https://etherscan.io/address/",
    configureBribe: {
      bribeBps: 7000, // 70% builder bribe to block.coinbase on Ethereum L1
      weth: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      router: "0xE592427A0AEce92De3Edee1F18E0157C05861564"
    }
  },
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
  const artifactPath = fs.existsSync(path.resolve(__dirname, "TriangularArbitrage.json"))
    ? path.resolve(__dirname, "TriangularArbitrage.json")
    : path.resolve(__dirname, "../artifacts/contracts/TriangularArbitrage.sol/TriangularArbitrage.json");

  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const deployedAddresses = {};

  console.log("==================================================================");
  console.log("🛡️ TRIANGULAR ARBITRAGE V2 — 5-CHAIN HARDENED CONTRACT DEPLOYMENT");
  console.log("==================================================================");

  for (const chain of CHAINS) {
    console.log(`\n🚀 Deploying to ${chain.name} (Chain ID: ${chain.chainId})...`);
    const net = new ethers.Network(chain.key, chain.chainId);
    const provider = new ethers.JsonRpcProvider(chain.rpc, net, { staticNetwork: net });
    const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);

    const balBefore = await provider.getBalance(wallet.address);
    console.log(`   Wallet Balance Before: ${ethers.formatEther(balBefore)} native`);

    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
    const contract = await factory.deploy(BALANCER_VAULT, wallet.address);
    console.log(`   Deploy Tx Hash:        ${contract.deploymentTransaction().hash}`);
    await contract.waitForDeployment();

    const address = await contract.getAddress();
    deployedAddresses[chain.key] = address;
    console.log(`   ✅ Deployed V2 Addr:   ${address}`);
    console.log(`   Explorer:              ${chain.explorer}${address}`);

    if (chain.configureBribe) {
      console.log(`   ⚙️ Configuring L1 Builder Bribe (${chain.configureBribe.bribeBps / 100}% to block.coinbase)...`);
      const txBribe = await contract.configureBribe(
        chain.configureBribe.bribeBps,
        chain.configureBribe.weth,
        chain.configureBribe.router
      );
      console.log(`   Bribe Config Tx Hash:  ${txBribe.hash}`);
      await txBribe.wait();
      const verifiedBribe = await contract.defaultBribeBps();
      console.log(`   ✅ Verified Bribe Bps: ${verifiedBribe.toString()} bps`);
    }

    const balAfter = await provider.getBalance(wallet.address);
    console.log(`   Wallet Balance After:  ${ethers.formatEther(balAfter)} native`);
  }

  console.log("\n==================================================================");
  console.log("✅ ALL 5 V2 CONTRACTS DEPLOYED SUCCESSFULLY:");
  console.log(JSON.stringify(deployedAddresses, null, 2));
  console.log("==================================================================");

  fs.writeFileSync(path.resolve(__dirname, "v2_addresses.json"), JSON.stringify(deployedAddresses, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error("Deployment failed:", err);
  process.exit(1);
});
