// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "./interfaces/IBalancerVault.sol";

/**
 * @title TriangularArbitrage v4.2 (Pure Yul/Assembly + Zero-Copy Calldata + EIP-1153 Transient Storage + Early Circuit Breakers)
 * @author algoteknik
 * @notice Institutional Yul/Assembly Atomic Multi-Hop & Cross-DEX Arbitrage Executor
 * @dev - Zero-Copy Calldata Forwarding: Passes msg.data[4:] directly into V3/Morpho/Balancer callbacks
 *        and binds ArbitrageParams calldata pointer via Yul assembly (0 abi.encode / 0 abi.decode gas!).
 *      - Uses EIP-1153 Transient Storage (tstore/tload = 100 gas) instead of SSTORE (20,000 gas) for all locks.
 *      - Stage 1 Circuit Breaker (< 15,000 gas): Pre-swap V3 pool tick check before flash loan / hop execution.
 *      - Stage 2 Circuit Breaker (< 30,000 gas): Post-Hop0 minimum output check inside callback before Hops 1..N.
 *      - Executes IV3Pool.swap, IV2Pair.swap, ERC20.transfer, and ERC20.balanceOf in inline Yul Assembly.
 *      - Supports pre-resolved direct V3/Slipstream/Algebra pool addresses (poolFee == 0) and
 *        pre-resolved direct V2 pair addresses (poolFee > 0, e.g. 9970) with 0 factory calls.
 * @custom:link https://www.mql5.com/en/users/bugraky123
 */
contract TriangularArbitrage is IFlashLoanRecipient {
    uint160 private constant MIN_SQRT_RATIO_PLUS_ONE = 4295128740;
    uint160 private constant MAX_SQRT_RATIO_MINUS_ONE = 1461446703485210103287273052203988822378723970341;

    // EIP-1153 Transient Storage Slots (100 gas vs 20,000 gas SSTORE)
    uint256 private constant TSLOT_REENTRANCY   = 0x01;
    uint256 private constant TSLOT_FLASH_POOL   = 0x02;
    uint256 private constant TSLOT_HOP_POOL     = 0x03;
    uint256 private constant TSLOT_FLASH_HASH   = 0x04;
    uint256 private constant TSLOT_BRIBE_BPS    = 0x05;
    uint256 private constant TSLOT_MIN_HOP0_OUT = 0x06;

    enum RouterType {
        UNISWAP_V3,
        UNISWAP_V2
    }

    struct Hop {
        address router;
        RouterType routerType;
        address tokenIn;
        address tokenOut;
        uint24 poolFee;
    }

    struct ArbitrageParams {
        Hop[] hops;
        uint256 loanAmount;
        uint256 minProfit;
    }

    struct GuardParams {
        int24 maxAdverseTick; // Stage 1 (<15k gas): Max adverse tick threshold (type(int24).min disables)
        uint256 minHop0Out;    // Stage 2 (<30k gas): Minimum token amount required from Hop 0 (0 disables)
    }

    address public immutable owner;
    IBalancerVault public immutable vault;
    address public immutable morpho;

    uint256 public defaultBribeBps;
    address public wethAddress;
    address public bribeSwapRouter;

    event TriangularArbitrageExecuted(
        address indexed baseToken,
        uint256 loanAmount,
        uint256 ownerProfit,
        uint256 builderBribeWei,
        uint256 hopsCount
    );

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier nonReentrantTransient() {
        assembly {
            if tload(TSLOT_REENTRANCY) { revert(0, 0) }
            tstore(TSLOT_REENTRANCY, 1)
        }
        _;
        assembly {
            tstore(TSLOT_REENTRANCY, 0)
        }
    }

    constructor(address _vault, address _owner) {
        require(_vault != address(0) && _owner != address(0), "Invalid init");
        vault = IBalancerVault(_vault);
        owner = _owner;
        if (block.chainid == 8453 || block.chainid == 1) {
            morpho = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
        } else if (block.chainid == 42161) {
            morpho = 0x6c247b1F6182318877311737BaC0844bAa518F5e;
        } else if (block.chainid == 137) {
            morpho = 0x1bF0c2541F820E775182832f06c0B7Fc27A25f67;
        } else if (block.chainid == 10) {
            morpho = 0xce95AfbB8EA029495c66020883F87aaE8864AF92;
        } else {
            morpho = address(0);
        }
    }

    receive() external payable {}

    function configureBribe(uint256 _bribeBps, address _weth, address _router) external onlyOwner {
        require(_bribeBps <= 9500, "Bribe too high");
        defaultBribeBps = _bribeBps;
        wethAddress = _weth;
        bribeSwapRouter = _router;
    }

    // ========================================================================
    // PURE YUL / ASSEMBLY PRIMITIVES (ERC20 + V3 POOL + V2 PAIR)
    // ========================================================================
    function _yulBalanceOf(address token, address account) internal view returns (uint256 bal) {
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0x70a0823100000000000000000000000000000000000000000000000000000000)
            mstore(add(ptr, 0x04), and(account, 0xffffffffffffffffffffffffffffffffffffffff))
            if iszero(staticcall(gas(), token, ptr, 0x24, 0x00, 0x20)) { revert(0, 0) }
            bal := mload(0x00)
        }
    }

    function _yulTransfer(address token, address to, uint256 amount) internal {
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0xa9059cbb00000000000000000000000000000000000000000000000000000000)
            mstore(add(ptr, 0x04), and(to, 0xffffffffffffffffffffffffffffffffffffffff))
            mstore(add(ptr, 0x24), amount)
            if iszero(call(gas(), token, 0, ptr, 0x44, 0x00, 0x20)) { revert(0, 0) }
            if gt(returndatasize(), 0) {
                if iszero(mload(0x00)) { revert(0, 0) }
            }
        }
    }

    function _yulApprove(address token, address spender, uint256 amount) internal {
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0x095ea7b300000000000000000000000000000000000000000000000000000000)
            mstore(add(ptr, 0x04), and(spender, 0xffffffffffffffffffffffffffffffffffffffff))
            mstore(add(ptr, 0x24), amount)
            if iszero(call(gas(), token, 0, ptr, 0x44, 0x00, 0x20)) { revert(0, 0) }
        }
    }

    function _resolveV3PoolYul(Hop calldata hop) internal view returns (address pool) {
        if (hop.routerType != RouterType.UNISWAP_V3) return address(0);
        // Fast-path: When poolFee == 0 or Split Flag (0x800000) is set, hop.router IS already the pre-resolved V3/Slipstream/Algebra Pool!
        if (hop.poolFee == 0 || (hop.poolFee & 0x800000) != 0) return hop.router;

        address routerAddr = hop.router;
        address tokenIn = hop.tokenIn;
        address tokenOut = hop.tokenOut;
        uint24 fee = hop.poolFee;

        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0xc45a015500000000000000000000000000000000000000000000000000000000)
            if staticcall(gas(), routerAddr, ptr, 0x04, 0x00, 0x20) {
                let fac := mload(0x00)
                if gt(fac, 0) {
                    mstore(ptr, 0x1698ee8200000000000000000000000000000000000000000000000000000000)
                    mstore(add(ptr, 0x04), and(tokenIn, 0xffffffffffffffffffffffffffffffffffffffff))
                    mstore(add(ptr, 0x24), and(tokenOut, 0xffffffffffffffffffffffffffffffffffffffff))
                    mstore(add(ptr, 0x44), and(fee, 0xffffff))
                    if staticcall(gas(), fac, ptr, 0x64, 0x00, 0x20) {
                        pool := mload(0x00)
                    }
                }
            }
        }
    }

    function _yulV3SwapHop(address pool, address tokenIn, address tokenOut, uint256 amountIn) internal returns (uint256 amountOut) {
        bool zeroForOne = tokenIn < tokenOut;
        uint160 limit = zeroForOne ? MIN_SQRT_RATIO_PLUS_ONE : MAX_SQRT_RATIO_MINUS_ONE;

        assembly {
            tstore(TSLOT_HOP_POOL, pool)
            let ptr := mload(0x40)
            mstore(ptr, 0x128acb0800000000000000000000000000000000000000000000000000000000)
            mstore(add(ptr, 0x04), address())
            mstore(add(ptr, 0x24), zeroForOne)
            mstore(add(ptr, 0x44), amountIn)
            mstore(add(ptr, 0x64), limit)
            mstore(add(ptr, 0x84), 0xa0)
            mstore(add(ptr, 0xa4), 0x40)
            mstore(add(ptr, 0xc4), 0)
            mstore(add(ptr, 0xe4), and(tokenIn, 0xffffffffffffffffffffffffffffffffffffffff))

            let ok := call(gas(), pool, 0, ptr, 0x104, 0x00, 0x40)
            tstore(TSLOT_HOP_POOL, 0)
            if iszero(ok) {
                returndatacopy(0x00, 0x00, returndatasize())
                revert(0x00, returndatasize())
            }
            switch zeroForOne
            case 1 { amountOut := sub(0, mload(0x20)) }
            default { amountOut := sub(0, mload(0x00)) }
            if iszero(amountOut) { revert(0, 0) }
        }
    }

    // ========================================================================
    // CIRCUIT BREAKER HELPER: YUL V3 TICK READER (< 5,000 gas)
    // ========================================================================
    function _yulGetV3PoolTick(address pool) internal view returns (int24 tick, bool success) {
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            // 1. Try UniV3/Slipstream/Pancake/Ramses slot0() [selector 0x3850c7bd]
            mstore(ptr, 0x3850c7bd00000000000000000000000000000000000000000000000000000000)
            if staticcall(gas(), pool, ptr, 0x04, 0x00, 0x40) {
                if iszero(lt(returndatasize(), 0x40)) {
                    tick := mload(0x20)
                    success := 1
                }
            }
            // 2. Fallback to Algebra/Camelot globalState() [selector 0xe76c01e4]
            if iszero(success) {
                mstore(ptr, 0xe76c01e400000000000000000000000000000000000000000000000000000000)
                if staticcall(gas(), pool, ptr, 0x04, 0x00, 0x40) {
                    if iszero(lt(returndatasize(), 0x40)) {
                        tick := mload(0x20)
                        success := 1
                    }
                }
            }
        }
    }

    // ========================================================================
    // ENTRYPOINTS (ZERO-COPY CALLDATA FORWARDING)
    // ========================================================================
    function executeFlashLoanArbitrage(ArbitrageParams calldata params)
        external
        onlyOwner
        nonReentrantTransient
    {
        uint256 bribe = block.chainid == 1 ? defaultBribeBps : 0;
        GuardParams memory guard = GuardParams(type(int24).min, 0);
        _initiateFlashLoan(params, bribe, guard);
    }

    function executeFlashLoanWithBribe(ArbitrageParams calldata params, uint256 bribeBps)
        external
        onlyOwner
        nonReentrantTransient
    {
        require(bribeBps <= 9500, "Bribe too high");
        GuardParams memory guard = GuardParams(type(int24).min, 0);
        _initiateFlashLoan(params, bribeBps, guard);
    }

    function executeFlashLoanArbitrageWithGuard(
        ArbitrageParams calldata params,
        GuardParams calldata guard
    )
        external
        onlyOwner
        nonReentrantTransient
    {
        uint256 bribe = block.chainid == 1 ? defaultBribeBps : 0;
        _initiateFlashLoan(params, bribe, guard);
    }

    function executeFlashLoanWithBribeAndGuard(
        ArbitrageParams calldata params,
        uint256 bribeBps,
        GuardParams calldata guard
    )
        external
        onlyOwner
        nonReentrantTransient
    {
        require(bribeBps <= 9500, "Bribe too high");
        _initiateFlashLoan(params, bribeBps, guard);
    }

    function _initiateFlashLoan(
        ArbitrageParams calldata params,
        uint256 bribeBps,
        GuardParams memory guard
    ) internal {
        uint256 numHops = params.hops.length;
        require(numHops >= 2 && params.loanAmount > 0, "Invalid params");
        address baseToken = params.hops[0].tokenIn;
        require(baseToken == params.hops[numHops - 1].tokenOut, "Loop mismatch");

        // ====================================================================
        // STAGE 1 CIRCUIT BREAKER (< 15,000 gas): Pre-Swap Tick Check
        // ====================================================================
        address h0Pool = _resolveV3PoolYul(params.hops[0]);
        if (h0Pool != address(0) && guard.maxAdverseTick != type(int24).min) {
            (int24 curTick, bool ok) = _yulGetV3PoolTick(h0Pool);
            if (ok) {
                bool zeroForOne = baseToken < params.hops[0].tokenOut;
                if (zeroForOne) {
                    require(curTick >= guard.maxAdverseTick, "CB: Adverse tick");
                } else {
                    require(curTick <= guard.maxAdverseTick, "CB: Adverse tick");
                }
            }
        }

        // ====================================================================
        // STAGE 2 CIRCUIT BREAKER SETUP: Post-Hop0 Min Output
        // ====================================================================
        if (guard.minHop0Out > 0) {
            uint256 m0 = guard.minHop0Out;
            assembly {
                tstore(TSLOT_MIN_HOP0_OUT, m0)
            }
        }

        if (bribeBps > 0) {
            assembly {
                tstore(TSLOT_BRIBE_BPS, bribeBps)
            }
        }

        // Zero-copy slice of raw ABI-encoded ArbitrageParams in calldata
        bytes calldata rawParams = msg.data[4:];

        address pool0 = (params.hops[0].poolFee & 0x800000) == 0 ? h0Pool : address(0);
        if (pool0 != address(0)) {
            bool poolCollision = false;
            for (uint256 i = 1; i < numHops; i++) {
                if (_resolveV3PoolYul(params.hops[i]) == pool0) {
                    poolCollision = true;
                    break;
                }
            }
            if (!poolCollision) {
                bool zeroForOne = baseToken < params.hops[0].tokenOut;
                uint160 limit = zeroForOne ? MIN_SQRT_RATIO_PLUS_ONE : MAX_SQRT_RATIO_MINUS_ONE;
                uint256 loanAmt = params.loanAmount;

                assembly {
                    tstore(TSLOT_FLASH_POOL, pool0)
                    let ptr := mload(0x40)
                    mstore(ptr, 0x128acb0800000000000000000000000000000000000000000000000000000000)
                    mstore(add(ptr, 0x04), address())
                    mstore(add(ptr, 0x24), zeroForOne)
                    mstore(add(ptr, 0x44), loanAmt)
                    mstore(add(ptr, 0x64), limit)
                    mstore(add(ptr, 0x84), 0xa0)
                    mstore(add(ptr, 0xa4), rawParams.length)
                    calldatacopy(add(ptr, 0xc4), rawParams.offset, rawParams.length)

                    let ok := call(gas(), pool0, 0, ptr, add(0xc4, rawParams.length), 0x00, 0x00)
                    tstore(TSLOT_FLASH_POOL, 0)
                    if gt(bribeBps, 0) { tstore(TSLOT_BRIBE_BPS, 0) }
                    if iszero(ok) {
                        returndatacopy(0x00, 0x00, returndatasize())
                        revert(0x00, returndatasize())
                    }
                }
                return;
            }
        }

        bytes32 fHash = keccak256(rawParams);
        assembly {
            tstore(TSLOT_FLASH_HASH, fHash)
        }

        address morphoAddr = morpho;
        if (morphoAddr != address(0) && _yulBalanceOf(baseToken, morphoAddr) >= params.loanAmount) {
            (bool ok, bytes memory ret) = morphoAddr.call(
                abi.encodeWithSelector(0x5c38449e, baseToken, params.loanAmount, rawParams)
            );
            assembly {
                tstore(TSLOT_FLASH_HASH, 0)
                if gt(bribeBps, 0) { tstore(TSLOT_BRIBE_BPS, 0) }
            }
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
            return;
        }

        IERC20[] memory tokens = new IERC20[](1);
        tokens[0] = IERC20(baseToken);
        uint256[] memory amounts = new uint256[](1);
        amounts[0] = params.loanAmount;

        vault.flashLoan(this, tokens, amounts, rawParams);
        assembly {
            tstore(TSLOT_FLASH_HASH, 0)
            if gt(bribeBps, 0) { tstore(TSLOT_BRIBE_BPS, 0) }
        }
    }

    // ========================================================================
    // CALLBACK HANDLERS (ZERO-COPY CALLDATA POINTER + YUL ASSEMBLY)
    // ========================================================================
    function _checkHop0Guard(uint256 hop0Out) internal view {
        assembly ("memory-safe") {
            let minHop0 := tload(TSLOT_MIN_HOP0_OUT)
            if and(gt(minHop0, 0), lt(hop0Out, minHop0)) {
                // Revert with "CB: Hop0 slippage"
                mstore(0x00, 0x08c379a000000000000000000000000000000000000000000000000000000000)
                mstore(0x04, 0x20)
                mstore(0x24, 17)
                mstore(0x44, "CB: Hop0 slippage")
                revert(0x00, 0x64)
            }
        }
    }

    function _handleV3Callback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata data
    ) internal {
        if (data.length == 64) {
            address expectedPool;
            address tokenIn;
            assembly ("memory-safe") {
                expectedPool := tload(TSLOT_HOP_POOL)
                tokenIn := calldataload(add(data.offset, 32))
            }
            require(msg.sender == expectedPool, "Unauthorized V3 hop pool");
            uint256 amountToPay = amount0Delta > 0 ? uint256(amount0Delta) : uint256(amount1Delta);
            _yulTransfer(tokenIn, msg.sender, amountToPay);
        } else {
            address expectedFlashPool;
            assembly ("memory-safe") {
                expectedFlashPool := tload(TSLOT_FLASH_POOL)
                tstore(TSLOT_FLASH_POOL, 0)
            }
            require(msg.sender == expectedFlashPool, "Unauthorized V3 flash pool");

            uint256 totalDebt = amount0Delta > 0 ? uint256(amount0Delta) : uint256(amount1Delta);
            uint256 currentAmount = amount0Delta < 0 ? uint256(-amount0Delta) : uint256(-amount1Delta);

            // Stage 2 Circuit Breaker (< 30,000 gas): Post-Hop0 minimum output check
            _checkHop0Guard(currentAmount);

            _executeZeroCopyCalldataLoop(data, 1, currentAmount, totalDebt, msg.sender, 0);
        }
    }

    function _executeZeroCopyCalldataLoop(
        bytes calldata rawData,
        uint256 startHopIndex,
        uint256 currentAmount,
        uint256 totalDebt,
        address repayRecipient,
        uint256 reservedForMorphoPull
    ) internal {
        ArbitrageParams calldata params;
        uint256 bribeBps;
        assembly ("memory-safe") {
            params := add(rawData.offset, calldataload(rawData.offset))
            bribeBps := tload(TSLOT_BRIBE_BPS)
        }

        uint256 numHops = params.hops.length;
        uint256 i = startHopIndex;
        while (i < numHops) {
            if ((params.hops[i].poolFee & 0x800000) != 0) {
                // Parallel Split-Routing Group: distributes currentAmount across multiple DEX pools simultaneously!
                uint256 totalToSplit = currentAmount;
                uint256 remainingIn = totalToSplit;
                uint256 combinedOut = 0;
                while (i < numHops && (params.hops[i].poolFee & 0x800000) != 0) {
                    uint256 pct = uint256(params.hops[i].poolFee & 0x7FFFFF);
                    uint256 partIn = (totalToSplit * pct) / 100;
                    if (partIn > remainingIn) partIn = remainingIn;
                    remainingIn -= partIn;
                    if (partIn > 0) {
                        combinedOut += _executeHop(params.hops[i], partIn);
                    }
                    i++;
                }
                if (i < numHops) {
                    if (remainingIn > 0) {
                        combinedOut += _executeHop(params.hops[i], remainingIn);
                    }
                    i++;
                }
                currentAmount = combinedOut;
            } else {
                currentAmount = _executeHop(params.hops[i], currentAmount);
                i++;
            }

            if (startHopIndex == 0 && i == 1) {
                _checkHop0Guard(currentAmount);
            }
        }

        address baseToken = params.hops[0].tokenIn;
        uint256 finalBalance = _yulBalanceOf(baseToken, address(this));
        require(
            finalBalance >= totalDebt + params.minProfit,
            "TriangularArbitrage: Insufficient profit, reverting to protect capital"
        );

        if (repayRecipient != address(0)) {
            _yulTransfer(baseToken, repayRecipient, totalDebt);
        } else if (reservedForMorphoPull > 0) {
            _yulApprove(baseToken, morpho, totalDebt);
        }

        uint256 netProfit = finalBalance - totalDebt;
        _distributeProfit(baseToken, totalDebt, netProfit, bribeBps, numHops);
    }

    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        _handleV3Callback(amount0Delta, amount1Delta, data);
    }

    function pancakeV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        _handleV3Callback(amount0Delta, amount1Delta, data);
    }

    function algebraSwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        _handleV3Callback(amount0Delta, amount1Delta, data);
    }

    function ramsesV2SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        _handleV3Callback(amount0Delta, amount1Delta, data);
    }

    function hyperswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        _handleV3Callback(amount0Delta, amount1Delta, data);
    }

    fallback() external {
        address expectedHop;
        address expectedFlash;
        assembly ("memory-safe") {
            expectedHop := tload(TSLOT_HOP_POOL)
            expectedFlash := tload(TSLOT_FLASH_POOL)
        }
        require(
            (msg.sender == expectedHop || msg.sender == expectedFlash) && msg.data.length >= 100,
            "Unauthorized callback"
        );
        int256 amount0Delta;
        int256 amount1Delta;
        bytes calldata data;
        assembly ("memory-safe") {
            amount0Delta := calldataload(0x04)
            amount1Delta := calldataload(0x24)
            let dataOffset := add(0x04, calldataload(0x44))
            data.offset := add(dataOffset, 0x20)
            data.length := calldataload(dataOffset)
        }
        _handleV3Callback(amount0Delta, amount1Delta, data);
    }

    function onMorphoFlashLoan(uint256 assets, bytes calldata userData) external {
        bytes32 expectedHash;
        assembly {
            expectedHash := tload(TSLOT_FLASH_HASH)
            tstore(TSLOT_FLASH_HASH, 0)
        }
        require(msg.sender == morpho && expectedHash != bytes32(0) && expectedHash == keccak256(userData), "Unauthorized Morpho");
        _executeZeroCopyCalldataLoop(userData, 0, assets, assets, address(0), assets);
    }

    function receiveFlashLoan(
        IERC20[] calldata,
        uint256[] calldata amounts,
        uint256[] calldata feeAmounts,
        bytes calldata userData
    ) external override {
        bytes32 expectedHash;
        assembly {
            expectedHash := tload(TSLOT_FLASH_HASH)
            tstore(TSLOT_FLASH_HASH, 0)
        }
        require(msg.sender == address(vault) && expectedHash != bytes32(0) && expectedHash == keccak256(userData), "Unauthorized Balancer");
        uint256 loanAmount = amounts[0];
        uint256 totalDebt = loanAmount + feeAmounts[0];
        _executeZeroCopyCalldataLoop(userData, 0, loanAmount, totalDebt, address(vault), 0);
    }

    // ========================================================================
    // YUL HOP EXECUTOR (DIRECT V3 POOL + DIRECT V2 PAIR WITHOUT SSTORE APPROVE)
    // ========================================================================
    function _executeHop(Hop calldata hop, uint256 amountIn) internal returns (uint256 amountOut) {
        if (hop.routerType == RouterType.UNISWAP_V3) {
            address pool = _resolveV3PoolYul(hop);
            require(pool != address(0), "V3 pool not found");
            return _yulV3SwapHop(pool, hop.tokenIn, hop.tokenOut, amountIn);
        } else {
            address routerOrPair = hop.router;
            address tokenIn = hop.tokenIn;
            address tokenOut = hop.tokenOut;
            uint24 feeNum = hop.poolFee & 0x7FFFFF;
            bool zeroForOne = tokenIn < tokenOut;
            address pair = address(0);

            if (feeNum > 0) {
                // Fast-path V2: hop.router IS the V2 Pair address, hop.poolFee is fee numerator in 10000 (e.g. 9970)
                pair = routerOrPair;
                assembly {
                    let ptr := mload(0x40)
                    mstore(ptr, 0x0902f1ac00000000000000000000000000000000000000000000000000000000)
                    if staticcall(gas(), pair, ptr, 0x04, 0x00, 0x40) {
                        let r0 := and(mload(0x00), 0xffffffffffffffffffffffffffff)
                        let r1 := and(mload(0x20), 0xffffffffffffffffffffffffffff)
                        let rIn := r1
                        let rOut := r0
                        if zeroForOne {
                            rIn := r0
                            rOut := r1
                        }
                        if and(gt(rIn, 0), gt(rOut, 0)) {
                            let aInFee := mul(amountIn, and(feeNum, 0xffffff))
                            amountOut := div(mul(aInFee, rOut), add(mul(rIn, 10000), aInFee))
                        }
                    }
                }
            } else {
                assembly {
                    let ptr := mload(0x40)
                    mstore(ptr, 0xc45a015500000000000000000000000000000000000000000000000000000000)
                    if staticcall(gas(), routerOrPair, ptr, 0x04, 0x00, 0x20) {
                        let fac := mload(0x00)
                        if gt(fac, 0) {
                            mstore(ptr, 0xe6a4390500000000000000000000000000000000000000000000000000000000)
                            mstore(add(ptr, 0x04), and(tokenIn, 0xffffffffffffffffffffffffffffffffffffffff))
                            mstore(add(ptr, 0x24), and(tokenOut, 0xffffffffffffffffffffffffffffffffffffffff))
                            if staticcall(gas(), fac, ptr, 0x44, 0x00, 0x20) {
                                pair := mload(0x00)
                            }
                        }
                    }
                    if gt(pair, 0) {
                        mstore(ptr, 0xd06ca61f00000000000000000000000000000000000000000000000000000000)
                        mstore(add(ptr, 0x04), amountIn)
                        mstore(add(ptr, 0x24), 0x40)
                        mstore(add(ptr, 0x44), 2)
                        mstore(add(ptr, 0x64), and(tokenIn, 0xffffffffffffffffffffffffffffffffffffffff))
                        mstore(add(ptr, 0x84), and(tokenOut, 0xffffffffffffffffffffffffffffffffffffffff))
                        if staticcall(gas(), routerOrPair, ptr, 0xa4, 0x00, 0x80) {
                            if iszero(lt(returndatasize(), 0x80)) {
                                amountOut := mload(0x60)
                            }
                        }
                    }
                }
            }

            require(pair != address(0) && amountOut > 0, "Zero V2 output");
            _yulTransfer(tokenIn, pair, amountIn);
            uint256 a0Out = zeroForOne ? 0 : amountOut;
            uint256 a1Out = zeroForOne ? amountOut : 0;
            assembly {
                let ptr := mload(0x40)
                mstore(ptr, 0x022c0d9f00000000000000000000000000000000000000000000000000000000)
                mstore(add(ptr, 0x04), a0Out)
                mstore(add(ptr, 0x24), a1Out)
                mstore(add(ptr, 0x44), address())
                mstore(add(ptr, 0x64), 0x80)
                mstore(add(ptr, 0x84), 0)
                if iszero(call(gas(), pair, 0, ptr, 0xa4, 0x00, 0x00)) { revert(0, 0) }
            }
        }
    }

    function _distributeProfit(
        address baseToken,
        uint256 loanAmount,
        uint256 netProfit,
        uint256 bribeBps,
        uint256 numHops
    ) internal {
        uint256 builderBribeWei = 0;
        uint256 bribeTokenSpent = 0;

        if (bribeBps > 0 && wethAddress != address(0) && block.coinbase != address(0) && netProfit > 0) {
            uint256 bribeTokenShare = (netProfit * bribeBps) / 10000;
            if (bribeTokenShare > 0) {
                if (baseToken == wethAddress) {
                    builderBribeWei = bribeTokenShare;
                    bribeTokenSpent = bribeTokenShare;
                } else if (bribeSwapRouter != address(0)) {
                    address pool = address(0);
                    address routerAddr = bribeSwapRouter;
                    address weth = wethAddress;
                    assembly {
                        let ptr := mload(0x40)
                        mstore(ptr, 0xc45a015500000000000000000000000000000000000000000000000000000000)
                        if staticcall(gas(), routerAddr, ptr, 0x04, 0x00, 0x20) {
                            let fac := mload(0x00)
                            if gt(fac, 0) {
                                mstore(ptr, 0x1698ee8200000000000000000000000000000000000000000000000000000000)
                                mstore(add(ptr, 0x04), and(baseToken, 0xffffffffffffffffffffffffffffffffffffffff))
                                mstore(add(ptr, 0x24), and(weth, 0xffffffffffffffffffffffffffffffffffffffff))
                                mstore(add(ptr, 0x44), 500)
                                if staticcall(gas(), fac, ptr, 0x64, 0x00, 0x20) {
                                    pool := mload(0x00)
                                }
                            }
                        }
                    }
                    if (pool != address(0)) {
                        builderBribeWei = _yulV3SwapHop(pool, baseToken, wethAddress, bribeTokenShare);
                        bribeTokenSpent = bribeTokenShare;
                    }
                }

                if (builderBribeWei > 0) {
                    address weth = wethAddress;
                    assembly {
                        let ptr := mload(0x40)
                        mstore(ptr, 0x2e1a7d4d00000000000000000000000000000000000000000000000000000000)
                        mstore(add(ptr, 0x04), builderBribeWei)
                        if iszero(call(gas(), weth, 0, ptr, 0x24, 0x00, 0x00)) { revert(0, 0) }
                        if iszero(call(gas(), coinbase(), builderBribeWei, 0, 0, 0, 0)) { revert(0, 0) }
                    }
                }
            }
        }

        uint256 ownerProfit = netProfit > bribeTokenSpent ? netProfit - bribeTokenSpent : 0;
        if (ownerProfit > 0) {
            _yulTransfer(baseToken, owner, ownerProfit);
        }

        emit TriangularArbitrageExecuted(baseToken, loanAmount, ownerProfit, builderBribeWei, numHops);
    }

    function rescueTokens(address token, uint256 amount) external onlyOwner {
        _yulTransfer(token, owner, amount);
    }

    function rescueETH() external onlyOwner {
        address to = owner;
        assembly {
            if iszero(call(gas(), to, selfbalance(), 0, 0, 0, 0)) { revert(0, 0) }
        }
    }
}
