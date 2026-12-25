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

const OPTIMISM_NETWORK = new ethers.Network("optimism", 10);
const TRIANGULAR_ARB_ADDRESS = "0x2a874fa1e329360af95c4cd2B41D8CF5D823926b";

const VELODROME_CL_ADAPTER = "0x56F30c247eeD4658C2834918D70BdcA09aAc4c58";
const UNISWAP_V3_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const SUSHISWAP_V3_ROUTER_OPT = "0x8c32fd078b89eccb06b40289a539d84a4aa9fda6";
const UNISWAP_V2_ROUTER_OPT = "0x4A7b5Da61326A6379179b40d00F57E5bbDC962c2";

const TOKENS = {
  WETH:   "0x4200000000000000000000000000000000000006",
  USDC:   "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
  USDCe:  "0x7F5c764cBc14f9669B88837ca1490cCa17c31607",
  USDT:   "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
  OP:     "0x4200000000000000000000000000000000000042",
  WBTC:   "0x68f180fcCe6836688e9084f035309E29Bf0A2095",
  WSTETH: "0x1F32b1c2345538c0c6f582fCB022739c4A194Ebb",
  RETH:   "0x9Bcef72be871e61ED4fBbc7630889beE758eb81D",
  SNX:    "0x8700dAec35aF8Ff88c16BdF0418774CB3D7599B4",
  WLD:    "0xdC6fF44d5d932Cbd77B52E5612Ba0529DC6226F1",
  VELO:   "0x9560e827aF36c94D2Ac33a39bCE1Fe78631088Db",
  AAVE:   "0x76FB31fb4af56892A25e32cFC43De717950c9278",
  LINK:   "0x350a791Bfc2C21F9Ed5d10980Dad2e2638ffa7f6",
  UNI:    "0x6fd9d7AD17242c41f7131d257212c54A0e816691",
  DAI:    "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
  LDO:    "0xFdb794692724153d1488CcdBE0C56c252596735F",
  FRAX:   "0x2E3D870790dC77A83DD1d18184Acc7439A53f475",
  KWENTA: "0x920Cf626a271321C151D027030D5d08aF699456b",
  CRV:    "0x0994206dfE8De6Ec6920FF4D779B0d950605Fb53"
};

const VENUES = [
  { name: "UniV4",   address: "0xD195846320dDa37a58375e1BcD85C5c394D6f3cf", routerType: 0, fees: [100, 500, 3000] },
  { name: "VeloCL",  address: VELODROME_CL_ADAPTER,    routerType: 0, fees: [1, 50, 100, 200] },
  { name: "UniV3",   address: UNISWAP_V3_ROUTER,       routerType: 0, fees: [100, 500, 3000] },
  { name: "SushiV3", address: SUSHISWAP_V3_ROUTER_OPT, routerType: 0, fees: [100, 500, 3000] },
  { name: "UniV2",   address: UNISWAP_V2_ROUTER_OPT,   routerType: 1 }
];

const BASE_TOKENS = [
  { symbol: "USDC",  address: TOKENS.USDC,  decimals: 6,  minProfit: ethers.parseUnits("0.06", 6) },
  { symbol: "USDCe", address: TOKENS.USDCe, decimals: 6,  minProfit: ethers.parseUnits("0.06", 6) },
  { symbol: "WETH",  address: TOKENS.WETH,  decimals: 18, minProfit: ethers.parseEther("0.000025") }
];

const TRIANGULAR_ABI = [
  "function executeFlashLoanArbitrage(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params) external",
  "function executeFlashLoanArbitrageWithGuard(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params, tuple(int24 maxAdverseTick, uint256 minHop0Out) guard) external"
];

const CORE_ROUTES = [
  {
    name: "USDC -> WETH(VeloCL ts=100) -> USDC(UniV3 1bps) [4.4bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: VELODROME_CL_ADAPTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER,    routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(UniV3 1bps) -> USDC(VeloCL ts=100) [4.4bps]",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER,    routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: VELODROME_CL_ADAPTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(0.05%) -> USDC(0.01%) (2-Hop 6bps Cross-Tier)",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 500 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> WETH(0.01%) -> USDC(0.05%) (2-Hop 6bps Cross-Tier Reverse)",
    decimals: 6,
    minProfit: ethers.parseUnits("0.06", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 500 }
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
  console.log("⚡ OPTIMISM v9: VELODROME SLIPSTREAM + DIRECT V3 FLASHSWAP + MULTICALL3");
  console.log("==================================================");

  const RPC_POOL = [
    "https://optimism-rpc.publicnode.com",
    "https://mainnet.optimism.io",
    "https://1rpc.io/op"
  ];
  const providers = RPC_POOL.map((url) => makeTimedProvider(url, OPTIMISM_NETWORK, 2500));
  const provider = providers[0];
  const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  const arbContract = new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, wallet);
  const readContracts = providers.map(
    (p) => new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, new ethers.Wallet(process.env.PRIVATE_KEY, p))
  );
  const sniperProvider = makeTimedProvider(
    "https://optimism-rpc.publicnode.com",
    OPTIMISM_NETWORK,
    2500
  );
  const sniperContract = new ethers.Contract(
    TRIANGULAR_ARB_ADDRESS,
    TRIANGULAR_ABI,
    new ethers.Wallet(process.env.PRIVATE_KEY, sniperProvider)
  );

  const mathEngine = new MulticallMathEngine(providers, 10);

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
        3000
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

  const MIN_PRIORITY_FEE_OP = 120000000n; // 0.12 Gwei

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

  console.log(`🔍 [v9 MULTICALL DISCOVERY] Scanning VeloCL, UniV3, SushiV3, UniV2 across ${Object.keys(TOKENS).length} Optimism tokens...`);
  const discovered = await mathEngine.discoverCrossDexRoutes(VENUES, BASE_TOKENS, TOKENS);
  for (const r of discovered) {
    if (activeRoutes.length >= 130) break;
    await verifyAndRegisterRoute(r);
  }

  const totalUniquePools = await mathEngine.indexRoutes(activeRoutes);
  await mathEngine.refreshPoolStates();

  console.log("Bot Wallet:          ", wallet.address);
  console.log("Arbitrage Contract:  ", TRIANGULAR_ARB_ADDRESS);
  console.log("VeloCL Adapter:      ", VELODROME_CL_ADAPTER);
  console.log(`v9 Engine Active:     ${activeRoutes.length} On-Chain Verified Routes | ${totalUniquePools} Unique Pools via 1-RPC Multicall3`);
  console.log("Sizing Grid:          14 Dynamic Tiers ($40 -> $10,000 USDC / 0.015 -> 3.0 WETH + Golden-Section Refinement)");

  let scanCount = 0;
  let isScanning = false;

  async function executeStrike(route, bracketLoans, effMinProfit, preVerifiedLoan = null, stateSig = "", simNetProfit = 0n, forcePreFlightEstimate = false) {
    // Strictly restrict live execution to 2-hop routes where Stage 1 (<36k gas) & Stage 2 Circuit Breakers protect Hop 0.
    // 3-hop routes lack intermediate Hop 1/2 tick guards and waste 340k-660k gas when arriving 1 block late.
    if (route.hops.length > 2) {
      return false;
    }

    // On Optimism (2s blocks), ALWAYS verify via estimateGas/staticCall before broadcasting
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
        `\n🚨 [v9.5 0-RTT GUARDED STRIKE OPTIMISM] ${route.name} | Optimal Size: ${ethers.formatUnits(bestAmount, route.decimals)} ${unit} | GasLimit: ${(estGas * 130n) / 100n} | Mode: ${preVerifiedLoan ? "Probe-Direct" : is0RTT ? "0-RTT-Guarded" : "Sim-Bracket"}`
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
        chainId: 10,
        type: 2,
        nonce: nonceToUse,
        gasLimit: (estGas * 130n) / 100n,
        maxFeePerGas,
        maxPriorityFeePerGas
      });
      wasBroadcasted = true;
      telemetry.recordStrikeAttempt({
        chainId: 10,
        botName: "optimism-triangular",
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
      console.log(`   ⚡ Turbo Broadcasted (PrioFee: ${ethers.formatUnits(maxPriorityFeePerGas, "gwei")} Gwei | DynBribe: $${expectedProfitUsd.toFixed(2)} exp): https://optimistic.etherscan.io/tx/${tx.hash}`);
      try {
        const rcpt = await waitForTxWithTimeout(tx, 45000);
        await refreshTxMeta();
        if (rcpt && rcpt.status === 1) {
          console.log(`   ✅ Arbitrage Executed & Confirmed on Optimism! (Block ${rcpt.blockNumber} Idx ${rcpt.index})`);
          telemetry.recordStrikeResult({
            chainId: 10,
            botName: "optimism-triangular",
            txHash: tx.hash,
            status: 1,
            blockNumber: rcpt.blockNumber,
            gasUsed: rcpt.gasUsed,
            effectiveGasPrice: rcpt.gasPrice || rcpt.effectiveGasPrice
          });
        } else {
          telemetry.recordStrikeResult({
            chainId: 10,
            botName: "optimism-triangular",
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
          chainId: 10,
          botName: "optimism-triangular",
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
          `[${new Date().toLocaleTimeString()}] Optimism v11 Scan #${scanCount} (${activeRoutes.length} routes / ${totalUniquePools} pools | ⚡WSLogs: ${mathEngine.wsLogsIngested || 0} | ${diagStr} | RPCErr: ${stats.rpcErrors})`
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
      "wss://optimism-rpc.publicnode.com"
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
          console.log(`⚡ [0-MS SWAP-LOG + BLOCK STREAM] Optimism WS Connected (${wsUrl.split("/")[2]})`);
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
    if (Date.now() - lastWsBlockTs > 950) {
      scanLoop();
    }
  }, 950);
}

main().catch((err) => {
  console.error("Fatal Optimism v9 Error:", err.message);
  process.exit(1);
});
