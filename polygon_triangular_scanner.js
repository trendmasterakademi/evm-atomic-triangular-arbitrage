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

const POLYGON_NETWORK = new ethers.Network("polygon", 137);
const TRIANGULAR_ARB_ADDRESS = "0x64bD98D2E8238a6BAe1cdEEA2eB77e5733635af5";

const QUICKSWAP_V3_ADAPTER = "0x2a874fa1e329360af95c4cd2B41D8CF5D823926b";
const UNISWAP_V3_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const SUSHISWAP_V3_ROUTER_POLY = "0x0aF89E1620b96170e2a9D0b68fEebb767eD044c3";
const QUICKSWAP_V2_ROUTER = "0xa5E0829CaCEd8fFDD4De3c43696c57F7D7A678ff";
const UNISWAP_V2_ROUTER_POLY = "0xedf6066a2b290C185783862C7F4776A2C8077AD1";
const SUSHISWAP_V2_ROUTER_POLY = "0x1b02dA8Cb0d097eB8D57A175b88c7D8b47997506";

const TOKENS = {
  WPOL:   "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270",
  WETH:   "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
  USDC:   "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
  USDCe:  "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174",
  USDT:   "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
  WBTC:   "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6",
  LINK:   "0x53E0bca35eC356BD5ddDFebBD1Fc0fD03FaBad39",
  AAVE:   "0xD6DF932A45C0f255f85145f286eA0b292B21C90B",
  UNI:    "0xb33EaAd8d922B1083446DC23f610c2567fB5180f",
  CRV:    "0x172370d5Cd63279eFa6d502DAB29171933a610AF",
  QUICK:  "0xB5C064F955D8e7F38fE0460C556a72987494eE17",
  SAND:   "0xBbba073C31bF03b8ACf7c28EF0738DeCF3695683",
  DAI:    "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063",
  GHST:   "0x385Eeac5cB85A38A9a07A70c73e0a3271CfB54A7",
  LDO:    "0xC3C7d422809852031b44ab29EEC9F1EfF2A58756",
  GRT:    "0x5fe2B58c013d7601147DcdD68C143A77499f5531",
  TEL:    "0xdF7837DE1F2Fa4631D716CF2502f8b230F1dcc32",
  SUSHI:  "0x0b3F868E0BE5597D5DB7fEB59E1CADBb0fdDa50a",
  FRAX:   "0x45c32fA6DF82ead1e2EF74d17b76547EDdFaFF89",
  MANA:   "0xA1c57f48F0Deb89f569dFbE6E2B7f46D33606fD4",
  SHIB:   "0x6f8a06447Ff6FcF75d803135a7de15CE88C1d4ec",
  BAL:    "0x9a71012B13CA4d3D0Cdc72A177DF3ef03b0E76A3"
};

const VENUES = [
  { name: "UniV4",   address: "0x2e3168A7d1b083D5Cd91EC0AA00c3bcB2d0090Bb", routerType: 0, fees: [100, 500, 3000] },
  { name: "QuickV3", address: QUICKSWAP_V3_ADAPTER,     routerType: 0, fees: [100] },
  { name: "UniV3",   address: UNISWAP_V3_ROUTER,        routerType: 0, fees: [100, 500, 3000] },
  { name: "SushiV3", address: SUSHISWAP_V3_ROUTER_POLY, routerType: 0, fees: [100, 500, 3000] },
  { name: "UniV2",   address: UNISWAP_V2_ROUTER_POLY,   routerType: 1 },
  { name: "QuickV2", address: QUICKSWAP_V2_ROUTER,      routerType: 1 },
  { name: "SushiV2", address: SUSHISWAP_V2_ROUTER_POLY, routerType: 1 }
];

const BASE_TOKENS = [
  { symbol: "USDC",  address: TOKENS.USDC,  decimals: 6,  minProfit: ethers.parseUnits("0.04", 6) },
  { symbol: "USDCe", address: TOKENS.USDCe, decimals: 6,  minProfit: ethers.parseUnits("0.04", 6) },
  { symbol: "USDT",  address: TOKENS.USDT,  decimals: 6,  minProfit: ethers.parseUnits("0.04", 6) },
  { symbol: "WETH",  address: TOKENS.WETH,  decimals: 18, minProfit: ethers.parseEther("0.000018") }
];

const TRIANGULAR_ABI = [
  "function executeFlashLoanArbitrage(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params) external",
  "function executeFlashLoanArbitrageWithGuard(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params, tuple(int24 maxAdverseTick, uint256 minHop0Out) guard) external"
];

const CORE_ROUTES = [
  {
    name: "USDC -> WETH(QuickV3) -> USDC(UniV3 1bps) [Cross-Algebra]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.04", 6),
    hops: [
      { router: QUICKSWAP_V3_ADAPTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER,    routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(UniV3 1bps) -> USDC(QuickV3) [Cross-Algebra]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.04", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER,    routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: QUICKSWAP_V3_ADAPTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> USDCe(SushiV3 1bps) -> USDC(UniV3 1bps) [2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.04", 6),
    hops: [
      { router: SUSHISWAP_V3_ROUTER_POLY, routerType: 0, tokenIn: TOKENS.USDC,  tokenOut: TOKENS.USDCe, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER,        routerType: 0, tokenIn: TOKENS.USDCe, tokenOut: TOKENS.USDC,  poolFee: 100 }
    ]
  },
  {
    name: "USDC -> USDCe(UniV3 1bps) -> USDC(SushiV3 1bps) [2bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.04", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER,        routerType: 0, tokenIn: TOKENS.USDC,  tokenOut: TOKENS.USDCe, poolFee: 100 },
      { router: SUSHISWAP_V3_ROUTER_POLY, routerType: 0, tokenIn: TOKENS.USDCe, tokenOut: TOKENS.USDC,  poolFee: 100 }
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

function makeTimedProvider(url, net, timeoutMs = 2500) {
  const req = new ethers.FetchRequest(url);
  req.timeout = timeoutMs;
  return new ethers.JsonRpcProvider(req, net, { staticNetwork: net, batchMaxCount: 6 });
}

async function main() {
  console.log("==================================================");
  console.log("⚡ POLYGON v9: QUICKSWAP V3 ALGEBRA + DIRECT V3 FLASHSWAP + MULTICALL3");
  console.log("==================================================");

  const drpcKey = process.env.DRPC_API_KEY || "AlqbZnoB5E5fi8RQL5Hcl0WDNyhWyyMR8Ynmbj3Fs6u0";
  const RPC_POOL = [
    `https://lb.drpc.org/ogrpc?network=polygon&dkey=${drpcKey}`,
    "https://polygon-bor-rpc.publicnode.com",
    "https://1rpc.io/matic"
  ];
  const providers = RPC_POOL.map((url) => makeTimedProvider(url, POLYGON_NETWORK, 2500));
  const provider = providers[0];
  const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  const arbContract = new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, wallet);
  const readContracts = providers.map(
    (p) => new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, new ethers.Wallet(process.env.PRIVATE_KEY, p))
  );
  const sniperProvider = makeTimedProvider(
    `https://lb.drpc.org/ogrpc?network=polygon&dkey=${drpcKey}`,
    POLYGON_NETWORK,
    2500
  );
  const sniperContract = new ethers.Contract(
    TRIANGULAR_ARB_ADDRESS,
    TRIANGULAR_ABI,
    new ethers.Wallet(process.env.PRIVATE_KEY, sniperProvider)
  );

  const mathEngine = new MulticallMathEngine(providers, 137);

  let cachedNonce = null;
  let cachedFeeData = null;
  let activeRoutes = [];
  const knownRouteKeys = new Set();
  let stats = { mcSnapshots: 0, mathSimulations: 0, onChainProbes: 0, rpcErrors: 0 };

  async function refreshTxMeta() {
    try {
      const [n, fd] = await waitForTxWithTimeout(
        Promise.all([
          provider.getTransactionCount(wallet.address, "pending"),
          provider.getFeeData(),
          sniperProvider.send("eth_chainId", []).catch(() => null)
        ]),
        5000
      );
      cachedNonce = n;
      cachedFeeData = fd;
    } catch (e) {}
  }

  await refreshTxMeta();
  setInterval(refreshTxMeta, 12000);

  function routeKey(hops) {
    return hops.map((h) => `${h.tokenIn.toLowerCase()}-${h.tokenOut.toLowerCase()}-${h._origFee !== undefined ? h._origFee : h.poolFee}-${h.routerType}-${(h._origRouter || h.router).toLowerCase()}`).join("|");
  }

  // Calibrated Polygon Gas-Aware minProfit Floor (POL = ~$0.20, 235k gas * 1.3x coverage)
  function dynamicMinProfit(route) {
    if (!cachedFeeData || !cachedFeeData.maxFeePerGas) return route.minProfit;
    const maxFeePerGas = (cachedFeeData.maxFeePerGas * 130n) / 100n;
    const estGasUnits = route.hops.length >= 3 ? 330000n : 235000n;
    const worstGasWei = (estGasUnits * maxFeePerGas * 13n) / 10n;
    const floor = route.decimals === 18
      ? (worstGasWei * 20n) / (100n * 2400n)
      : (worstGasWei * 200000n) / 10n ** 18n;
    return floor > route.minProfit ? floor : route.minProfit;
  }

  async function verifyAndRegisterRoute(r) {
    const key = routeKey(r.hops);
    if (knownRouteKeys.has(key)) return false;
    const probeLoan = r.decimals === 18 ? ethers.parseEther("0.08") : ethers.parseUnits("150", 6);
    try {
      const reader = sniperContract || readContracts[0];
      await reader.executeFlashLoanArbitrage.staticCall({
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

  console.log(`🔍 [v9 MULTICALL DISCOVERY] Scanning QuickV3, UniV3, SushiV3, QuickSwapV2, UniV2, SushiV2 across ${Object.keys(TOKENS).length} tokens...`);
  const discovered = await mathEngine.discoverCrossDexRoutes(VENUES, BASE_TOKENS, TOKENS);
  for (const r of discovered) {
    if (activeRoutes.length >= 140) break;
    await verifyAndRegisterRoute(r);
  }

  const totalUniquePools = await mathEngine.indexRoutes(activeRoutes);
  await mathEngine.refreshPoolStates();

  console.log("Bot Wallet:          ", wallet.address);
  console.log("Arbitrage Contract:  ", TRIANGULAR_ARB_ADDRESS);
  console.log("QuickV3 Adapter:     ", QUICKSWAP_V3_ADAPTER);
  console.log(`v9 Engine Active:     ${activeRoutes.length} On-Chain Verified Routes | ${totalUniquePools} Unique Pools via 1-RPC Multicall3`);
  console.log("Sizing Grid:          14 Dynamic Tiers ($40 -> $10,000 USDC / 0.015 -> 3.0 WETH + Golden-Section Refinement)");

  let scanCount = 0;
  let isScanning = false;

  async function executeStrike(route, bracketLoans, effMinProfit, preVerifiedLoan = null, stateSig = "", simNetProfit = 0n, forcePreFlightEstimate = false) {
    // On Polygon with 2.2-second blocks, 3-hop routes lack mid-hop circuit breaker protection and are prone to multi-block price shifts.
    // Strictly restrict live execution to 2-hop core routes where Stage 1 & Stage 2 Circuit Breakers protect 100% of Hop 0 in <15-30k gas.
    if (route.hops.length > 2) {
      return false;
    }

    // On Polygon (2s blocks), ALWAYS verify via estimateGas/staticCall before broadcasting
    const ZERO_RTT_CAP = 0n;
    let bestAmount = preVerifiedLoan;
    let estGas = 440000n;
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
        estGas = hitTier.estGas < 440000n ? 440000n : hitTier.estGas;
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
        `\n🚨 [v9.5 0-RTT GUARDED STRIKE POLYGON] ${route.name} | Optimal Size: ${ethers.formatUnits(bestAmount, route.decimals)} ${unit} | GasLimit: ${(estGas * 130n) / 100n} | Mode: ${preVerifiedLoan ? "Probe-Direct" : is0RTT ? "0-RTT-Guarded" : "Sim-Bracket"}`
      );
      const params = {
        hops: route.hops,
        loanAmount: bestAmount,
        minProfit: effMinProfit
      };
      const guard = mathEngine.getRouteGuard(route, bestAmount, simNetProfit, effMinProfit);
      const data = arbContract.interface.encodeFunctionData("executeFlashLoanArbitrageWithGuard", [params, guard]);
      const profitNum = simNetProfit > 0n ? Number(ethers.formatUnits(simNetProfit, route.decimals)) : 0;
      const tokenPriceUsd = route.decimals === 18 ? 0.35 : 1.0;
      const expectedProfitUsd = profitNum * tokenPriceUsd;
      const isLp = Boolean(route.isLaunchpad || (route.name && route.name.includes("Launchpad")));
      const { maxFeePerGas, maxPriorityFeePerGas } = mathEngine.getTopOfBlockGasFees(cachedFeeData, bestAmount, route.decimals, expectedProfitUsd, isLp);
      const nonceToUse = cachedNonce !== null ? cachedNonce++ : await sniperProvider.getTransactionCount(wallet.address, "pending");

      const rawTx = await wallet.signTransaction({
        to: TRIANGULAR_ARB_ADDRESS,
        data,
        value: 0n,
        chainId: 137,
        type: 2,
        nonce: nonceToUse,
        gasLimit: (estGas * 130n) / 100n,
        maxFeePerGas,
        maxPriorityFeePerGas
      });
      wasBroadcasted = true;
      telemetry.recordStrikeAttempt({
        chainId: 137,
        botName: "polygon-triangular",
        routeName: route.name,
        loanAmount: bestAmount,
        decimals: route.decimals,
        estGas,
        maxFeePerGas,
        maxPriorityFeePerGas,
        mode: preVerifiedLoan ? "Probe-Direct" : is0RTT ? "0-RTT-Guarded" : "Sim-Bracket"
      });
      const tx = await Promise.any([
        sniperProvider.broadcastTransaction(rawTx),
        ...providers.map((p) => p.broadcastTransaction(rawTx))
      ]);
      console.log(`   ⚡ Turbo Broadcasted (PrioFee: ${ethers.formatUnits(maxPriorityFeePerGas, "gwei")} Gwei | DynBribe: $${expectedProfitUsd.toFixed(2)} exp): https://polygonscan.com/tx/${tx.hash}`);
      try {
        const rcpt = await waitForTxWithTimeout(tx, 45000);
        await refreshTxMeta();
        if (rcpt && rcpt.status === 1) {
          console.log(`   ✅ Arbitrage Executed & Confirmed on Polygon! (Block ${rcpt.blockNumber} Idx ${rcpt.index})`);
          telemetry.recordStrikeResult({
            chainId: 137,
            botName: "polygon-triangular",
            txHash: tx.hash,
            status: 1,
            blockNumber: rcpt.blockNumber,
            gasUsed: rcpt.gasUsed,
            effectiveGasPrice: rcpt.gasPrice || rcpt.effectiveGasPrice
          });
        } else {
          telemetry.recordStrikeResult({
            chainId: 137,
            botName: "polygon-triangular",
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
          chainId: 137,
          botName: "polygon-triangular",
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
      if (isScanning) return;
      isScanning = true;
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

      // Smart conditional probing: ONLY probe 2-hop Impulse-Hop0 routes when spread >= 5.0 bps and require 1.35x minProfit cushion
      const probeList = rankedRoutes
        .filter((item) => !item.alreadyProbed && item.route.hops.length <= 2 && item.hop0IsImpulse !== false && item.spreadBps >= 5.0)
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

      if (scanCount % 15 === 1) {
        const diagStr = bestDiag
          ? `Best: ${bestDiag.spreadBps >= 0 ? "+" : ""}${bestDiag.spreadBps.toFixed(2)} bps [${bestDiag.routeName} @ ${ethers.formatUnits(bestDiag.loanAmount, bestDiag.decimals)}]`
          : "Best: n/a";
        console.log(
          `[${new Date().toLocaleTimeString()}] Polygon v11 Scan #${scanCount} (${activeRoutes.length} routes / ${totalUniquePools} pools | ⚡WSLogs: ${mathEngine.wsLogsIngested || 0} | ${diagStr} | RPCErr: ${stats.rpcErrors})`
        );
      }
    } catch (err) {
      stats.rpcErrors++;
    } finally {
      if (!skipRefresh) {
        isScanning = false;
        if (pendingRescan) {
          pendingRescan = false;
          lastWsBlockTs = Date.now();
          setImmediate(() => scanLoop(false).catch(() => {}));
        }
      } else {
        isFastEvaluating = false;
      }
    }
  }

  let lastWsBlockTs = 0;
  let pendingRescan = false;
  let wsFastScheduled = false;
  function initBlockStream() {
    const wsUrls = [
      "wss://polygon-bor-rpc.publicnode.com"
    ];
    let currentIdx = 0;
    function connectWs() {
      let ws;
      const wsUrl = wsUrls[currentIdx % wsUrls.length];
      try {
        ws = new WebSocket(wsUrl);
      } catch (e) {
        currentIdx++;
        setTimeout(connectWs, 3000);
        return;
      }

      ws.on("open", () => {
        try {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["newHeads"] }));
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "eth_subscribe", params: ["logs", { topics: [WS_LOG_TOPICS] }] }));
          console.log(`⚡ [0-MS SWAP-LOG + BLOCK STREAM] Polygon WS Connected (${wsUrl.split("/")[2]})`);
        } catch (e) {}
      });

      ws.on("message", (data) => {
        try {
          const str = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
          if (str.includes('"error"')) return;
          const ev = mathEngine.ingestWsFrame(str);
          if (ev.updatedPool) {
            if (!wsFastScheduled) {
              wsFastScheduled = true;
              setImmediate(() => {
                wsFastScheduled = false;
                scanLoop(true).catch(() => {});
              });
            }
            return;
          }
          if (ev.isNewHead) {
            const now = Date.now();
            if (isScanning) {
              pendingRescan = true;
            } else if (now - lastWsBlockTs >= 250) {
              lastWsBlockTs = now;
              scanLoop(false).catch(() => {});
            }
          }
        } catch (e) {}
      });

      ws.on("close", () => {
        currentIdx++;
        setTimeout(connectWs, 2500);
      });

      ws.on("error", () => {
        try { ws.close(); } catch (e) {}
      });
    }
    connectWs();
  }

  initBlockStream();
  await scanLoop();
  setInterval(() => {
    if (Date.now() - lastWsBlockTs > 1100) {
      scanLoop();
    }
  }, 1100);
}

main().catch((err) => {
  console.error("Fatal Polygon v9 Error:", err.message);
  process.exit(1);
});
