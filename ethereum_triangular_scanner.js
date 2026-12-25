process.on("unhandledRejection", (e) => {
  if (e && e.message && !e.message.includes("429")) console.error("[WARN] UnhandledRejection:", e.message.slice(0, 120));
});
process.on("uncaughtException", (e) => {
  if (e && e.message) console.error("[WARN] UncaughtException:", e.message.slice(0, 120));
});

const https = require("https");
const { ethers } = require("ethers");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { MulticallMathEngine } = require("./multicall_math_engine");

const ETH_NETWORK = new ethers.Network("mainnet", 1);
const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });

const SCAN_RPCS = [
  "https://ethereum-rpc.publicnode.com",
  "https://eth-mainnet.public.blastapi.io",
  "https://rpc.mevblocker.io/noreverts"
];

const UNISWAP_V3_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const PANCAKESWAP_V3_ROUTER = "0x1b81D678ffb9C0263b24A97847620C99d213eB14";
const SUSHISWAP_V3_ROUTER = "0x2E6cd2d30aa43f40aa81619ff4b6E0a41479B13F";
const UNISWAP_V2_ROUTER = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D";
const SUSHISWAP_V2_ROUTER = "0xd9e1cE17f2641f24aE83637ab66a2cca9C378B9F";

const TOKENS = {
  WETH:   "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  USDC:   "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  USDT:   "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  WBTC:   "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
  DAI:    "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  WSTETH: "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0",
  WEETH:  "0xCd5fE23C85820F7B72D0926FC9b05b43E359b7ee",
  RETH:   "0xae78736Cd615f374D3085123A210448E74Fc6393",
  CBETH:  "0xBe9895146f7AF43049ca1c1AE358B0541Ea49704",
  USDE:   "0x4c9EDD5852cd905f086C759E8383e09bff1E68B3",
  LINK:   "0x514910771AF9Ca656af840dff83E8264EcF986CA",
  UNI:    "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984",
  AAVE:   "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9",
  PEPE:   "0x6982508145454Ce325dDbE47a25d4ec3d2311933",
  LDO:    "0x5A98FcBEA516Cf06857215779Fd812CA3beF1B32",
  PENDLE: "0x808507121B80c02388fAd14726482e061B8da827",
  ENA:    "0x57e114B691Db790C35207b2e685D4A43181e6061",
  ONDO:   "0xfAbA6f8e4a5E8Ab82F62fe7C39859FA577269BE3"
};

const VENUES = [
  { name: "UniV3",   address: UNISWAP_V3_ROUTER,     routerType: 0, fees: [100, 500, 3000] },
  { name: "CakeV3",  address: PANCAKESWAP_V3_ROUTER, routerType: 0, fees: [100, 500, 2500] },
  { name: "SushiV3", address: SUSHISWAP_V3_ROUTER,   routerType: 0, fees: [100, 500, 3000] },
  { name: "UniV2",   address: UNISWAP_V2_ROUTER,     routerType: 1 },
  { name: "SushiV2", address: SUSHISWAP_V2_ROUTER,   routerType: 1 }
];

// Prioritize WETH as baseToken on Ethereum L1! Borrowing WETH avoids the extra USDC->WETH bribe conversion swap, saving ~110,000 gas!
const BASE_TOKENS = [
  { symbol: "WETH", address: TOKENS.WETH, decimals: 18, minProfit: ethers.parseEther("0.00018") },
  { symbol: "USDC", address: TOKENS.USDC, decimals: 6,  minProfit: ethers.parseUnits("0.45", 6) }
];

const TRIANGULAR_ABI = [
  "function executeFlashLoanArbitrage(tuple(tuple(address router, uint8 routerType, address tokenIn, address tokenOut, uint24 poolFee)[] hops, uint256 loanAmount, uint256 minProfit) params) external"
];

const CHAINLINK_ETH_USD = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";
const CHAINLINK_ABI = [
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)"
];

// WETH-base routes use ~245k gas (direct WETH.withdraw bribe, no 3rd swap!); USDC-base routes use ~335k gas
const GAS_BUDGET_WETH_BASE = 245000n;
const GAS_BUDGET_USDC_BASE = 335000n;
const GAS_COVERAGE_MULTIPLIER = 4n; // 30% owner share * 4x = 1.20x net owner gas coverage after 70% builder bribe

const CORE_ROUTES = [
  // WETH-Base 2-bps & 6-bps Ultra-Low-Gas Routes (Saves 110k gas on block.coinbase bribe!)
  {
    name: "WETH -> USDC(CakeV3 1bps) -> WETH(UniV3 1bps) [2bps WETH-Base]",
    group: "WETH_USDC",
    decimals: 18,
    minProfit: ethers.parseEther("0.00018"),
    hops: [
      { router: PANCAKESWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER,     routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 }
    ]
  },
  {
    name: "WETH -> USDC(UniV3 1bps) -> WETH(CakeV3 1bps) [2bps WETH-Base]",
    group: "WETH_USDC",
    decimals: 18,
    minProfit: ethers.parseEther("0.00018"),
    hops: [
      { router: UNISWAP_V3_ROUTER,     routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 },
      { router: PANCAKESWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 }
    ]
  },
  {
    name: "WETH -> USDC(UniV3 5bps) -> WETH(UniV3 1bps) [6bps WETH-Base]",
    group: "WETH_USDC",
    decimals: 18,
    minProfit: ethers.parseEther("0.00018"),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 500 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 100 }
    ]
  },
  {
    name: "WETH -> USDC(UniV3 1bps) -> WETH(UniV3 5bps) [6bps WETH-Base]",
    group: "WETH_USDC",
    decimals: 18,
    minProfit: ethers.parseEther("0.00018"),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDC, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.WETH, poolFee: 500 }
    ]
  },
  {
    name: "WETH -> USDT(UniV3 5bps) -> WETH(UniV3 1bps) [6bps WETH-Base]",
    group: "WETH_USDT",
    decimals: 18,
    minProfit: ethers.parseEther("0.00018"),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDT, poolFee: 500 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDT, tokenOut: TOKENS.WETH, poolFee: 100 }
    ]
  },
  {
    name: "WETH -> USDT(UniV3 1bps) -> WETH(UniV3 5bps) [6bps WETH-Base]",
    group: "WETH_USDT",
    decimals: 18,
    minProfit: ethers.parseEther("0.00018"),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH, tokenOut: TOKENS.USDT, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDT, tokenOut: TOKENS.WETH, poolFee: 500 }
    ]
  },
  {
    name: "WETH -> wstETH(UniV3 1bps) -> WETH(UniV3 5bps) [6bps LST]",
    group: "LST_PEG",
    decimals: 18,
    minProfit: ethers.parseEther("0.00018"),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH,   tokenOut: TOKENS.WSTETH, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WSTETH, tokenOut: TOKENS.WETH,   poolFee: 500 }
    ]
  },
  {
    name: "WETH -> weETH(UniV3 1bps) -> WETH(UniV3 5bps) [6bps LRT]",
    group: "LST_PEG",
    decimals: 18,
    minProfit: ethers.parseEther("0.00018"),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WETH,  tokenOut: TOKENS.WEETH, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.WEETH, tokenOut: TOKENS.WETH,  poolFee: 500 }
    ]
  },
  {
    name: "USDC -> USDe(100) -> USDT(100) -> USDC(100) [3bps Ethena Loop]",
    group: "WETH_USDT",
    decimals: 6,
    minProfit: ethers.parseUnits("0.45", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.USDE, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDE, tokenOut: TOKENS.USDT, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDT, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  },
  {
    name: "USDC -> USDT(100) -> USDe(100) -> USDC(100) [3bps Ethena Reverse]",
    group: "WETH_USDT",
    decimals: 6,
    minProfit: ethers.parseUnits("0.45", 6),
    hops: [
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDC, tokenOut: TOKENS.USDT, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDT, tokenOut: TOKENS.USDE, poolFee: 100 },
      { router: UNISWAP_V3_ROUTER, routerType: 0, tokenIn: TOKENS.USDE, tokenOut: TOKENS.USDC, poolFee: 100 }
    ]
  }
];

const ADDRESS_TO_GROUP = new Map([
  ["0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640", "WETH_USDC"],
  ["0xe0554a476a092703abdb3ef35c80e0d76d32939f", "WETH_USDC"],
  ["0x8ad599c3a0ff1de082011efddc58f1908eb6e6d8", "WETH_USDC"],
  ["0xb4e16d0168e52d35cacd2c6185b44281ec28c9dc", "WETH_USDC"],
  ["0x397ff1542f962076d0bfe58ea045ffa2d347aca0", "WETH_USDC"],
  ["0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", "WETH_USDC"],
  ["0x11b815efb8f581194ae79006d24e0d814b7697f6", "WETH_USDT"],
  ["0x4e68ccd3e89f51c3074ca5072bbac773960dfa36", "WETH_USDT"],
  ["0xc7bbec68d12a0d1830360f8ec58fa599ba1b0e9b", "WETH_USDT"],
  ["0x3416cf6c708da44db2624d63ea0aaef7113527c6", "WETH_USDT"],
  ["0xdac17f958d2ee523a2206206994597c13d831ec7", "WETH_USDT"],
  ["0x4c9edd5852cd905f086c759e8383e09bff1e68b3", "WETH_USDT"],
  ["0x109830a1aaad605bbf02a9dfa7b0b92ec2fb7daa", "LST_PEG"],
  ["0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0", "LST_PEG"],
  ["0xcd5fe23c85820f7b72d0926fc9b05b43e359b7ee", "LST_PEG"],
  ["0xae78736cd615f374d3085123a210448e74fc6393", "LST_PEG"],
  ["0xbe9895146f7af43049ca1c1ae358b0541ea49704", "LST_PEG"],
  ["0x4585fe77225b41b697c938b018e2ac67ac5a20c0", "WBTC"],
  ["0xcbcdf9626bc03e24f779434178a73a0b4bad62ed", "WBTC"],
  ["0x2260fac5e5542a773aa44fbcfedf7c193bc2c599", "WBTC"]
]);

const SWAP_V3_TOPIC = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";
const SWAP_V2_TOPIC = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822";

async function waitForTxWithTimeout(txOrPromise, timeoutMs = 45000) {
  const p = typeof txOrPromise.wait === "function" ? txOrPromise.wait() : txOrPromise;
  return Promise.race([
    p,
    new Promise((_, reject) => setTimeout(() => reject(new Error("TX_WAIT_TIMEOUT")), timeoutMs))
  ]);
}

function makeTimedProvider(url, net, timeoutMs = 6000) {
  const req = new ethers.FetchRequest(url);
  req.timeout = timeoutMs;
  return new ethers.JsonRpcProvider(req, net, { staticNetwork: net, batchMaxCount: 6 });
}

async function main() {
  const TRIANGULAR_ARB_ADDRESS = "0x0AD25939E0EeFC477E5E4e9b01A510646c6eA883";

  console.log("==================================================");
  console.log("⚡ ETHEREUM L1 FLASHBOTS v9 + MULTICALL3 MATH & MEV-SHARE SSE");
  console.log("==================================================");

  const scanProviders = SCAN_RPCS.map((url) => makeTimedProvider(url, ETH_NETWORK, 6000));
  const provider = scanProviders[0];
  let rpcIdx = 0;

  const flashbotsProvider = makeTimedProvider("https://rpc.flashbots.net/fast", ETH_NETWORK, 6000);
  const mevBlockerProvider = makeTimedProvider("https://rpc.mevblocker.io/noreverts", ETH_NETWORK, 6000);

  const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  const arbContract = new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, wallet);
  const scanContracts = scanProviders.map(
    (p) => new ethers.Contract(TRIANGULAR_ARB_ADDRESS, TRIANGULAR_ABI, new ethers.Wallet(process.env.PRIVATE_KEY, p))
  );
  const getNextScanContract = () => scanContracts[rpcIdx++ % scanContracts.length];
  const ethUsdFeed = new ethers.Contract(CHAINLINK_ETH_USD, CHAINLINK_ABI, provider);

  const mathEngine = new MulticallMathEngine(scanProviders, 1);

  let cachedBlock = 0;
  let cachedNonce = null;
  let cachedFeeData = null;
  let cachedEthUsd = null;
  let activeRoutes = [];
  const knownRouteKeys = new Set();
  let preSignedByGroup = {};
  let stats = { mcSnapshots: 0, mathSimulations: 0, onChainProbes: 0, rpcErrors: 0, mevEvents: 0, mevBundles: 0 };

  function getTxFees() {
    const priorityFee = cachedFeeData?.maxPriorityFeePerGas
      ? (cachedFeeData.maxPriorityFeePerGas * 150n) / 100n
      : ethers.parseUnits("0.05", "gwei");
    const maxFee = cachedFeeData?.maxFeePerGas
      ? (cachedFeeData.maxFeePerGas * 135n) / 100n + priorityFee
      : ethers.parseUnits("0.5", "gwei");
    return { priorityFee, maxFee };
  }

  function dynamicMinProfit(route) {
    if (!cachedFeeData) return route.minProfit;
    const { maxFee } = getTxFees();
    const gasUnits = route.decimals === 18 ? GAS_BUDGET_WETH_BASE : GAS_BUDGET_USDC_BASE;
    const floorWei = gasUnits * maxFee * GAS_COVERAGE_MULTIPLIER;
    let floor;
    if (route.decimals === 18) {
      floor = floorWei;
    } else {
      if (!cachedEthUsd) return route.minProfit;
      floor = (floorWei * cachedEthUsd) / 10n ** 20n;
    }
    return floor > route.minProfit ? floor : route.minProfit;
  }

  async function rebuildPreSignedBackruns() {
    if (cachedNonce === null || !cachedFeeData || !cachedEthUsd || activeRoutes.length === 0) return;
    const { priorityFee, maxFee } = getTxFees();
    const nextGroups = {};
    for (const r of activeRoutes) {
      if (!r.group) continue;
      const mp = dynamicMinProfit(r);
      if (mp === null) continue;
      const tiers =
        r.decimals === 18
          ? [ethers.parseEther("0.45"), ethers.parseEther("1.50")]
          : [ethers.parseUnits("1100", 6), ethers.parseUnits("3600", 6)];
      for (const loanAmt of tiers) {
        const data = arbContract.interface.encodeFunctionData("executeFlashLoanArbitrage", [{
          hops: r.hops,
          loanAmount: loanAmt,
          minProfit: mp
        }]);
        const rawTx = await wallet.signTransaction({
          to: TRIANGULAR_ARB_ADDRESS,
          data,
          chainId: 1,
          type: 2,
          nonce: cachedNonce,
          gasLimit: 420000n,
          maxFeePerGas: maxFee,
          maxPriorityFeePerGas: priorityFee
        });
        if (!nextGroups[r.group]) nextGroups[r.group] = [];
        nextGroups[r.group].push({ name: r.name, rawTx });
      }
    }
    preSignedByGroup = nextGroups;
  }

  async function refreshTxMeta() {
    try {
      const [blk, n, fd, round] = await waitForTxWithTimeout(
        Promise.all([
          provider.getBlockNumber(),
          provider.getTransactionCount(wallet.address, "pending"),
          provider.getFeeData(),
          ethUsdFeed.latestRoundData().catch(() => null),
          flashbotsProvider.send("eth_chainId", []).catch(() => null),
          mevBlockerProvider.send("eth_chainId", []).catch(() => null)
        ]),
        5000
      );
      if (cachedNonce !== null && n > cachedNonce) {
        console.log(`\n🎉 [MEV-SHARE BUNDLE INCLUDED ON-CHAIN!] Ethereum L1 Block ${blk} | Nonce advanced (${cachedNonce} -> ${n})!`);
      }
      cachedBlock = blk;
      cachedNonce = n;
      cachedFeeData = fd;
      if (round && round.answer > 0n) cachedEthUsd = round.answer;
      await rebuildPreSignedBackruns();
    } catch (e) {}
  }

  async function sendMevShareBundle(targetPendingHash, rawTx) {
    if (!cachedBlock) return;
    const payloadObj = {
      jsonrpc: "2.0",
      id: 1,
      method: "mev_sendBundle",
      params: [{
        version: "v0.1",
        inclusion: {
          block: "0x" + (cachedBlock + 1).toString(16),
          maxBlock: "0x" + (cachedBlock + 3).toString(16)
        },
        body: [
          { hash: targetPendingHash },
          { tx: rawTx, canRevert: false }
        ]
      }]
    };
    const bodyStr = JSON.stringify(payloadObj);
    const sig = `${wallet.address}:${await wallet.signMessage(ethers.id(bodyStr))}`;
    return new Promise((resolve) => {
      const req = https.request(
        "https://relay.flashbots.net",
        {
          method: "POST",
          agent: keepAliveAgent,
          headers: {
            "Content-Type": "application/json",
            "X-Flashbots-Signature": sig
          }
        },
        (res) => {
          let d = "";
          res.on("data", (c) => (d += c));
          res.on("end", () => {
            if (res.statusCode === 200 && d.includes("bundleHash")) {
              stats.mevBundles++;
            }
            resolve();
          });
        }
      );
      req.on("error", () => resolve());
      req.write(bodyStr);
      req.end();
    });
  }

  let lastBundleBurstTs = 0;

  function connectMevShareSse() {
    const req = https.get(
      "https://mev-share.flashbots.net",
      { headers: { Accept: "text/event-stream" } },
      (res) => {
        if (res.statusCode === 200) {
          console.log("✅ Connected to Flashbots MEV-Share Live Orderflow SSE (https://mev-share.flashbots.net)!");
        }
        res.on("data", (chunk) => {
          const lines = chunk.toString().split("\n").filter((l) => l.startsWith("data:"));
          for (const line of lines) {
            const jsonStr = line.slice(5).trim();
            if (!jsonStr || jsonStr === "ping") continue;
            try {
              const ev = JSON.parse(jsonStr);
              stats.mevEvents++;
              if (!ev.hash || !ev.logs || ev.logs.length === 0) continue;

              let matchedGroup = null;
              let isExplicitSwap = false;
              for (const lg of ev.logs) {
                const addr = (lg.address || "").toLowerCase();
                const t0 = (lg.topics && lg.topics[0] || "").toLowerCase();
                if (t0 === SWAP_V3_TOPIC || t0 === SWAP_V2_TOPIC) isExplicitSwap = true;
                const grp = ADDRESS_TO_GROUP.get(addr);
                if (grp) {
                  if (!matchedGroup || grp !== "WETH_USDC") matchedGroup = grp;
                }
              }

              if (matchedGroup && isExplicitSwap && Date.now() - lastBundleBurstTs >= 400) {
                const candidates = preSignedByGroup[matchedGroup] || [];
                if (candidates.length > 0) {
                  lastBundleBurstTs = Date.now();
                  for (const c of candidates) {
                    sendMevShareBundle(ev.hash, c.rawTx).catch(() => {});
                  }
                }
              }
            } catch (e) {}
          }
        });
        res.on("end", () => setTimeout(connectMevShareSse, 2000));
        res.on("error", () => setTimeout(connectMevShareSse, 2000));
      }
    );
    req.on("error", () => setTimeout(connectMevShareSse, 3000));
  }

  await refreshTxMeta();
  setInterval(refreshTxMeta, 10000);

  function routeKey(hops) {
    return hops
      .map((h) => `${h.router.toLowerCase()}-${h.tokenIn.toLowerCase()}-${h.tokenOut.toLowerCase()}-${h.poolFee}-${h.routerType}`)
      .join("|");
  }

  async function verifyAndRegisterRoute(r) {
    const key = routeKey(r.hops);
    if (knownRouteKeys.has(key)) return false;
    const probeLoan = r.decimals === 18 ? ethers.parseEther("0.35") : ethers.parseUnits("800", 6);
    try {
      await getNextScanContract().executeFlashLoanArbitrage.staticCall({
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

  console.log("🔍 [v9 MULTICALL DISCOVERY] Scanning Ethereum L1 UniV3, PancakeV3, SushiV3, UniV2, SushiV2 across 18 tokens...");
  const discovered = await mathEngine.discoverCrossDexRoutes(VENUES, BASE_TOKENS, TOKENS);
  for (const r of discovered) {
    if (activeRoutes.length >= 68) break;
    await verifyAndRegisterRoute(r);
  }

  const totalUniquePools = await mathEngine.indexRoutes(activeRoutes);
  await mathEngine.refreshPoolStates();
  await rebuildPreSignedBackruns();
  connectMevShareSse();

  console.log("Bot Wallet:          ", wallet.address);
  console.log("Arbitrage Contract:  ", TRIANGULAR_ARB_ADDRESS, "(0% Balancer Vault + 70% Coinbase Bribe)");
  console.log(`v9 Engine Active:     ${activeRoutes.length} On-Chain Verified Routes | ${totalUniquePools} Unique Pools via Multicall3`);
  console.log("WETH-Base Optimization: ~245k gas (Zero Extra Bribe Swap!) | ETH/USD:", cachedEthUsd ? `$${(Number(cachedEthUsd) / 1e8).toFixed(2)}` : "n/a");

  let scanCount = 0;
  let isScanning = false;

  async function sendNoRevertDirectBundle(rawTx) {
    if (!cachedBlock) return;
    const payloadObj = {
      jsonrpc: "2.0",
      id: 1,
      method: "mev_sendBundle",
      params: [{
        version: "v0.1",
        inclusion: {
          block: "0x" + (cachedBlock + 1).toString(16),
          maxBlock: "0x" + (cachedBlock + 2).toString(16)
        },
        body: [
          { tx: rawTx, canRevert: false }
        ]
      }]
    };
    const bodyStr = JSON.stringify(payloadObj);
    const sig = `${wallet.address}:${await wallet.signMessage(ethers.id(bodyStr))}`;
    return new Promise((resolve) => {
      const req = https.request(
        "https://relay.flashbots.net",
        {
          method: "POST",
          agent: keepAliveAgent,
          headers: {
            "Content-Type": "application/json",
            "X-Flashbots-Signature": sig
          }
        },
        (res) => {
          res.on("data", () => {});
          res.on("end", () => resolve());
        }
      );
      req.on("error", () => resolve());
      req.write(bodyStr);
      req.end();
    });
  }

  async function executePrivateL1Strike(route, bracketLoans, minProfit, stateSig = "") {
    if (cachedNonce === null || !cachedFeeData) return false;
    const hitTier = await Promise.any(
      bracketLoans.map(async (amt) => {
        const estGas = await arbContract.executeFlashLoanArbitrage.estimateGas({
          hops: route.hops,
          loanAmount: amt,
          minProfit
        });
        return { bestAmount: amt, estGas };
      })
    ).catch(() => null);

    if (!hitTier || hitTier.estGas > 850000n) {
      if (stateSig) mathEngine.markRouteProbed(route, stateSig);
      return false;
    }

    if (!mathEngine.tryAcquireStrikeLock(route.name, 14000, 25000, 8000)) {
      return false;
    }

    let wasBroadcasted = false;
    try {
      const { bestAmount, estGas } = hitTier;
      const unitLabel = route.decimals === 18 ? "WETH" : "USDC";
      console.log(`\n🚨 [PROFITABLE ETHEREUM L1 v9.2 ROUTE] ${route.name}`);
      console.log(
        `   Optimal Loan: ${ethers.formatUnits(bestAmount, route.decimals)} ${unitLabel} | GasEst: ${estGas} | MinProfit: ${ethers.formatUnits(minProfit, route.decimals)} ${unitLabel}`
      );
      console.log(`   🚀 [ZERO-REVERT PRIVATE STRIKE] Dispatching strictly to MEV Blocker /noreverts + Flashbots Bundle (canRevert:false)...`);

      const data = arbContract.interface.encodeFunctionData("executeFlashLoanArbitrage", [{
        hops: route.hops,
        loanAmount: bestAmount,
        minProfit
      }]);
      const { priorityFee, maxFee } = getTxFees();

      const rawTx = await wallet.signTransaction({
        to: TRIANGULAR_ARB_ADDRESS,
        data,
        chainId: 1,
        type: 2,
        nonce: cachedNonce,
        gasLimit: (estGas * 125n) / 100n,
        maxFeePerGas: maxFee,
        maxPriorityFeePerGas: priorityFee
      });
      cachedNonce++;
      wasBroadcasted = true;

      // Broadcast raw tx ONLY to MEV Blocker /noreverts (never flashbots/fast raw tx which lacks canRevert:false) + Flashbots mev_sendBundle with canRevert:false
      sendNoRevertDirectBundle(rawTx).catch(() => {});
      const txResp = await mevBlockerProvider.broadcastTransaction(rawTx);
      console.log(`   ⚡ MEV Blocker /noreverts Private Tx Hash: ${txResp.hash}`);
      const receipt = await waitForTxWithTimeout(provider.waitForTransaction(txResp.hash, 1, 25000), 26000);
      console.log(`   ✅ SUCCESS! Confirmed in Ethereum L1 Block ${receipt.blockNumber}`);
      await refreshTxMeta();
      return true;
    } finally {
      mathEngine.releaseStrikeLock(route.name, wasBroadcasted);
    }
  }

  async function scanLoop() {
    if (isScanning) return;
    isScanning = true;
    try {
      scanCount++;
      const updated = await mathEngine.refreshPoolStates();
      if (updated > 0) stats.mcSnapshots++;

      const { candidates, rankedRoutes, bestDiag } = mathEngine.evaluateAllRoutes(activeRoutes, dynamicMinProfit);
      stats.mathSimulations += activeRoutes.length * 10;

      for (const cand of candidates) {
        try {
          await executePrivateL1Strike(cand.route, cand.bracketLoans, cand.effMinProfit, cand.stateSig);
        } catch (e) {
          await refreshTxMeta();
        }
      }

      const probeList = rankedRoutes
        .filter((item) => !item.alreadyProbed && item.spreadBps >= -0.15)
        .slice(0, 2);

      if (probeList.length > 0) {
        await Promise.all(
          probeList.map(async (item) => {
            const scanner = getNextScanContract();
            try {
              await waitForTxWithTimeout(
                scanner.executeFlashLoanArbitrage.staticCall({
                  hops: item.route.hops,
                  loanAmount: item.optimalLoan,
                  minProfit: item.effMinProfit
                }),
                5000
              );
              stats.onChainProbes++;
              await executePrivateL1Strike(item.route, item.bracketLoans, item.effMinProfit, item.stateSig);
            } catch (e) {
              const m = (e.reason || e.shortMessage || e.message || "").toLowerCase();
              if (m.includes("insufficient profit")) {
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
          `[${new Date().toLocaleTimeString()}] Ethereum L1 v9 Scan #${scanCount} (${activeRoutes.length} routes / ${totalUniquePools} pools | MathSims: ${stats.mathSimulations} | ${diagStr} | MEV-Share: ${stats.mevEvents} ev / ${stats.mevBundles} bundles)`
        );
      }
    } catch (err) {
      stats.rpcErrors++;
    } finally {
      isScanning = false;
    }
  }

  await scanLoop();
  setInterval(scanLoop, 2000);
}

main().catch((e) => {
  console.error("Fatal Ethereum L1 v9 Error:", e);
  process.exit(1);
});
