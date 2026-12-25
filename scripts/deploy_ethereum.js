const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

async function main() {
  const ethNet = new ethers.Network("mainnet", 1);
  const arbNet = new ethers.Network("arbitrum", 42161);

  const ethProvider = new ethers.JsonRpcProvider(
    "https://ethereum-rpc.publicnode.com",
    ethNet,
    { staticNetwork: ethNet }
  );
  const arbProvider = new ethers.JsonRpcProvider(
    "process.env.RPC_URL || "https://rpc.ankr.com/eth"",
    arbNet,
    { staticNetwork: arbNet }
  );

  const ethWallet = new ethers.Wallet(process.env.PRIVATE_KEY, ethProvider);
  const arbWallet = new ethers.Wallet(process.env.PRIVATE_KEY, arbProvider);

  console.log("==================================================");
  console.log("🔺 ETHEREUM L1 (MAINNET) FLASHBOTS CONTRACT DEPLOY");
  console.log("==================================================");
  console.log("Deployer / Owner:", ethWallet.address);

  let ethBal = await ethProvider.getBalance(ethWallet.address);
  console.log("Initial Ethereum L1 Balance:", ethers.formatEther(ethBal), "ETH");

  if (ethBal < ethers.parseEther("0.0005")) {
    const arbBal = await arbProvider.getBalance(arbWallet.address);
    console.log("Arbitrum Balance:", ethers.formatEther(arbBal), "ETH");
    console.log("Bridging 0.002 ETH from Arbitrum -> Ethereum L1 via Relay.link...");

    const res = await fetch("https://api.relay.link/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user: ethWallet.address,
        originChainId: 42161,
        destinationChainId: 1,
        originCurrency: "0x0000000000000000000000000000000000000000",
        destinationCurrency: "0x0000000000000000000000000000000000000000",
        amount: ethers.parseEther("0.002").toString(),
        tradeType: "EXACT_INPUT"
      })
    });
    const quote = await res.json();
    const txItem = quote.steps[0].items[0].data;
    const bridgeTx = await arbWallet.sendTransaction({
      to: txItem.to,
      data: txItem.data,
      value: BigInt(txItem.value)
    });
    console.log("Arbitrum Bridge Tx Sent:", bridgeTx.hash);
    await bridgeTx.wait();
    console.log("Arbitrum Bridge Tx Confirmed! Waiting for Ethereum L1 delivery...");

    for (let i = 0; i < 24; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      ethBal = await ethProvider.getBalance(ethWallet.address);
      if (ethBal >= ethers.parseEther("0.0005")) {
        console.log("✅ Ethereum L1 Balance Received:", ethers.formatEther(ethBal), "ETH");
        break;
      }
      process.stdout.write(".");
    }
  }

  if (ethBal < ethers.parseEther("0.0002")) {
    throw new Error("Ethereum L1 balance still waiting for bridge confirmation.");
  }

  const artifactPath = fs.existsSync(path.resolve(__dirname, "TriangularArbitrage.json"))
    ? path.resolve(__dirname, "TriangularArbitrage.json")
    : path.resolve(__dirname, "../artifacts/contracts/TriangularArbitrage.sol/TriangularArbitrage.json");
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const BALANCER_VAULT = "0xBA12222222228d8Ba445958a75a0704d566BF2C8";

  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, ethWallet);
  console.log("\nDeploying TriangularArbitrage to Ethereum Mainnet (L1)...");
  const contract = await factory.deploy(BALANCER_VAULT, ethWallet.address);
  console.log("Deployment Tx Hash:", contract.deploymentTransaction().hash);
  await contract.waitForDeployment();

  const contractAddress = await contract.getAddress();
  console.log("\n✅ SUCCESS! Ethereum L1 TriangularArbitrage deployed to:", contractAddress);
  console.log("Etherscan Link: https://etherscan.io/address/" + contractAddress);
  console.log("Owner:         ", await contract.owner());
  console.log("Vault:         ", await contract.vault());
  const finalBal = await ethProvider.getBalance(ethWallet.address);
  console.log("Remaining ETH L1 Gas Reserve:", ethers.formatEther(finalBal), "ETH");
  process.exit(0);
}

main().catch((e) => {
  console.error("Deploy Error:", e.message || e);
  process.exit(1);
});
