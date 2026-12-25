process.on("unhandledRejection", (e) => {
  if (e && e.message && !e.message.includes("429")) console.error("[WARN] UnhandledRejection:", e.message.slice(0, 120));
});
process.on("uncaughtException", (e) => {
  if (e && e.message) console.error("[WARN] UncaughtException:", e.message.slice(0, 120));
});

const https = require("https");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const WebSocket = require("ws");
const { ethers } = require("ethers");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { MulticallMathEngine, WS_LOG_TOPICS } = require("./multicall_math_engine");
const { telemetry } = require("./telemetry_ledger");
const { deployHyperEvm } = require("./scripts/deploy_hyperevm");

const HYPEREVM_NETWORK = new ethers.Network("hyperevm", 999);
const BALANCER_VAULT = "0xBA12222222228d8Ba445958a75a0704d566BF2C8";
const MOCK_SIM_ADDRESS = "0x1111111111111111111111111111111111111111";

const TOKENS = {
  WHYPE: "0x5555555555555555555555555555555555555555",
  USDC:  "0xb88339cb7199b77e23db6e890353e22632ba630f",
  USDT0: "0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb",
  UBTC:  "0x9fdbda0a5e284c32744d2f17ee5c74b284993463",
  UETH:  "0xbe6727b535545c67d5caa73dea54865b92cf7907",
  USOL:  "0x068f321fa8fb9f0d135f290ef6a3e2813e1c8a29",
  kHYPE: "0xfd739d4e423301ce9385c1fb8850539d657c296d",
  UPUMP: "0x27ec642013bcb3d80ca3706599d3cda04f6f4452",
  KNTQ:  "0x000000000000780555bd0bca3791f89f9542c2d6",
  PURR:  "0x9b498c3c8a0b8cd8ba1d9851d40d186f1872b44e",
  DRV:   "0x9628bba16db41ea7fe1fd84f9ce53bc27c63f59b"
};

const BASE_TOKENS = [
  { symbol: "USDC",  address: TOKENS.USDC,  decimals: 6,  minProfit: ethers.parseUnits("0.07", 6) },
  { symbol: "USDT0", address: TOKENS.USDT0, decimals: 6,  minProfit: ethers.parseUnits("0.07", 6) },
  { symbol: "WHYPE", address: TOKENS.WHYPE, decimals: 18, minProfit: ethers.parseEther("0.0012") }
];

const CORE_SYMS = new Set(["WHYPE", "USDC", "USDT0", "UBTC", "UETH", "USOL", "kHYPE"]);

// Pre-verified high-liquidity HyperEVM pools across Project X, Nest, KittenSwap, HyperSwap, Ramses V3, Hybra V4, UltraSolid V3
const SEED_POOL_ADDRESSES = [
  // USDC / WHYPE
  { addr: "0x6c9a33e3b592c0d65b3ba59355d5be0d38259285", dex: "ProjectX" },
  { addr: "0xbe512f5881b85c48d9c17bc5bb2be047d156d696", dex: "Nest" },
  { addr: "0x12df9913e9e08453440e3c4b1ae73819160b513e", dex: "KittenAlg" },
  { addr: "0x65818645f86f5019680ad79ba7606943d672a5e9", dex: "KittenAlg2" },
  { addr: "0x5a177cf0effb7e0e7115d792e587c1a5a9cbc9d4", dex: "RamsesV3" },
  { addr: "0x422e586c906eb241f784b4f5a633c2c7e59a2f54", dex: "ProjectX" },
  { addr: "0xe712d505572b3f84c1b4deb99e1beab9dd0e23c9", dex: "HyperSwapV3" },
  { addr: "0x4c3078122fe4f946a6dd3bff487c19661dea9314", dex: "HybraV4" },
  { addr: "0x409c11aa6475868e5fc37c1e82f09ff3be1defe3", dex: "HybraV4" },
  { addr: "0xe45326a0fd9a4fd5989fd3ce79b5b5ad737f34c7", dex: "HyperLynx" },
  // USDT0 / WHYPE
  { addr: "0xbd19e19e4b70eb7f248695a42208bc1edbbfb57d", dex: "ProjectX" },
  { addr: "0x337b56d87a6185cd46af3ac2cdf03cbc37070c30", dex: "HyperSwapV3" },
  { addr: "0x20e6e73c91a29d21bde672562a4b16649d66623e", dex: "Nest" },
  { addr: "0xc22fad66665343d385608cc45d2e1484f9ba8d6b", dex: "HybraV4" },
  { addr: "0x3c1403335d0ca7d0a73c9e775b25514537c2b809", dex: "KittenAlg" },
  { addr: "0xee02e3a3034e9ef3bd569b140bc9911fcf1ba067", dex: "RamsesV3" },
  { addr: "0x56abfaf40f5b7464e9cc8cff1af13863d6914508", dex: "HyperSwapV3" },
  { addr: "0x3603ffebb994cc110b4186040cac3005b2cf4465", dex: "HybraV3" },
  // USDC / USDT0
  { addr: "0x46abbdfc675ffa9ddf032c64fee363745204e63e", dex: "RamsesV3" },
  { addr: "0x613bc619741354a6171692b04228c9640373e54b", dex: "Nest" },
  { addr: "0x94291bea4c3ac9dbe81615083bb9a028722eebec", dex: "ProjectX" },
  { addr: "0x55443b2a8ee28dc35172d9e7d8982b4282415356", dex: "HyperSwapV3" },
  // UBTC / WHYPE
  { addr: "0x8326507ed1195b00ee36b585c8f085a279df96a1", dex: "RamsesV3" },
  { addr: "0xcd238eafadb112515910f8d09d94a90ac8c180fe", dex: "Nest" },
  { addr: "0x0d6ecb912b6ee160e95bc198b618acc1bcb92525", dex: "ProjectX" },
  { addr: "0x3a36b04bcc1d5e2e303981ef643d2668e00b43e7", dex: "HyperSwapV3" },
  { addr: "0x299e9f369a2fe22c70155bd8e367e260a033e51b", dex: "KittenAlg" },
  { addr: "0x28973cbc1a222faefa314454985f1788b26234ec", dex: "HybraV4" },
  { addr: "0x8b2199b1e8878483541d5d8e2e15107ee2f4da99", dex: "UltraSolidV3" },
  // UBTC / USDC & UBTC / USDT0
  { addr: "0xe7aea6b7d997016d4fbbbae0cf0ab4d02bca087e", dex: "RamsesV3" },
  { addr: "0x10e8c38bf10f80316603011444d9a1ddc45781f5", dex: "Nest" },
  { addr: "0xa4abf3edc4c470675c2dfd01b7e23a81a89cf24e", dex: "ProjectX" },
  { addr: "0xfd0cb41a4a28b5ca13affe65cd5924f461b3c850", dex: "ProjectX" },
  // UETH / WHYPE & UETH / USDC
  { addr: "0xe5b51f0519819e609447ab1239cf7d4324c76ceb", dex: "RamsesV3" },
  { addr: "0x998007a512531d9081e116f85605c40d41abd4f1", dex: "Nest" },
  { addr: "0xaf80230eb13222db743c21762f65a046bb5f5437", dex: "ProjectX" },
  { addr: "0x0d3e8f6949dcaca02cbd1aaf7ca840f4f36216b7", dex: "RamsesV3" },
  { addr: "0xb3fe25af019a8526af0875f5cabf8dc62c87ba74", dex: "Nest" },
  // kHYPE / WHYPE
  { addr: "0x705d5dda03d170384eb43eb1aa692a6fc548306f", dex: "RamsesV3" },
  { addr: "0xbe352daf66af94ccf2012a154a67daef95facb91", dex: "ProjectX" },
  // UPUMP / WHYPE
  { addr: "0x78cc152a531dbde2f3fe7001ad659fa120fa893b", dex: "ProjectX" },
  { addr: "0x709ca66bf2e0f76fc957d88dc0f34d3662ab2754", dex: "RamsesV3" },
  { addr: "0xce17208bda21f2d84e1a410f8704ac56038a179d", dex: "Nest" },
  { addr: "0x65a3b88250db68f4e08e178aa6897672bf8b437d", dex: "UltraSolidV3" },
  // USOL / WHYPE
  { addr: "0x5f1cdd16ece38d4527b9a792ca90a11c62b23cab", dex: "Nest" },
  { addr: "0xc477f349f2912e034eac45bc41ec1f643580db2e", dex: "ProjectX" },
  // KNTQ / WHYPE & KNTQ / USDC
  { addr: "0xc8e5ee73b80bb3f6c9b5348771de8217abd412e7", dex: "Nest" },
  { addr: "0xd19a88824a363e9291a6d0fc3baafa93aafc12c5", dex: "ProjectX" },
  { addr: "0xf4106e8f30bfec809ac92c2508a363cb8fb90556", dex: "Nest" },
  { addr: "0x99cb209d412cbf9f525b6002d2c975b52bd2bd08", dex: "ProjectX" },
  // PURR / WHYPE
  { addr: "0x54175d986b00292b669b9aefa0a466d12b8215d6", dex: "RamsesV3" },
  { addr: "0x36de5262ade55357a15226b85e2f20622d6eb203", dex: "Nest" },
  { addr: "0x466f0cd324dcc4ad31053a0bc2013eae7e474420", dex: "ProjectX" }
];

const TRIANGULAR_ABI = [
  "function executeFlashLoanArbitrage(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params) external",
  "function executeFlashLoanArbitrageWithGuard(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params, tuple(int24 maxAdverseTick, uint256 minHop0Out) guard) external"
];

function fetchJson(url) {
  return new Promise((resolve) => {
    const req = https.get(
      url,
      {
        headers: {
          "Accept": "application/json",
          "User-Agent": "Mozilla/5.0",
          "Accept-Encoding": "gzip, deflate"
        },
        timeout: 7000
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try {
            let buf = Buffer.concat(chunks);
            const enc = res.headers["content-encoding"];
            if (enc === "gzip") buf = zlib.gunzipSync(buf);
            else if (enc === "deflate") buf = zlib.inflateSync(buf);
            resolve(JSON.parse(buf.toString("utf8")));
          } catch (_) {
            resolve(null);
          }
        });
      }
    );
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

function formatDexShortName(dexId) {
  const d = (dexId || "").toLowerCase();
  if (d.includes("project-x")) return "ProjectX";
  if (d.includes("nest")) return "Nest";
  if (d.includes("kittenswap-algebra")) return "KittenAlg";
  if (d.includes("kittenswap-v3")) return "KittenV3";
  if (d.includes("kittenswap")) return "KittenV2";
  if (d.includes("hyperswap-v3")) return "HyperSwapV3";
  if (d.includes("hyperswap")) return "HyperSwapV2";
  if (d.includes("ramses")) return "RamsesV3";
  if (d.includes("hybra-finance-v4")) return "HybraV4";
  if (d.includes("hybra")) return "HybraV3";
  if (d.includes("ultrasolid")) return "UltraSolidV3";
  if (d.includes("hyperlynx")) return "HyperLynx";
  if (d.includes("laminar")) return "Laminar";
  return dexId ? dexId.slice(0, 12) : "DEX";
}

function getDeployedHyperEvmAddress() {
  try {
    const depPath = path.resolve(__dirname, "deployments.json");
    if (fs.existsSync(depPath)) {
      const data = JSON.parse(fs.readFileSync(depPath, "utf8"));
      const addr = data?.contracts?.triangularArbitrage?.hyperevm?.address;
      if (addr && ethers.isAddress(addr) && addr !== ethers.ZeroAddress) {
        return addr;
      }
    }
  } catch (_) {}
  return null;
}

async function discoverHyperEvmPoolsAndRoutes(mathEngine, provider) {
  const poolCandidates = new Map();
  for (const s of SEED_POOL_ADDRESSES) {
    poolCandidates.set(s.addr.toLowerCase(), { address: s.addr, dex: s.dex });
  }

  // Crawl GeckoTerminal HyperEVM top pools (pages 1..4 in parallel)
  const gtPages = await Promise.all(
    [1, 2, 3, 4].map((page) => fetchJson(`https://api.geckoterminal.com/api/v2/networks/hyperevm/pools?page=${page}`))
  );
  for (const res of gtPages) {
    if (res && Array.isArray(res.data)) {
      for (const p of res.data) {
        const tvl = Number(p.attributes?.reserve_in_usd || 0);
        if (tvl < 12000) continue;
        const addr = p.attributes?.address;
        if (addr && ethers.isAddress(addr)) {
          const low = addr.toLowerCase();
          if (!poolCandidates.has(low)) {
            poolCandidates.set(low, {
              address: addr,
              dex: formatDexShortName(p.relationships?.dex?.data?.id)
            });
          }
        }
      }
    }
  }

  const candidateList = Array.from(poolCandidates.values());
  const probeIface = new ethers.Interface([
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function fee() view returns (uint24)",
    "function liquidity() view returns (uint128)",
    "function getReserves() view returns (uint112 r0, uint112 r1, uint32)",
    "function symbol() view returns (string)"
  ]);

  const calls = [];
  for (const c of candidateList) {
    calls.push({ target: c.address, allowFailure: true, callData: probeIface.encodeFunctionData("token0") });
    calls.push({ target: c.address, allowFailure: true, callData: probeIface.encodeFunctionData("token1") });
    calls.push({ target: c.address, allowFailure: true, callData: probeIface.encodeFunctionData("fee") });
    calls.push({ target: c.address, allowFailure: true, callData: probeIface.encodeFunctionData("liquidity") });
    calls.push({ target: c.address, allowFailure: true, callData: "0x3850c7bd" }); // slot0
    calls.push({ target: c.address, allowFailure: true, callData: "0xe76c01e4" }); // globalState
    calls.push({ target: c.address, allowFailure: true, callData: probeIface.encodeFunctionData("getReserves") });
  }

  const mcRes = await mathEngine._chunkedAggregate3(calls, 140);
  const symbolByAddr = new Map();
  for (const [sym, addr] of Object.entries(TOKENS)) {
    symbolByAddr.set(addr.toLowerCase(), sym);
  }

  const rawValidPools = [];
  const unknownTokenAddrs = new Set();

  for (let i = 0; i < candidateList.length; i++) {
    const c = candidateList[i];
    const base = i * 7;
    const [rT0, rT1, rFee, rLiq, rSlot0, rGlobal, rRes] = mcRes.slice(base, base + 7);
    if (!rT0?.success || !rT1?.success || rT0.returnData.length < 66 || rT1.returnData.length < 66) continue;
    const token0 = ("0x" + rT0.returnData.slice(-40)).toLowerCase();
    const token1 = ("0x" + rT1.returnData.slice(-40)).toLowerCase();

    let routerType = -1;
    let isAlgebra = false;
    let isSlipstream = false;
    let feePpm = 0;

    if (rSlot0?.success && rSlot0.returnData.length >= 130) {
      const Q = BigInt(rSlot0.returnData.slice(0, 66));
      const L = rLiq?.success && rLiq.returnData.length >= 66 ? BigInt(rLiq.returnData.slice(0, 66)) : 0n;
      if (Q <= 0n || L <= 10000n) continue;
      routerType = 0;
      if (rFee?.success && rFee.returnData.length >= 66) {
        feePpm = Number(BigInt(rFee.returnData.slice(0, 66)));
      }
      if (feePpm <= 0 || feePpm > 50000) feePpm = 3000;
      if (c.dex.includes("Ramses") || c.dex.includes("Hybra")) {
        isSlipstream = true;
      }
    } else if (rGlobal?.success && rGlobal.returnData.length >= 194) {
      const Q = BigInt(rGlobal.returnData.slice(0, 66));
      const L = rLiq?.success && rLiq.returnData.length >= 66 ? BigInt(rLiq.returnData.slice(0, 66)) : 0n;
      if (Q <= 0n || L <= 10000n) continue;
      routerType = 0;
      isAlgebra = true;
      const gFee = Number(BigInt("0x" + rGlobal.returnData.slice(130, 194)));
      const fCall = rFee?.success && rFee.returnData.length >= 66 ? Number(BigInt(rFee.returnData.slice(0, 66))) : 0;
      feePpm = Math.max(gFee, fCall);
      if (feePpm <= 0 || feePpm > 50000) feePpm = 3000;
    } else if (rRes?.success && rRes.returnData.length >= 130) {
      const r0 = BigInt(rRes.returnData.slice(0, 66));
      const r1 = BigInt("0x" + rRes.returnData.slice(66, 130));
      if (r0 <= 10000n || r1 <= 10000n) continue;
      routerType = 1;
      feePpm = 3000;
    }

    if (routerType < 0) continue;
    if (!symbolByAddr.has(token0)) unknownTokenAddrs.add(token0);
    if (!symbolByAddr.has(token1)) unknownTokenAddrs.add(token1);

    rawValidPools.push({
      address: c.address,
      dex: c.dex,
      routerType,
      isAlgebra,
      isSlipstream,
      feePpm,
      token0,
      token1
    });
  }

  if (unknownTokenAddrs.size > 0) {
    const unkList = Array.from(unknownTokenAddrs);
    const symCalls = unkList.map((t) => ({
      target: t,
      allowFailure: true,
      callData: probeIface.encodeFunctionData("symbol")
    }));
    const symRes = await mathEngine._chunkedAggregate3(symCalls, 100);
    for (let i = 0; i < unkList.length; i++) {
      try {
        if (symRes[i]?.success && symRes[i].returnData.length >= 66) {
          const [s] = probeIface.decodeFunctionResult("symbol", symRes[i].returnData);
          const clean = String(s || "").replace(/[^a-zA-Z0-9₮]/g, "").slice(0, 10);
          if (clean) symbolByAddr.set(unkList[i], clean === "USD₮0" ? "USDT0" : clean);
        }
      } catch (_) {}
      if (!symbolByAddr.has(unkList[i])) {
        symbolByAddr.set(unkList[i], "TKN" + unkList[i].slice(2, 6).toUpperCase());
      }
    }
  }

  const baseByAddr = new Map();
  for (const b of BASE_TOKENS) {
    baseByAddr.set(b.address.toLowerCase(), b);
  }

  // Group pools by unordered token pair `${t0}_${t1}`
  const pairPools = new Map();
  for (const p of rawValidPools) {
    const key = `${p.token0}_${p.token1}`;
    if (!pairPools.has(key)) pairPools.set(key, []);
    pairPools.get(key).push(p);
  }

  const makeDirectHop = (pool, tokenIn, tokenOut, splitPct = 0) => {
    const isV3 = pool.routerType === 0;
    return {
      router: pool.address,
      routerType: pool.routerType,
      tokenIn,
      tokenOut,
      poolFee: splitPct > 0 ? (0x800000 | splitPct) : (isV3 ? 0 : 9970),
      _origRouter: pool.address,
      _origFee: pool.feePpm,
      _directPool: true,
      _isAlgebra: pool.isAlgebra,
      _isSlipstream: pool.isSlipstream,
      _splitPct: splitPct > 0 ? splitPct : undefined
    };
  };

  const candidateRoutes = [];
  for (const [, list] of pairPools.entries()) {
    if (list.length < 2) continue;
    const t0 = list[0].token0;
    const t1 = list[0].token1;
    const base0 = baseByAddr.get(t0);
    const base1 = baseByAddr.get(t1);
    const activeBases = [];
    if (base0) activeBases.push({ base: base0, quoteAddr: t1, quoteSym: symbolByAddr.get(t1) || "QUOTE" });
    if (base1) activeBases.push({ base: base1, quoteAddr: t0, quoteSym: symbolByAddr.get(t0) || "QUOTE" });
    if (activeBases.length === 0) continue;

    for (const { base, quoteAddr, quoteSym } of activeBases) {
      const isLaunchpad = !CORE_SYMS.has(quoteSym);
      const maxFee2Hop = isLaunchpad ? 165 : 85;

      for (let i = 0; i < list.length; i++) {
        for (let j = 0; j < list.length; j++) {
          if (i === j) continue;
          const poolA = list[i];
          const poolB = list[j];
          if (poolA.address.toLowerCase() === poolB.address.toLowerCase()) continue;
          // Hop 0 MUST be a V3/Algebra pool so TriangularArbitrage executes native 0-fee V3 Flash Swap + Stage 1 tick guard
          if (poolA.routerType !== 0) continue;

          const totalFeeBps = Math.round((poolA.feePpm + poolB.feePpm) / 10) / 10;
          if (totalFeeBps > maxFee2Hop) continue;

          const lA = `${poolA.dex} ${(poolA.feePpm / 100).toFixed(poolA.feePpm % 100 === 0 ? 0 : 1)}bps`;
          const lB = `${poolB.dex} ${(poolB.feePpm / 100).toFixed(poolB.feePpm % 100 === 0 ? 0 : 1)}bps`;
          const tag = isLaunchpad && totalFeeBps > 65 ? "[v9-Launchpad]" : "[v9-2Hop]";

          candidateRoutes.push({
            name: `${tag} ${base.symbol} -> ${quoteSym}(${lA}) -> ${base.symbol}(${lB}) [${totalFeeBps}bps]`,
            decimals: base.decimals,
            minProfit: base.minProfit,
            totalFeeBps,
            isLaunchpad,
            hops: [
              makeDirectHop(poolA, base.address, quoteAddr),
              makeDirectHop(poolB, quoteAddr, base.address)
            ]
          });
        }
      }
    }
  }

  await mathEngine.indexRoutes(candidateRoutes);
  await mathEngine.refreshPoolStates();

  // Filter routes by round-trip liquidity retention
  const liquidRoutes = [];
  for (const r of candidateRoutes) {
    const probeAmt =
      r.decimals === 18
        ? ethers.parseEther(r.isLaunchpad ? "2.0" : "6.0")
        : ethers.parseUnits(r.isLaunchpad ? "100" : "250", 6);
    const out = mathEngine.simulateRoute(r, probeAmt);
    const minRet = r.isLaunchpad ? 945n : 972n;
    const maxRet = r.isLaunchpad ? 1040n : 1020n;
    if (out >= (probeAmt * minRet) / 1000n && out <= (probeAmt * maxRet) / 1000n) {
      liquidRoutes.push(r);
    }
  }

  await mathEngine.indexRoutes(liquidRoutes);
  return liquidRoutes;
}

async function main() {
  // Read & Sequencer RPCs: Only canonical tip nodes (excludes hyperliquid.drpc.org from reads due to 45-block backend lag)
  const rpcUrls = [
    process.env.HYPEREVM_RPC_URL,
    "https://rpc.hyperliquid.xyz/evm",
    "https://rpc.hypurrscan.io"
  ].filter(Boolean);

  const providers = [];
  for (const url of rpcUrls) {
    try {
      const p = new ethers.JsonRpcProvider(url, HYPEREVM_NETWORK, {
        staticNetwork: HYPEREVM_NETWORK,
        batchMaxCount: 1
      });
      const b = await Promise.race([
        p.getBlockNumber(),
        new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 3500))
      ]);
      console.log(`✅ [RPC Ready] ${url} (Block: ${b})`);
      providers.push(p);
    } catch (e) {
      console.log(`⚠️ [RPC Skip] ${url}: ${e.message}`);
    }
  }

  if (providers.length === 0) {
    console.error("❌ No working HyperEVM RPC endpoints.");
    process.exit(1);
  }

  // Broadcast fan-out includes official sequencer + hypurrscan + drpc relay
  const broadcastProviders = [
    ...providers,
    new ethers.JsonRpcProvider("https://hyperliquid.drpc.org", HYPEREVM_NETWORK, {
      staticNetwork: HYPEREVM_NETWORK,
      batchMaxCount: 1
    })
  ];

  const primaryProvider = providers[0];
  const wallet = process.env.PRIVATE_KEY ? new ethers.Wallet(process.env.PRIVATE_KEY, primaryProvider) : null;
  if (!wallet) {
    console.error("❌ PRIVATE_KEY missing in .env");
    process.exit(1);
  }

  let contractAddress = getDeployedHyperEvmAddress();
  let arbContract = contractAddress ? new ethers.Contract(contractAddress, TRIANGULAR_ABI, wallet) : null;
  const arbIface = new ethers.Interface(TRIANGULAR_ABI);

  // Prepare runtimeCode for pre-deploy eth_call stateOverride verification
  let mockRuntimeCode = null;
  if (!contractAddress) {
    try {
      const artifactPath = path.resolve(__dirname, "artifacts/contracts/TriangularArbitrage.sol/TriangularArbitrage.json");
      const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
      const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode);
      const deployTx = await factory.getDeployTransaction(BALANCER_VAULT, wallet.address);
      mockRuntimeCode = await primaryProvider.call({ data: deployTx.data });
    } catch (e) {
      console.warn(`[HyperEVM] Could not build stateOverride bytecode: ${e.message}`);
    }
  }

  const mathEngine = new MulticallMathEngine(providers, 999);
  mathEngine.botName = "hyperevm-999";

  console.log("=================================================================");
  console.log("🚀 HYPEREVM (CHAIN ID: 999) ZERO-REVERT 2-HOP ARBITRAGE SCANNER");
  console.log("=================================================================");
  console.log(`Wallet:            ${wallet.address}`);
  console.log(`Contract:          ${contractAddress || "AUTO-DEPLOY ARMED (Waiting for >=0.002 HYPE gas)"}`);
  console.log(`Active Read RPCs:  ${providers.length}`);

  let activeRoutes = await discoverHyperEvmPoolsAndRoutes(mathEngine, primaryProvider);
  console.log(`✅ Indexed ${activeRoutes.length} liquid 2-Hop & Split routes across ${mathEngine.poolsByAddress.size} HyperEVM pools.\n`);

  let localNonce = await primaryProvider.getTransactionCount(wallet.address, "latest").catch(() => 0);
  let isScanning = false;
  let isStriking = false;
  let scanCount = 0;
  let lastGasCheckAt = 0;
  let lastRediscoveryAt = Date.now();

  const dynamicMinProfitFn = (route) => route.minProfit;

  async function maybeAutoDeploy() {
    if (contractAddress) return true;
    const now = Date.now();
    if (now - lastGasCheckAt < 15000) return false;
    lastGasCheckAt = now;
    try {
      const bal = await primaryProvider.getBalance(wallet.address);
      if (bal >= ethers.parseEther("0.002")) {
        console.log(`\n🎉 [Auto-Deploy] Detected ${ethers.formatEther(bal)} HYPE in ${wallet.address}! Deploying TriangularArbitrage v4.3...`);
        contractAddress = await deployHyperEvm();
        arbContract = new ethers.Contract(contractAddress, TRIANGULAR_ABI, wallet);
        localNonce = await primaryProvider.getTransactionCount(wallet.address, "latest");
        console.log(`🚀 [Auto-Deploy] LIVE EXECUTION ACTIVE on HyperEVM Contract: ${contractAddress}\n`);
        return true;
      }
    } catch (e) {
      console.warn(`[Auto-Deploy Check] ${e.message}`);
    }
    return false;
  }

  let pendingWsRescan = false;
  let isFastEvaluating = false;
  const pairPenaltyUntil = new Map(); // pairPoolKey -> epoch ms (v11.2 lost-race backoff)

  async function runScan(trigger = "POLL", skipRefresh = false) {
    if (isStriking) return;
    if (!skipRefresh) {
      if (isScanning) {
        if (trigger === "WS_BLOCK") pendingWsRescan = true;
        return;
      }
      isScanning = true;
      pendingWsRescan = false;
    } else {
      if (isFastEvaluating) return;
      isFastEvaluating = true;
    }
    scanCount++;
    const t0 = Date.now();

    try {
      if (!skipRefresh) {
        await maybeAutoDeploy();

        if (Date.now() - lastRediscoveryAt > 600000) {
          lastRediscoveryAt = Date.now();
          discoverHyperEvmPoolsAndRoutes(mathEngine, primaryProvider)
            .then((newRoutes) => {
              if (newRoutes && newRoutes.length > 0) {
                activeRoutes = newRoutes;
                console.log(`🔄 [HyperEVM Discovery] Refreshed ${activeRoutes.length} routes across ${mathEngine.poolsByAddress.size} pools.`);
              }
            })
            .catch(() => {});
        }

        await mathEngine.refreshPoolStates();
      }
      const { candidates, bestDiag } = mathEngine.evaluateAllRoutes(activeRoutes, dynamicMinProfitFn);
      const elapsedMs = Date.now() - t0;

      if (scanCount % 5 === 1 && bestDiag) {
        const sym = bestDiag.decimals === 18 ? "WHYPE" : "USDC";
        const fmtLoan = ethers.formatUnits(bestDiag.loanAmount, bestDiag.decimals);
        const fmtNet = ethers.formatUnits(bestDiag.netDiff, bestDiag.decimals);
        console.log(
          `[HyperEVM #${scanCount} | ${trigger} | ${elapsedMs}ms | ⚡WSLogs:${mathEngine.wsLogsIngested || 0} | ${mathEngine.poolsByAddress.size}p/${activeRoutes.length}r] Best: ${bestDiag.spreadBps >= 0 ? "+" : ""}${bestDiag.spreadBps.toFixed(2)} bps (${fmtNet} ${sym} on ${fmtLoan}) | ${bestDiag.routeName}`
        );
      }

      // Strictly strike 2-hop Impulse-Hop0 routes (excludes Split routes and Hop-1 Algebra/volatile orientations)
      // so Stage 1 (<34k gas) Circuit Breaker protects 100% of HyperEVM strikes!
      const nowMs = Date.now();
      const impulseCandidates = candidates.filter(
        (c) =>
          c.route.hops.length === 2 &&
          !c.route.isSplitRoute &&
          c.hop0IsImpulse !== false &&
          !((pairPenaltyUntil.get(c.pairPoolKey) || 0) > nowMs)
      );
      if (impulseCandidates.length > 0) {
        const top = impulseCandidates[0];
        const route = top.route;
        const sym = route.decimals === 18 ? "WHYPE" : "USDC";

        mathEngine.markRouteProbed(route, top.stateSig);

        const buildHopParams = (loanAmt) => ({
          hops: route.hops.map((h) => ({
            router: h.router,
            routerType: h.routerType,
            tokenIn: h.tokenIn,
            tokenOut: h.tokenOut,
            poolFee: h.poolFee
          })),
          loanAmount: loanAmt,
          minProfit: top.effMinProfit
        });

        if (!contractAddress) {
          // Pre-deploy simulation via stateOverride
          if (mockRuntimeCode) {
            const loan = top.optimalLoan;
            const guard = mathEngine.getRouteGuard(route, loan, top.simNetProfit, top.effMinProfit);
            const calldata = arbIface.encodeFunctionData("executeFlashLoanArbitrageWithGuard", [buildHopParams(loan), guard]);
            try {
              await primaryProvider.send("eth_call", [
                { from: wallet.address, to: MOCK_SIM_ADDRESS, data: calldata },
                "latest",
                { [MOCK_SIM_ADDRESS]: { code: mockRuntimeCode } }
              ]);
              console.log(
                `💎 [PRE-DEPLOY VERIFIED ARB!] ${route.name} | Spread: +${top.spreadBps.toFixed(2)} bps | SimProfit: +${ethers.formatUnits(top.simNetProfit, route.decimals)} ${sym} (Send >=0.01 HYPE to ${wallet.address} to auto-deploy & capture!)`
              );
            } catch (_) {}
          }
          isScanning = false;
          return;
        }

        if (!mathEngine.tryAcquireStrikeLock(route.name)) {
          isScanning = false;
          return;
        }

        isStriking = true;
        let wasBroadcasted = false;
        try {
          // Parallel multi-tier pre-flight verification across bracketLoans & top RPCs
          const candidateTiers = (top.bracketLoans && top.bracketLoans.length > 0 ? top.bracketLoans : [top.optimalLoan]).slice(0, 4);
          const verifiedTiers = await Promise.all(
            candidateTiers.map(async (tierLoan) => {
              const simNet = mathEngine.simulateRoute(route, tierLoan) - tierLoan;
              if (simNet < top.effMinProfit) return null;
              const tierGuard = mathEngine.getRouteGuard(route, tierLoan, simNet, top.effMinProfit);
              const tierCalldata = arbIface.encodeFunctionData("executeFlashLoanArbitrageWithGuard", [buildHopParams(tierLoan), tierGuard]);
              try {
                await Promise.any(
                  broadcastProviders.slice(0, 2).map((p) =>
                    p.call({
                      from: wallet.address,
                      to: contractAddress,
                      data: tierCalldata
                    })
                  )
                );
                return { loan: tierLoan, simNet, guard: tierGuard, calldata: tierCalldata };
              } catch (_) {
                return null;
              }
            })
          );
          const validTiers = verifiedTiers.filter(Boolean).sort((a, b) => (b.simNet > a.simNet ? 1 : b.simNet < a.simNet ? -1 : 0));
          if (validTiers.length === 0) {
            isStriking = false;
            mathEngine.releaseStrikeLock(route.name, false);
            return;
          }

          const bestTier = validTiers[0];
          const loan = bestTier.loan;
          const guard = bestTier.guard;
          const calldata = bestTier.calldata;

          const expectedUsd =
            route.decimals === 18
              ? Number(ethers.formatEther(bestTier.simNet)) * mathEngine.getNativeUsd()
              : Number(ethers.formatUnits(bestTier.simNet, 6));
          const { maxFeePerGas, maxPriorityFeePerGas } = mathEngine.getTopOfBlockGasFees(
            mathEngine.lastFeeData,
            loan,
            route.decimals,
            expectedUsd,
            route.isLaunchpad
          );

          const signedTx = await wallet.signTransaction({
            to: contractAddress,
            data: calldata,
            // v11.2: 2-hop full path used 276,220 / 280,000 gas (98.6%) -> raise to 340k so a valid strike never dies of OOG
            gasLimit: route.isSplitRoute ? 420000n : 340000n,
            maxFeePerGas,
            maxPriorityFeePerGas,
            nonce: localNonce,
            chainId: 999,
            type: 2
          });

          console.log(
            `⚡ [HYPEREVM STRIKE] ${route.name} | Loan: ${ethers.formatUnits(loan, route.decimals)} ${sym} | SimNet: +${ethers.formatUnits(bestTier.simNet, route.decimals)} ${sym} (+${top.spreadBps.toFixed(2)} bps) | GuardTick: ${guard.maxAdverseTick}`
          );

          const broadcastResults = await Promise.allSettled(
            broadcastProviders.map((p) => p.broadcastTransaction(signedTx))
          );
          const firstOk = broadcastResults.find((r) => r.status === "fulfilled");
          if (!firstOk) {
            const firstReason = broadcastResults[0]?.reason?.shortMessage || broadcastResults[0]?.reason?.message || "unknown";
            console.warn(`⚠️ [Broadcast Rejected] ${firstReason}`);
            localNonce = await primaryProvider.getTransactionCount(wallet.address, "latest").catch(() => localNonce);
            isStriking = false;
            mathEngine.releaseStrikeLock(route.name, false);
            return;
          }

          localNonce++;
          wasBroadcasted = true;
          const txHash = firstOk.value?.hash || ethers.keccak256(signedTx);
          console.log(`🚀 [Broadcasted] TxHash: ${txHash}`);

          telemetry.recordStrikeAttempt({
            chainId: 999,
            botName: "hyperevm-999",
            routeName: route.name,
            txHash,
            loanAmount: loan,
            decimals: route.decimals,
            maxFeePerGas,
            maxPriorityFeePerGas
          });

          const receipt = await primaryProvider.waitForTransaction(txHash, 1, 15000);
          if (receipt && receipt.status === 1) {
            console.log(`✅ [PROFIT CAPTURED ON HYPEREVM!] Tx: ${txHash} | GasUsed: ${receipt.gasUsed.toString()}`);
            telemetry.recordStrikeResult({
              chainId: 999,
              botName: "hyperevm-999",
              txHash,
              status: 1,
              blockNumber: receipt.blockNumber,
              gasUsed: receipt.gasUsed
            });
          } else {
            console.log(`⚠️ [Reverted] Tx: ${txHash} | GasUsed: ${receipt ? receipt.gasUsed.toString() : "unknown"}`);
            // v11.2 Lost-PGA-race backoff: a pro backrunner (190-611 Gwei prio) already reverted this pool pair; skip both orientations for 45s
            if (top.pairPoolKey) pairPenaltyUntil.set(top.pairPoolKey, Date.now() + 45000);
            telemetry.recordStrikeResult({
              chainId: 999,
              botName: "hyperevm-999",
              txHash,
              status: 0,
              blockNumber: receipt ? receipt.blockNumber : null,
              gasUsed: receipt ? receipt.gasUsed : 0n
            });
            localNonce = await primaryProvider.getTransactionCount(wallet.address, "latest").catch(() => localNonce);
          }
        } catch (strikeErr) {
          localNonce = await primaryProvider.getTransactionCount(wallet.address, "latest").catch(() => localNonce);
        } finally {
          mathEngine.releaseStrikeLock(route.name, wasBroadcasted);
          isStriking = false;
        }
      }
    } catch (e) {
      if (scanCount <= 3) console.warn(`[Scan Warn] ${e.message}`);
    } finally {
      if (!skipRefresh) {
        isScanning = false;
        if (pendingWsRescan && !isStriking) {
          pendingWsRescan = false;
          setImmediate(() => runScan("WS_BLOCK", false).catch(() => {}));
        }
      } else {
        isFastEvaluating = false;
      }
    }
  }

  // Raw lightweight WebSocket newHeads + 0-ms Swap/Sync Log subscription on wss://hyperliquid.drpc.org
  let lastWsBlockHex = "";
  let wsFastScheduled = false;
  function connectWs() {
    try {
      const ws = new WebSocket("wss://hyperliquid.drpc.org");
      ws.on("open", () => {
        console.log(`⚡ [0-MS SWAP-LOG + BLOCK STREAM] Subscribed to Swap Logs & newHeads on wss://hyperliquid.drpc.org`);
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["newHeads"] }));
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "eth_subscribe", params: ["logs", { topics: [WS_LOG_TOPICS] }] }));
      });
      ws.on("message", (data) => {
        try {
          const str = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
          const ev = mathEngine.ingestWsFrame(str);
          if (ev.updatedPool) {
            if (!wsFastScheduled) {
              wsFastScheduled = true;
              setImmediate(() => {
                wsFastScheduled = false;
                runScan("WS_SWAP", true).catch(() => {});
              });
            }
            return;
          }
          if (ev.isNewHead && ev.blockHex && ev.blockHex !== lastWsBlockHex) {
            lastWsBlockHex = ev.blockHex;
            runScan("WS_BLOCK", false).catch(() => {});
          }
        } catch (_) {}
      });
      ws.on("error", () => {
        try { ws.terminate(); } catch (_) {}
      });
      ws.on("close", () => {
        setTimeout(connectWs, 5000);
      });
    } catch (_) {
      setTimeout(connectWs, 5000);
    }
  }
  connectWs();

  await runScan("INIT");

  setInterval(() => {
    runScan("POLL");
  }, 850);
}

main().catch((e) => {
  console.error("Fatal error:", e);
  process.exit(1);
});
