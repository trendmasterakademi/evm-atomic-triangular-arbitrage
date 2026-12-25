const fs = require("fs");
const { execSync } = require("child_process");

const logDir = "/root/.pm2/logs";
const files = fs.readdirSync(logDir).filter((f) => f.endsWith("-out.log"));

console.log("=== SIGNAL & EXECUTION SCAN ACROSS ALL 14 BOTS ===");
for (const f of files) {
  const content = fs.readFileSync(`${logDir}/${f}`, "utf8");
  const lines = content.trim().split("\n");
  const signals = lines.filter(
    (l) =>
      /PROFITABLE|RADAR ALERT|BUNDLE SENT|BROADCAST|BACKRUN HIT|LIQUIDAT|Tx Hash|0x[a-fA-F0-9]{64}/i.test(l) &&
      !l.includes("Arbitrage Contract:") &&
      !l.includes("Sniper Broadcast:")
  );
  console.log(`📌 ${f.padEnd(38)} | Lines: ${String(lines.length).padStart(6)} | Signals/Txs: ${signals.length}`);
  if (signals.length > 0) {
    console.log("   " + signals.slice(-6).join("\n   "));
  }
}
process.exit(0);
