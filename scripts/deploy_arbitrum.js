const { ethers } = require("hardhat");

async function main() {
  const [signer] = await ethers.getSigners();
  console.log("==================================================");
  console.log("🔺 TRIANGULAR ARBITRAGE ENGINE DEPLOYMENT");
  console.log("==================================================");
  console.log("Deployer / Owner Address:", signer.address);

  const balance = await ethers.provider.getBalance(signer.address);
  console.log("Deployer Balance:        ", ethers.formatEther(balance), "ETH");

  const BALANCER_VAULT = "0xBA12222222228d8Ba445958a75a0704d566BF2C8";

  // Verify Balancer Vault bytecode on Arbitrum One
  const vaultCode = await ethers.provider.getCode(BALANCER_VAULT);
  if (vaultCode.length <= 2) {
    throw new Error(`Balancer Vault at ${BALANCER_VAULT} has no bytecode on this network!`);
  }
  console.log(`Balancer Vault verified at ${BALANCER_VAULT} (${vaultCode.length / 2} bytes)`);

  console.log("\nDeploying TriangularArbitrage contract...");
  const factory = await ethers.getContractFactory("TriangularArbitrage");
  const contract = await factory.deploy(BALANCER_VAULT, signer.address);

  console.log("Deployment Tx Hash:", contract.deploymentTransaction().hash);
  console.log("Waiting for confirmation on Arbitrum One...");

  await contract.waitForDeployment();
  const contractAddress = await contract.getAddress();

  console.log("\n✅ SUCCESS! TriangularArbitrage deployed to:", contractAddress);
  console.log("Arbiscan Link: https://arbiscan.io/address/" + contractAddress);
  console.log("Owner:        ", await contract.owner());
  console.log("Vault:        ", await contract.vault());
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Deployment Error:", err);
    process.exit(1);
  });
