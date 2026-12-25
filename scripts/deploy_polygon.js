const { ethers } = require("hardhat");

async function main() {
  const [signer] = await ethers.getSigners();
  console.log("==================================================");
  console.log("🔺 TRIANGULAR ARBITRAGE ENGINE DEPLOYMENT (POLYGON POS)");
  console.log("==================================================");
  console.log("Deployer / Owner Address:", signer.address);

  const balance = await ethers.provider.getBalance(signer.address);
  console.log("Deployer Balance:        ", ethers.formatEther(balance), "POL");

  const BALANCER_VAULT = "0xBA12222222228d8Ba445958a75a0704d566BF2C8";

  // Verify Balancer Vault bytecode on Polygon POS
  const vaultCode = await ethers.provider.getCode(BALANCER_VAULT);
  if (vaultCode.length <= 2) {
    throw new Error(`Balancer Vault at ${BALANCER_VAULT} has no bytecode on this network!`);
  }
  console.log(`Balancer Vault verified at ${BALANCER_VAULT} (${vaultCode.length / 2} bytes)`);

  console.log("\nDeploying TriangularArbitrage contract to Polygon POS...");
  const factory = await ethers.getContractFactory("TriangularArbitrage");
  const contract = await factory.deploy(BALANCER_VAULT, signer.address);

  console.log("Deployment Tx Hash:", contract.deploymentTransaction().hash);
  console.log("Waiting for confirmation on Polygon POS...");

  await contract.waitForDeployment();
  const contractAddress = await contract.getAddress();

  console.log("\n✅ SUCCESS! TriangularArbitrage deployed to Polygon:", contractAddress);
  console.log("PolygonScan Link: https://polygonscan.com/address/" + contractAddress);
  console.log("Owner:        ", await contract.owner());
  console.log("Vault:        ", await contract.vault());
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Deployment Error:", err);
    process.exit(1);
  });
