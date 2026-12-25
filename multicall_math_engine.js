const fs = require("fs");
const os = require("os");
const path = require("path");
const { ethers } = require("ethers");
const { telemetry } = require("./telemetry_ledger");

const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11";
const MULTICALL3_ABI = [
  "function aggregate3(tuple(address target, bool allowFailure, bytes callData)[] calls) view returns (tuple(bool success, bytes returnData)[])"
];

const ROUTER_FACTORY_ABI = ["function factory() view returns (address)"];
const V3_FACTORY_ABI = ["function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)"];
const V2_FACTORY_ABI = ["function getPair(address tokenA, address tokenB) view returns (address)"];
const V3_POOL_ABI = [
  "function liquidity() view returns (uint128)",
  "function fee() view returns (uint24)"
];
const V2_PAIR_ABI = [
  "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)"
];
const ERC20_ABI = [
  "function balanceOf(address account) view returns (uint256)"
];

const routerIface = new ethers.Interface(ROUTER_FACTORY_ABI);
const v3FactoryIface = new ethers.Interface(V3_FACTORY_ABI);
const v2FactoryIface = new ethers.Interface(V2_FACTORY_ABI);
const v3PoolIface = new ethers.Interface(V3_POOL_ABI);
const v2PairIface = new ethers.Interface(V2_PAIR_ABI);
const erc20Iface = new ethers.Interface(ERC20_ABI);

// Selector for slot0(): 0x3850c7bd (UniV3, SushiV3, PancakeV3, Aerodrome/Velodrome Slipstream)
const SLOT0_CALLDATA = "0x3850c7bd";
// Selector for Algebra globalState(): 0xe76c01e4 (Camelot V3, QuickSwap V3: word0 = sqrtPriceX96, word2 = feePpm)
const GLOBAL_STATE_CALLDATA = "0xe76c01e4";
// Selector for Slipstream dynamic fee(): 0xddca3f43
const FEE_CALLDATA = "0xddca3f43";
const LIQUIDITY_CALLDATA = v3PoolIface.encodeFunctionData("liquidity", []);
const GET_RESERVES_CALLDATA = v2PairIface.encodeFunctionData("getReserves", []);

// Zero-RPC Real-Time WebSocket Swap / Sync Event Topics
const V3_SWAP_TOPIC = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";
const CAKE_V3_SWAP_TOPIC = "0x19b47279256b2a23a1665c810c8d55a1758940ee09377d4f8d26497a3577dc83";
const V2_SYNC_TOPIC = "0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1";
const WS_LOG_TOPICS = [V3_SWAP_TOPIC, CAKE_V3_SWAP_TOPIC, V2_SYNC_TOPIC];

const Q96 = 1n << 96n;
const Q192 = 1n << 192n;

// 12-point logarithmic loan grids for continuous optimal trade sizing (Delta x*)
const USDC_LOAN_GRID_L2 = [
  ethers.parseUnits("40", 6),
  ethers.parseUnits("80", 6),
  ethers.parseUnits("150", 6),
  ethers.parseUnits("250", 6),
  ethers.parseUnits("400", 6),
  ethers.parseUnits("650", 6),
  ethers.parseUnits("1000", 6),
  ethers.parseUnits("1600", 6),
  ethers.parseUnits("2500", 6),
  ethers.parseUnits("4000", 6),
  ethers.parseUnits("6500", 6),
  ethers.parseUnits("10000", 6),
  ethers.parseUnits("15000", 6) // v12.1 winning-profile tier (only reachable when getMaxSafeLoan allows it)
];

const WETH_LOAN_GRID_L2 = [
  ethers.parseEther("0.015"),
  ethers.parseEther("0.035"),
  ethers.parseEther("0.07"),
  ethers.parseEther("0.12"),
  ethers.parseEther("0.20"),
  ethers.parseEther("0.35"),
  ethers.parseEther("0.60"),
  ethers.parseEther("1.00"),
  ethers.parseEther("1.75"),
  ethers.parseEther("3.00"),
  ethers.parseEther("5.00") // v12.1 winning-profile tier
];

const USDC_LOAN_GRID_L1 = [
  ethers.parseUnits("400", 6),
  ethers.parseUnits("800", 6),
  ethers.parseUnits("1400", 6),
  ethers.parseUnits("2400", 6),
  ethers.parseUnits("4000", 6),
  ethers.parseUnits("6500", 6),
  ethers.parseUnits("10000", 6),
  ethers.parseUnits("16000", 6),
  ethers.parseUnits("25000", 6)
];

const WETH_LOAN_GRID_L1 = [
  ethers.parseEther("0.18"),
  ethers.parseEther("0.35"),
  ethers.parseEther("0.65"),
  ethers.parseEther("1.10"),
  ethers.parseEther("1.80"),
  ethers.parseEther("3.00"),
  ethers.parseEther("5.00"),
  ethers.parseEther("8.00")
];

const WHYPE_LOAN_GRID_HYPEREVM = [
  ethers.parseEther("1.0"),
  ethers.parseEther("2.0"),
  ethers.parseEther("4.0"),
  ethers.parseEther("7.0"),
  ethers.parseEther("12.0"),
  ethers.parseEther("20.0"),
  ethers.parseEther("35.0"),
  ethers.parseEther("60.0"),
  ethers.parseEther("100.0"),
  ethers.parseEther("160.0")
];

// Known Algebra & Slipstream UniversalPoolAdapter addresses (lowercase)
const ALGEBRA_ROUTERS = new Set([
  "0x2e3168a7d1b083d5cd91ec0aa00c3bcb2d0090bb", // Arbitrum Camelot V3 Adapter
  "0x2a874fa1e329360af95c4cd2b41d8cf5d823926b"  // Polygon QuickSwap V3 Adapter (chainId 137)
]);

const SLIPSTREAM_ROUTERS = new Set([
  "0x3a324215a791dac1beb986a2ea45439dfd405220", // Base Aerodrome Slipstream Adapter
  "0x56f30c247eed4658c2834918d70bdca09aac4c58"  // Optimism Velodrome Slipstream Adapter
]);

const V4_WOOFI_HUBS = {
  42161: "0xd2bd2fbe5a35dfe1143f5c941882f001effd65e4", // Arbitrum UniV4 + WooFi Hub
  8453:  "0xa34a223af708e2c670d9a14cff68b89cc31e7237", // Base UniV4 + WooFi Hub
  137:   "0x2e3168a7d1b083d5cd91ec0aa00c3bcb2d0090bb", // Polygon UniV4 + WooFi Hub
  10:    "0xd195846320dda37a58375e1bcd85c5c394d6f3cf"  // Optimism UniV4 + WooFi Hub
};

class MulticallMathEngine {
  constructor(providers, chainId = 42161) {
    this.providers = Array.isArray(providers) ? providers : [providers];
    this.chainId = chainId;
    this.multicalls = this.providers.map(
      (p) => new ethers.Contract(MULTICALL3_ADDRESS, MULTICALL3_ABI, p)
    );
    this.rpcHealth = this.multicalls.map(() => ({ cooldownUntil: 0, avgLatencyMs: 60 }));
    this.mcIdx = 0;
    this.refreshTick = 0;
    this.routerToFactory = new Map(); // routerLower -> factoryAddress
    this.hopKeyToPool = new Map();    // hopKey -> { address, routerType, fee, token0, token1, isAlgebra, isSlipstream, isSingleton }
    this.poolsByAddress = new Map();  // poolLower -> { address, routerType, fee, swapFeePpm, isAlgebra, isSlipstream, isSingleton, sqrtPriceX96, liquidity, reserve0, reserve1, updatedAt }
    this.probedRouteSigs = new Map(); // routeName -> stateSignature (prevents redundant RPC staticCall when pool prices haven't changed)
    this.routeStrikeCooldowns = new Map(); // routeName -> timestamp ms
    this.lockFilePath = path.join(os.tmpdir(), `algoteknik_strike_lock_${this.chainId}.json`);
    this.lastFeeData = null;
    this.lastBlockBaseFee = 0n;
    this.highestSeenBlock = 0n;
    this.lastBatchCoherent = true;
  }

  _getOrderedMulticallIndices(preferPending = false) {
    const now = Date.now();
    const n = this.multicalls.length;
    const healthy = [];
    const cooled = [];
    for (let i = 0; i < n; i++) {
      if (this.rpcHealth[i].cooldownUntil <= now) healthy.push(i);
      else cooled.push(i);
    }
    this.mcIdx++;
    healthy.sort((a, b) => {
      if (preferPending && this.chainId === 8453) {
        if (a === 0) return -1;
        if (b === 0) return 1;
      }
      const diff = this.rpcHealth[a].avgLatencyMs - this.rpcHealth[b].avgLatencyMs;
      if (Math.abs(diff) <= 35) {
        return ((a + this.mcIdx) % n) - ((b + this.mcIdx) % n);
      }
      return diff;
    });
    return [...healthy, ...cooled];
  }

  _isSingletonRouter(routerAddr) {
    const rLow = routerAddr.toLowerCase();
    return V4_WOOFI_HUBS[this.chainId] === rLow;
  }

  _isAlgebraRouter(routerAddr) {
    const rLow = routerAddr.toLowerCase();
    if (this._isSingletonRouter(rLow)) return false;
    if (this.chainId === 42161 && rLow === "0x2e3168a7d1b083d5cd91ec0aa00c3bcb2d0090bb") return true;
    if (this.chainId === 137 && rLow === "0x2a874fa1e329360af95c4cd2b41d8cf5d823926b") return true;
    return false;
  }

  _isSlipstreamRouter(routerAddr, fee) {
    const rLow = routerAddr.toLowerCase();
    if (this._isSingletonRouter(rLow)) return false;
    if (SLIPSTREAM_ROUTERS.has(rLow)) return true;
    if ((this.chainId === 8453 || this.chainId === 10) && fee > 0 && fee <= 250) return true;
    return false;
  }

  async _chunkedAggregate3(calls, chunkSize = 180, usePending = false, enforceBlockCoherence = false) {
    const allResults = [];
    const preferPending = usePending && this.chainId === 8453;
    const order = this._getOrderedMulticallIndices(preferPending);
    let batchBlock = null;
    this.lastBatchCoherent = true;

    for (let offset = 0; offset < calls.length; offset += chunkSize) {
      const slice = calls.slice(offset, offset + chunkSize);
      const reqCalls = enforceBlockCoherence
        ? [...slice, { target: MULTICALL3_ADDRESS, allowFailure: true, callData: "0x42cbb15c" }]
        : slice;
      let chunkRes = null;
      let chunkBlock = 0n;

      for (const idx of order) {
        const mc = this.multicalls[idx];
        const h = this.rpcHealth[idx];
        const t0 = Date.now();
        try {
          const callPromise = (preferPending && idx === 0)
            ? mc.aggregate3.staticCall(reqCalls, { blockTag: "pending" }).catch(() => mc.aggregate3.staticCall(reqCalls))
            : mc.aggregate3.staticCall(reqCalls);
          const rawRes = await Promise.race([
            callPromise,
            new Promise((_, reject) => setTimeout(() => reject(new Error("MC_RPC_TIMEOUT")), 2200))
          ]);
          if (enforceBlockCoherence && rawRes && rawRes.length === slice.length + 1) {
            const blkEntry = rawRes[rawRes.length - 1];
            if (blkEntry && blkEntry.success && blkEntry.returnData && blkEntry.returnData.length >= 66) {
              chunkBlock = BigInt(blkEntry.returnData.slice(0, 66));
              if (this.highestSeenBlock > 0n && chunkBlock + 2n < this.highestSeenBlock) {
                // Reject lagging load-balancer node (e.g. dRPC stale backend >2 blocks behind)
                h.cooldownUntil = Date.now() + 20000;
                throw new Error(`STALE_RPC_BLOCK_${chunkBlock}_LT_${this.highestSeenBlock}`);
              }
              if (chunkBlock > this.highestSeenBlock) {
                this.highestSeenBlock = chunkBlock;
              }
            }
            chunkRes = rawRes.slice(0, slice.length);
          } else {
            chunkRes = rawRes;
          }
          const elapsed = Date.now() - t0;
          h.avgLatencyMs = Math.round(h.avgLatencyMs * 0.7 + elapsed * 0.3);
          h.cooldownUntil = elapsed > 1400 ? Date.now() + 15000 : 0;
          break;
        } catch (e) {
          h.avgLatencyMs = Math.min(2000, h.avgLatencyMs + 250);
          h.cooldownUntil = Date.now() + 25000;
        }
      }
      if (!chunkRes) {
        chunkRes = slice.map(() => ({ success: false, returnData: "0x" }));
        this.lastBatchCoherent = false;
      } else if (enforceBlockCoherence && chunkBlock > 0n) {
        if (batchBlock === null) {
          batchBlock = chunkBlock;
        } else if (batchBlock !== chunkBlock) {
          // Cross-chunk block mismatch: Pool A and Pool B were read at different block heights!
          this.lastBatchCoherent = false;
        }
      }
      for (const r of chunkRes) allResults.push(r);
    }
    // v11.3: expose the snapshot block so refreshPoolStates() never overwrites a newer WS-applied pool state with an older HTTP snapshot
    allResults.blockNumber = batchBlock !== null && this.lastBatchCoherent ? Number(batchBlock) : 0;
    return allResults;
  }

  hopKey(hop) {
    const rAddr = (hop._origRouter || hop.router).toLowerCase();
    const fee = hop._origFee !== undefined ? hop._origFee : (hop.poolFee & 0x7fffff);
    const t0 = hop.tokenIn.toLowerCase() < hop.tokenOut.toLowerCase() ? hop.tokenIn.toLowerCase() : hop.tokenOut.toLowerCase();
    const t1 = hop.tokenIn.toLowerCase() < hop.tokenOut.toLowerCase() ? hop.tokenOut.toLowerCase() : hop.tokenIn.toLowerCase();
    return `${rAddr}-${hop.routerType}-${t0}-${t1}-${fee}`;
  }

  bindDirectPools(routes) {
    if (this.chainId === 1 || !Array.isArray(routes)) return;
    for (const r of routes) {
      if (!r || !Array.isArray(r.hops)) continue;
      for (const h of r.hops) {
        if (!h._origRouter) h._origRouter = h.router;
        if (h._origFee === undefined) h._origFee = h.poolFee & 0x7fffff;
        const desc = this.hopKeyToPool.get(this.hopKey(h));
        if (desc && desc.address) {
          if (h.routerType === 0) {
            h.router = desc.address;
            h.poolFee = h._splitPct > 0 ? (0x800000 | h._splitPct) : 0;
          } else if (h.routerType === 1) {
            const origR = (h._origRouter || h.router).toLowerCase();
            const v2FeeNum = origR === "0x8cfe327cec66d1c090dd72bd0ff11d690c33a2eb" ? 9975 : 9970;
            h.router = desc.address;
            h.poolFee = h._splitPct > 0 ? (0x800000 | h._splitPct) : v2FeeNum;
          }
        }
      }
    }
  }

  async resolveRouterFactories(routerAddresses) {
    const unknown = routerAddresses
      .map((a) => a.toLowerCase())
      .filter((rLow, i, arr) => !this.routerToFactory.has(rLow) && arr.indexOf(rLow) === i);
    if (unknown.length === 0) return;

    const fCalls = unknown.map((rAddr) => ({
      target: rAddr,
      allowFailure: true,
      callData: routerIface.encodeFunctionData("factory", [])
    }));
    const fRes = await this._chunkedAggregate3(fCalls, 50);
    for (let i = 0; i < unknown.length; i++) {
      if (fRes[i] && fRes[i].success && fRes[i].returnData && fRes[i].returnData.length >= 66) {
        const [fac] = routerIface.decodeFunctionResult("factory", fRes[i].returnData);
        if (fac && fac !== ethers.ZeroAddress) {
          this.routerToFactory.set(unknown[i], fac);
        }
      }
    }
  }

  _registerPoolDescriptor(hopKeyStr, poolAddr, routerType, fee, t0, t1, routerAddr = "", forceAlgebra = false, forceSlipstream = false) {
    const pLow = poolAddr.toLowerCase();
    const isSingleton = routerType === 0 && this._isSingletonRouter(routerAddr);
    const isAlgebra = routerType === 0 && !isSingleton && (forceAlgebra || this._isAlgebraRouter(routerAddr));
    const isSlipstream = routerType === 0 && !isSingleton && !isAlgebra && (forceSlipstream || this._isSlipstreamRouter(routerAddr, fee));
    const defaultSwapFee = isSingleton
      ? (fee === 501 ? 500 : fee)
      : (isSlipstream && !forceSlipstream)
      ? (fee === 1 ? 100 : fee * 5)
      : fee;
    const descriptor = {
      address: poolAddr,
      routerType,
      fee,
      token0: t0.toLowerCase(),
      token1: t1.toLowerCase(),
      isAlgebra,
      isSlipstream,
      isSingleton
    };
    this.hopKeyToPool.set(hopKeyStr, descriptor);
    if (!this.poolsByAddress.has(pLow)) {
      this.poolsByAddress.set(pLow, {
        ...descriptor,
        swapFeePpm: defaultSwapFee,
        sqrtPriceX96: 0n,
        liquidity: 0n,
        reserve0: 0n,
        reserve1: 0n,
        balancesFetched: false,
        updatedAt: 0
      });
    }
  }

  async indexRoutes(routes) {
    const routers = [];
    for (const r of routes) {
      for (const h of r.hops) {
        if (!h._directPool) routers.push(h._origRouter || h.router);
      }
    }
    if (routers.length > 0) {
      await this.resolveRouterFactories(routers);
    }

    const pendingHops = [];
    for (const r of routes) {
      for (const h of r.hops) {
        const key = this.hopKey(h);
        if (!this.hopKeyToPool.has(key)) {
          const aLow = h.tokenIn.toLowerCase();
          const bLow = h.tokenOut.toLowerCase();
          const t0 = aLow < bLow ? aLow : bLow;
          const t1 = aLow < bLow ? bLow : aLow;
          if (h._directPool) {
            const origFee = h._origFee !== undefined ? h._origFee : h.poolFee;
            const origRouter = h._origRouter || h.router;
            this._registerPoolDescriptor(
              key,
              origRouter,
              h.routerType,
              origFee,
              t0,
              t1,
              origRouter,
              Boolean(h._isAlgebra),
              Boolean(h._isSlipstream)
            );
          } else {
            const origRouter = (h._origRouter || h.router).toLowerCase();
            const fac = this.routerToFactory.get(origRouter);
            if (fac && !pendingHops.some((p) => p.key === key)) {
              pendingHops.push({ key, hop: h, factory: fac, t0, t1 });
            }
          }
        } else {
          // Ensure pool descriptor was not evicted from poolsByAddress during incremental discovery
          const existingDesc = this.hopKeyToPool.get(key);
          if (existingDesc && existingDesc.address && !this.poolsByAddress.has(existingDesc.address.toLowerCase())) {
            this._registerPoolDescriptor(
              key,
              existingDesc.address,
              existingDesc.routerType,
              existingDesc.fee,
              existingDesc.token0,
              existingDesc.token1,
              h._origRouter || h.router,
              Boolean(existingDesc.isAlgebra || h._isAlgebra),
              Boolean(existingDesc.isSlipstream || h._isSlipstream)
            );
          }
        }
      }
    }

    if (pendingHops.length > 0) {
      const pCalls = pendingHops.map((item) => {
        const origFee = item.hop._origFee !== undefined ? item.hop._origFee : item.hop.poolFee;
        return {
          target: item.factory,
          allowFailure: true,
          callData:
            item.hop.routerType === 0
              ? v3FactoryIface.encodeFunctionData("getPool", [item.t0, item.t1, origFee])
              : v2FactoryIface.encodeFunctionData("getPair", [item.t0, item.t1])
        };
      });
      const pRes = await this._chunkedAggregate3(pCalls, 110);
      for (let i = 0; i < pendingHops.length; i++) {
        const item = pendingHops[i];
        if (pRes[i] && pRes[i].success && pRes[i].returnData && pRes[i].returnData.length >= 66) {
          const [poolAddr] =
            item.hop.routerType === 0
              ? v3FactoryIface.decodeFunctionResult("getPool", pRes[i].returnData)
              : v2FactoryIface.decodeFunctionResult("getPair", pRes[i].returnData);
          if (poolAddr && poolAddr !== ethers.ZeroAddress) {
            const origFee = item.hop._origFee !== undefined ? item.hop._origFee : item.hop.poolFee;
            const origRouter = item.hop._origRouter || item.hop.router;
            this._registerPoolDescriptor(
              item.key,
              poolAddr,
              item.hop.routerType,
              origFee,
              item.t0,
              item.t1,
              origRouter
            );
          }
        }
      }
    }

    // Keep poolsByAddress strictly synced to all pools referenced by the full activeRoutes list
    const activePoolSet = new Set();
    for (const r of routes) {
      if (!r || !Array.isArray(r.hops)) continue;
      for (const h of r.hops) {
        const desc = this.hopKeyToPool.get(this.hopKey(h));
        if (desc && desc.address) activePoolSet.add(desc.address.toLowerCase());
      }
    }
    for (const pLow of Array.from(this.poolsByAddress.keys())) {
      if (!activePoolSet.has(pLow)) {
        this.poolsByAddress.delete(pLow);
      }
    }

    this.bindDirectPools(routes);
    return this.poolsByAddress.size;
  }

  /**
   * Bulk-discovers all liquid Cross-DEX & Cross-Tier 2-hop and 3-hop arbitrage routes across multiple DEX routers and tokens in chunked Multicall3 batches.
   */
  async discoverCrossDexRoutes(venues, baseTokens, quoteTokensMap) {
    const preExistingPools = new Set(this.poolsByAddress.keys());
    await this.resolveRouterFactories(venues.map((v) => v.address));

    const CORE_SYMS = new Set([
      "WETH", "USDC", "USDCe", "USDbC", "USDT", "DAI", "FRAX", "EURC", "USDS", "USDE",
      "WBTC", "cbBTC", "WSTETH", "wstETH", "WEETH", "weETH", "EZETH", "CBETH", "cbETH", "RETH"
    ]);

    const searchBases = [...baseTokens];
    if (this.chainId === 8453 && quoteTokensMap.VIRTUAL) {
      searchBases.push({
        symbol: "VIRTUAL",
        address: quoteTokensMap.VIRTUAL,
        decimals: 18,
        minProfit: ethers.parseEther("0.05"),
        isBridgeOnly: true
      });
    }

    const queries = [];
    for (const rawBase of searchBases) {
      const base = { ...rawBase, address: rawBase.address.toLowerCase() };
      const baseLow = base.address;
      for (const [quoteSym, rawQuoteAddr] of Object.entries(quoteTokensMap)) {
        const quoteAddr = rawQuoteAddr.toLowerCase();
        if (baseLow === quoteAddr) continue;
        if (base.isBridgeOnly && (quoteSym === "WETH" || quoteSym === "USDC" || quoteSym === "VIRTUAL")) continue;
        const t0 = baseLow < quoteAddr ? baseLow : quoteAddr;
        const t1 = baseLow < quoteAddr ? quoteAddr : baseLow;

        for (const rawVenue of venues) {
          const venue = { ...rawVenue, address: rawVenue.address.toLowerCase() };
          const fac = this.routerToFactory.get(venue.address);
          if (!fac) continue;
          if (venue.routerType === 0) {
            for (const fee of venue.fees || [100, 500, 3000]) {
              if (fee === 25) continue; // WooFi oracle PMM quotes are asymmetric one-way and cannot execute flash-swap hop 0
              queries.push({
                base,
                quoteSym,
                quoteAddr,
                venue,
                fee,
                factory: fac,
                t0,
                t1,
                callData: v3FactoryIface.encodeFunctionData("getPool", [t0, t1, fee])
              });
            }
          } else {
            queries.push({
              base,
              quoteSym,
              quoteAddr,
              venue,
              fee: 0,
              factory: fac,
              t0,
              t1,
              callData: v2FactoryIface.encodeFunctionData("getPair", [t0, t1])
            });
          }
        }
      }
    }

    if (queries.length === 0) return [];
    const poolRes = await this._chunkedAggregate3(
      queries.map((q) => ({ target: q.factory, allowFailure: true, callData: q.callData })),
      110
    );

    const existingPools = [];
    for (let i = 0; i < queries.length; i++) {
      const r = poolRes[i];
      if (!r || !r.success || !r.returnData || r.returnData.length < 66) continue;
      const q = queries[i];
      const [poolAddr] =
        q.venue.routerType === 0
          ? v3FactoryIface.decodeFunctionResult("getPool", r.returnData)
          : v2FactoryIface.decodeFunctionResult("getPair", r.returnData);
      if (poolAddr && poolAddr !== ethers.ZeroAddress) {
        const hk = `${q.venue.address.toLowerCase()}-${q.venue.routerType}-${q.t0.toLowerCase()}-${q.t1.toLowerCase()}-${q.fee}`;
        this._registerPoolDescriptor(hk, poolAddr, q.venue.routerType, q.fee, q.t0, q.t1, q.venue.address);
        existingPools.push({ ...q, poolAddr });
      }
    }

    if (existingPools.length === 0) return [];

    // Fetch live slot0/globalState + liquidity + dynamic fee + reserves for all discovered pools in 1 refresh
    await this.refreshPoolStates();

    // Group active venues by pair `${base.symbol}-${quoteSym}`
    const pairVenues = new Map();
    for (const ep of existingPools) {
      const state = this.poolsByAddress.get(ep.poolAddr.toLowerCase());
      if (!state) continue;
      let isLiquid = false;
      if (ep.venue.routerType === 0) {
        if (state.sqrtPriceX96 > 0n && state.liquidity > 10000n) isLiquid = true;
      } else {
        if (state.reserve0 > 10000n && state.reserve1 > 10000n) isLiquid = true;
      }
      if (!isLiquid) continue;

      const effFeePpm = ep.venue.routerType === 0 ? (state.swapFeePpm || ep.fee) : 3000;
      const pairKey = `${ep.base.symbol}-${ep.quoteSym}`;
      if (!pairVenues.has(pairKey)) pairVenues.set(pairKey, []);
      pairVenues.get(pairKey).push({ ...ep, effFeePpm });
    }

    // 1. Construct all 2-hop Cross-DEX / Cross-Tier loops (<= 65 bps for core, <= 165 bps for Launchpad/Clanker/Meme tokens)
    const discoveredRoutes = [];
    for (const [, list] of pairVenues.entries()) {
      if (list.length < 2) continue;
      if (list[0].base.isBridgeOnly) continue;
      const isLaunchpadQuote = !CORE_SYMS.has(list[0].quoteSym);
      const maxFee2Hop = isLaunchpadQuote ? 165 : 65;

      for (let i = 0; i < list.length; i++) {
        for (let j = 0; j < list.length; j++) {
          if (i === j) continue;
          const a = list[i];
          const b = list[j];
          if (a.fee === 25) continue; // WooFi PMM executes as hop[1+] after V3/V4 FlashSwap
          if (a.poolAddr.toLowerCase() === b.poolAddr.toLowerCase()) continue;

          const feeA = a.effFeePpm;
          const feeB = b.effFeePpm;
          const totalFeeBps = Math.round((feeA + feeB) / 10) / 10;
          if (totalFeeBps > maxFee2Hop) continue;

          const labelA = a.venue.routerType === 0 ? `${a.venue.name} ${(feeA / 100).toFixed(feeA % 100 === 0 ? 0 : 1)}bps` : a.venue.name;
          const labelB = b.venue.routerType === 0 ? `${b.venue.name} ${(feeB / 100).toFixed(feeB % 100 === 0 ? 0 : 1)}bps` : b.venue.name;
          const tag = isLaunchpadQuote && totalFeeBps > 65 ? "[v9-Launchpad]" : "[v9-2Hop]";

          discoveredRoutes.push({
            name: `${tag} ${a.base.symbol} -> ${a.quoteSym}(${labelA}) -> ${a.base.symbol}(${labelB}) [${totalFeeBps}bps]`,
            decimals: a.base.decimals,
            minProfit: a.base.minProfit,
            totalFeeBps,
            isLaunchpad: isLaunchpadQuote && totalFeeBps > 65,
            hops: [
              {
                router: a.venue.address,
                routerType: a.venue.routerType,
                tokenIn: a.base.address,
                tokenOut: a.quoteAddr,
                poolFee: a.fee
              },
              {
                router: b.venue.address,
                routerType: b.venue.routerType,
                tokenIn: a.quoteAddr,
                tokenOut: a.base.address,
                poolFee: b.fee
              }
            ]
          });
        }
      }

      // 1b. Construct Parallel Split-Routing Arbitrage loops ([v9.4-Split]): 100% Buy on Pool A -> Parallel Split Sell across Pool B1 + Pool B2
      if (this.chainId !== 1 && list.length >= 3) {
        const v3Sorted = list
          .filter((p) => p.venue.routerType === 0)
          .sort((x, y) => x.effFeePpm - y.effFeePpm)
          .slice(0, 4);
        if (v3Sorted.length >= 3) {
          const splitTriplets = [
            [v3Sorted[0], v3Sorted[1], v3Sorted[2]],
            [v3Sorted[1], v3Sorted[0], v3Sorted[2]],
            [v3Sorted[2], v3Sorted[0], v3Sorted[1]]
          ];
          if (v3Sorted.length >= 4) {
            splitTriplets.push([v3Sorted[3], v3Sorted[0], v3Sorted[1]]);
          }
          for (const [buyP, s1, s2] of splitTriplets) {
            if (buyP.fee === 25) continue;
            const pBuy = buyP.poolAddr.toLowerCase();
            const pS1 = s1.poolAddr.toLowerCase();
            const pS2 = s2.poolAddr.toLowerCase();
            if (pBuy === pS1 || pBuy === pS2 || pS1 === pS2) continue;

            const avgSellFee = (s1.effFeePpm + s2.effFeePpm) / 2;
            const totalFeeBps = Math.round((buyP.effFeePpm + avgSellFee) / 10) / 10;
            if (totalFeeBps > maxFee2Hop) continue;

            const lBuy = `${buyP.venue.name} ${(buyP.effFeePpm / 100).toFixed(buyP.effFeePpm % 100 === 0 ? 0 : 1)}bps`;
            const lS1 = `${s1.venue.name} ${(s1.effFeePpm / 100).toFixed(s1.effFeePpm % 100 === 0 ? 0 : 1)}bps`;
            const lS2 = `${s2.venue.name} ${(s2.effFeePpm / 100).toFixed(s2.effFeePpm % 100 === 0 ? 0 : 1)}bps`;

            discoveredRoutes.push({
              name: `[v9.4-Split] ${buyP.base.symbol} -> ${buyP.quoteSym}(${lBuy}) -> ${buyP.base.symbol}[${lS1}+${lS2}] [${totalFeeBps}bps]`,
              decimals: buyP.base.decimals,
              minProfit: buyP.base.minProfit,
              totalFeeBps,
              isLaunchpad: isLaunchpadQuote && totalFeeBps > 65,
              isSplitRoute: true,
              hops: [
                {
                  router: buyP.venue.address,
                  routerType: buyP.venue.routerType,
                  tokenIn: buyP.base.address,
                  tokenOut: buyP.quoteAddr,
                  poolFee: buyP.fee
                },
                {
                  router: s1.venue.address,
                  routerType: s1.venue.routerType,
                  tokenIn: buyP.quoteAddr,
                  tokenOut: buyP.base.address,
                  poolFee: s1.fee,
                  _splitPct: 55
                },
                {
                  router: s2.venue.address,
                  routerType: s2.venue.routerType,
                  tokenIn: buyP.quoteAddr,
                  tokenOut: buyP.base.address,
                  poolFee: s2.fee
                }
              ]
            });
          }
        }
      }
    }

    // 2. Construct 3-hop Cross-DEX Triangular loops: Stable-base <-> WETH-base (supports USDC, USDT, USDbC)
    const wethBaseObj = baseTokens.find((b) => b.symbol === "WETH");
    const wethBase = wethBaseObj ? { ...wethBaseObj, address: wethBaseObj.address.toLowerCase() } : null;
    const usdcBaseObj = baseTokens.find((b) => b.symbol === "USDC");
    const usdcBase = usdcBaseObj ? { ...usdcBaseObj, address: usdcBaseObj.address.toLowerCase() } : null;
    const stableBases = baseTokens.filter((b) => b.symbol !== "WETH");

    for (const rawStableBase of stableBases) {
      const stableBase = { ...rawStableBase, address: rawStableBase.address.toLowerCase() };
      const stableWethVenues = (pairVenues.get(`${stableBase.symbol}-WETH`) || [])
        .filter((p) => p.fee !== 25)
        .slice()
        .sort((a, b) => a.effFeePpm - b.effFeePpm)
        .slice(0, 3);

      if (stableWethVenues.length > 0) {
        for (const quoteSym of Object.keys(quoteTokensMap)) {
          if (quoteSym === "WETH" || quoteSym === stableBase.symbol) continue;
          const wethQuoteList = pairVenues.get(`WETH-${quoteSym}`) || [];
          const stableQuoteList = pairVenues.get(`${stableBase.symbol}-${quoteSym}`) || [];
          if (wethQuoteList.length === 0 || stableQuoteList.length === 0) continue;
          const isLaunchpadQuote = !CORE_SYMS.has(quoteSym);
          const maxFee3Hop = isLaunchpadQuote ? 165 : 75;

          for (const sw of stableWethVenues) {
            for (const wq of wethQuoteList) {
              for (const sq of stableQuoteList) {
                const f1 = sw.effFeePpm;
                const f2 = wq.effFeePpm;
                const f3 = sq.effFeePpm;
                const totalFeeBps = Math.round((f1 + f2 + f3) / 10) / 10;
                if (totalFeeBps > maxFee3Hop) continue;

                const l1 = sw.venue.routerType === 0 ? `${sw.venue.name} ${(f1 / 100).toFixed(f1 % 100 === 0 ? 0 : 1)}bps` : sw.venue.name;
                const l2 = wq.venue.routerType === 0 ? `${wq.venue.name} ${(f2 / 100).toFixed(f2 % 100 === 0 ? 0 : 1)}bps` : wq.venue.name;
                const l3 = sq.venue.routerType === 0 ? `${sq.venue.name} ${(f3 / 100).toFixed(f3 % 100 === 0 ? 0 : 1)}bps` : sq.venue.name;
                const isLp = isLaunchpadQuote;
                const tag = isLp ? "[v9-Launchpad]" : "[v9-3Hop]";

                discoveredRoutes.push({
                  name: `${tag} ${stableBase.symbol} -> WETH(${l1}) -> ${quoteSym}(${l2}) -> ${stableBase.symbol}(${l3}) [${totalFeeBps}bps]`,
                  decimals: stableBase.decimals,
                  minProfit: stableBase.minProfit,
                  totalFeeBps,
                  isLaunchpad: isLp,
                  hops: [
                    { router: sw.venue.address, routerType: sw.venue.routerType, tokenIn: stableBase.address, tokenOut: sw.quoteAddr, poolFee: sw.fee },
                    { router: wq.venue.address, routerType: wq.venue.routerType, tokenIn: sw.quoteAddr,       tokenOut: wq.quoteAddr, poolFee: wq.fee },
                    { router: sq.venue.address, routerType: sq.venue.routerType, tokenIn: wq.quoteAddr,       tokenOut: stableBase.address, poolFee: sq.fee }
                  ]
                });

                discoveredRoutes.push({
                  name: `${tag} ${stableBase.symbol} -> ${quoteSym}(${l3}) -> WETH(${l2}) -> ${stableBase.symbol}(${l1}) [${totalFeeBps}bps]`,
                  decimals: stableBase.decimals,
                  minProfit: stableBase.minProfit,
                  totalFeeBps,
                  isLaunchpad: isLp,
                  hops: [
                    { router: sq.venue.address, routerType: sq.venue.routerType, tokenIn: stableBase.address, tokenOut: sq.quoteAddr, poolFee: sq.fee },
                    { router: wq.venue.address, routerType: wq.venue.routerType, tokenIn: sq.quoteAddr,       tokenOut: sw.quoteAddr, poolFee: wq.fee },
                    { router: sw.venue.address, routerType: sw.venue.routerType, tokenIn: sw.quoteAddr,       tokenOut: stableBase.address, poolFee: sw.fee }
                  ]
                });

                if (stableBase.symbol === "USDC" && wethBase) {
                  discoveredRoutes.push({
                    name: `${tag} WETH -> USDC(${l1}) -> ${quoteSym}(${l3}) -> WETH(${l2}) [${totalFeeBps}bps]`,
                    decimals: wethBase.decimals,
                    minProfit: wethBase.minProfit,
                    totalFeeBps,
                    isLaunchpad: isLp,
                    hops: [
                      { router: sw.venue.address, routerType: sw.venue.routerType, tokenIn: sw.quoteAddr,       tokenOut: stableBase.address, poolFee: sw.fee },
                      { router: sq.venue.address, routerType: sq.venue.routerType, tokenIn: stableBase.address, tokenOut: sq.quoteAddr, poolFee: sq.fee },
                      { router: wq.venue.address, routerType: wq.venue.routerType, tokenIn: sq.quoteAddr,       tokenOut: sw.quoteAddr, poolFee: wq.fee }
                    ]
                  });

                  discoveredRoutes.push({
                    name: `${tag} WETH -> ${quoteSym}(${l2}) -> USDC(${l3}) -> WETH(${l1}) [${totalFeeBps}bps]`,
                    decimals: wethBase.decimals,
                    minProfit: wethBase.minProfit,
                    totalFeeBps,
                    isLaunchpad: isLp,
                    hops: [
                      { router: wq.venue.address, routerType: wq.venue.routerType, tokenIn: sw.quoteAddr,       tokenOut: wq.quoteAddr, poolFee: wq.fee },
                      { router: sq.venue.address, routerType: sq.venue.routerType, tokenIn: wq.quoteAddr,       tokenOut: stableBase.address, poolFee: sq.fee },
                      { router: sw.venue.address, routerType: sw.venue.routerType, tokenIn: stableBase.address, tokenOut: sw.quoteAddr, poolFee: sw.fee }
                    ]
                  });
                }
              }
            }
          }
        }
      }
    }

    // 3. Construct Base Launchpad Bridge 3-Hop Loops through VIRTUAL (WETH/USDC <-> VIRTUAL <-> Graduated AI/Meme Token)
    if (this.chainId === 8453 && quoteTokensMap.VIRTUAL) {
      const wethVirtVenues = (pairVenues.get("WETH-VIRTUAL") || [])
        .slice()
        .sort((a, b) => a.effFeePpm - b.effFeePpm)
        .slice(0, 3);
      const usdcVirtVenues = (pairVenues.get("USDC-VIRTUAL") || [])
        .slice()
        .sort((a, b) => a.effFeePpm - b.effFeePpm)
        .slice(0, 2);

      for (const quoteSym of Object.keys(quoteTokensMap)) {
        if (quoteSym === "WETH" || quoteSym === "USDC" || quoteSym === "VIRTUAL") continue;
        const virtQuoteList = pairVenues.get(`VIRTUAL-${quoteSym}`) || [];
        if (virtQuoteList.length === 0) continue;

        const wethQuoteList = pairVenues.get(`WETH-${quoteSym}`) || [];
        const usdcQuoteList = pairVenues.get(`USDC-${quoteSym}`) || [];

        if (wethBase && wethVirtVenues.length > 0 && wethQuoteList.length > 0) {
          for (const wv of wethVirtVenues) {
            for (const vq of virtQuoteList) {
              for (const wq of wethQuoteList) {
                const f1 = wv.effFeePpm;
                const f2 = vq.effFeePpm;
                const f3 = wq.effFeePpm;
                const totalFeeBps = Math.round((f1 + f2 + f3) / 10) / 10;
                if (totalFeeBps > 195) continue;

                const l1 = wv.venue.routerType === 0 ? `${wv.venue.name} ${(f1 / 100).toFixed(f1 % 100 === 0 ? 0 : 1)}bps` : wv.venue.name;
                const l2 = vq.venue.routerType === 0 ? `${vq.venue.name} ${(f2 / 100).toFixed(f2 % 100 === 0 ? 0 : 1)}bps` : vq.venue.name;
                const l3 = wq.venue.routerType === 0 ? `${wq.venue.name} ${(f3 / 100).toFixed(f3 % 100 === 0 ? 0 : 1)}bps` : wq.venue.name;

                discoveredRoutes.push({
                  name: `[v9-Launchpad] WETH -> VIRTUAL(${l1}) -> ${quoteSym}(${l2}) -> WETH(${l3}) [${totalFeeBps}bps]`,
                  decimals: wethBase.decimals,
                  minProfit: wethBase.minProfit,
                  totalFeeBps,
                  isLaunchpad: true,
                  hops: [
                    { router: wv.venue.address, routerType: wv.venue.routerType, tokenIn: wethBase.address, tokenOut: wv.quoteAddr, poolFee: wv.fee },
                    { router: vq.venue.address, routerType: vq.venue.routerType, tokenIn: wv.quoteAddr,     tokenOut: vq.quoteAddr, poolFee: vq.fee },
                    { router: wq.venue.address, routerType: wq.venue.routerType, tokenIn: vq.quoteAddr,     tokenOut: wethBase.address, poolFee: wq.fee }
                  ]
                });

                discoveredRoutes.push({
                  name: `[v9-Launchpad] WETH -> ${quoteSym}(${l3}) -> VIRTUAL(${l2}) -> WETH(${l1}) [${totalFeeBps}bps]`,
                  decimals: wethBase.decimals,
                  minProfit: wethBase.minProfit,
                  totalFeeBps,
                  isLaunchpad: true,
                  hops: [
                    { router: wq.venue.address, routerType: wq.venue.routerType, tokenIn: wethBase.address, tokenOut: vq.quoteAddr, poolFee: wq.fee },
                    { router: vq.venue.address, routerType: vq.venue.routerType, tokenIn: vq.quoteAddr,     tokenOut: wv.quoteAddr, poolFee: vq.fee },
                    { router: wv.venue.address, routerType: wv.venue.routerType, tokenIn: wv.quoteAddr,     tokenOut: wethBase.address, poolFee: wv.fee }
                  ]
                });
              }
            }
          }
        }

        if (usdcBase && usdcVirtVenues.length > 0 && usdcQuoteList.length > 0) {
          for (const uv of usdcVirtVenues) {
            for (const vq of virtQuoteList) {
              for (const uq of usdcQuoteList) {
                const f1 = uv.effFeePpm;
                const f2 = vq.effFeePpm;
                const f3 = uq.effFeePpm;
                const totalFeeBps = Math.round((f1 + f2 + f3) / 10) / 10;
                if (totalFeeBps > 195) continue;

                const l1 = uv.venue.routerType === 0 ? `${uv.venue.name} ${(f1 / 100).toFixed(f1 % 100 === 0 ? 0 : 1)}bps` : uv.venue.name;
                const l2 = vq.venue.routerType === 0 ? `${vq.venue.name} ${(f2 / 100).toFixed(f2 % 100 === 0 ? 0 : 1)}bps` : vq.venue.name;
                const l3 = uq.venue.routerType === 0 ? `${uq.venue.name} ${(f3 / 100).toFixed(f3 % 100 === 0 ? 0 : 1)}bps` : uq.venue.name;

                discoveredRoutes.push({
                  name: `[v9-Launchpad] USDC -> VIRTUAL(${l1}) -> ${quoteSym}(${l2}) -> USDC(${l3}) [${totalFeeBps}bps]`,
                  decimals: usdcBase.decimals,
                  minProfit: usdcBase.minProfit,
                  totalFeeBps,
                  isLaunchpad: true,
                  hops: [
                    { router: uv.venue.address, routerType: uv.venue.routerType, tokenIn: usdcBase.address, tokenOut: uv.quoteAddr, poolFee: uv.fee },
                    { router: vq.venue.address, routerType: vq.venue.routerType, tokenIn: uv.quoteAddr,     tokenOut: vq.quoteAddr, poolFee: vq.fee },
                    { router: uq.venue.address, routerType: uq.venue.routerType, tokenIn: vq.quoteAddr,     tokenOut: usdcBase.address, poolFee: uq.fee }
                  ]
                });

                discoveredRoutes.push({
                  name: `[v9-Launchpad] USDC -> ${quoteSym}(${l3}) -> VIRTUAL(${l2}) -> USDC(${l1}) [${totalFeeBps}bps]`,
                  decimals: usdcBase.decimals,
                  minProfit: usdcBase.minProfit,
                  totalFeeBps,
                  isLaunchpad: true,
                  hops: [
                    { router: uq.venue.address, routerType: uq.venue.routerType, tokenIn: usdcBase.address, tokenOut: vq.quoteAddr, poolFee: uq.fee },
                    { router: vq.venue.address, routerType: vq.venue.routerType, tokenIn: vq.quoteAddr,     tokenOut: uv.quoteAddr, poolFee: vq.fee },
                    { router: uv.venue.address, routerType: uv.venue.routerType, tokenIn: uv.quoteAddr,     tokenOut: usdcBase.address, poolFee: uv.fee }
                  ]
                });
              }
            }
          }
        }
      }
    }

    // Filter out any dust/illiquid/one-sided-tick pools by requiring both forward and reverse round-trip retention
    const liquidRoutes = [];
    for (const r of discoveredRoutes) {
      const isHighFee = r.isLaunchpad || r.totalFeeBps > 65;
      const probeAmt = isHighFee
        ? (r.decimals === 18 ? ethers.parseEther("0.04") : ethers.parseUnits("100", 6))
        : (r.decimals === 18 ? ethers.parseEther("0.15") : ethers.parseUnits("250", 6));
      const out = this.simulateRoute(r, probeAmt);
      let revOut = 0n;
      if (!r.isSplitRoute) {
        const revRoute = { hops: r.hops.slice().reverse().map((h) => ({ ...h, tokenIn: h.tokenOut, tokenOut: h.tokenIn })) };
        revOut = this.simulateRoute(revRoute, probeAmt);
      } else {
        const revRoute = {
          isSplitRoute: true,
          hops: [
            { ...r.hops[1], tokenIn: r.hops[1].tokenOut, tokenOut: r.hops[1].tokenIn, _splitPct: 55 },
            { ...r.hops[2], tokenIn: r.hops[2].tokenOut, tokenOut: r.hops[2].tokenIn },
            { ...r.hops[0], tokenIn: r.hops[0].tokenOut, tokenOut: r.hops[0].tokenIn }
          ]
        };
        revOut = this.simulateRoute(revRoute, probeAmt);
      }
      const minRet = isHighFee ? 958n : 980n;
      const minRevRet = isHighFee ? 955n : 978n;
      const maxRet = isHighFee ? 1030n : 1015n;
      if (
        out >= (probeAmt * minRet) / 1000n &&
        out <= (probeAmt * maxRet) / 1000n &&
        revOut >= (probeAmt * minRevRet) / 1000n &&
        revOut <= (probeAmt * maxRet) / 1000n
      ) {
        const netBps = Number(((out - probeAmt) * 1000000n) / probeAmt) / 100;
        r.initialSpreadBps = netBps;
        liquidRoutes.push(r);
      }
    }

    // Remove only newly queried unused dust pools from this.poolsByAddress while preserving all pre-existing active pools!
    const usedPoolAddresses = new Set();
    for (const r of liquidRoutes) {
      for (const h of r.hops) {
        const desc = this.hopKeyToPool.get(this.hopKey(h));
        if (desc) usedPoolAddresses.add(desc.address.toLowerCase());
      }
    }
    for (const pLow of Array.from(this.poolsByAddress.keys())) {
      if (!usedPoolAddresses.has(pLow) && !preExistingPools.has(pLow)) {
        this.poolsByAddress.delete(pLow);
      }
    }

    // Rank Core 2-Hop, Parallel Split-Routes, Core 3-Hop, and Launchpad routes separately and interleave
    const scoreFn = (x, y) => (y.initialSpreadBps - y.totalFeeBps * 0.15) - (x.initialSpreadBps - x.totalFeeBps * 0.15);
    const twoHop = liquidRoutes.filter((r) => !r.isLaunchpad && !r.isSplitRoute && r.hops.length === 2).sort(scoreFn);
    const splitRoutes = liquidRoutes.filter((r) => r.isSplitRoute).sort(scoreFn);
    const threeHop = liquidRoutes.filter((r) => !r.isLaunchpad && !r.isSplitRoute && r.hops.length >= 3).sort(scoreFn);
    const launchpad = liquidRoutes.filter((r) => r.isLaunchpad && !r.isSplitRoute).sort(scoreFn);
    const balanced = [];
    let i2 = 0;
    let iS = 0;
    let i3 = 0;
    let iL = 0;
    while (i2 < twoHop.length || iS < splitRoutes.length || i3 < threeHop.length || iL < launchpad.length) {
      if (i2 < twoHop.length) balanced.push(twoHop[i2++]);
      if (i2 < twoHop.length) balanced.push(twoHop[i2++]);
      if (iS < splitRoutes.length) balanced.push(splitRoutes[iS++]);
      if (i3 < threeHop.length) balanced.push(threeHop[i3++]);
      if (iL < launchpad.length) balanced.push(launchpad[iL++]);
    }
    this.bindDirectPools(balanced);
    return balanced;
  }

  // Fetches live slot0/globalState + liquidity + physical ERC20 reserves + dynamic fee (V3/Slipstream/Algebra) and getReserves (V2) in ONE Multicall3 RPC request
  async refreshPoolStates() {
    const pools = Array.from(this.poolsByAddress.values());
    if (pools.length === 0) return 0;

    this.refreshTick++;
    const includeLiq = this.refreshTick % 20 === 1;
    if (this.refreshTick % 5 === 1 && this.providers[0]) {
      this.providers[0]
        .getFeeData()
        .then((fd) => {
          if (fd) {
            this.lastFeeData = fd;
            if (fd.maxFeePerGas || fd.gasPrice) {
              this.lastBlockBaseFee = BigInt(fd.maxFeePerGas || fd.gasPrice);
            }
          }
        })
        .catch(() => {});
    }

    const calls = [];
    const callMap = [];
    for (const p of pools) {
      if (p.routerType === 0) {
        if (p.isAlgebra) {
          calls.push({ target: p.address, allowFailure: true, callData: GLOBAL_STATE_CALLDATA });
          callMap.push({ pool: p, kind: "globalState" });
          if (this.chainId === 999 && (includeLiq || !p.swapFeeFetched)) {
            calls.push({ target: p.address, allowFailure: true, callData: FEE_CALLDATA });
            callMap.push({ pool: p, kind: "fee" });
          }
        } else {
          calls.push({ target: p.address, allowFailure: true, callData: SLOT0_CALLDATA });
          callMap.push({ pool: p, kind: "slot0" });
          if (p.isSlipstream || (this.chainId === 999 && (includeLiq || !p.swapFeeFetched))) {
            calls.push({ target: p.address, allowFailure: true, callData: FEE_CALLDATA });
            callMap.push({ pool: p, kind: "fee" });
          }
        }
        if (includeLiq || p.liquidity <= 0n || !p.balancesFetched) {
          calls.push({ target: p.address, allowFailure: true, callData: LIQUIDITY_CALLDATA });
          callMap.push({ pool: p, kind: "liquidity" });
          if (!p.isSingleton) {
            calls.push({
              target: p.token0,
              allowFailure: true,
              callData: erc20Iface.encodeFunctionData("balanceOf", [p.address])
            });
            callMap.push({ pool: p, kind: "bal0" });
            calls.push({
              target: p.token1,
              allowFailure: true,
              callData: erc20Iface.encodeFunctionData("balanceOf", [p.address])
            });
            callMap.push({ pool: p, kind: "bal1" });
          }
        }
      } else {
        calls.push({ target: p.address, allowFailure: true, callData: GET_RESERVES_CALLDATA });
        callMap.push({ pool: p, kind: "reserves" });
      }
    }

    const reqStartAt = Date.now();
    const enforceCoherence = calls.length <= 220 && this.refreshTick > 2;
    const results = await this._chunkedAggregate3(calls, 220, true, enforceCoherence);
    if (enforceCoherence && !this.lastBatchCoherent) {
      // Abort state update when a single-batch live scan failed RPC coherence
      return 0;
    }

    const now = Date.now();
    let updatedCount = 0;
    const httpBlock = results.blockNumber || 0;
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (!r || !r.success || !r.returnData || r.returnData.length < 66) continue;
      const { pool, kind } = callMap[i];
      const isStateKind = kind === "slot0" || kind === "globalState" || kind === "liquidity" || kind === "reserves";
      if (isStateKind) {
        if (httpBlock > 0 && (pool.stateBlock || 0) > 0) {
          // v11.3 Block-ordered state: a lagging HTTP node (rpc.hyperliquid.xyz runs ~1 block behind the dRPC WS tip)
          // must NEVER roll a pool back to a pre-swap price -> that created phantom arbs (tx 0x808644de, 0x660bfece, 0x43d34ac0).
          if (httpBlock < pool.stateBlock) {
            this.httpStaleSkips = (this.httpStaleSkips || 0) + 1;
            continue;
          }
        } else if ((pool.lastWsUpdateAt || 0) > reqStartAt) {
          // Preserve fresher 0-ms WebSocket Swap/Sync state that arrived while HTTP Multicall3 was in flight
          continue;
        }
        if (httpBlock > 0 && kind !== "liquidity") {
          pool.stateBlock = httpBlock;
          pool.stateLogIndex = 1e9; // end-of-block snapshot supersedes every log of that block
        }
      }
      if (kind === "slot0") {
        const word0 = BigInt(r.returnData.slice(0, 66));
        if (word0 > 0n) {
          pool.sqrtPriceX96 = word0;
          if (r.returnData.length >= 130) {
            const newTick = Number(BigInt.asIntN(24, BigInt("0x" + r.returnData.slice(66, 130))));
            if (typeof pool.tick === "number") {
              const delta = Math.abs(newTick - pool.tick);
              pool.lastTickDelta = delta;
              if (delta > 0) {
                pool.lastMovedTick = this.refreshTick;
              }
            }
            pool.tick = newTick;
          }
          pool.updatedAt = now;
          updatedCount++;
        }
      } else if (kind === "globalState") {
        const word0 = BigInt(r.returnData.slice(0, 66));
        if (word0 > 0n) {
          pool.sqrtPriceX96 = word0;
          if (r.returnData.length >= 130) {
            const newTick = Number(BigInt.asIntN(24, BigInt("0x" + r.returnData.slice(66, 130))));
            if (typeof pool.tick === "number") {
              const delta = Math.abs(newTick - pool.tick);
              pool.lastTickDelta = delta;
              if (delta > 0) {
                pool.lastMovedTick = this.refreshTick;
              }
            }
            pool.tick = newTick;
          }
          if (r.returnData.length >= 194) {
            const feeVal = Number(BigInt("0x" + r.returnData.slice(130, 194)));
            if (feeVal > 0 && feeVal <= 50000) {
              pool.swapFeePpm = pool.swapFeeFetched ? Math.max(pool.swapFeePpm || 0, feeVal) : feeVal;
              if (this.refreshTick >= 2) pool.swapFeeFetched = true;
            }
          }
          pool.updatedAt = now;
          updatedCount++;
        }
      } else if (kind === "fee") {
        const feeVal = Number(BigInt(r.returnData.slice(0, 66)));
        if (feeVal > 0 && feeVal <= 50000) {
          pool.swapFeePpm = pool.isAlgebra ? Math.max(pool.swapFeePpm || 0, feeVal) : feeVal;
          pool.swapFeeFetched = true;
        }
      } else if (kind === "liquidity") {
        const [liq] = v3PoolIface.decodeFunctionResult("liquidity", r.returnData);
        pool.liquidity = BigInt(liq);
      } else if (kind === "bal0") {
        pool.reserve0 = BigInt(r.returnData.slice(0, 66));
      } else if (kind === "bal1") {
        pool.reserve1 = BigInt(r.returnData.slice(0, 66));
        pool.balancesFetched = true;
      } else if (kind === "reserves") {
        const [r0, r1] = v2PairIface.decodeFunctionResult("getReserves", r.returnData);
        const newR0 = BigInt(r0);
        if (pool.reserve0 > 0n && pool.reserve0 !== newR0) {
          pool.lastMovedTick = this.refreshTick;
        }
        pool.reserve0 = newR0;
        pool.reserve1 = BigInt(r1);
        pool.updatedAt = now;
        updatedCount++;
      }
    }
    return updatedCount;
  }

  getRouteStateSig(route) {
    let sig = "";
    for (const h of route.hops) {
      const desc = this.hopKeyToPool.get(this.hopKey(h));
      if (!desc) return "";
      const st = this.poolsByAddress.get(desc.address.toLowerCase());
      if (!st) return "";
      sig += `${st.routerType === 0 ? st.sqrtPriceX96 : st.reserve0}:`;
    }
    return sig;
  }

  /**
   * 0-ms Zero-RPC WebSocket Swap / Sync Log Ingestion:
   * Decodes (sqrtPriceX96, liquidity, tick) or V2 (reserve0, reserve1) directly from the WS event log in <0.02ms without HTTP Multicall3!
   */
  ingestSwapOrSyncLog(log) {
    if (!log || !log.address || !log.data) return false;
    if (log.removed === true) return false; // reorged-out log
    const pLow = log.address.toLowerCase();
    const pool = this.poolsByAddress.get(pLow);
    if (!pool || pool.isSingleton) return false;

    // v11.3 Block-ordered ingestion: drop logs older than the pool's current state (late/duplicate WS delivery)
    let logBlock = 0;
    let logIdx = 0;
    try {
      logBlock = log.blockNumber ? Number(BigInt(log.blockNumber)) : 0;
      logIdx = log.logIndex ? Number(BigInt(log.logIndex)) : 0;
    } catch (_) {}
    if (logBlock > 0) {
      const sb = pool.stateBlock || 0;
      const sl = pool.stateLogIndex === undefined ? -1 : pool.stateLogIndex;
      if (logBlock < sb || (logBlock === sb && logIdx <= sl)) {
        this.wsStaleLogs = (this.wsStaleLogs || 0) + 1;
        return false;
      }
      if (BigInt(logBlock) > this.highestSeenBlock) this.highestSeenBlock = BigInt(logBlock);
    }
    const markState = () => {
      if (logBlock > 0) {
        pool.stateBlock = logBlock;
        pool.stateLogIndex = logIdx;
      }
    };

    const topic0 = (log.topics && log.topics[0] ? log.topics[0] : "").toLowerCase();
    const data = log.data;

    if (pool.routerType === 0 && (topic0 === V3_SWAP_TOPIC || topic0 === CAKE_V3_SWAP_TOPIC) && data.length >= 322) {
      try {
        const newSqrtP = BigInt("0x" + data.slice(130, 194));
        const newLiq = BigInt("0x" + data.slice(194, 258));
        const newTick = Number(BigInt.asIntN(24, BigInt("0x" + data.slice(258, 322))));
        if (newSqrtP > 1000n && newLiq > 0n && newTick >= -887272 && newTick <= 887272) {
          this.refreshTick++;
          const prevTick = typeof pool.tick === "number" ? pool.tick : newTick;
          const delta = Math.abs(newTick - prevTick);
          pool.lastTickDelta = delta > 0 ? delta : 1;
          pool.lastMovedTick = this.refreshTick;
          pool.sqrtPriceX96 = newSqrtP;
          pool.liquidity = newLiq;
          pool.tick = newTick;
          pool.updatedAt = Date.now();
          pool.lastWsUpdateAt = pool.updatedAt;
          markState();
          // v12.1 whale telemetry: signed swap amounts (pool perspective) for USD-size detection in the scanner
          pool.lastSwapAmount0 = BigInt.asIntN(256, BigInt("0x" + data.slice(2, 66)));
          pool.lastSwapAmount1 = BigInt.asIntN(256, BigInt("0x" + data.slice(66, 130)));
          this.wsLogsIngested = (this.wsLogsIngested || 0) + 1;
          return true;
        }
      } catch (_) {}
      return false;
    }

    if (pool.routerType === 1 && topic0 === V2_SYNC_TOPIC && data.length >= 130) {
      try {
        const newR0 = BigInt("0x" + data.slice(2, 66));
        const newR1 = BigInt("0x" + data.slice(66, 130));
        if (newR0 > 0n && newR1 > 0n) {
          this.refreshTick++;
          pool.lastTickDelta = 2;
          pool.lastMovedTick = this.refreshTick;
          pool.reserve0 = newR0;
          pool.reserve1 = newR1;
          pool.updatedAt = Date.now();
          pool.lastWsUpdateAt = pool.updatedAt;
          markState();
          this.wsLogsIngested = (this.wsLogsIngested || 0) + 1;
          return true;
        }
      } catch (_) {}
      return false;
    }

    return false;
  }

  /**
   * O(1) Pre-Filtered WebSocket Frame Parser:
   * Skips JSON.parse for unrelated pool logs in 0.002ms; immediately updates RAM state when a watched pool emits Swap/Sync.
   */
  ingestWsFrame(str) {
    if (!str || !str.includes('"eth_subscription"')) {
      return { isNewHead: false, updatedPool: false, blockHex: null };
    }
    if (str.includes('"address":"0x')) {
      const idx = str.indexOf('"address":"0x');
      const addrLow = str.slice(idx + 11, idx + 53).toLowerCase();
      if (!this.poolsByAddress.has(addrLow)) {
        return { isNewHead: false, updatedPool: false, blockHex: null };
      }
      try {
        const msg = JSON.parse(str);
        const log = msg && msg.params && msg.params.result;
        const ok = this.ingestSwapOrSyncLog(log);
        return { isNewHead: false, updatedPool: ok, poolAddr: addrLow, blockHex: (log && log.blockNumber) || null };
      } catch (_) {
        return { isNewHead: false, updatedPool: false, blockHex: null };
      }
    }
    const numMatch = str.match(/"number":"(0x[0-9a-fA-F]+)"/);
    return { isNewHead: true, updatedPool: false, blockHex: numMatch ? numMatch[1] : null };
  }

  markRouteProbed(route, sig = null) {
    const s = sig || this.getRouteStateSig(route);
    if (s) this.probedRouteSigs.set(route.name, s);
  }

  simulateHop(hop, amountIn) {
    if (amountIn <= 0n) return 0n;
    const key = this.hopKey(hop);
    const desc = this.hopKeyToPool.get(key);
    if (!desc) return 0n;
    const state = this.poolsByAddress.get(desc.address.toLowerCase());
    if (!state) return 0n;

    const isZeroForOne = hop.tokenIn.toLowerCase() === state.token0;

    if (hop.routerType === 0) {
      const Q = state.sqrtPriceX96;
      const L = state.liquidity;
      if (Q <= 0n || L <= 0n) return 0n;

      const origFee = hop._origFee !== undefined ? hop._origFee : hop.poolFee;
      if (state.isSingleton && origFee === 25) {
        return 0n; // WooFi oracle PMM quotes are asymmetric one-way; cannot be modeled as a V3 tick
      }
      let feePpm = BigInt(state.swapFeePpm || origFee);
      if (state.isSingleton && origFee === 501) {
        feePpm = 500n;
      }
      if (state.isSlipstream) {
        // Aerodrome/Velodrome Slipstream pools have dynamic volatility fees that can spike intra-block.
        // Apply a 15% safety cushion (+10 ppm minimum) so we never simulate on a stale lower fee.
        feePpm = (feePpm * 115n) / 100n + 10n;
      }
      const amountInEff = (amountIn * (1000000n - feePpm)) / 1000000n;
      if (amountInEff <= 0n) return 0n;

      // Active-tick boundary depth guard: single-tick linear formula is only valid while swap stays within active tick depth.
      // In thin/launchpad pools with S >= 10, crossing tick boundaries hits empty liquidity and creates severe slippage cliffs.
      if (state.tick !== undefined && origFee > 100) {
        const S = state.tickSpacing || (origFee === 500 ? 10 : origFee === 2500 ? 50 : origFee === 3000 ? 60 : 200);
        if (S >= 10) {
          const lowerTick = Math.floor(state.tick / S) * S;
          if (isZeroForOne) {
            let dt = state.tick - lowerTick;
            if (dt <= 0) dt = S;
            const maxDeltaX = (L * Q96 * BigInt(dt)) / (Q * 20000n);
            if (amountInEff > maxDeltaX * 2n) return 0n;
          } else {
            let dt = (lowerTick + S) - state.tick;
            if (dt <= 0) dt = S;
            const maxDeltaY = (L * Q * BigInt(dt)) / (Q96 * 20000n);
            if (amountInEff > maxDeltaY * 2n) return 0n;
          }
        }
      }

      let out = 0n;
      // Active-tick depth guard: reject single-tick linear approximation if swap moves sqrtPriceX96 by >0.8% (prevents slippage blowout)
      if (isZeroForOne) {
        const impactNum = amountInEff * Q;
        const capDen = L * Q96;
        if (impactNum * 125n > capDen) return 0n;
        const num = L * impactNum * Q;
        const den = Q96 * (capDen + impactNum);
        out = den > 0n ? num / den : 0n;
      } else {
        const impactNum = amountInEff * Q96;
        const capDen = L * Q;
        if (impactNum * 125n > capDen) return 0n;
        const num = L * amountInEff * Q192;
        const den = L * Q * Q + amountInEff * Q * Q96;
        out = den > 0n ? num / den : 0n;
      }
      if (out <= 0n) return 0n;

      // Physical ERC20 token balance guard: eliminates one-sided / edge-of-tick V3 illusions (e.g. L1 CBETH 1bps & Arb WEETH 1bps)
      const rOut = isZeroForOne ? state.reserve1 : state.reserve0;
      if (state.balancesFetched && (rOut <= 0n || out * 100n > rOut * 45n)) return 0n;
      return out;
    } else {
      const rIn = isZeroForOne ? state.reserve0 : state.reserve1;
      const rOut = isZeroForOne ? state.reserve1 : state.reserve0;
      if (rIn <= 0n || rOut <= 0n) return 0n;

      const origR = (hop._origRouter || hop.router || "").toLowerCase();
      const feeNum = origR === "0x8cfe327cec66d1c090dd72bd0ff11d690c33a2eb" ? 9975n : 9970n;
      const amountInWithFee = amountIn * feeNum;
      const num = amountInWithFee * rOut;
      const den = rIn * 10000n + amountInWithFee;
      return den > 0n ? num / den : 0n;
    }
  }

  simulateRoute(route, loanAmount) {
    let cur = loanAmount;
    const hops = route.hops;
    for (let i = 0; i < hops.length; i++) {
      const hop = hops[i];
      const isSplit = (hop._splitPct && hop._splitPct > 0) || (hop.poolFee & 0x800000) !== 0;
      if (isSplit && i + 1 < hops.length) {
        const nextHop = hops[i + 1];
        let bestOut = 0n;
        let bestPct = hop._splitPct || (hop.poolFee & 0xff) || 55;
        for (const pct of [30, 45, 55, 70]) {
          const part1 = (cur * BigInt(pct)) / 100n;
          const part2 = cur - part1;
          const out1 = this.simulateHop(hop, part1);
          const out2 = this.simulateHop(nextHop, part2);
          if (out1 > 0n && out2 > 0n && out1 + out2 > bestOut) {
            bestOut = out1 + out2;
            bestPct = pct;
          }
        }
        if (bestOut <= 0n) return 0n;
        hop._splitPct = bestPct;
        if ((hop.poolFee & 0x800000) !== 0 || hop._origRouter) {
          hop.poolFee = 0x800000 | bestPct;
        }
        cur = bestOut;
        i++; // skip nextHop as it was executed in parallel
      } else {
        cur = this.simulateHop(hop, cur);
        if (cur <= 0n) return 0n;
      }
    }
    return cur;
  }

  getLoanGrid(decimals) {
    if (this.chainId === 1) {
      return decimals === 18 ? WETH_LOAN_GRID_L1 : USDC_LOAN_GRID_L1;
    }
    if (this.chainId === 999 && decimals === 18) {
      return WHYPE_LOAN_GRID_HYPEREVM;
    }
    return decimals === 18 ? WETH_LOAN_GRID_L2 : USDC_LOAN_GRID_L2;
  }

  // Liquidity-Aware Sizing: Caps loan size dynamically to pool depth to prevent price impact blowout
  getMaxSafeLoan(route) {
    const isHyper18 = this.chainId === 999 && route && route.decimals === 18;
    if (!route || !route.hops || route.hops.length === 0) {
      return isHyper18 ? 4000000000000000000n : route.decimals === 18 ? 100000000000000000n : 250000000n;
    }
    // Launchpad / Meme pool hard ceiling: never borrow oversized amounts against shallow token pools
    if (route.isLaunchpad) {
      return isHyper18 ? 12000000000000000000n : route.decimals === 18 ? 200000000000000000n : 500000000n;
    }

    let maxAllowed = isHyper18 ? 100000000000000000000n : route.decimals === 18 ? 1750000000000000000n : 4000000000n;
    // v12.1 Winning profile (deep UniV3 5bps majors on Arbitrum): the only profitable strike used 8,000 USDC -> allow up to 15k USDC / 6 WETH
    // (still bounded below by the 3%-of-hop0-reserve depth guard)
    if (route.winProfile && this.chainId === 42161) {
      maxAllowed = route.decimals === 18 ? 6000000000000000000n : 15000000000n;
    }

    for (let i = 0; i < route.hops.length; i++) {
      const h = route.hops[i];
      const desc = this.hopKeyToPool.get(this.hopKey(h));
      if (!desc) continue;
      const st = this.poolsByAddress.get(desc.address.toLowerCase());
      if (!st) continue;

      const isZeroForOne = h.tokenIn.toLowerCase() === st.token0;

      if (h.routerType === 0) {
        // V3 Pool: if balances fetched, restrict input to max 3% of pool reserve for Hop 0
        const rIn = isZeroForOne ? st.reserve0 : st.reserve1;
        if (st.balancesFetched && rIn > 0n && i === 0) {
          const safeIn = (rIn * 30n) / 1000n;
          if (safeIn > 0n && safeIn < maxAllowed) maxAllowed = safeIn;
        } else if (!st.balancesFetched && st.liquidity > 0n && st.liquidity < 2000000000000000n) {
          // Ultra-shallow V3 pool (L < 2e15): cap trade size ONLY when real token balances are unknown.
          // v12.1: raw L is decimal-dependent (WBTC 8d / USDC 6d pools show L~1e13 while holding $10M+), so this heuristic
          // wrongly capped the winning USDC>WETH>WBTC triangle at 250 USDC. Fetched balances + simulateHop's 45%-of-reserve guard cover depth.
          const shallowCap = isHyper18 ? 4000000000000000000n : route.decimals === 18 ? 100000000000000000n : 250000000n;
          if (shallowCap < maxAllowed) maxAllowed = shallowCap;
        }
      } else {
        // V2 Pool: max 2.5% of reserveIn for Hop 0
        const rIn = isZeroForOne ? st.reserve0 : st.reserve1;
        if (rIn > 0n && i === 0) {
          const safeIn = (rIn * 25n) / 1000n;
          if (safeIn > 0n && safeIn < maxAllowed) maxAllowed = safeIn;
        }
      }
    }

    const minFloor = isHyper18 ? 1000000000000000000n : route.decimals === 18 ? 15000000000000000n : 40000000n;
    return maxAllowed > minFloor ? maxAllowed : minFloor;
  }

  readSharedStrikeState() {
    try {
      if (!fs.existsSync(this.lockFilePath)) {
        return { inFlightUntil: 0, chainCooldownUntil: 0, routeCooldowns: {} };
      }
      const raw = fs.readFileSync(this.lockFilePath, "utf8");
      const parsed = JSON.parse(raw);
      return {
        inFlightUntil: Number(parsed.inFlightUntil || 0),
        chainCooldownUntil: Number(parsed.chainCooldownUntil || 0),
        routeCooldowns: parsed.routeCooldowns || {}
      };
    } catch (e) {
      return { inFlightUntil: 0, chainCooldownUntil: 0, routeCooldowns: {} };
    }
  }

  writeSharedStrikeState(state) {
    try {
      const now = Date.now();
      const cleaned = {};
      if (state.routeCooldowns) {
        for (const [k, exp] of Object.entries(state.routeCooldowns)) {
          if (Number(exp) > now) cleaned[k] = Number(exp);
        }
      }
      const payload = JSON.stringify({
        inFlightUntil: state.inFlightUntil || 0,
        chainCooldownUntil: state.chainCooldownUntil || 0,
        routeCooldowns: cleaned
      });
      fs.writeFileSync(this.lockFilePath, payload, "utf8");
    } catch (e) {}
  }

  tryAcquireStrikeLock(routeName, inFlightMs = 8000, routeCooldownMs = 12000, chainCooldownMs = 1500) {
    const now = Date.now();
    const localExp = this.routeStrikeCooldowns.get(routeName) || 0;
    if (localExp > now) return false;

    const state = this.readSharedStrikeState();
    if (state.inFlightUntil > now || state.chainCooldownUntil > now) {
      return false;
    }
    if (state.routeCooldowns && Number(state.routeCooldowns[routeName] || 0) > now) {
      this.routeStrikeCooldowns.set(routeName, Number(state.routeCooldowns[routeName]));
      return false;
    }

    state.inFlightUntil = now + inFlightMs;
    if (!state.routeCooldowns) state.routeCooldowns = {};
    state.routeCooldowns[routeName] = now + routeCooldownMs;
    this.routeStrikeCooldowns.set(routeName, now + routeCooldownMs);
    this.writeSharedStrikeState(state);
    return true;
  }

  releaseStrikeLock(routeName, wasBroadcasted = true) {
    const now = Date.now();
    const state = this.readSharedStrikeState();
    state.inFlightUntil = 0;
    if (wasBroadcasted) {
      state.chainCooldownUntil = now + 1500;
      if (!state.routeCooldowns) state.routeCooldowns = {};
      state.routeCooldowns[routeName] = now + 15000;
      this.routeStrikeCooldowns.set(routeName, now + 15000);
    } else {
      state.chainCooldownUntil = 0;
      if (!state.routeCooldowns) state.routeCooldowns = {};
      state.routeCooldowns[routeName] = now + 2500;
      this.routeStrikeCooldowns.set(routeName, now + 2500);
    }
    this.writeSharedStrikeState(state);
  }

  // v11.2: Live native-token USD price (HyperEVM HYPE) derived from the deepest in-RAM WHYPE/stable V3 pool (5s cache).
  // Replaces the stale $65 constant that under-priced gas by ~20% when HYPE traded at ~$81.
  getNativeUsd() {
    if (this.chainId !== 999) return this.chainId === 137 ? 0.2 : 2450;
    const now = Date.now();
    if (this._nativeUsdCache && now - this._nativeUsdCache.at < 5000) return this._nativeUsdCache.v;
    const WHYPE = "0x5555555555555555555555555555555555555555";
    const STABLES = new Set(["0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb", "0xb88339cb7199b77e23db6e890353e22632ba630f"]);
    let best = null;
    let bestL = 0n;
    for (const p of this.poolsByAddress.values()) {
      if (p.routerType !== 0 || p.isSingleton || !p.sqrtPriceX96 || !p.liquidity) continue;
      if ((p.token0 || "").toLowerCase() !== WHYPE || !STABLES.has((p.token1 || "").toLowerCase())) continue;
      if (p.liquidity > bestL) {
        bestL = p.liquidity;
        best = p;
      }
    }
    let v = this._nativeUsdCache ? this._nativeUsdCache.v : 65;
    if (best) {
      const q = Number(best.sqrtPriceX96) / 2 ** 96;
      const px = q * q * 1e12;
      if (px > 1 && px < 10000) v = px;
    }
    this._nativeUsdCache = { v, at: now };
    return v;
  }

  // Calibrated Low-Cost Top-of-Block Priority Fee Calculator with Dynamic Profit Bribe Scaling & Launchpad Turbo
  getTopOfBlockGasFees(cachedFeeData, loanAmount = 0n, decimals = 6, expectedProfitUsd = 0, isLaunchpad = false) {
    if (cachedFeeData) {
      this.lastFeeData = cachedFeeData;
      if (cachedFeeData.maxFeePerGas || cachedFeeData.gasPrice) {
        this.lastBlockBaseFee = BigInt(cachedFeeData.maxFeePerGas || cachedFeeData.gasPrice);
      }
    }
    const feeSource = cachedFeeData || this.lastFeeData || null;
    const isLargeLoan =
      loanAmount > 0n &&
      (decimals === 18
        ? loanAmount >= (this.chainId === 999 ? 10000000000000000000n : 250000000000000000n)
        : loanAmount >= 600000000n);

    if (this.chainId === 8453) {
      // Base OP-Stack PGA: 0.035 Gwei standard, 0.065 Gwei for large loans, 0.120 Gwei for Launchpad tokens
      const floorPrio = isLaunchpad ? 120000000n : isLargeLoan ? 65000000n : 35000000n;
      const netPrio = feeSource && feeSource.maxPriorityFeePerGas ? (feeSource.maxPriorityFeePerGas * 155n) / 100n : floorPrio;
      let dynBribePerGas = 0n;
      if (expectedProfitUsd > 0.10) {
        // Allocate 62% of expected profit for Launchpads, 55% for standard routes to win idx 1 PGA
        const bribeShare = isLaunchpad ? 0.62 : 0.55;
        const bribeUsd = expectedProfitUsd * bribeShare;
        const bribeWei = BigInt(Math.floor((bribeUsd / 2450) * 1e18));
        dynBribePerGas = bribeWei / 260000n;
      }
      const rawPrio = (netPrio > floorPrio ? netPrio : floorPrio) + dynBribePerGas;
      let dynamicCap = isLaunchpad ? 1500000000n : 850000000n;
      if (expectedProfitUsd >= 0.30) {
        const profitBribeCap = BigInt(Math.min(8000000000, Math.floor(((expectedProfitUsd * 0.60) / 2450) * 1e18 / 260000)));
        dynamicCap = profitBribeCap > dynamicCap ? profitBribeCap : dynamicCap;
      }
      const maxPriorityFeePerGas = rawPrio > dynamicCap ? dynamicCap : rawPrio;
      const fallbackBase = this.lastBlockBaseFee > 0n ? this.lastBlockBaseFee : 15000000n;
      const rawBase =
        feeSource && (feeSource.maxFeePerGas || feeSource.gasPrice)
          ? (BigInt(feeSource.maxFeePerGas || feeSource.gasPrice) * 130n) / 100n
          : (fallbackBase * 130n) / 100n;
      const maxFeePerGas = rawBase + maxPriorityFeePerGas;
      return { maxFeePerGas, maxPriorityFeePerGas };
    }

    if (this.chainId === 10) {
      // Optimism OP-Stack PGA: 0.030 Gwei standard, 0.060 Gwei for large loans, 0.110 Gwei for Launchpad
      const floorPrio = isLaunchpad ? 110000000n : isLargeLoan ? 60000000n : 30000000n;
      const netPrio = feeSource && feeSource.maxPriorityFeePerGas ? (feeSource.maxPriorityFeePerGas * 155n) / 100n : floorPrio;
      let dynBribePerGas = 0n;
      if (expectedProfitUsd > 0.10) {
        const bribeShare = isLaunchpad ? 0.62 : 0.55;
        const bribeUsd = expectedProfitUsd * bribeShare;
        const bribeWei = BigInt(Math.floor((bribeUsd / 2450) * 1e18));
        dynBribePerGas = bribeWei / 260000n;
      }
      const rawPrio = (netPrio > floorPrio ? netPrio : floorPrio) + dynBribePerGas;
      let dynamicCap = isLaunchpad ? 1200000000n : 750000000n;
      if (expectedProfitUsd >= 0.30) {
        const profitBribeCap = BigInt(Math.min(6000000000, Math.floor(((expectedProfitUsd * 0.60) / 2450) * 1e18 / 260000)));
        dynamicCap = profitBribeCap > dynamicCap ? profitBribeCap : dynamicCap;
      }
      const maxPriorityFeePerGas = rawPrio > dynamicCap ? dynamicCap : rawPrio;
      const fallbackBase = this.lastBlockBaseFee > 0n ? this.lastBlockBaseFee : 10000000n;
      const rawBase =
        feeSource && (feeSource.maxFeePerGas || feeSource.gasPrice)
          ? (BigInt(feeSource.maxFeePerGas || feeSource.gasPrice) * 130n) / 100n
          : (fallbackBase * 130n) / 100n;
      const maxFeePerGas = rawBase + maxPriorityFeePerGas;
      return { maxFeePerGas, maxPriorityFeePerGas };
    }

    if (this.chainId === 137) {
      // Polygon Bor PGA: 50 Gwei baseline floor, 70 Gwei for large loans, 100 Gwei for Launchpad
      const floorPrio = isLaunchpad
        ? 100000000000n
        : isLargeLoan
        ? 70000000000n
        : 50000000000n;
      const rawPrio = feeSource && feeSource.maxPriorityFeePerGas ? (feeSource.maxPriorityFeePerGas * 155n) / 100n : floorPrio;
      let dynBribePerGas = 0n;
      if (expectedProfitUsd > 0.10) {
        const bribeShare = isLaunchpad ? 0.58 : 0.50;
        const bribeUsd = expectedProfitUsd * bribeShare;
        const bribeWei = BigInt(Math.floor((bribeUsd / 0.35) * 1e18));
        dynBribePerGas = bribeWei / 280000n;
      }
      const withBribe = (rawPrio > floorPrio ? rawPrio : floorPrio) + dynBribePerGas;
      const maxCap = isLaunchpad ? 600000000000n : 450000000000n;
      const maxPriorityFeePerGas = withBribe > maxCap ? maxCap : withBribe;
      const rawBase = feeSource && feeSource.maxFeePerGas ? (feeSource.maxFeePerGas * 135n) / 100n : 65000000000n;
      const basePerGas = rawBase > 35000000000n ? rawBase : 35000000000n;
      const cappedBase = basePerGas > 500000000000n ? 500000000000n : basePerGas;
      const maxFeePerGas = cappedBase + maxPriorityFeePerGas;
      return { maxFeePerGas, maxPriorityFeePerGas };
    }

    if (this.chainId === 1) {
      const floorPrio = 100000000n;
      let dynBribePerGas = 0n;
      if (expectedProfitUsd > 10.0) {
        const bribeUsd = expectedProfitUsd * 0.30;
        const bribeWei = BigInt(Math.floor((bribeUsd / 2450) * 1e18));
        dynBribePerGas = bribeWei / 300000n;
      }
      const maxPriorityFeePerGas = feeSource && feeSource.maxPriorityFeePerGas
        ? (feeSource.maxPriorityFeePerGas * 150n) / 100n + dynBribePerGas
        : floorPrio + dynBribePerGas;
      const maxFeePerGas = feeSource && feeSource.maxFeePerGas
        ? (feeSource.maxFeePerGas * 135n) / 100n + maxPriorityFeePerGas
        : 500000000n + maxPriorityFeePerGas;
      return { maxFeePerGas, maxPriorityFeePerGas };
    }

    if (this.chainId === 999) {
      // HyperEVM (Chain ID 999) PGA Top-of-Block (idx 1) Bidding:
      // Stage 1 abort uses only 34,123 gas (~$0.01 at 10 Gwei), so we bid 58-65% of expected profit up to 35 Gwei!
      const floorPrio = isLaunchpad ? 650000000n : isLargeLoan ? 450000000n : 350000000n;
      const netPrio = feeSource && feeSource.maxPriorityFeePerGas ? (feeSource.maxPriorityFeePerGas * 165n) / 100n : floorPrio;
      let dynBribePerGas = 0n;
      if (expectedProfitUsd > 0.05) {
        const bribeShare = isLaunchpad ? 0.65 : 0.58;
        const bribeUsd = expectedProfitUsd * bribeShare;
        const bribeWei = BigInt(Math.floor((bribeUsd / this.getNativeUsd()) * 1e18));
        dynBribePerGas = bribeWei / 240000n;
      }
      const rawPrio = (netPrio > floorPrio ? netPrio : floorPrio) + dynBribePerGas;
      const dynamicCap = expectedProfitUsd >= 0.45 ? 35000000000n : 15000000000n;
      const maxPriorityFeePerGas = rawPrio > dynamicCap ? dynamicCap : rawPrio;
      const fallbackBase = this.lastBlockBaseFee > 0n ? this.lastBlockBaseFee : 150000000n;
      const rawBase =
        feeSource && (feeSource.maxFeePerGas || feeSource.gasPrice)
          ? (BigInt(feeSource.maxFeePerGas || feeSource.gasPrice) * 135n) / 100n
          : (fallbackBase * 135n) / 100n;
      const maxFeePerGas = rawBase + maxPriorityFeePerGas;
      return { maxFeePerGas, maxPriorityFeePerGas };
    }

    // Arbitrum (42161) Nitro FCFS sequencer: ordering is by ARRIVAL, a priority fee does NOT buy position but IS charged.
    // v12.2: tx 0x241d7268 landed at idx 1 yet paid 1.5 Gwei tip (72x base fee) -> $1.23 for a revert instead of ~$0.02.
    // The Oct 14 win paid base fee only (0.023 Gwei). => zero tip on Arbitrum.
    const rawBase = feeSource && feeSource.maxFeePerGas ? (feeSource.maxFeePerGas * 135n) / 100n : 90000000n;
    return { maxFeePerGas: rawBase, maxPriorityFeePerGas: 0n };
  }

  // Ensures minProfit is always >= 2.2x the actual Top-of-Block gas fee (including 420k gas + OP-Stack L1 Data/Blob buffer for UniV4/WooFi/Split routes)
  enforceActualGasProfitFloor(route, baseEffMinProfit, cachedFeeData = null) {
    if (this.chainId === 1) return baseEffMinProfit;
    const activeFeeData = cachedFeeData || this.lastFeeData || null;
    const refLoan = route.bestLoan || route.loanAmount || 0n;
    const isLp = Boolean(route.isLaunchpad || (route.name && route.name.includes("Launchpad")));
    const { maxFeePerGas } = this.getTopOfBlockGasFees(activeFeeData, refLoan, route.decimals, 0, isLp);
    const hasSingletonOrSplit =
      route.isSplitRoute ||
      (route.name && route.name.includes("UniV4")) ||
      route.hops.some((h) => this._isSingletonRouter(h._origRouter || h.router));
    const estGasUnits = hasSingletonOrSplit ? 420000n : route.hops.length <= 2 ? 250000n : 340000n;
    const isOpStack = this.chainId === 8453 || this.chainId === 10;
    const l1DataBufferWei = isOpStack ? (hasSingletonOrSplit ? 1600000000000n : 900000000000n) : 0n;
    const minProfitWei = (estGasUnits * maxFeePerGas * 22n) / 10n + l1DataBufferWei;

    if (route.decimals === 18) {
      if (this.chainId === 137) {
        const wethFloor = (minProfitWei * 20n) / 240000n;
        return wethFloor > baseEffMinProfit ? wethFloor : baseEffMinProfit;
      }
      return minProfitWei > baseEffMinProfit ? minProfitWei : baseEffMinProfit;
    }
    const nativeUsdE6 = this.chainId === 137 ? 200000n : this.chainId === 999 ? BigInt(Math.round(this.getNativeUsd() * 1e6)) : 2450n * 1000000n;
    const minProfitUsdc = (minProfitWei * nativeUsdE6) / 10n ** 18n;
    return minProfitUsdc > baseEffMinProfit ? minProfitUsdc : baseEffMinProfit;
  }

  // Evaluates all routes across the 12-point logarithmic grid + midpoint refinement in <0.1ms
  evaluateAllRoutes(routes, dynamicMinProfitFn, cachedFeeData = null) {
    if (cachedFeeData) this.lastFeeData = cachedFeeData;
    const candidates = [];
    const rankedRoutes = [];
    let bestDiag = null;
    let bestSpreadBps = -999999;

    const now = Date.now();
    const sharedState = this.readSharedStrikeState();
    const chainLocked = sharedState.inFlightUntil > now || sharedState.chainCooldownUntil > now;

    for (const route of routes) {
      const rawEffMinProfit = dynamicMinProfitFn(route);
      if (rawEffMinProfit === null || rawEffMinProfit === undefined) continue;
      let effMinProfit = this.enforceActualGasProfitFloor(route, rawEffMinProfit, cachedFeeData);

      const stateSig = this.getRouteStateSig(route);
      const localCooldownExp = this.routeStrikeCooldowns.get(route.name) || 0;
      const sharedCooldownExp = Number((sharedState.routeCooldowns && sharedState.routeCooldowns[route.name]) || 0);
      const onStrikeCooldown = chainLocked || localCooldownExp > now || sharedCooldownExp > now;
      const alreadyProbed = onStrikeCooldown || (stateSig !== "" && this.probedRouteSigs.get(route.name) === stateSig);

      const maxSafeLoan = this.getMaxSafeLoan(route);
      const rawGrid = this.getLoanGrid(route.decimals);
      const grid = rawGrid.filter((loan) => loan <= maxSafeLoan);
      if (grid.length === 0) grid.push(rawGrid[0]);
      let bestLoan = grid[1] || grid[0];
      let bestNet = -(10n ** 30n);
      let bestIdx = 1;
      let routeMaxBps = -999999;
      let best0RttLoan = 0n;
      let best0RttNet = 0n;

      const check0RttTier = (loan, net) => {
        if (net <= 0n || loan <= 0n) return;
        const isLargeTier =
          route.decimals === 18
            ? loan >= (this.chainId === 999 ? 12000000000000000000n : 350000000000000000n)
            : loan >= 800000000n;
        const tierExcessBps = route.winProfile && this.chainId === 42161 ? 15n : route.hops.length <= 2 ? (isLargeTier ? 45n : 30n) : 60n;
        const tierMinProfit = this.enforceActualGasProfitFloor({ ...route, bestLoan: loan }, rawEffMinProfit, cachedFeeData);
        const tierExcess = (loan * tierExcessBps) / 100000n;
        if (net * 100n >= tierMinProfit * 150n && net >= tierMinProfit + tierExcess && net > best0RttNet) {
          best0RttNet = net;
          best0RttLoan = loan;
        }
      };

      for (let i = 0; i < grid.length; i++) {
        const loan = grid[i];
        const out = this.simulateRoute(route, loan);
        if (out <= 0n) continue;
        const net = out - loan;
        const bps = Number((net * 1000000n) / loan) / 100;
        if (bps > routeMaxBps) routeMaxBps = bps;

        if (net > bestNet) {
          bestNet = net;
          bestLoan = loan;
          bestIdx = i;
        }
        if (net > 0n) check0RttTier(loan, net);
        // Exclude routes that already failed on-chain staticCall on this exact stateSig when bps > 0
        if (i >= 1 && i <= 5 && bps > bestSpreadBps && !(alreadyProbed && bps > 0)) {
          bestSpreadBps = bps;
          bestDiag = {
            routeName: route.name,
            spreadBps: bps,
            loanAmount: loan,
            netDiff: net,
            decimals: route.decimals
          };
        }
        // Concave AMM pruning: if spread at small tier (i=1) is worse than -1.2 bps, larger sizes cannot be profitable
        if (i === 1 && routeMaxBps < -1.2) break;
      }

      // Golden-section midpoint refinement around bestIdx (only when near break-even or positive)
      if (routeMaxBps >= -1.2) {
        const refineCandidates = [];
        if (bestIdx > 0) refineCandidates.push((grid[bestIdx - 1] + bestLoan) / 2n);
        if (bestIdx < grid.length - 1) refineCandidates.push((bestLoan + grid[bestIdx + 1]) / 2n);
        for (const refLoan of refineCandidates) {
          const out = this.simulateRoute(route, refLoan);
          if (out > 0n) {
            const net = out - refLoan;
            if (net > bestNet) {
              bestNet = net;
              bestLoan = refLoan;
            }
            if (net > 0n) check0RttTier(refLoan, net);
          }
        }
      }

      if (route.isSplitRoute && bestLoan > 0n) {
        this.simulateRoute(route, bestLoan);
      }

      // Re-evaluate profit floor using the actual optimal loan size (captures isLargeLoan priority fee step-up)
      effMinProfit = this.enforceActualGasProfitFloor({ ...route, bestLoan }, rawEffMinProfit, cachedFeeData);

      let hop0IsImpulse = true;
      let impulseScore = 0;
      let pairPoolKey = route.name;
      if (route.hops.length === 2 && !route.isSplitRoute) {
        const d0 = this.hopKeyToPool.get(this.hopKey(route.hops[0]));
        const d1 = this.hopKeyToPool.get(this.hopKey(route.hops[1]));
        const p0 = d0 ? this.poolsByAddress.get(d0.address.toLowerCase()) : null;
        const p1 = d1 ? this.poolsByAddress.get(d1.address.toLowerCase()) : null;
        if (p0 && p1) {
          pairPoolKey = [p0.address.toLowerCase(), p1.address.toLowerCase()].sort().join("|");
          const p0Dyn = Boolean(p0.isSlipstream || p0.isAlgebra);
          const p1Dyn = Boolean(p1.isSlipstream || p1.isAlgebra);
          const rm0 = p0.lastMovedTick || 0;
          const rm1 = p1.lastMovedTick || 0;
          if (p0.isSingleton && !p1.isSingleton) {
            hop0IsImpulse = false;
          } else if (!p0.isSingleton && p1.isSingleton) {
            hop0IsImpulse = true;
          } else if (this.chainId === 999 && rm0 !== rm1) {
            // v11.2 HyperEVM: Ramses/Hybra "isSlipstream" is only a dynamic-fee label. The pool that MOVED (pushed by a whale swap)
            // is the one competitors revert first, so it MUST sit at Hop 0 where Stage 1 tick guard aborts in ~34k gas.
            // (tx 0x62e40335: static Ramses was forced to Hop 0, moved ProjectX at Hop 1 -> full 276k gas revert.)
            hop0IsImpulse = rm0 > rm1;
          } else if (p0Dyn !== p1Dyn) {
            // Always place Slipstream/Algebra (AeroCL, VeloCL, KittenAlg2, CamelotV3, QuickV3) at Hop 0
            // so Stage 1 (<36k gas tick check) and Stage 2 (minHop0Out) guard the dynamic/volatile pool!
            hop0IsImpulse = p0Dyn;
          } else {
            const m0 = p0.lastMovedTick || 0;
            const m1 = p1.lastMovedTick || 0;
            if (m0 !== m1) {
              hop0IsImpulse = m0 > m1;
            } else {
              const dt0 = p0.lastTickDelta || 0;
              const dt1 = p1.lastTickDelta || 0;
              if (dt0 !== dt1) {
                hop0IsImpulse = dt0 > dt1;
              } else {
                const f0 = p0.swapFeePpm || 0;
                const f1 = p1.swapFeePpm || 0;
                hop0IsImpulse = f0 !== f1 ? f0 > f1 : p0.address.toLowerCase() < p1.address.toLowerCase();
              }
            }
          }
        }
      } else if (route.isSplitRoute) {
        hop0IsImpulse = false;
      } else if (route.winProfile && route.hops.length >= 3) {
        // v12.1: 3-hop winning-profile triangles -> prefer the rotation whose Hop 0 pool moved most recently
        // (Oct 14 win: whale hit UniV3 WETH/USDC 5bps, our Hop 0 was exactly that pool, so Stage 1 guarded it).
        const ps = route.hops.map((h) => {
          const d = this.hopKeyToPool.get(this.hopKey(h));
          return d ? this.poolsByAddress.get(d.address.toLowerCase()) : null;
        });
        if (ps.every(Boolean)) {
          pairPoolKey = "tri|" + ps.map((p) => p.address.toLowerCase()).sort().join("|");
          const moved = ps.map((p) => p.lastMovedTick || 0);
          impulseScore = moved[0] - Math.max(...moved); // 0 = Hop 0 is the freshest mover
        }
      }

      if (bestNet > -(10n ** 29n)) {
        rankedRoutes.push({
          route,
          optimalLoan: bestLoan,
          bracketLoans: [
            bestLoan,
            (bestLoan * 65n) / 100n,
            (bestLoan * 140n) / 100n
          ],
          simNetProfit: bestNet,
          spreadBps: routeMaxBps,
          effMinProfit,
          stateSig,
          alreadyProbed,
          hop0IsImpulse,
          pairPoolKey,
          forcePreFlightEstimate: !hop0IsImpulse || route.hops.length >= 3
        });
      }

      // Cushion Spread Threshold:
      // 2-hop routes need >= 4.5 bps net margin
      // 3-hop routes need >= 8.5 bps net margin
      // Launchpad routes need >= 15.0 bps net margin
      // Split routes need >= 6.0 bps net margin
      let minSpreadCushionBps = route.hops.length <= 2 ? 4.5 : 8.5;
      if (route.isLaunchpad) minSpreadCushionBps = 15.0;
      if (route.isSplitRoute) minSpreadCushionBps = Math.max(minSpreadCushionBps, 6.0);
      // v12.1 Winning profile (Arbitrum deep UniV3 5bps majors): simulator is exact for these pools; the only win netted 3.46 bps
      // on 8,000 USDC and the old 8.5 bps 3-hop cushion would have rejected it.
      const winProfileArb = Boolean(route.winProfile && this.chainId === 42161);
      if (winProfileArb) minSpreadCushionBps = route.hops.length <= 2 ? 2.0 : 2.5;

      const hasSpreadCushion = routeMaxBps >= minSpreadCushionBps;

      // Pure Excess Profit Margin check:
      // Simulated profit must exceed effMinProfit by at least a size-relative margin (3.0 bps for 2-hop standard, 4.5 bps for large 2-hop, 6.0 bps for 3-hop)
      // to avoid striking paper-thin arbs that revert from 1-tick micro-slippage.
      const isLargeTrade =
        bestLoan > 0n &&
        (route.decimals === 18
          ? bestLoan >= (this.chainId === 999 ? 12000000000000000000n : 350000000000000000n)
          : bestLoan >= 800000000n);
      const minExcessBps = winProfileArb ? 15n : route.hops.length <= 2 ? (isLargeTrade ? 45n : 30n) : 60n;
      const minExcessProfit = bestLoan > 0n ? (bestLoan * minExcessBps) / 100000n : 0n;
      const hasExcessMargin = bestNet >= effMinProfit + minExcessProfit;
      const candLoan = (hasExcessMargin && bestNet * 100n >= effMinProfit * 150n) ? bestLoan : best0RttLoan;
      const candNet = (hasExcessMargin && bestNet * 100n >= effMinProfit * 150n) ? bestNet : best0RttNet;
      const candEffMin = candLoan === bestLoan
        ? effMinProfit
        : this.enforceActualGasProfitFloor({ ...route, bestLoan: candLoan }, rawEffMinProfit, cachedFeeData);

      // 0-RTT fires without estimateGas: simulated profit must exceed on-chain minProfit by a 50% margin AND satisfy the spread & excess cushions
      if (!alreadyProbed && candLoan > 0n && candNet > 0n && hasSpreadCushion) {
        candidates.push({
          route,
          optimalLoan: candLoan,
          bracketLoans: [
            candLoan,
            (candLoan * 65n) / 100n,
            (candLoan * 140n) / 100n
          ],
          simNetProfit: candNet,
          spreadBps: routeMaxBps,
          effMinProfit: candEffMin,
          stateSig,
          hop0IsImpulse,
          impulseScore,
          pairPoolKey,
          forcePreFlightEstimate: !hop0IsImpulse || route.hops.length >= 3
        });
      }
    }

    // Deduplicate 2-hop mirror orientations (PoolA->PoolB vs PoolB->PoolA) so we ALWAYS strike with the Impulse Pool at Hop 0 (protected by Stage 1 <35k gas guard!)
    candidates.sort((a, b) => {
      if (a.hop0IsImpulse !== b.hop0IsImpulse) return a.hop0IsImpulse ? -1 : 1;
      if ((a.impulseScore || 0) !== (b.impulseScore || 0)) return (b.impulseScore || 0) - (a.impulseScore || 0);
      return b.spreadBps - a.spreadBps;
    });
    const seenPairKeys = new Set();
    const dedupedCandidates = [];
    for (const c of candidates) {
      if (seenPairKeys.has(c.pairPoolKey)) continue;
      seenPairKeys.add(c.pairPoolKey);
      dedupedCandidates.push(c);
    }
    candidates.length = 0;
    for (const c of dedupedCandidates) candidates.push(c);

    rankedRoutes.sort((a, b) => {
      if (a.hop0IsImpulse !== b.hop0IsImpulse) return a.hop0IsImpulse ? -1 : 1;
      return b.spreadBps - a.spreadBps;
    });
    const seenRankedPairs = new Set();
    const dedupedRanked = [];
    for (const r of rankedRoutes) {
      if (seenRankedPairs.has(r.pairPoolKey)) continue;
      seenRankedPairs.add(r.pairPoolKey);
      dedupedRanked.push(r);
    }
    rankedRoutes.length = 0;
    for (const r of dedupedRanked) rankedRoutes.push(r);

    if (bestDiag) {
      telemetry.recordSpreadSample({
        chainId: this.chainId,
        botName: this.botName || `chain-${this.chainId}`,
        scanCount: this.refreshTick,
        bestSpreadBps: bestDiag.spreadBps,
        bestRouteName: bestDiag.routeName,
        loanAmount: bestDiag.loanAmount,
        decimals: bestDiag.decimals,
        routesCount: routes.length
      });
    }

    return { candidates, rankedRoutes, bestDiag };
  }

  // Stage 1 (<15k gas) & Stage 2 (<30k gas) Early Circuit Breaker Guard Generator
  getRouteGuard(route, loanAmount, simNetProfit = 0n, effMinProfit = 0n) {
    const guard = {
      maxAdverseTick: -8388608, // type(int24).min sentinel disables tick check if unavailable
      minHop0Out: 0n
    };
    if (!route || !route.hops || route.hops.length === 0 || !loanAmount || loanAmount <= 0n) {
      return guard;
    }

    // Dynamic profit & slippage tolerance:
    // Calculate the genuine excess profit margin above the required effMinProfit
    const excessProfit = (simNetProfit > effMinProfit) ? (simNetProfit - effMinProfit) : 0n;
    const excessBps = (loanAmount > 0n && excessProfit > 0n)
      ? Number((excessProfit * 10000n) / loanAmount)
      : (simNetProfit > 0n && loanAmount > 0n ? Math.max(4, Math.floor(Number((simNetProfit * 10000n) / loanAmount) * 0.4)) : 6);

    // Stage 2: Post-Hop0 minimum output check (< 30,000 gas)
    // Hop 0 must not slip enough to eliminate the excess net profit!
    // Allocate at most 30% of the excess margin to Hop 0 slippage, bounded between 1 bps and 10 bps
    const expectedHop0 = this.simulateHop(route.hops[0], loanAmount);
    if (expectedHop0 > 0n) {
      const allowedSlippageBps = Math.max(1, Math.min(10, Math.floor(excessBps * 0.30)));
      const slippageMultiplier = 10000n - BigInt(allowedSlippageBps);
      guard.minHop0Out = (expectedHop0 * slippageMultiplier) / 10000n;
    }

    // Stage 1: Pre-swap V3 pool tick check (< 15,000 gas)
    const hop0 = route.hops[0];
    const desc0 = this.hopKeyToPool.get(this.hopKey(hop0));
    const pool = desc0 ? this.poolsByAddress.get(desc0.address.toLowerCase()) : null;
    if (pool && typeof pool.tick === "number") {
      const zeroForOne = hop0.tokenIn.toLowerCase() < hop0.tokenOut.toLowerCase();
      // slot0.tick has 1-tick (~1 bps) resolution regardless of tickSpacing!
      // Allow at most 25% of excessBps (1 to 6 ticks max) before Stage 1 aborts in <35k gas
      const effectiveAllowedTicks = Math.max(1, Math.min(6, Math.floor(excessBps * 0.25)));
      guard.maxAdverseTick = zeroForOne ? (pool.tick - effectiveAllowedTicks) : (pool.tick + effectiveAllowedTicks);
    }

    return guard;
  }
}

module.exports = { MulticallMathEngine, WS_LOG_TOPICS };
