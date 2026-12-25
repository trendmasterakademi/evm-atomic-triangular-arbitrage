const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const BALANCER_VAULT = "0xBA12222222228d8Ba445958a75a0704d566BF2C8";
const HYPEREVM_RPCS = [
  "https://rpc.hyperliquid.xyz/evm",
  "https://hyperliquid.drpc.org",
  "https://rpc.hypurrscan.io"
];

async function deployHyperEvm() {
  const artifactPath = path.resolve(__dirname, "../artifacts/contracts/TriangularArbitrage.sol/TriangularArbitrage.json");
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const net = new ethers.Network("hyperevm", 999);
  const provider = new ethers.JsonRpcProvider(HYPEREVM_RPCS[0], net, { staticNetwork: net });
  const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);

  const balBefore = await provider.getBalance(wallet.address);
  console.log(`[HyperEVM Deploy] Wallet: ${wallet.address} | Balance: ${ethers.formatEther(balBefore)} HYPE`);
  if (balBefore < ethers.parseEther("0.001")) {
    throw new Error(`Insufficient HYPE balance (${ethers.formatEther(balBefore)} HYPE). Send at least 0.01 HYPE to ${wallet.address} on HyperEVM (Chain ID 999).`);
  }

  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
  const deployTx = await factory.deploy(BALANCER_VAULT, wallet.address);
  console.log(`[HyperEVM Deploy] Tx Hash: ${deployTx.deploymentTransaction().hash}`);
  await deployTx.waitForDeployment();
  const address = await deployTx.getAddress();
  console.log(`[HyperEVM Deploy] ✅ Deployed TriangularArbitrage v4.3 at: ${address}`);

  const depPath = path.resolve(__dirname, "../deployments.json");
  if (fs.existsSync(depPath)) {
    const depData = JSON.parse(fs.readFileSync(depPath, "utf8"));
    depData.updatedAt = new Date().toISOString();
    depData.contracts.triangularArbitrage.hyperevm = {
      chainId: 999,
      version: "v4.3",
      address
    };
    fs.writeFileSync(depPath, JSON.stringify(depData, null, 2), "utf8");
    console.log(`[HyperEVM Deploy] ✅ Updated deployments.json with ${address}`);
  }
  return address;
}

if (require.main === module) {
  deployHyperEvm()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[HyperEVM Deploy] Error:", err.message);
      process.exit(1);
    });
}

module.exports = { deployHyperEvm };
