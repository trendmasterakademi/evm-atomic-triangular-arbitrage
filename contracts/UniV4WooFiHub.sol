// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IWETH9 {
    function deposit() external payable;
    function withdraw(uint256 wad) external;
    function transfer(address to, uint256 value) external returns (bool);
}

interface IERC20Minimal {
    function transfer(address to, uint256 value) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function decimals() external view returns (uint8);
}

interface IUniswapV3SwapCallback {
    function uniswapV3SwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata data
    ) external;
}

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified;
    uint160 sqrtPriceLimitX96;
}

interface IPoolManagerV4 {
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(
        PoolKey memory key,
        SwapParams memory params,
        bytes calldata hookData
    ) external returns (int256 swapDelta);
    function sync(address currency) external;
    function settle() external payable returns (uint256 paid);
    function take(address currency, address to, uint256 amount) external;
    function extsload(bytes32 slot) external view returns (bytes32 value);
}

interface IWooPPv2 {
    function tryQuery(address fromToken, address toToken, uint256 fromAmount) external view returns (uint256 toAmount);
    function swap(
        address fromToken,
        address toToken,
        uint256 fromAmount,
        uint256 minToAmount,
        address to,
        address rebateTo
    ) external returns (uint256 realToAmount);
    function poolSize(address token) external view returns (uint256);
}

/**
 * @title UniV4VirtualPool
 * @author algoteknik
 * @notice Wraps a Uniswap V4 PoolManager Singleton pool (including native ETH(0) pools)
 *         into a zero-overhead IUniswapV3Pool interface compatible with TriangularArbitrage v4.1
 *         and MulticallMathEngine.
 * @custom:link https://www.mql5.com/en/users/bugraky123
 */
contract UniV4VirtualPool {
    uint160 internal constant MIN_SQRT_RATIO_PLUS_ONE = 4295128740;
    uint160 internal constant MAX_SQRT_RATIO_MINUS_ONE = 1461446703485210103287273052203988822378723970341;

    address public immutable poolManager;
    address public immutable weth;
    address public immutable token0;
    address public immutable token1;
    address public immutable currency0;
    address public immutable currency1;
    uint24 public immutable fee;
    int24 public immutable tickSpacing;
    bytes32 public immutable poolId;
    bytes32 public immutable stateSlot;
    bytes32 public immutable liqSlot;
    bool public immutable invertOrder;

    constructor(
        address _poolManager,
        address _weth,
        address _tokenA,
        address _tokenB,
        uint24 _fee,
        int24 _tickSpacing,
        bool _useNativeEth
    ) {
        poolManager = _poolManager;
        weth = _weth;
        (address t0, address t1) = _tokenA < _tokenB ? (_tokenA, _tokenB) : (_tokenB, _tokenA);
        token0 = t0;
        token1 = t1;
        fee = _fee;
        tickSpacing = _tickSpacing;

        address c0;
        address c1;
        bool inv = false;
        if (_useNativeEth && (t0 == _weth || t1 == _weth)) {
            address other = t0 == _weth ? t1 : t0;
            c0 = address(0);
            c1 = other;
            if (t0 != _weth) {
                inv = true;
            }
        } else {
            c0 = t0;
            c1 = t1;
        }
        currency0 = c0;
        currency1 = c1;
        invertOrder = inv;

        bytes32 pid = keccak256(abi.encode(c0, c1, _fee, _tickSpacing, address(0)));
        poolId = pid;
        bytes32 sSlot = keccak256(abi.encode(pid, uint256(6)));
        stateSlot = sSlot;
        liqSlot = bytes32(uint256(sSlot) + 3);
    }

    receive() external payable {}

    function slot0()
        external
        view
        returns (
            uint160 sqrtPriceX96,
            int24 tick,
            uint16 observationIndex,
            uint16 observationCardinality,
            uint16 observationCardinalityNext,
            uint8 feeProtocol,
            bool unlocked
        )
    {
        bytes32 raw = IPoolManagerV4(poolManager).extsload(stateSlot);
        uint160 rawSqrtP = uint160(uint256(raw));
        if (rawSqrtP == 0) {
            return (0, 0, 0, 0, 0, 0, false);
        }
        int24 rawTick = int24(int256(uint256(raw) >> 160));
        if (invertOrder) {
            sqrtPriceX96 = uint160((uint256(1) << 192) / uint256(rawSqrtP));
            tick = -rawTick;
        } else {
            sqrtPriceX96 = rawSqrtP;
            tick = rawTick;
        }
        return (sqrtPriceX96, tick, 0, 1, 1, 0, true);
    }

    function liquidity() external view returns (uint128) {
        bytes32 raw = IPoolManagerV4(poolManager).extsload(liqSlot);
        return uint128(uint256(raw));
    }

    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1) {
        require(amountSpecified > 0, "ExactIn only");
        bytes memory res = IPoolManagerV4(poolManager).unlock(
            abi.encode(msg.sender, recipient, zeroForOne, uint256(amountSpecified), data)
        );
        return abi.decode(res, (int256, int256));
    }

    function unlockCallback(bytes calldata rawData) external returns (bytes memory) {
        require(msg.sender == poolManager, "Unauthorized PM");
        (address caller, address recipient, bool zeroForOne, uint256 amountIn, bytes memory cbData) = abi.decode(
            rawData,
            (address, address, bool, uint256, bytes)
        );

        bool v4ZeroForOne = invertOrder ? !zeroForOne : zeroForOne;
        uint160 v4Limit = v4ZeroForOne ? MIN_SQRT_RATIO_PLUS_ONE : MAX_SQRT_RATIO_MINUS_ONE;

        int256 delta = IPoolManagerV4(poolManager).swap(
            PoolKey({
                currency0: currency0,
                currency1: currency1,
                fee: fee,
                tickSpacing: tickSpacing,
                hooks: address(0)
            }),
            SwapParams({
                zeroForOne: v4ZeroForOne,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: v4Limit
            }),
            ""
        );

        int128 d0 = int128(delta >> 128);
        int128 d1 = int128(delta);

        uint256 amountInPaid = v4ZeroForOne ? uint256(uint128(-d0)) : uint256(uint128(-d1));
        uint256 amountOutReceived = v4ZeroForOne ? uint256(uint128(d1)) : uint256(uint128(d0));
        require(amountOutReceived > 0, "Zero V4 output");

        address curIn = v4ZeroForOne ? currency0 : currency1;
        address curOut = v4ZeroForOne ? currency1 : currency0;

        // 1. Take output from PoolManager FIRST (supports both 0-bps Flash-Swap hop[0] and normal hop[1..N])
        if (curOut == address(0)) {
            IPoolManagerV4(poolManager).take(address(0), address(this), amountOutReceived);
            IWETH9(weth).deposit{value: amountOutReceived}();
            require(IWETH9(weth).transfer(recipient, amountOutReceived), "WETH transfer failed");
        } else {
            IPoolManagerV4(poolManager).take(curOut, recipient, amountOutReceived);
        }

        // 2. Trigger Uniswap V3 callback on caller (TriangularArbitrage v4.1)
        int256 v3Delta0 = zeroForOne ? int256(amountInPaid) : -int256(amountOutReceived);
        int256 v3Delta1 = zeroForOne ? -int256(amountOutReceived) : int256(amountInPaid);
        IUniswapV3SwapCallback(caller).uniswapV3SwapCallback(v3Delta0, v3Delta1, cbData);

        // 3. Settle input currency with PoolManager
        if (curIn == address(0)) {
            IWETH9(weth).withdraw(amountInPaid);
            IPoolManagerV4(poolManager).settle{value: amountInPaid}();
        } else {
            IPoolManagerV4(poolManager).sync(curIn);
            require(IERC20Minimal(curIn).transfer(poolManager, amountInPaid), "ERC20 settle failed");
            IPoolManagerV4(poolManager).settle();
        }

        return abi.encode(v3Delta0, v3Delta1);
    }
}

/**
 * @title WooFiVirtualPool
 * @author algoteknik
 * @notice Wraps WooFi WooPPv2 Oracle PMM into an IUniswapV3Pool-compatible interface
 *         so MulticallMathEngine and TriangularArbitrage v4.1 can arbitrage Oracle updates.
 * @custom:link https://www.mql5.com/en/users/bugraky123
 */
contract WooFiVirtualPool {
    address public immutable wooPool;
    address public immutable token0;
    address public immutable token1;
    uint256 public immutable probeAmount0;
    uint24 public constant fee = 25;

    constructor(address _wooPool, address _tokenA, address _tokenB) {
        wooPool = _wooPool;
        (address t0, address t1) = _tokenA < _tokenB ? (_tokenA, _tokenB) : (_tokenB, _tokenA);
        token0 = t0;
        token1 = t1;
        uint8 dec0 = 18;
        try IERC20Minimal(t0).decimals() returns (uint8 d) {
            dec0 = d;
        } catch {}
        probeAmount0 = dec0 <= 6 ? 10 * (10 ** uint256(dec0)) : (10 ** uint256(dec0)) / 100;
    }

    function _sqrt(uint256 x) internal pure returns (uint256 z) {
        if (x == 0) return 0;
        uint256 y = x;
        z = 1;
        if (y >= 0x100000000000000000000000000000000) { y >>= 128; z <<= 64; }
        if (y >= 0x10000000000000000) { y >>= 64; z <<= 32; }
        if (y >= 0x100000000) { y >>= 32; z <<= 16; }
        if (y >= 0x10000) { y >>= 16; z <<= 8; }
        if (y >= 0x100) { y >>= 8; z <<= 4; }
        if (y >= 0x10) { y >>= 4; z <<= 2; }
        if (y >= 0x8) { z <<= 1; }
        z = (z + x / z) >> 1;
        z = (z + x / z) >> 1;
        z = (z + x / z) >> 1;
        z = (z + x / z) >> 1;
        z = (z + x / z) >> 1;
        z = (z + x / z) >> 1;
        z = (z + x / z) >> 1;
        uint256 z1 = x / z;
        return z < z1 ? z : z1;
    }

    function slot0()
        external
        view
        returns (
            uint160 sqrtPriceX96,
            int24 tick,
            uint16 observationIndex,
            uint16 observationCardinality,
            uint16 observationCardinalityNext,
            uint8 feeProtocol,
            bool unlocked
        )
    {
        try IWooPPv2(wooPool).tryQuery(token0, token1, probeAmount0) returns (uint256 out1) {
            if (out1 == 0) return (0, 0, 0, 0, 0, 0, false);
            // Compute sqrtPriceX96 = sqrt(out1 * 2^192 / probeAmount0)
            // To prevent overflow when out1 > 2^64, split 2^192 into (out1 << 128) / probeAmount0 << 64 if needed
            uint256 ratioX192;
            if (out1 < (uint256(1) << 63)) {
                ratioX192 = (out1 << 192) / probeAmount0;
            } else {
                ratioX192 = ((out1 << 128) / probeAmount0) << 64;
            }
            sqrtPriceX96 = uint160(_sqrt(ratioX192));
            return (sqrtPriceX96, 0, 0, 1, 1, 0, true);
        } catch {
            return (0, 0, 0, 0, 0, 0, false);
        }
    }

    function liquidity() external view returns (uint128) {
        try IWooPPv2(wooPool).poolSize(token0) returns (uint256 s0) {
            try IWooPPv2(wooPool).poolSize(token1) returns (uint256 s1) {
                if (s0 < probeAmount0 * 5 || s1 == 0) return 0;
                return uint128(1000000000000000000000000); // High virtual depth for active PMM quote
            } catch {
                return 0;
            }
        } catch {
            return 0;
        }
    }

    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1) {
        // WooFiVirtualPool operates as hop[1..N] (where data.length == 64)
        require(amountSpecified > 0 && data.length == 64, "WooFi direct hop only");
        uint256 amountIn = uint256(amountSpecified);
        address tIn = zeroForOne ? token0 : token1;
        address tOut = zeroForOne ? token1 : token0;

        uint256 expectedOut = IWooPPv2(wooPool).tryQuery(tIn, tOut, amountIn);
        require(expectedOut > 0, "WooFi zero quote");

        int256 preDelta0 = zeroForOne ? int256(amountIn) : -int256(expectedOut);
        int256 preDelta1 = zeroForOne ? -int256(expectedOut) : int256(amountIn);

        IUniswapV3SwapCallback(msg.sender).uniswapV3SwapCallback(preDelta0, preDelta1, data);

        require(IERC20Minimal(tIn).transfer(wooPool, amountIn), "WooFi transfer failed");
        uint256 realOut = IWooPPv2(wooPool).swap(tIn, tOut, amountIn, 1, recipient, address(this));
        require(realOut > 0, "WooFi zero swap");

        amount0 = zeroForOne ? int256(amountIn) : -int256(realOut);
        amount1 = zeroForOne ? -int256(realOut) : int256(amountIn);
    }
}

/**
 * @title UniV4WooFiHub
 * @author algoteknik
 * @notice Unified Factory & Adapter for Uniswap V4 (1bps, 5bps, 30bps Native-ETH & ERC20 pools)
 *         and WooFi v2 Oracle PMM (2.5bps tier = 25).
 * @custom:link https://www.mql5.com/en/users/bugraky123
 */
contract UniV4WooFiHub {
    mapping(bytes32 => address) public pools;

    constructor(
        address _poolManager,
        address _wooPool,
        address _weth,
        address _usdc,
        address _usdt
    ) {
        if (_poolManager != address(0) && _weth != address(0) && _usdc != address(0)) {
            // Uniswap V4 Native ETH(0)/USDC bridged as WETH/USDC (1bps, 5bps, 30bps)
            _register(_weth, _usdc, 100, address(new UniV4VirtualPool(_poolManager, _weth, _weth, _usdc, 100, 1, true)));
            _register(_weth, _usdc, 500, address(new UniV4VirtualPool(_poolManager, _weth, _weth, _usdc, 500, 10, true)));
            _register(_weth, _usdc, 3000, address(new UniV4VirtualPool(_poolManager, _weth, _weth, _usdc, 3000, 60, true)));

            // Uniswap V4 ERC20 WETH/USDC (5bps -> mapped to fee 501 so both Native ETH and ERC20 WETH V4 pools are scanned!)
            _register(_weth, _usdc, 501, address(new UniV4VirtualPool(_poolManager, _weth, _weth, _usdc, 500, 10, false)));

            if (_usdt != address(0)) {
                // Uniswap V4 USDT/USDC 1bps
                _register(_usdt, _usdc, 100, address(new UniV4VirtualPool(_poolManager, _weth, _usdt, _usdc, 100, 1, false)));
            }
        }

        if (_wooPool != address(0) && _weth != address(0) && _usdc != address(0)) {
            // WooFi Oracle PMM WETH/USDC (feeTier = 25 -> 0.25 bps)
            _register(_weth, _usdc, 25, address(new WooFiVirtualPool(_wooPool, _weth, _usdc)));
            if (_usdt != address(0)) {
                _register(_usdt, _usdc, 25, address(new WooFiVirtualPool(_wooPool, _usdt, _usdc)));
            }
        }
    }

    function _register(address tokenA, address tokenB, uint24 feeTier, address pool) internal {
        (address t0, address t1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        pools[keccak256(abi.encode(t0, t1, feeTier))] = pool;
    }

    function factory() external view returns (address) {
        return address(this);
    }

    function getPool(address tokenA, address tokenB, uint24 feeTier) external view returns (address) {
        (address t0, address t1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        return pools[keccak256(abi.encode(t0, t1, feeTier))];
    }
}
