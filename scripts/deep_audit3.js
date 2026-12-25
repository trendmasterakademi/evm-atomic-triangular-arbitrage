const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const WALLET = "0xa9D623B4C534182784508Cb01db13372a9732963";
const ALCH = "alch_3jpuY0GSX3_0xtlxij6mB";
const V2 = {
  ethereum: "0x0AD25939E0EeFC477E5E4e9b01A510646c6eA883",
  arbitrum: "0x2a874fa1e329360af95c4cd2B41D8CF5D823926b",
  base: "0x5704C0032b18bD1ef757be8A44E596eAC3A74990",
  polygon: "0xD195846320dDa37a58375e1BcD85C5c394D6f3cf",
  optimism: "0x247A211587828bBeDf1eeF805Eee7f234A833992"
};
const V1 = [
  "0xB98d444E3cC69238e992C8D99538825bEAce3949",
  "0xDe683493D5DB9Ddd99F190C84a4112083a17595c",
  "0xaeFC36B7340162fd5621D14E612Aeab0e4fe0984",
  "0x56F30c247eeD4658C2834918D70BdcA09aAc4c58"
].map((a) => a.toLowerCase());

const NETS = {
  ethereum: { id: 1, rpc: "https://ethereum-rpc.publicnode.com" },
  arbitrum: { id: 42161, rpc: `https://arb-mainnet.g.alchemy.com/v2/${ALCH}` },
  base: { id: 8453, rpc: `https://base-mainnet.g.alchemy.com/v2/${ALCH}` },
  polygon: { id: 137, rpc: `https://polygon-mainnet.g.alchemy.com/v2/${ALCH}` },
  optimism: { id: 10, rpc: `https://opt-mainnet.g.alchemy.com/v2/${ALCH}` }
};
const prov = (n) => {
  const net = new ethers.Network(n, NETS[n].id);
  return new ethers.JsonRpcProvider(NETS[n].rpc, net, { staticNetwork: net });
};
const sh = (c) => { try { return execSync(c, { maxBuffer: 50 * 1024 * 1024 }).toString(); } catch (e) { return (e.stdout || "").toString(); } };

// Candidates added in the previous session — verify they are real ERC20s
const CANDIDATES = {
  arbitrum: { RDNT: "0x3082CC23568eA640225c2467653dB90e9250AaA0", GRAIL: "0x3d9907F9a307030A11EA64243C17359b9a47E029", PEPE: "0x25d887Ce7a35172C62FeBFD67a1856F20FaEbB00" },
  base: { TOSHI: "0xAC1Bd2486aAf3B5C0fc3Fd868558b082a531B2B4", WELL: "0xA88594D404727625A9437C3f886C7643872296AE" },
  polygon: { QUICK: "0xB5C064F955D8e7F38fE0460C556a72987494eE17", SAND: "0xBbba073C31bF03b8ACf7c28EF0738DeCF3695683", MANA: "0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4" },
  optimism: { AAVE: "0x76FBDe10218345bE822227759Bd73c7789585539", LINK: "0x350a791Bfc2C21F9Ed5d10980Dad2e2638ffa7f6", UNI: "0x6fd9d7AD17242c41f7131d257212c54A0e816691" }
};

async function main() {
  console.log("######## 1. RUNNING SCRIPTS -> CONTRACT ADDRESSES ########");
  const list = JSON.parse(sh("pm2 jlist"));
  for (const p of list) {
    const file = p.pm2_env.pm_exec_path;
    let src = "";
    try { src = fs.readFileSync(file, "utf8"); } catch (e) {}
    const addrs = [...new Set((src.match(/0x[a-fA-F0-9]{40}/g) || []).map((a) => a.toLowerCase()))];
    const v1hits = addrs.filter((a) => V1.includes(a));
    const v2hits = Object.entries(V2).filter(([, a]) => addrs.includes(a.toLowerCase())).map(([k]) => k);
    const mtime = src ? fs.statSync(file).mtime.toISOString() : "?";
    const procStart = new Date(p.pm2_env.pm_uptime).toISOString();
    const stale = src && fs.statSync(file).mtimeMs > p.pm2_env.pm_uptime ? " !!FILE NEWER THAN PROCESS (not reloaded)!!" : "";
    console.log(`  id=${String(p.pm_id).padStart(2)} ${p.name.padEnd(30)} v2=[${v2hits.join(",")}] v1Refs=${v1hits.length ? v1hits.join(",") : "none"} fileMtime=${mtime} procStart=${procStart}${stale}`);
  }

  console.log("\n######## 2. STALE / DUPLICATE DIRS ########");
  console.log(sh("ls -la /root/crypto/ | grep -iE 'mempool|cex|radar'"));

  console.log("######## 3. NONCES + BALANCES ########");
  for (const n of Object.keys(NETS)) {
    try {
      const p = prov(n);
      const [nl, bal] = await Promise.all([p.getTransactionCount(WALLET, "latest"), p.getBalance(WALLET)]);
      console.log(`  ${n.padEnd(9)} nonce=${nl} native=${ethers.formatEther(bal)}`);
    } catch (e) { console.log(`  ${n} ERR ${e.shortMessage || e.message}`); }
  }

  console.log("\n######## 4. ALL TX HASHES IN LOGS SINCE 2026-10-16 -> ON-CHAIN RESULT ########");
  const logDir = "/root/.pm2/logs";
  const hashes = new Map();
  for (const f of fs.readdirSync(logDir).filter((x) => x.endsWith("-out.log"))) {
    const lines = fs.readFileSync(path.join(logDir, f), "utf8").split("\n");
    lines.forEach((l) => {
      const m = l.match(/0x[a-fA-F0-9]{64}/);
      if (m && !hashes.has(m[0])) hashes.set(m[0], f);
    });
  }
  let totalCost = {};
  for (const [h, f] of hashes) {
    for (const n of Object.keys(NETS)) {
      try {
        const p = prov(n);
        const rc = await p.getTransactionReceipt(h);
        if (!rc) continue;
        const tx = await p.getTransaction(h);
        const blk = await p.getBlock(rc.blockNumber);
        const cost = rc.gasUsed * (rc.gasPrice || 0n);
        totalCost[n] = (totalCost[n] || 0n) + cost;
        const toTag = V1.includes((tx.to || "").toLowerCase()) ? "V1(OLD)" : Object.values(V2).map((a) => a.toLowerCase()).includes((tx.to || "").toLowerCase()) ? "V2" : tx.to;
        console.log(`  ${new Date(blk.timestamp * 1000).toISOString()} ${n.padEnd(8)} status=${rc.status} to=${toTag} costNative=${ethers.formatEther(cost)} bot=${f.replace("-out.log", "")} ${h.slice(0, 14)}…`);
        break;
      } catch (e) {}
    }
  }
  console.log("  totalGasSpentOnLoggedTxs:", Object.fromEntries(Object.entries(totalCost).map(([k, v]) => [k, ethers.formatEther(v)])));

  console.log("\n######## 5. NEW DISCOVERY CANDIDATES — ARE THEY REAL TOKENS? ########");
  const ERC = ["function symbol() view returns (string)", "function decimals() view returns (uint8)"];
  for (const [n, toks] of Object.entries(CANDIDATES)) {
    const p = prov(n);
    for (const [sym, addr] of Object.entries(toks)) {
      try {
        const code = await p.getCode(addr);
        if (code === "0x") { console.log(`  ${n.padEnd(8)} ${sym.padEnd(6)} ${addr} -> NO CONTRACT (wrong address)`); continue; }
        const c = new ethers.Contract(addr, ERC, p);
        const [s, d] = await Promise.all([c.symbol().catch(() => "?"), c.decimals().catch(() => "?")]);
        console.log(`  ${n.padEnd(8)} ${sym.padEnd(6)} ${addr} -> onchainSymbol=${s} decimals=${d} ${s.toUpperCase() === sym.toUpperCase() ? "OK" : "MISMATCH"}`);
      } catch (e) { console.log(`  ${n} ${sym} ERR ${e.shortMessage || e.message}`); }
    }
  }

  console.log("\n######## 6. PER-BOT LIVE STATS SINCE LAST RESTART ########");
  const bots = ["triangular-arbitrage-bot", "base-triangular-bot", "polygon-triangular-bot", "optimism-triangular-bot", "ethereum-l1-flashbots-bot", "mempool-interceptor-bot", "cex-dex-radar-bot"];
  for (const b of bots) {
    const all = fs.readFileSync(`${logDir}/${b}-out.log`, "utf8").split("\n");
    let start = 0;
    for (let i = all.length - 1; i >= 0; i--) { if (/={10,}/.test(all[i]) && /(ADAPTIVE|SNIPER|BACKRUN ENGINE|RADAR|CEX Feed)/.test(all[i + 1] || "")) { start = i; break; } }
    const seg = all.slice(start);
    const last = [...seg].reverse().find((l) => /SimOK/.test(l)) || "";
    const ok = +(last.match(/SimOK: (\d+)/) || [0, 0])[1];
    const er = +(last.match(/RPCErr: (\d+)/) || [0, 0])[1];
    const count = (re) => seg.filter((l) => re.test(l)).length;
    console.log(`  ${b.padEnd(28)} lines=${seg.length} SimOK=${ok} RPCErr=${er} errRate=${ok + er ? ((er / (ok + er)) * 100).toFixed(2) : "-"}% routes=${(last.match(/\((\d+) routes/) || [0, "?"])[1]} hits=${count(/HIT\]/)} preflightSkip=${count(/PRE-FLIGHT SKIP/)} whale=${count(/WHALE SWAP/)} spread=${count(/LATENCY SPREAD/)} harvested=${count(/AUTO-HARVESTER/)} 429=${count(/429|rate limit|Too Many/i)}`);
  }

  console.log("\n######## 7. HARVESTED ROUTES (last restart) ########");
  for (const b of ["triangular-arbitrage-bot", "base-triangular-bot", "polygon-triangular-bot", "optimism-triangular-bot"]) {
    const all = fs.readFileSync(`${logDir}/${b}-out.log`, "utf8").split("\n");
    const h = all.slice(-4000).filter((l) => /AUTO-HARVESTER/.test(l)).map((l) => (l.match(/route \((.+?)\)/) || [0, "?"])[1]);
    console.log(`  ${b.padEnd(28)} ${[...new Set(h)].join(", ")}`);
  }

  console.log("\n######## 8. ERROR LOGS MODIFIED IN LAST 12H ########");
  for (const f of fs.readdirSync(logDir).filter((x) => x.endsWith("-error.log"))) {
    const st = fs.statSync(`${logDir}/${f}`);
    if (Date.now() - st.mtimeMs < 12 * 3600e3 && st.size > 0) {
      console.log(`  -- ${f} mtime=${st.mtime.toISOString()}`);
      console.log("     " + fs.readFileSync(`${logDir}/${f}`, "utf8").trim().split("\n").slice(-6).join("\n     "));
    }
  }

  console.log("\n######## 9. PM2 + HOST ########");
  for (const p of list) {
    console.log(`  id=${String(p.pm_id).padStart(2)} ${p.name.padEnd(30)} ${p.pm2_env.status} restarts=${p.pm2_env.restart_time} uptimeH=${((Date.now() - p.pm2_env.pm_uptime) / 3600e3).toFixed(1)} mem=${(p.monit.memory / 1048576).toFixed(0)}MB`);
  }
  console.log(sh("free -m | head -3; uptime"));
  process.exit(0);
}
main().catch((e) => { console.error("AUDIT ERR", e); process.exit(1); });
