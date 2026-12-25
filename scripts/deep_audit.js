const { ethers } = require("ethers");
const fs = require("fs");
const { execSync } = require("child_process");

const WALLET = "0xa9D623B4C534182784508Cb01db13372a9732963";
const ALCH = "alch_3jpuY0GSX3_0xtlxij6mB";

const NETS = {
  ethereum: { id: 1, rpc: "https://ethereum-rpc.publicnode.com", v2: "0x0AD25939E0EeFC477E5E4e9b01A510646c6eA883", scan: "https://etherscan.io" },
  arbitrum: { id: 42161, rpc: `https://arb-mainnet.g.alchemy.com/v2/${ALCH}`, v2: "0x2a874fa1e329360af95c4cd2B41D8CF5D823926b", scan: "https://arbiscan.io" },
  base: { id: 8453, rpc: `https://base-mainnet.g.alchemy.com/v2/${ALCH}`, v2: "0x5704C0032b18bD1ef757be8A44E596eAC3A74990", scan: "https://basescan.org" },
  polygon: { id: 137, rpc: `https://polygon-mainnet.g.alchemy.com/v2/${ALCH}`, v2: "0xD195846320dDa37a58375e1BcD85C5c394D6f3cf", scan: "https://polygonscan.com" },
  optimism: { id: 10, rpc: `https://opt-mainnet.g.alchemy.com/v2/${ALCH}`, v2: "0x247A211587828bBeDf1eeF805Eee7f234A833992", scan: "https://optimistic.etherscan.io" }
};

const V2_ABI = [
  "function owner() view returns (address)",
  "function vault() view returns (address)",
  "function defaultBribeBps() view returns (uint256)",
  "function wethAddress() view returns (address)",
  "function bribeSwapRouter() view returns (address)"
];

function prov(n) {
  const net = new ethers.Network(n, NETS[n].id);
  return new ethers.JsonRpcProvider(NETS[n].rpc, net, { staticNetwork: net });
}

function sh(cmd) {
  try { return execSync(cmd, { maxBuffer: 20 * 1024 * 1024 }).toString(); } catch (e) { return (e.stdout || "").toString() + (e.message || ""); }
}

async function main() {
  console.log("############ A. BACKRUN HIT TX FORENSICS ############");
  const mp = fs.readFileSync("/root/.pm2/logs/mempool-interceptor-bot-out.log", "utf8").split("\n");
  const hitIdx = [];
  mp.forEach((l, i) => { if (/BACKRUN HIT|Tx Hash|REVERT|FAILED|Error/i.test(l)) hitIdx.push(i); });
  for (const i of hitIdx.slice(-12)) {
    console.log(`  [L${i}] ${mp[i]}`);
  }
  // Find nearest timestamp before hit
  const hashes = [...new Set((mp.join("\n").match(/0x[a-fA-F0-9]{64}/g) || []))];
  for (const h of hashes) {
    const idx = mp.findIndex((l) => l.includes(h));
    let ts = "?";
    for (let k = idx; k >= 0 && k > idx - 200; k--) { const m = mp[k].match(/\[(\d{1,2}:\d{2}:\d{2} [AP]M)\]/); if (m) { ts = m[1]; break; } }
    for (const n of Object.keys(NETS)) {
      try {
        const p = prov(n);
        const [tx, rc] = await Promise.all([p.getTransaction(h), p.getTransactionReceipt(h)]);
        if (!tx) continue;
        const cost = rc ? rc.gasUsed * (rc.gasPrice || rc.effectiveGasPrice || 0n) : 0n;
        const blk = rc ? await p.getBlock(rc.blockNumber) : null;
        console.log(`  HASH ${h}`);
        console.log(`    chain=${n} to=${tx.to} status=${rc ? rc.status : "pending"} gasUsed=${rc ? rc.gasUsed : "-"} costWei=${cost} (${ethers.formatEther(cost)} ETH) block=${rc ? rc.blockNumber : "-"} blockTime=${blk ? new Date(blk.timestamp * 1000).toISOString() : "-"} logTs~${ts}`);
        if (rc) {
          const transfers = rc.logs.filter((lg) => lg.topics[0] === ethers.id("Transfer(address,address,uint256)"));
          console.log(`    logs=${rc.logs.length} erc20Transfers=${transfers.length}`);
          for (const t of transfers) {
            const to = "0x" + t.topics[2].slice(26);
            if (to.toLowerCase() === WALLET.toLowerCase()) console.log(`    >>> PROFIT TRANSFER TO WALLET token=${t.address} raw=${BigInt(t.data)}`);
          }
        }
        console.log(`    explorer: ${NETS[n].scan}/tx/${h}`);
        break;
      } catch (e) {}
    }
  }

  console.log("\n############ B. V2 CONTRACT ON-CHAIN STATE ############");
  for (const n of Object.keys(NETS)) {
    try {
      const p = prov(n);
      const c = new ethers.Contract(NETS[n].v2, V2_ABI, p);
      const [code, owner, vault, bps, weth, router, ethBal] = await Promise.all([
        p.getCode(NETS[n].v2), c.owner(), c.vault(), c.defaultBribeBps(), c.wethAddress(), c.bribeSwapRouter(), p.getBalance(NETS[n].v2)
      ]);
      console.log(`  ${n.padEnd(9)} code=${(code.length - 2) / 2}B owner=${owner === WALLET ? "OK" : owner} vault=${vault} bribeBps=${bps} weth=${weth} router=${router} contractNativeBal=${ethers.formatEther(ethBal)}`);
    } catch (e) { console.log(`  ${n} ERR ${e.shortMessage || e.message}`); }
  }

  console.log("\n############ C. WALLET NONCE (any tx since v2 deploy?) ############");
  for (const n of Object.keys(NETS)) {
    try {
      const p = prov(n);
      const [nl, np, bal] = await Promise.all([p.getTransactionCount(WALLET, "latest"), p.getTransactionCount(WALLET, "pending"), p.getBalance(WALLET)]);
      console.log(`  ${n.padEnd(9)} nonceLatest=${nl} noncePending=${np} native=${ethers.formatEther(bal)}`);
    } catch (e) { console.log(`  ${n} ERR ${e.shortMessage || e.message}`); }
  }

  console.log("\n############ D. ERROR LOGS (last 8 lines each) ############");
  const errFiles = fs.readdirSync("/root/.pm2/logs").filter((f) => f.endsWith("-error.log"));
  for (const f of errFiles) {
    const st = fs.statSync(`/root/.pm2/logs/${f}`);
    if (st.size === 0) continue;
    const lines = fs.readFileSync(`/root/.pm2/logs/${f}`, "utf8").trim().split("\n");
    console.log(`  -- ${f} (size=${st.size}B, mtime=${st.mtime.toISOString()})`);
    console.log("     " + lines.slice(-8).join("\n     "));
  }

  console.log("\n############ E. RPC ERROR RATE PER BOT ############");
  const bots = ["triangular-arbitrage-bot", "base-triangular-bot", "polygon-triangular-bot", "optimism-triangular-bot", "ethereum-l1-flashbots-bot"];
  for (const b of bots) {
    const lines = fs.readFileSync(`/root/.pm2/logs/${b}-out.log`, "utf8").trim().split("\n").filter((l) => /SimOK/.test(l));
    const last = lines[lines.length - 1] || "";
    const ok = +(last.match(/SimOK: (\d+)/) || [0, 0])[1];
    const er = +(last.match(/RPCErr: (\d+)/) || [0, 0])[1];
    console.log(`  ${b.padEnd(28)} SimOK=${ok} RPCErr=${er} errRate=${ok + er ? ((er / (ok + er)) * 100).toFixed(2) : 0}% | ${last.slice(0, 40)}`);
  }

  console.log("\n############ F. PM2 RESTARTS / CPU ############");
  const j = JSON.parse(sh("pm2 jlist"));
  for (const pr of j) {
    console.log(`  id=${String(pr.pm_id).padStart(2)} ${pr.name.padEnd(32)} status=${pr.pm2_env.status} restarts=${pr.pm2_env.restart_time} unstable=${pr.pm2_env.unstable_restarts} uptimeH=${((Date.now() - pr.pm2_env.pm_uptime) / 3600000).toFixed(1)} cpu=${pr.monit.cpu}% mem=${(pr.monit.memory / 1048576).toFixed(0)}MB`);
  }
  console.log("\n  top CPU snapshot:");
  console.log(sh("top -b -n 1 | head -20"));

  process.exit(0);
}

main().catch((e) => { console.error("AUDIT ERR", e); process.exit(1); });
