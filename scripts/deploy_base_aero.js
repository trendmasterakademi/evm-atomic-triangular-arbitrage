const hre = require("hardhat");

async function main() {
  const AAVE_ADDRESSES_PROVIDER_BASE = "0xe20fCBdBfFC4Dd138cE8b2E6FBb6CB49777ad64D";
  const Factory = await hre.ethers.getContractFactory("BaseFlashLoanArbitrage");
  const contract = await Factory.deploy(AAVE_ADDRESSES_PROVIDER_BASE);
  await contract.waitForDeployment();
  const addr = await contract.getAddress();
  console.log("✅ Deployed BaseFlashLoanArbitrage v2 to Base:", addr);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
