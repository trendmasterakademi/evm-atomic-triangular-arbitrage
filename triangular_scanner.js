process.on("unhandledRejection", (e) => {
  if (e && e.message && !e.message.includes("429")) console.error("[WARN] UnhandledRejection:", e.message.slice(0, 120));
});
process.on("uncaughtException", (e) => {
  if (e && e.message) console.error("[WARN] UncaughtException:", e.message.slice(0, 120));
});

const { ethers } = require("ethers");
const WebSocket = require("ws");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { MulticallMathEngine, WS_LOG_TOPICS } = require("./multicall_math_engine");
const { telemetry } = require("./telemetry_ledger");

const ARB_NETWORK = new ethers.Network("arbitrum", 42161);
const TRIANGULAR_ARB_ADDRESS = "0xAF51c0A4fb84f824d37eaEaEaCFc6bF93bB672b9";

const CAMELOT_V3_ADAPTER = "0x2e3168A7d1b083D5Cd91EC0AA00c3bcB2d0090Bb";
const UNIV4_WOOFI_HUB = "0xD2BD2fbe5A35DFe1143f5c941882F001EffD65E4";
const UNISWAP_V3_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const PANCAKESWAP_V3_ROUTER = "0x1b81D678ffb9C0263b24A97847620C99d213eB14";
const SUSHISWAP_V3_ROUTER = "0x8A21F6768C1f8075791D08546Dadf6daA0bE820c";
const UNISWAP_V2_ROUTER = "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24";
const SUSHISWAP_V2_ROUTER = "0x1b02dA8Cb0d097eB8D57A175b88c7D8b47997506";

const TOKENS = {
  USDC:   "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  USDCe:  "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8",
  USDT:   "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
  WETH:   "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
  WBTC:   "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f",
  ARB:    "0x912CE59144191C1204E64559FE8253a0e49E6548",
  WSTETH: "0x5979D7b546E38E414F7E9822514be443A4800529",
  WEETH:  "0x35751007a407ca6FEFfE80b3cB397736D2cf4dbe",
  RETH:   "0xEC70Dcb4A1EFa46b8F2D97C310C9c4790ba5ffA8",
  LINK:   "0xf97f4df75117a78c1A5a0DBb814Af92458539FB4",
  GMX:    "0xfc5A1A6EB076a2C7aD06eD22C90d7E710E35ad0a",
  PENDLE: "0x0c880f6761F1af8d9Aa9C466984b80DAb9a8c9e8",
  MAGIC:  "0x539bdE0d7Dbd336b79148AA742883198BBF60342",
  UNI:    "0xFa7F8980b0f1E64A2062791cc3b0871572f1F7f0",
  AAVE:   "0xba5DdD1f9d7F570dc94a51479a000E3BCE967196",
  CRV:    "0x11cDb42B0EB46D95f990BeDD4695A6e3fA034978",
  LDO:    "0x13Ad51ed4F1B7e9Dc168d8a00cB3f4dDD85EfA60",
  RDNT:   "0x3082CC23568eA640225c2467653dB90e9250AaA0",
  GRAIL:  "0x3d9907F9a368ad0a51Be60f7Da3b97cf940982D8",
  PEPE:   "0x25d887Ce7a35172C62FeBFD67a1856F20FaEbB00",
  // Faz C3 Long-Tail & Stable Expansion
  DAI:    "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
  FRAX:   "0x17FC002b466eEc40DaE837Fc4bE5c67993ddBd6F",
  EZETH:  "0x2416092f143378750bb29b79eD961ab195CcEea5",
  GNS:    "0x18c11FD5F43414BeA22FCE4f00958a74e5088921",
  STG:    "0x6694340fc020c5E6B96567843da2df01b2CE1eb6",
  SOL:    "0x2bC4128F7dB493484f479e0E7FaEb2c67E77cf38"
};

const VENUES = [
  { name: "UniV4",     address: UNIV4_WOOFI_HUB,       routerType: 0, fees: [100, 500, 3000] },
  { name: "CamelotV3", address: CAMELOT_V3_ADAPTER,    routerType: 0, fees: [100] },
  { name: "UniV3",     address: UNISWAP_V3_ROUTER,     routerType: 0, fees: [100, 500, 3000] },
  { name: "CakeV3",    address: PANCAKESWAP_V3_ROUTER, routerType: 0, fees: [100, 500, 2500] },
  { name: "SushiV3",   address: SUSHISWAP_V3_ROUTER,   routerType: 0, fees: [100, 500, 3000] },
  { name: "UniV2",     address: UNISWAP_V2_ROUTER,     routerType: 1 },
  { name: "SushiV2",   address: SUSHISWAP_V2_ROUTER,   routerType: 1 }
];

const BASE_TOKENS = [
  { symbol: "USDC", address: TOKENS.USDC, decimals: 6,  minProfit: ethers.parseUnits("0.06", 6) },
  { symbol: "USDT", address: TOKENS.USDT, decimals: 6,  minProfit: ethers.parseUnits("0.06", 6) },
  { symbol: "WETH", address: TOKENS.WETH, decimals: 18, minProfit: ethers.parseEther("0.000025") }
];

const TRIANGULAR_ABI = [
  "function executeFlashLoanArbitrage(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params) external",
  "function executeFlashLoanArbitrageWithGuard(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params, tuple(int24 maxAdverseTick, uint256 minHop0Out) guard) external"
];

const CORE_ROUTES = [
  {
    name: "USDC -> WETH(CamelotV3 1bps) -> USDC(CakeV3 1bps) [2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: CAMELOT_V3_ADAPTER,    routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: PANCAKESWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(CakeV3 1bps) -> USDC(CamelotV3 1bps) [2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: PANCAKESWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: CAMELOT_V3_ADAPTER,    routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(CakeV3 1bps) -> USDC(UniV3 1bps) [2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: PANCAKESWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER,     routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(UniV3 1bps) -> USDC(CakeV3 1bps) [2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER,     routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: PANCAKESWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "WETH -> WSTETH(SushiV3 1bps) -> WETH(UniV3 1bps) [2bps]",
    decimals: 18,
    minProfit: ethers.parseEther("0.000025"),
    hops: [
      { router: SUSHISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH,   tokenOut: TOKENS.WSTETH, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER,   routerType: 0, tokenIn: TOKENS.WSTETH, tokenOut: TOKENS.WETH,   poolFee: 100 }
    ]
  },
  {
    name: "WETH -> WBTC(CamelotV3 0.9bps) -> WETH(CakeV3 1bps) [1.9bps]",
    decimals: 18,
    minProfit: ethers.parseEther("0.000025"),
    hops: [
      { router: CAMELOT_V3_ADAPTER,    routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.WBTC, poolFee: 100 },
      { router: PANCAKESWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WBTC, tokenOut: TOKENS.WETH, poolFee: 100 }
    ]
  }
];

// v12.1 Winning profile: deep UniV3 5bps triangles across Arbitrum majors.
// Oct 14 win (tx 0xbc52c44e): whale sold 45.6 WETH into UniV3 WETH/USDC 5bps at idx 1 -> we backran at idx 23 of the SAME block
// with USDC > WETH > WBTC > USDC (UniV3 5bps x3, 8,000 USDC) for +2.76 USDC net; a competitor arrived at idx 39.
const WIN_TRIANGLES = [
  ["USDC", "WETH", "WBTC"],
  ["USDC", "WETH", "ARB"],
  ["USDT", "WETH", "WBTC"],
  ["USDT", "WETH", "ARB"]
];
const WIN_BASE_META = {
  USDC: { decimals: 6, minProfit: ethers.parseUnits("0.06", 6) },
  USDT: { decimals: 6, minProfit: ethers.parseUnits("0.06", 6) },
  WETH: { decimals: 18, minProfit: ethers.parseEther("0.000025") }
};
function buildWinProfileRoutes() {
  const hop = (a, b) => ({ router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS[a], tokenOut: TOKENS[b], poolFee: 500 });
  const out = [];
  for (const [s, w, x] of WIN_TRIANGLES) {
    for (const cyc of [[s, w, x], [s, x, w]]) {
      // every rotation that starts on a flash-loanable base, so the whale-moved pool can sit at Hop 0 (Stage 1 guard)
      for (let r = 0; r < 3; r++) {
        const seq = [cyc[r], cyc[(r + 1) % 3], cyc[(r + 2) % 3]];
        const meta = WIN_BASE_META[seq[0]];
        if (!meta) continue;
        out.push({
          name: `[v12.1-Win] ${seq[0]} -> ${seq[1]} -> ${seq[2]} -> ${seq[0]} (UniV3 5bps x3)`,
          decimals: meta.decimals,
          minProfit: meta.minProfit,
          winProfile: true,
          hops: [hop(seq[0], seq[1]), hop(seq[1], seq[2]), hop(seq[2], seq[0])]
        });
      }
    }
  }
  return out;
}

async function waitForTxWithTimeout(txOrPromise, timeoutMs = 45000) {
  const p = typeof txOrPromise.wait === "function" ? txOrPromise.wait() : txOrPromise;
  return Promise.race([
    p,
    new Promise((_, reject) => setTimeout(() => reject(new Error("TX_WAIT_TIMEOUT")), timeoutMs))
  ]);
}

function makeTimedProvider(url, net, timeoutMs = 2500) {
  const req = new ethers.FetchRequest(url);
  req.timeout = timeoutMs;
  return new ethers.JsonRpcProvider(req, net, { staticNetwork: net, batchMaxCount: 6 });
}

async function main() {
  console.log("==================================================");
  console.log("⚡ ARBITRUM v12.1: WINNING-PROFILE UniV3 5bps TRIANGLES + WHALE BACKRUN + MULTICALL3");
  console.log("==================================================");

  const drpcKey = process.env.DRPC_API_KEY || "AlqbZnoB5E5fi8RQL5Hcl0WDNyhWyyMR8Ynmbj3Fs6u0";
  // Keep read pool strictly to the 20-40ms leading-block Arbitrum RPCs so Multicall3 never reads a lagging node
  const RPC_POOL = [
    `https://lb.drpc.org/ogrpc?network=arbitrum&dkey=${drpcKey}`,
    "https://arbitrum-one-rpc.publicnode.com"
  ];
  const providers = RPC_POOL.map((url) => makeTimedProvider(url, ARB_NETWORK, 2200));
  const sequencerBroadcastProvider = makeTimedProvider("https://arb1.arbitrum.io/rpc", ARB_NETWORK, 2500);
  const provider = providers[0];
  const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  const arbContract = new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, wallet);
  const readContracts = providers.map(
    (p) => new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, new ethers.Wallet(process.env.PRIVATE_KEY, p))
  );
  const sniperProvider = makeTimedProvider(
    `https://lb.drpc.org/ogrpc?network=arbitrum&dkey=${drpcKey}`,
    ARB_NETWORK,
    2200
  );
  const sniperContract = new ethers.Contract(
    TRIANGULAR_ARB_ADDRESS,
    TRIANGULAR_ABI,
    new ethers.Wallet(process.env.PRIVATE_KEY, sniperProvider)
  );

  const mathEngine = new MulticallMathEngine(providers, 42161);

  let cachedNonce = null;
  let cachedFeeData = null;
  let activeRoutes = [];
  const knownRouteKeys = new Set();
  let stats = { mcSnapshots: 0, mathSimulations: 0, onChainProbes: 0, rpcErrors: 0 };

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

  function dynamicMinProfit(route) {
    if (!cachedFeeData || !cachedFeeData.maxFeePerGas) return route.minProfit;
    const maxFeePerGas = (cachedFeeData.maxFeePerGas * 130n) / 100n;
    const worstGasWei = (240000n * maxFeePerGas * 14n) / 10n;
    const floor = route.decimals === 18
      ? worstGasWei
      : (worstGasWei * 2400n * 1000000n) / 10n ** 18n;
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

  let winRouteCount = 0;
  for (const r of buildWinProfileRoutes()) {
    if (await verifyAndRegisterRoute(r)) winRouteCount++;
  }
  console.log(`🏆 [v12.1 WINNING PROFILE] ${winRouteCount} deep UniV3 5bps triangle rotations verified on-chain`);

  console.log(`🔍 [v9 MULTICALL DISCOVERY] Scanning CamelotV3, UniV3, PancakeV3, SushiV3, UniV2, SushiV2 across ${Object.keys(TOKENS).length} tokens...`);
  const discovered = await mathEngine.discoverCrossDexRoutes(VENUES, BASE_TOKENS, TOKENS);
  for (const r of discovered) {
    if (activeRoutes.length >= 160) break;
    await verifyAndRegisterRoute(r);
  }

  const totalUniquePools = await mathEngine.indexRoutes(activeRoutes);
  await mathEngine.refreshPoolStates();

  // v12.1 whale detector: pools used by winning-profile routes + live ETH/USD from the UniV3 WETH/USDC 5bps pool
  const winPools = new Map(); // poolLower -> "WETH/USDC"
  const symByAddr = new Map(Object.entries(TOKENS).map(([s, a]) => [a.toLowerCase(), s]));
  for (const r of activeRoutes) {
    if (!r.winProfile) continue;
    for (const h of r.hops) {
      const d = mathEngine.hopKeyToPool.get(mathEngine.hopKey(h));
      if (d) winPools.set(d.address.toLowerCase(), `${symByAddr.get(d.token0) || "?"}/${symByAddr.get(d.token1) || "?"}`);
    }
  }
  const STABLE6 = new Set([TOKENS.USDC, TOKENS.USDT, TOKENS.USDCe].map((a) => a.toLowerCase()));
  const WETH_L = TOKENS.WETH.toLowerCase();
  const ethUsdcPoolAddr = [...winPools.keys()].find((a) => {
    const p = mathEngine.poolsByAddress.get(a);
    return p && p.token0 === WETH_L && p.token1 === TOKENS.USDC.toLowerCase();
  });
  function ethUsd() {
    const p = ethUsdcPoolAddr ? mathEngine.poolsByAddress.get(ethUsdcPoolAddr) : null;
    if (!p || !p.sqrtPriceX96) return 2450;
    const q = Number(p.sqrtPriceX96) / 2 ** 96;
    const px = q * q * 1e12;
    return px > 100 && px < 100000 ? px : 2450;
  }
  function swapUsd(p) {
    const abs = (x) => (x < 0n ? -x : x);
    const a0 = p.lastSwapAmount0 || 0n;
    const a1 = p.lastSwapAmount1 || 0n;
    if (STABLE6.has(p.token0)) return Number(abs(a0)) / 1e6;
    if (STABLE6.has(p.token1)) return Number(abs(a1)) / 1e6;
    if (p.token0 === WETH_L) return (Number(abs(a0)) / 1e18) * ethUsd();
    if (p.token1 === WETH_L) return (Number(abs(a1)) / 1e18) * ethUsd();
    return 0;
  }
  let whaleCount = 0;
  let lastWhaleLogAt = 0;
  function noteWhale(poolAddr) {
    const p = mathEngine.poolsByAddress.get(poolAddr);
    if (!p) return;
    const usd = swapUsd(p);
    if (usd < 50000) return;
    whaleCount++;
    const now = Date.now();
    if (now - lastWhaleLogAt >= 2000) {
      lastWhaleLogAt = now;
      console.log(`🐋 [WHALE] $${(usd / 1000).toFixed(0)}k swap on UniV3 ${winPools.get(poolAddr)} 5bps (tick ${p.tick}) -> evaluating winning-profile triangles`);
    }
  }

  console.log("Bot Wallet:          ", wallet.address);
  console.log("Arbitrage Contract:  ", TRIANGULAR_ARB_ADDRESS);
  console.log("CamelotV3 Adapter:   ", CAMELOT_V3_ADAPTER);
  console.log(`v9 Engine Active:     ${activeRoutes.length} On-Chain Verified Routes | ${totalUniquePools} Unique Pools via 1-RPC Multicall3`);
  console.log("Sizing Grid:          14 Dynamic Tiers ($40 -> $10,000 USDC / 0.015 -> 3.0 WETH + Golden-Section Refinement)");

  let scanCount = 0;
  let isScanning = false;
  let pendingRescan = false;

  async function executeStrike(route, bracketLoans, effMinProfit, preVerifiedLoan = null, stateSig = "", simNetProfit = 0n, forcePreFlightEstimate = false, spreadBps = 0) {
    // Live execution: 2-hop routes (Stage 1/2 guard Hop 0) + v12.1 winning-profile 3-hop triangles (deep UniV3 5bps, exact simulator).
    // Other 3-hop routes stay disabled (no intermediate guards, 340k-660k gas when late).
    if (route.hops.length > 2 && !route.winProfile) {
      return false;
    }

    // v12.0 Winning-profile gate (forensics 2026-10-22):
    // The ONLY profitable strike ever (tx 0xbc52c44e, +2.76 USDC) used deep standard UniV3 5bps pools only.
    // 6 of 7 Arbitrum strikes that landed at block position 1 were never profitable in the prior 8 blocks:
    // all routed through <=1bps (tickSpacing 1) / Algebra dynamic-fee / UniV4 singleton pools -> simulator error class.
    for (const h of route.hops) {
      const d = mathEngine.hopKeyToPool.get(mathEngine.hopKey(h));
      const st = d ? mathEngine.poolsByAddress.get(d.address.toLowerCase()) : null;
      if (!st || st.routerType !== 0 || st.isAlgebra || st.isSingleton || st.isSlipstream) return false;
      if ((st.swapFeePpm || d.fee || 0) < 500) return false;
    }

    // 0-RTT is strictly reserved for 2-hop CORE routes where Hop 0 is the Impulse Pool (so Stage 1 <36k gas guard catches any reversal).
    // v12.1: winning-profile routes also fire 0-RTT -> the Oct 14 win was a SAME-BLOCK backrun (250ms blocks; competitor 16 slots behind),
    // an extra estimateGas round-trip would push us into the next block. Worst case on Arbitrum = ~$0.03 gas.
    // v12.2: an abnormally wide spread on deep majors pools is almost always stale state (tx 0x241d7268 saw +65.8 bps; the real win was 3.46 bps)
    // -> 0-RTT only up to 15 bps, anything wider must pass an on-chain estimateGas first.
    const winFast = Boolean(route.winProfile) && spreadBps <= 15;
    const isEligibleFor0RTT = winFast || (!forcePreFlightEstimate && route.hops.length === 2 && !route.isLaunchpad && !route.isSplitRoute && !(route.name && (route.name.includes("Launchpad") || route.name.includes("Split"))));
    const ZERO_RTT_CAP = isEligibleFor0RTT
      ? winFast
        ? (route.decimals === 18 ? ethers.parseEther("5") : ethers.parseUnits("15000", 6))
        : (route.decimals === 18 ? ethers.parseEther("0.75") : ethers.parseUnits("1800", 6))
      : 0n;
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
              gGuard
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
        `\n🚨 [v9.5 0-RTT GUARDED STRIKE ARB] ${route.name} | Optimal Size: ${ethers.formatUnits(bestAmount, route.decimals)} ${unit} | GasLimit: ${(estGas * 130n) / 100n} | Mode: ${preVerifiedLoan ? "Probe-Direct" : is0RTT ? "0-RTT-Guarded" : "Sim-Bracket"}`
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
      const { maxFeePerGas, maxPriorityFeePerGas } = mathEngine.getTopOfBlockGasFees(cachedFeeData, bestAmount, route.decimals, expectedProfitUsd, isLp);
      const nonceToUse = cachedNonce !== null ? cachedNonce++ : await sniperProvider.getTransactionCount(wallet.address, "pending");

      const rawTx = await wallet.signTransaction({
        to: TRIANGULAR_ARB_ADDRESS,
        data,
        value: 0n,
        chainId: 42161,
        type: 2,
        nonce: nonceToUse,
        gasLimit: (estGas * 130n) / 100n,
        maxFeePerGas,
        maxPriorityFeePerGas
      });
      wasBroadcasted = true;
      telemetry.recordStrikeAttempt({
        chainId: 42161,
        botName: "arbitrum-triangular",
        routeName: route.name,
        loanAmount: bestAmount,
        decimals: route.decimals,
        estGas,
        maxFeePerGas,
        maxPriorityFeePerGas,
        mode: preVerifiedLoan ? "Probe-Direct" : is0RTT ? "0-RTT-Guarded" : "Sim-Bracket"
      });
      const tx = await Promise.any([
        sequencerBroadcastProvider.broadcastTransaction(rawTx),
        sniperProvider.broadcastTransaction(rawTx),
        ...providers.map((p) => p.broadcastTransaction(rawTx))
      ]);
      console.log(`   ⚡ Turbo Broadcasted (PrioFee: ${ethers.formatUnits(maxPriorityFeePerGas, "gwei")} Gwei | DynBribe: $${expectedProfitUsd.toFixed(2)} exp): https://arbiscan.io/tx/${tx.hash}`);
      try {
        const rcpt = await waitForTxWithTimeout(tx, 45000);
        await refreshTxMeta();
        if (rcpt && rcpt.status === 1) {
          console.log(`   ✅ Arbitrage Executed & Confirmed on Arbitrum! (Block ${rcpt.blockNumber} Idx ${rcpt.index})`);
          telemetry.recordStrikeResult({
            chainId: 42161,
            botName: "arbitrum-triangular",
            txHash: tx.hash,
            status: 1,
            blockNumber: rcpt.blockNumber,
            gasUsed: rcpt.gasUsed,
            effectiveGasPrice: rcpt.gasPrice || rcpt.effectiveGasPrice
          });
        } else {
          telemetry.recordStrikeResult({
            chainId: 42161,
            botName: "arbitrum-triangular",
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
          chainId: 42161,
          botName: "arbitrum-triangular",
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

  let isFastEvaluating = false;

  async function scanLoop(skipRefresh = false) {
    if (!skipRefresh) {
      if (isScanning) {
        pendingRescan = true;
        return;
      }
      isScanning = true;
      pendingRescan = false;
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

      for (const cand of candidates.filter((c) => (c.route.hops.length <= 2 || c.route.winProfile) && c.hop0IsImpulse !== false)) {
        try {
          await executeStrike(cand.route, cand.bracketLoans, cand.effMinProfit, null, cand.stateSig, cand.simNetProfit, cand.forcePreFlightEstimate, cand.spreadBps);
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
                  probeGuard
                ),
                1600
              );
              stats.onChainProbes++;
              await executeStrike(item.route, item.bracketLoans, item.effMinProfit, item.optimalLoan, item.stateSig, item.simNetProfit, item.forcePreFlightEstimate, item.spreadBps);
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

      if (scanCount % 15 === 1) {
        const diagStr = bestDiag
          ? `Best: ${bestDiag.spreadBps >= 0 ? "+" : ""}${bestDiag.spreadBps.toFixed(2)} bps [${bestDiag.routeName} @ ${ethers.formatUnits(bestDiag.loanAmount, bestDiag.decimals)}]`
          : "Best: n/a";
        const winBest = rankedRoutes.filter((r) => r.route.winProfile).reduce((m, r) => Math.max(m, r.spreadBps), -999);
        console.log(
          `[${new Date().toLocaleTimeString()}] Arbitrum v12.1 Scan #${scanCount} (${activeRoutes.length} routes / ${totalUniquePools} pools | ⚡WSLogs: ${mathEngine.wsLogsIngested || 0} | 🏆Win3Hop best: ${winBest > -999 ? winBest.toFixed(2) : "n/a"} bps | 🐋${whaleCount} | ${diagStr} | RPCErr: ${stats.rpcErrors})`
        );
      }
    } catch (err) {
      stats.rpcErrors++;
    } finally {
      if (!skipRefresh) {
        isScanning = false;
        if (pendingRescan) {
          pendingRescan = false;
          setImmediate(() => scanLoop(false).catch(() => {}));
        }
      } else {
        isFastEvaluating = false;
      }
    }
  }

  let lastWsBlockTs = 0;
  let lastSeenWsBlockHex = "";
  let wsFastScheduled = false;
  let wsFastTimer = null;
  let wsBurstStartedAt = 0;
  function initBlockStream() {
    const wsUrls = [
      "wss://arbitrum-one-rpc.publicnode.com",
      `wss://lb.drpc.org/ogws?network=arbitrum&dkey=${drpcKey}`,
      "wss://arbitrum-one.public.blastapi.io"
    ];
    // Connect to the top 2 WebSockets in parallel so whichever delivers Swap logs / newHeads first triggers scanLoop in 0ms
    for (let slot = 0; slot < 2; slot++) {
      let currentIdx = slot;
      function connectWs() {
        let ws;
        const wsUrl = wsUrls[currentIdx % wsUrls.length];
        try {
          ws = new WebSocket(wsUrl);
        } catch (wsErr) {
          currentIdx += 2;
          setTimeout(connectWs, 3000);
          return;
        }

        ws.on("open", () => {
          try {
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["newHeads"] }));
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "eth_subscribe", params: ["logs", { topics: [WS_LOG_TOPICS] }] }));
            console.log(`⚡ [0-MS SWAP-LOG + BLOCK STREAM #${slot + 1}] Arbitrum WS Connected (${wsUrl.split("/")[2]})`);
          } catch (e) {}
        });

        ws.on("message", (data) => {
          try {
            const str = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
            if (str.includes('"error"')) return;
            const ev = mathEngine.ingestWsFrame(str);
            if (ev.updatedPool) {
              if (ev.poolAddr && winPools.has(ev.poolAddr)) noteWhale(ev.poolAddr);
              // v12.2 burst coalescing: Arbitrum delivers a block's Swap logs as a burst AFTER the block is sealed.
              // tx 0x241d7268: we evaluated on the whale's log (idx 1) before ingesting the 3 same-block backruns (idx 3/6/9)
              // that had already closed the gap -> phantom +65.8 bps. Re-arm a short quiet-window timer on every log.
              if (wsFastTimer) clearTimeout(wsFastTimer);
              if (!wsBurstStartedAt) wsBurstStartedAt = Date.now();
              const waitMs = Date.now() - wsBurstStartedAt >= 120 ? 0 : 25;
              wsFastTimer = setTimeout(() => {
                wsFastTimer = null;
                wsBurstStartedAt = 0;
                scanLoop(true).catch(() => {});
              }, waitMs);
              return;
            }
            if (ev.isNewHead) {
              if (ev.blockHex && ev.blockHex === lastSeenWsBlockHex) return;
              if (ev.blockHex) lastSeenWsBlockHex = ev.blockHex;
              const now = Date.now();
              if (now - lastWsBlockTs >= 80) {
                lastWsBlockTs = now;
                scanLoop(false).catch(() => {});
              }
            }
          } catch (e) {}
        });

        ws.on("close", () => {
          currentIdx += 2;
          setTimeout(connectWs, 2500);
        });

        ws.on("error", () => {
          try { ws.close(); } catch (e) {}
        });
      }
      connectWs();
    }
  }

  initBlockStream();
  await scanLoop();
  setInterval(() => {
    if (Date.now() - lastWsBlockTs > 220) {
      scanLoop();
    }
  }, 220);
}

main().catch((err) => {
  console.error("Fatal Arbitrum v9 Error:", err.message);
  process.exit(1);
});
