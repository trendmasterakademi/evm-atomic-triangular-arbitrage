process.on("unhandledRejection", (e) => {
  if (e && e.message && !e.message.includes("429")) console.error("[WARN] UnhandledRejection:", e.message.slice(0, 120));
});
process.on("uncaughtException", (e) => {
  if (e && e.message) console.error("[WARN] UncaughtException:", e.message.slice(0, 120));
});

const https = require("https");
const { ethers } = require("ethers");
const WebSocket = require("ws");
const zlib = require("zlib");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { MulticallMathEngine, WS_LOG_TOPICS } = require("./multicall_math_engine");
const { telemetry } = require("./telemetry_ledger");

const BASE_NETWORK = new ethers.Network("base", 8453);
const TRIANGULAR_ARB_ADDRESS = "0x6b75d5DA9815B8640465762eCc02C3D254bf3601";

const AERODROME_CL_ADAPTER = "0x3A324215A791dAc1beB986A2EA45439DfD405220";
const UNISWAP_V3_ROUTER_BASE = "0x2626664c2603336E57B271c5C0b26F421741e481";
const PANCAKESWAP_V3_ROUTER_BASE = "0x1b81D678ffb9C0263b24A97847620C99d213eB14";
const SUSHISWAP_V3_ROUTER_BASE = "0xFB7eF66a7e61224DD6FcD0D7d9C3be5C8B049b9f";
const BASESWAP_V2_ROUTER = "0x327Df1E6de05895d2ab08513aaDD9313Fe505d86";
const UNISWAP_V2_ROUTER_BASE = "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24";
const SUSHISWAP_V2_ROUTER_BASE = "0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891";

const TOKENS = {
  WETH:    "0x4200000000000000000000000000000000000006",
  USDC:    "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  USDbC:   "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA",
  cbETH:   "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22",
  wstETH:  "0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452",
  DAI:     "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
  cbBTC:   "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
  AERO:    "0x940181a94A35A4569E4529A3CDfB74e38FD98631",
  WELL:    "0xA88594D404727625A9437C3f886C7643872296AE",
  MORPHO:  "0xBAa5CC21fd487B8Fcc2F632f3F4E8D37262a0842",
  ZRO:     "0x6985884C4392D348587B19cb9eAAf157F13271cd",
  // Virtuals Protocol Launchpad Ecosystem (VIRTUAL + Graduated AI Agent Tokens)
  VIRTUAL: "0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b",
  AIXBT:   "0x4F9Fd6Be4a90f2620860d680c0d4d5Fb53d1A825",
  TIBBIR:  "0xA4A2E2ca3fBfE21aed83471D28b6f65A233C6e00",
  VADER:   "0x731814e491571a2e9ee3c5b1f7f3b962ee8f4870",
  // Clanker Launchpad Graduated Tokens (1% UniV3 <-> AeroCL 200)
  CLANKER: "0x1bc0c42215582d5A085795f4baDbaC3ff36d1Bcb",
  BNKR:    "0x22aF33FE49fD1Fa80c7149773dDe5890D3c76F3b",
  DRB:     "0x3ec2156D4c0A9CBdAB4a016633b7BcF6a8d68Ea2",
  // High-Volatility Base Memes & AI Tokens
  BRETT:   "0x532f27101965dd16442E59d40670FaF5eBB142E4",
  DEGEN:   "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed",
  TOSHI:   "0xAC1Bd2486aAf3B5C0fc3Fd868558b082a531B2B4",
  MIGGLES: "0xB1a03EdA10342529bBF8EB700a06C60441fEf25d",
  KEYCAT:  "0x9a26F5433671751C3276a065f57e5a02D2817973",
  VVV:     "0xacfE6019Ed1A7Dc6f7B508C02d1b04ec88cC21bf",
  DRV:     "0x9d0E8f5b25384C7310CB8C6aE32C8fbeb645d083",
  KTA:     "0xc0634090F2Fe6c6d75e61Be2b949464aBB498973",
  KAITO:   "0x98d0baa52b2D063E780DE12F615f963Fe8537553",
  // Faz C3 Long-Tail & Stable Expansion
  SEAM:    "0x1C7a460413dD4e964f96D8dFC56E7223cE88CD85",
  EURC:    "0x60a3E35Cc655a3E3fe1845b181427402d58d0670",
  USDS:    "0x820C137fa70C8691f0e44dc420a5e53c168921dc",
  COOKIE:  "0xc0041ef357b183448b235a8ea73ce4e4ec8c265f",
  LUNA:    "0x55cd6469F597452B5A7536e2CD98fDE4c1247ee4",
  GAME:    "0x19df6Cfa1CBAdFBf4262174C38144005cFa1c251"
};

const VENUES = [
  { name: "UniV4",   address: "0xA34a223af708e2c670D9a14CfF68B89cc31E7237", routerType: 0, fees: [100, 500, 3000] },
  { name: "AeroCL",  address: AERODROME_CL_ADAPTER,       routerType: 0, fees: [1, 50, 100, 200, 2000] },
  { name: "UniV3",   address: UNISWAP_V3_ROUTER_BASE,     routerType: 0, fees: [100, 500, 3000, 10000] },
  { name: "CakeV3",  address: PANCAKESWAP_V3_ROUTER_BASE, routerType: 0, fees: [100, 500, 2500, 10000] },
  { name: "SushiV3", address: SUSHISWAP_V3_ROUTER_BASE,   routerType: 0, fees: [100, 500, 3000, 10000] },
  { name: "UniV2",   address: UNISWAP_V2_ROUTER_BASE,     routerType: 1 },
  { name: "BaseV2",  address: BASESWAP_V2_ROUTER,         routerType: 1 },
  { name: "SushiV2", address: SUSHISWAP_V2_ROUTER_BASE,   routerType: 1 }
];

const BASE_TOKENS = [
  { symbol: "USDC",  address: TOKENS.USDC,  decimals: 6,  minProfit: ethers.parseUnits("0.06", 6) },
  { symbol: "USDbC", address: TOKENS.USDbC, decimals: 6,  minProfit: ethers.parseUnits("0.06", 6) },
  { symbol: "WETH",  address: TOKENS.WETH,  decimals: 18, minProfit: ethers.parseEther("0.000025") }
];

const TRIANGULAR_ABI = [
  "function executeFlashLoanArbitrage(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params) external",
  "function executeFlashLoanArbitrageWithGuard(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params, tuple(int24 maxAdverseTick, uint256 minHop0Out) guard) external"
];

const CORE_ROUTES = [
  {
    name: "USDC -> WETH(CakeV3 1bps) -> USDC(AeroCL ts=1) [Cross-Slipstream]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: PANCAKESWAP_V3_ROUTER_BASE, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: AERODROME_CL_ADAPTER,       routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 1 }
    ]
  },
  {
    name: "USDC -> WETH(AeroCL ts=1) -> USDC(CakeV3 1bps) [Cross-Slipstream]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: AERODROME_CL_ADAPTER,       routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 1 },
      { router: PANCAKESWAP_V3_ROUTER_BASE, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(CakeV3 1bps) -> USDC(UniV3 1bps) [2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: PANCAKESWAP_V3_ROUTER_BASE, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER_BASE,     routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(UniV3 1bps) -> USDC(CakeV3 1bps) [2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER_BASE,     routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: PANCAKESWAP_V3_ROUTER_BASE, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "WETH -> cbETH(UniV3 1bps) -> WETH(AeroCL ts=1) [1.6bps]",
    decimals: 18,
    minProfit: ethers.parseEther("0.000025"),
    hops: [
      { router: UNISWAP_V3_ROUTER_BASE, routerType: 0, tokenIn: TOKENS.WETH,  tokenOut: TOKENS.cbETH, poolFee: 100 },
      { router: AERODROME_CL_ADAPTER,   routerType: 0, tokenIn: TOKENS.cbETH, tokenOut: TOKENS.WETH,  poolFee: 1 }
    ]
  },
  {
    name: "WETH -> cbETH(AeroCL ts=1) -> WETH(UniV3 1bps) [1.6bps]",
    decimals: 18,
    minProfit: ethers.parseEther("0.000025"),
    hops: [
      { router: AERODROME_CL_ADAPTER,   routerType: 0, tokenIn: TOKENS.WETH,  tokenOut: TOKENS.cbETH, poolFee: 1 },
      { router: UNISWAP_V3_ROUTER_BASE, routerType: 0, tokenIn: TOKENS.cbETH, tokenOut: TOKENS.WETH,  poolFee: 100 }
    ]
  },
  {
    name: "USDC -> cbBTC(CakeV3 1bps) -> USDC(AeroCL ts=1) [2.2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: PANCAKESWAP_V3_ROUTER_BASE, routerType: 0, tokenIn: TOKENS.USDC,  tokenOut: TOKENS.cbBTC, poolFee: 100 },
      { router: AERODROME_CL_ADAPTER,       routerType: 0, tokenIn: TOKENS.cbBTC, tokenOut: TOKENS.USDC,  poolFee: 1 }
    ]
  },
  {
    name: "USDC -> cbBTC(AeroCL ts=1) -> USDC(CakeV3 1bps) [2.2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: AERODROME_CL_ADAPTER,       routerType: 0, tokenIn: TOKENS.USDC,  tokenOut: TOKENS.cbBTC, poolFee: 1 },
      { router: PANCAKESWAP_V3_ROUTER_BASE, routerType: 0, tokenIn: TOKENS.cbBTC, tokenOut: TOKENS.USDC,  poolFee: 100 }
    ]
  }
];

async function waitForTxWithTimeout(txOrPromise, timeoutMs = 45000) {
  const p = typeof txOrPromise.wait === "function" ? txOrPromise.wait() : txOrPromise;
  return Promise.race([
    p,
    new Promise((_, reject) => setTimeout(() => reject(new Error("TX_WAIT_TIMEOUT")), timeoutMs))
  ]);
}

function makeTimedProvider(url, net, timeoutMs = 2800) {
  const req = new ethers.FetchRequest(url);
  req.timeout = timeoutMs;
  return new ethers.JsonRpcProvider(req, net, { staticNetwork: net, batchMaxCount: 6 });
}

async function main() {
  console.log("==================================================");
  console.log("⚡ BASE v9: 200ms FLASHBLOCKS WS + AERODROME SLIPSTREAM + DIRECT V3 FLASHSWAP");
  console.log("==================================================");

  // mainnet-preconf.base.org is #1 so pending Multicall3 reads the live 200ms Flashblock state!
  const preconfProvider = makeTimedProvider("https://mainnet-preconf.base.org", BASE_NETWORK, 2500);
  const RPC_POOL = [
    "https://mainnet-preconf.base.org",
    "https://base-rpc.publicnode.com",
    "https://mainnet.base.org",
    "https://base-mainnet.public.blastapi.io",
    "https://1rpc.io/base"
  ];
  const providers = RPC_POOL.map((url) => makeTimedProvider(url, BASE_NETWORK, 2800));
  const provider = providers[0];
  const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  const arbContract = new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, wallet);
  const readContracts = providers.map(
    (p) => new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, new ethers.Wallet(process.env.PRIVATE_KEY, p))
  );
  const sniperProvider = makeTimedProvider(
    "https://base-rpc.publicnode.com",
    BASE_NETWORK,
    2500
  );
  const sniperContract = new ethers.Contract(
    TRIANGULAR_ARB_ADDRESS,
    TRIANGULAR_ABI,
    new ethers.Wallet(process.env.PRIVATE_KEY, preconfProvider)
  );

  const mathEngine = new MulticallMathEngine(providers, 8453);

  let cachedNonce = null;
  let cachedFeeData = null;
  let activeRoutes = [];
  const knownRouteKeys = new Set();
  let stats = { mcSnapshots: 0, mathSimulations: 0, onChainProbes: 0, rpcErrors: 0, fbEvents: 0, fbSwaps: 0 };

  async function refreshTxMeta() {
    try {
      const [n, fd] = await Promise.all([
        provider.getTransactionCount(wallet.address, "pending"),
        provider.getFeeData(),
        sniperProvider.send("eth_chainId", []).catch(() => null)
      ]);
      cachedNonce = n;
      cachedFeeData = fd;
    } catch (e) {}
  }

  await refreshTxMeta();
  setInterval(refreshTxMeta, 12000);

  function routeKey(hops) {
    return hops.map((h) => `${h.tokenIn.toLowerCase()}-${h.tokenOut.toLowerCase()}-${h._origFee !== undefined ? h._origFee : h.poolFee}-${h.routerType}-${(h._origRouter || h.router).toLowerCase()}`).join("|");
  }

  // Calibrated Base Top-of-Block Priority Fee Floor (0.16 - 0.26 Gwei for Index 1-25 sequencer placement)
  const MIN_PRIORITY_FEE_BASE = 160000000n; // 0.16 Gwei

  function getAggressiveFees(loanAmount = 0n, decimals = 6, expectedProfitUsd = 0, isLaunchpad = false) {
    return mathEngine.getTopOfBlockGasFees(cachedFeeData, loanAmount, decimals, expectedProfitUsd, isLaunchpad);
  }

  function dynamicMinProfit(route) {
    const isLp = Boolean(route.isLaunchpad || (route.name && route.name.includes("Launchpad")));
    const { maxFeePerGas } = getAggressiveFees(0n, route.decimals, 0, isLp);
    const estGasUnits = route.hops.length >= 3 ? 345000n : 245000n;
    const worstGasWei = (estGasUnits * maxFeePerGas * 13n) / 10n;
    const floor = route.decimals === 18
      ? worstGasWei
      : (worstGasWei * 2450n * 1000000n) / 10n ** 18n;
    return floor > route.minProfit ? floor : route.minProfit;
  }

  async function verifyAndRegisterRoute(r) {
    const key = routeKey(r.hops);
    if (knownRouteKeys.has(key)) return false;
    const probeLoan = r.decimals === 18 ? ethers.parseEther("0.08") : ethers.parseUnits("150", 6);
    try {
      await readContracts[0].executeFlashLoanArbitrage.staticCall({
        hops: r.hops,
        loanAmount: probeLoan,
        minProfit: r.minProfit
      });
      knownRouteKeys.add(key);
      activeRoutes.push(r);
      return true;
    } catch (e) {
      const msg = (e.reason || e.shortMessage || e.message || "").toLowerCase();
      if (msg.includes("insufficient profit")) {
        knownRouteKeys.add(key);
        activeRoutes.push(r);
        return true;
      }
      return false;
    }
  }

  for (const r of CORE_ROUTES) {
    await verifyAndRegisterRoute(r);
  }

  console.log(`🔍 [v9.3 LAUNCHPAD + MULTICALL DISCOVERY] Scanning AeroCL, UniV3(1%), CakeV3, SushiV3, UniV2, BaseV2 + VIRTUAL Hub across ${Object.keys(TOKENS).length} tokens...`);
  const discovered = await mathEngine.discoverCrossDexRoutes(VENUES, BASE_TOKENS, TOKENS);
  for (const r of discovered) {
    if (activeRoutes.length >= 180) break;
    await verifyAndRegisterRoute(r);
  }

  let totalUniquePools = await mathEngine.indexRoutes(activeRoutes);
  await mathEngine.refreshPoolStates();
  const launchpadCount = activeRoutes.filter((r) => r.isLaunchpad || r.name.includes("Launchpad")).length;

  let watchedRegex = null;
  function rebuildWatchedRegex() {
    const watchedHexFragments = [];
    for (const pLow of mathEngine.poolsByAddress.keys()) {
      watchedHexFragments.push(pLow.slice(2));
    }
    for (const v of [
      UNISWAP_V3_ROUTER_BASE,
      PANCAKESWAP_V3_ROUTER_BASE,
      SUSHISWAP_V3_ROUTER_BASE,
      "0xbe6d8f0d05cc4be24d5167a3ef062215be6d18a5", // Aerodrome Slipstream SwapRouter
      "0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43", // Aerodrome V2 Router
      "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad", // Uniswap Universal Router
      "0x6ff5693b99212da76ad316178a184ab56d299b43", // Uniswap Universal Router v2
      "0x19ceead7105607cd444f5ad10dd51356436095a1"  // Odos Router Base
    ]) {
      watchedHexFragments.push(v.toLowerCase().slice(2));
    }
    watchedRegex = new RegExp(watchedHexFragments.join("|"), "i");
  }
  rebuildWatchedRegex();

  async function autoDiscoverTrendingLaunchpadTokens() {
    if (activeRoutes.length >= 200) return;
    try {
      const data = await new Promise((resolve) => {
        https
          .get(
            "https://api.geckoterminal.com/api/v2/networks/base/trending_pools",
            { headers: { Accept: "application/json" } },
            (res) => {
              let d = "";
              res.on("data", (c) => (d += c));
              res.on("end", () => {
                try {
                  resolve(JSON.parse(d));
                } catch (e) {
                  resolve(null);
                }
              });
            }
          )
          .on("error", () => resolve(null));
      });
      if (!data || !Array.isArray(data.data)) return;

      const knownAddrs = new Set(Object.values(TOKENS).map((a) => a.toLowerCase()));
      const newTokens = {};
      for (const item of data.data) {
        const liqUsd = Number((item.attributes && item.attributes.reserve_in_usd) || 0);
        const volUsd = Number((item.attributes && item.attributes.volume_usd && item.attributes.volume_usd.h24) || 0);
        if (liqUsd < 25000 || volUsd < 25000) continue;
        const rawId =
          (item.relationships &&
            item.relationships.base_token &&
            item.relationships.base_token.data &&
            item.relationships.base_token.data.id) ||
          "";
        if (!rawId.startsWith("base_0x")) continue;
        const addr = rawId.slice(5).toLowerCase();
        if (knownAddrs.has(addr)) continue;
        const rawName = (item.attributes && item.attributes.name) || "TOK";
        const sym = rawName.split("/")[0].trim().replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 10) || "LPTOK";
        if (!TOKENS[sym]) {
          TOKENS[sym] = addr;
          newTokens[sym] = addr;
          knownAddrs.add(addr);
        }
      }

      const newSyms = Object.keys(newTokens);
      if (newSyms.length === 0) return;

      const subMap = {
        WETH: TOKENS.WETH,
        USDC: TOKENS.USDC,
        VIRTUAL: TOKENS.VIRTUAL,
        ...newTokens
      };
      const newDiscovered = await mathEngine.discoverCrossDexRoutes(VENUES, BASE_TOKENS, subMap);
      let added = 0;
      for (const r of newDiscovered) {
        if (activeRoutes.length >= 200) break;
        const ok = await verifyAndRegisterRoute(r);
        if (ok) added++;
      }
      if (added > 0) {
        totalUniquePools = await mathEngine.indexRoutes(activeRoutes);
        await mathEngine.refreshPoolStates();
        rebuildWatchedRegex();
        console.log(
          `🔥 [LIVE LAUNCHPAD DISCOVERY] Added +${added} new graduated Base routes (${newSyms.join(", ")}) | Total: ${activeRoutes.length} routes / ${totalUniquePools} pools`
        );
      }
    } catch (e) {}
  }
  setInterval(autoDiscoverTrendingLaunchpadTokens, 600000);

  console.log("Bot Wallet:          ", wallet.address);
  console.log("Arbitrage Contract:  ", TRIANGULAR_ARB_ADDRESS);
  console.log("AeroCL Adapter:      ", AERODROME_CL_ADAPTER);
  console.log(`v9.3 Engine Active:   ${activeRoutes.length} On-Chain Verified Routes (${launchpadCount} Launchpad/Clanker/Virtuals) | ${totalUniquePools} Unique Pools via 1-RPC Multicall3`);
  console.log("Sizing Grid:          14 Dynamic Tiers ($40 -> $10,000 USDC / 0.015 -> 3.0 WETH + Golden-Section Refinement)");

  let scanCount = 0;
  let isScanning = false;
  let lastFbScanTs = 0;

  async function executeStrike(route, bracketLoans, effMinProfit, preVerifiedLoan = null, stateSig = "", simNetProfit = 0n, forcePreFlightEstimate = false) {
    // Strictly restrict live execution to 2-hop routes where Stage 1 (<36k gas) & Stage 2 Circuit Breakers protect Hop 0.
    // 3-hop routes lack intermediate Hop 1/2 tick guards and waste 340k-660k gas when arriving 1 sub-block late.
    if (route.hops.length > 2) {
      return false;
    }

    // On Base (2s blocks / 200ms Flashblocks), ALWAYS verify via estimateGas({ blockTag: "pending" }) or staticCall before broadcasting
    // so multi-tick crossings or Slipstream dynamic fee spikes never burn 300k+ gas!
    const ZERO_RTT_CAP = 0n;
    let bestAmount = preVerifiedLoan;
    let estGas = route.hops.length >= 3 ? 620000n : 440000n;
    let is0RTT = false;
    if (stateSig) mathEngine.markRouteProbed(route, stateSig); // never re-fire on an identical pool state
    if (!bestAmount) {
      const small = bracketLoans
        .filter((a) => a > 0n && a <= ZERO_RTT_CAP && mathEngine.simulateRoute(route, a) - a >= (effMinProfit * 150n) / 100n)
        .sort((a, b) => {
          const netA = mathEngine.simulateRoute(route, a) - a;
          const netB = mathEngine.simulateRoute(route, b) - b;
          return netB > netA ? 1 : netB < netA ? -1 : 0;
        });
      if (small.length > 0) {
        bestAmount = small[0];
        is0RTT = true;
      } else {
        const hitTier = await Promise.any(
          bracketLoans.map(async (amt) => {
            const gGuard = mathEngine.getRouteGuard(route, amt, simNetProfit, effMinProfit);
            const g = await sniperContract.executeFlashLoanArbitrageWithGuard.estimateGas(
              { hops: route.hops, loanAmount: amt, minProfit: effMinProfit },
              gGuard,
              { blockTag: "pending" }
            );
            return { bestAmount: amt, estGas: g };
          })
        ).catch(() => null);
        if (!hitTier || hitTier.estGas > 900000n) return false;
        bestAmount = hitTier.bestAmount;
        estGas = hitTier.estGas < (route.hops.length >= 3 ? 620000n : 440000n)
          ? (route.hops.length >= 3 ? 620000n : 440000n)
          : hitTier.estGas;
      }
    }

    if (!bestAmount) return false;

    if (!mathEngine.tryAcquireStrikeLock(route.name, 8000, 12000, 1500)) {
      return false;
    }

    let wasBroadcasted = false;
    try {
      const unit = route.decimals === 18 ? "WETH" : "USDC";
      console.log(
        `\n🚨 [v9.5 0-RTT GUARDED STRIKE BASE] ${route.name} | Optimal Size: ${ethers.formatUnits(bestAmount, route.decimals)} ${unit} | GasLimit: ${(estGas * 130n) / 100n} | Mode: ${preVerifiedLoan ? "Probe-Direct" : is0RTT ? "0-RTT-Guarded" : "Sim-Bracket"}`
      );
      const params = {
        hops: route.hops,
        loanAmount: bestAmount,
        minProfit: effMinProfit
      };
      const guard = mathEngine.getRouteGuard(route, bestAmount, simNetProfit, effMinProfit);
      const data = arbContract.interface.encodeFunctionData("executeFlashLoanArbitrageWithGuard", [params, guard]);
      const profitNum = simNetProfit > 0n ? Number(ethers.formatUnits(simNetProfit, route.decimals)) : 0;
      const expectedProfitUsd = route.decimals === 18 ? (profitNum * 2450) : profitNum;
      const isLp = Boolean(route.isLaunchpad || (route.name && route.name.includes("Launchpad")));
      const { maxFeePerGas, maxPriorityFeePerGas } = getAggressiveFees(bestAmount, route.decimals, expectedProfitUsd, isLp);
      const nonceToUse = cachedNonce !== null ? cachedNonce++ : await sniperProvider.getTransactionCount(wallet.address, "pending");

      const rawTx = await wallet.signTransaction({
        to: TRIANGULAR_ARB_ADDRESS,
        data,
        value: 0n,
        chainId: 8453,
        type: 2,
        nonce: nonceToUse,
        gasLimit: (estGas * 130n) / 100n,
        maxFeePerGas,
        maxPriorityFeePerGas
      });
      wasBroadcasted = true;
      telemetry.recordStrikeAttempt({
        chainId: 8453,
        botName: "base-triangular",
        routeName: route.name,
        loanAmount: bestAmount,
        decimals: route.decimals,
        estGas,
        maxFeePerGas,
        maxPriorityFeePerGas,
        mode: preVerifiedLoan ? "Probe-Direct" : is0RTT ? "0-RTT-Guarded" : "Sim-Bracket"
      });
      const tx = await Promise.any([
        preconfProvider.broadcastTransaction(rawTx),
        sniperProvider.broadcastTransaction(rawTx),
        ...providers.map((p) => p.broadcastTransaction(rawTx))
      ]);
      console.log(`   ⚡ Turbo Broadcasted (PrioFee: ${ethers.formatUnits(maxPriorityFeePerGas, "gwei")} Gwei | DynBribe: $${expectedProfitUsd.toFixed(2)} exp): https://basescan.org/tx/${tx.hash}`);
      try {
        const rcpt = await waitForTxWithTimeout(provider.waitForTransaction(tx.hash, 1, 15000), 16000);
        await refreshTxMeta();
        if (rcpt && rcpt.status === 1) {
          console.log(`   ✅ Arbitrage Executed & Confirmed on Base! (Block ${rcpt.blockNumber} Idx ${rcpt.index})`);
          telemetry.recordStrikeResult({
            chainId: 8453,
            botName: "base-triangular",
            txHash: tx.hash,
            status: 1,
            blockNumber: rcpt.blockNumber,
            gasUsed: rcpt.gasUsed,
            effectiveGasPrice: rcpt.gasPrice || rcpt.effectiveGasPrice
          });
        } else {
          telemetry.recordStrikeResult({
            chainId: 8453,
            botName: "base-triangular",
            txHash: tx.hash,
            status: 0,
            blockNumber: rcpt ? rcpt.blockNumber : null,
            gasUsed: rcpt ? rcpt.gasUsed : null,
            effectiveGasPrice: rcpt ? (rcpt.gasPrice || rcpt.effectiveGasPrice) : null,
            errorReason: "Tx status 0 (reverted on-chain)"
          });
        }
        return true;
      } catch (waitErr) {
        console.log(`   🛡️ On-chain guard reverted late fill (Capital 100% protected): ${waitErr.shortMessage || waitErr.message}`);
        telemetry.recordStrikeResult({
          chainId: 8453,
          botName: "base-triangular",
          txHash: tx.hash,
          status: 0,
          errorReason: waitErr.shortMessage || waitErr.message
        });
        await refreshTxMeta();
        return false;
      }
    } finally {
      mathEngine.releaseStrikeLock(route.name, wasBroadcasted);
    }
  }

  let pendingFbRescan = false;
  let isFastEvaluating = false;

  async function scanLoop(isFlashblockTrigger = false, skipRefresh = false) {
    if (!skipRefresh) {
      if (isScanning) {
        if (isFlashblockTrigger) pendingFbRescan = true;
        return;
      }
      isScanning = true;
      pendingFbRescan = false;
    } else {
      if (isFastEvaluating) return;
      isFastEvaluating = true;
    }
    try {
      scanCount++;
      if (!skipRefresh) {
        const updated = await mathEngine.refreshPoolStates();
        if (updated > 0) stats.mcSnapshots++;
      }

      const { candidates, rankedRoutes, bestDiag } = mathEngine.evaluateAllRoutes(activeRoutes, dynamicMinProfit);
      stats.mathSimulations += activeRoutes.length * 14;

      for (const cand of candidates.filter((c) => c.route.hops.length <= 2 && c.hop0IsImpulse !== false)) {
        try {
          await executeStrike(cand.route, cand.bracketLoans, cand.effMinProfit, null, cand.stateSig, cand.simNetProfit, cand.forcePreFlightEstimate);
        } catch (e) {
          await refreshTxMeta();
        }
      }

      // Smart conditional probing: ONLY probe 2-hop Impulse-Hop0 routes when spread >= 4.2 bps and require 1.35x minProfit cushion
      const probeList = rankedRoutes
        .filter((item) => !item.alreadyProbed && item.route.hops.length <= 2 && item.hop0IsImpulse !== false && item.spreadBps >= 4.2)
        .slice(0, 2);

      if (probeList.length > 0) {
        await Promise.all(
          probeList.map(async (item) => {
            const cushionedMinProfit = (item.effMinProfit * 135n) / 100n;
            const probeGuard = mathEngine.getRouteGuard(item.route, item.optimalLoan, item.simNetProfit, cushionedMinProfit);
            try {
              await waitForTxWithTimeout(
                sniperContract.executeFlashLoanArbitrageWithGuard.staticCall(
                  {
                    hops: item.route.hops,
                    loanAmount: item.optimalLoan,
                    minProfit: cushionedMinProfit
                  },
                  probeGuard,
                  { blockTag: "pending" }
                ),
                1800
              );
              stats.onChainProbes++;
              await executeStrike(item.route, item.bracketLoans, item.effMinProfit, item.optimalLoan, item.stateSig, item.simNetProfit, item.forcePreFlightEstimate);
            } catch (e) {
              const m = (e.reason || e.shortMessage || e.message || "").toLowerCase();
              if (m.includes("insufficient profit") || m.includes("cb:")) {
                stats.onChainProbes++;
                mathEngine.markRouteProbed(item.route, item.stateSig);
              } else {
                stats.rpcErrors++;
              }
            }
          })
        );
      }

      if (scanCount % 20 === 1) {
        const diagStr = bestDiag
          ? `Best: ${bestDiag.spreadBps >= 0 ? "+" : ""}${bestDiag.spreadBps.toFixed(2)} bps [${bestDiag.routeName} @ ${ethers.formatUnits(bestDiag.loanAmount, bestDiag.decimals)}]`
          : "Best: n/a";
        console.log(
          `[${new Date().toLocaleTimeString()}] Base v11 Scan #${scanCount} (${activeRoutes.length} routes / ${totalUniquePools} pools | FB: ${stats.fbEvents}/${stats.fbSwaps} | ⚡WSLogs: ${mathEngine.wsLogsIngested || 0} | ${diagStr} | RPCErr: ${stats.rpcErrors})`
        );
      }
    } catch (err) {
      stats.rpcErrors++;
    } finally {
      if (!skipRefresh) {
        isScanning = false;
        if (pendingFbRescan) {
          pendingFbRescan = false;
          lastFbScanTs = Date.now();
          setImmediate(() => scanLoop(true, false).catch(() => {}));
        }
      } else {
        isFastEvaluating = false;
      }
    }
  }

  let wsFastScheduled = false;
  function connectBaseSwapLogsWs() {
    let ws;
    try {
      ws = new WebSocket("wss://base-rpc.publicnode.com");
    } catch (e) {
      setTimeout(connectBaseSwapLogsWs, 3000);
      return;
    }
    ws.on("open", () => {
      try {
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["logs", { topics: [WS_LOG_TOPICS] }] }));
        console.log("⚡ [0-MS SWAP-LOG STREAM] Connected to Base Real-Time Swap/Sync Log WS (base-rpc.publicnode.com)!");
      } catch (_) {}
    });
    ws.on("message", (data) => {
      try {
        const str = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
        const ev = mathEngine.ingestWsFrame(str);
        if (ev.updatedPool && !wsFastScheduled) {
          wsFastScheduled = true;
          setImmediate(() => {
            wsFastScheduled = false;
            scanLoop(false, true).catch(() => {});
          });
        }
      } catch (_) {}
    });
    ws.on("close", () => setTimeout(connectBaseSwapLogsWs, 2500));
    ws.on("error", () => {
      try { ws.close(); } catch (_) {}
    });
  }

  function connectBaseFlashblocksWs() {
    let ws;
    try {
      ws = new WebSocket("wss://mainnet.flashblocks.base.org/ws");
    } catch (e) {
      setTimeout(connectBaseFlashblocksWs, 3000);
      return;
    }

    ws.on("open", () => {
      console.log("✅ Connected to Base Official 200ms Flashblocks Stream (wss://mainnet.flashblocks.base.org/ws)!");
    });

    ws.on("message", (data) => {
      stats.fbEvents++;
      const now = Date.now();
      // Decompress every 200ms Flashblock (>=110ms spacing) and queue pendingFbRescan if scan is active
      if (now - lastFbScanTs < 110) return;

      zlib.brotliDecompress(data, (err, buf) => {
        try {
          const str = !err && buf ? buf.toString("utf8") : (Buffer.isBuffer(data) ? data.toString("utf8") : String(data));
          if (watchedRegex.test(str)) {
            stats.fbSwaps++;
            const ts = Date.now();
            if (isScanning) {
              pendingFbRescan = true;
            } else if (ts - lastFbScanTs >= 110) {
              lastFbScanTs = ts;
              scanLoop(true).catch(() => {});
            }
          }
        } catch (_) {}
      });
    });

    ws.on("close", () => setTimeout(connectBaseFlashblocksWs, 2000));
    ws.on("error", () => {
      try { ws.close(); } catch (e) {}
    });
  }

  connectBaseFlashblocksWs();
  connectBaseSwapLogsWs();
  await scanLoop();
  setInterval(() => {
    if (Date.now() - lastFbScanTs > 900) {
      scanLoop(false);
    }
  }, 900);
}

main().catch((err) => {
  console.error("Fatal Base v9 Error:", err.message);
  process.exit(1);
});
