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
  const outPath = path.resolve(__dirname, "v4_2_addresses.json");
  const deployedAddresses = {};

  console.log("======================================================================");
  console.log("🚀 TRIANGULAR ARBITRAGE v4.2 (EARLY CIRCUIT BREAKER) MULTI-CHAIN DEPLOY");
  console.log("======================================================================");

  for (const chain of CHAINS) {
    console.log(`\n⚡ Deploying v4.2 to ${chain.name} (Chain ID: ${chain.chainId})...`);
    const net = new ethers.Network(chain.key, chain.chainId);
    const provider = new ethers.JsonRpcProvider(chain.rpc, net, { staticNetwork: net });
    const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);

    const balBefore = await provider.getBalance(wallet.address);
    console.log(`   Wallet Balance Before: ${ethers.formatEther(balBefore)} native`);

    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);

    let deployTx;
    if (chain.chainId === 137) {
      const fee = await provider.getFeeData();
      const prio = fee.maxPriorityFeePerGas ? (fee.maxPriorityFeePerGas * 150n) / 100n : ethers.parseUnits("40", "gwei");
      const base = fee.gasPrice || ethers.parseUnits("300", "gwei");
      const maxFee = ((base * 200n) / 100n) + prio;
      console.log(`   Polygon Gas: prio=${ethers.formatUnits(prio, "gwei")} Gwei, maxFee=${ethers.formatUnits(maxFee, "gwei")} Gwei`);
      deployTx = await factory.deploy(BALANCER_VAULT, wallet.address, {
        maxPriorityFeePerGas: prio,
        maxFeePerGas: maxFee
      });
    } else {
      deployTx = await factory.deploy(BALANCER_VAULT, wallet.address);
    }

    console.log(`   Deploy Tx Hash:        ${deployTx.deploymentTransaction().hash}`);
    await deployTx.waitForDeployment();

    const address = await deployTx.getAddress();
    deployedAddresses[chain.key] = address;
    fs.writeFileSync(outPath, JSON.stringify(deployedAddresses, null, 2));

    console.log(`   ✅ Deployed v4.2 Addr:  ${address}`);
    console.log(`   Explorer:              ${chain.explorer}${address}`);

    const balAfter = await provider.getBalance(wallet.address);
    const spent = balBefore - balAfter;
    console.log(`   Wallet Balance After:  ${ethers.formatEther(balAfter)} native (Spent: ${ethers.formatEther(spent)})`);
  }

  console.log("\n======================================================================");
  console.log("✅ V4.2 CONTRACT ADDRESSES:");
  console.log(JSON.stringify(deployedAddresses, null, 2));
  console.log("======================================================================");

  // Auto-update deployments.json
  const depPath = path.resolve(__dirname, "../deployments.json");
  if (fs.existsSync(depPath)) {
    const depData = JSON.parse(fs.readFileSync(depPath, "utf8"));
    depData.updatedAt = new Date().toISOString();
    for (const [key, addr] of Object.entries(deployedAddresses)) {
      if (depData.contracts.triangularArbitrage[key]) {
        depData.contracts.triangularArbitrage[key].version = "v4.2";
        depData.contracts.triangularArbitrage[key].address = addr;
      }
    }
    fs.writeFileSync(depPath, JSON.stringify(depData, null, 2), "utf8");
    console.log(`✅ Updated canonical registry: ${depPath}`);
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Deployment failed:", err);
  process.exit(1);
});
