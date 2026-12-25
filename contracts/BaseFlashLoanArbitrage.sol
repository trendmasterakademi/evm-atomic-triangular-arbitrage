// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IPoolAddressesProvider {
    function getPool() external view returns (address);
}

interface IPool {
    function flashLoanSimple(
        address receiverAddress,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16 referralCode
    ) external;
}

// Base Uniswap v3 SwapRouter02 (7-parameter ExactInputSingleParams without deadline)
interface ISwapRouterBase02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

interface IAerodromeRouter {
    struct Route {
        address from;
        address to;
        bool stable;
        address factory;
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        Route[] calldata routes,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}

contract BaseFlashLoanArbitrage is Ownable {
    using SafeERC20 for IERC20;

    IPoolAddressesProvider public immutable ADDRESSES_PROVIDER;
    IPool public immutable POOL;

    uint8 public constant DEX_TYPE_UNISWAP_V3 = 1;
    uint8 public constant DEX_TYPE_AERODROME  = 2;

    struct ArbitrageRoute {
        address asset;
        address intermediateToken;
        address router1;
        uint8 routerType1;
        uint24 uniV3Fee1;
        bool aeroStable1;
        address aeroFactory1;
        address router2;
        uint8 routerType2;
        uint24 uniV3Fee2;
        bool aeroStable2;
        address aeroFactory2;
        uint256 minProfit;
    }

    event ArbitrageExecuted(
        address indexed asset,
        uint256 loanAmount,
        uint256 totalDebt,
        uint256 finalBalance,
        uint256 netProfit
    );

    constructor(address _addressProvider) Ownable(msg.sender) {
        require(_addressProvider != address(0), "Gecersiz provider");
        ADDRESSES_PROVIDER = IPoolAddressesProvider(_addressProvider);
        POOL = IPool(IPoolAddressesProvider(_addressProvider).getPool());
    }

    function executeArbitrage(uint256 amount, ArbitrageRoute calldata route) external onlyOwner {
        require(amount > 0, "Miktar sifir olamaz");
        bytes memory params = abi.encode(route);
        POOL.flashLoanSimple(address(this), route.asset, amount, params, 0);
    }

    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external returns (bool) {
        require(msg.sender == address(POOL), "Sadece Aave Pool cagirabilir");
        require(initiator == address(this), "Yetkisiz initiator");

        ArbitrageRoute memory route = abi.decode(params, (ArbitrageRoute));
        uint256 totalDebt = amount + premium;

        uint256 intermediateBalance = _executeSwapLeg(
            route.router1,
            route.routerType1,
            route.asset,
            route.intermediateToken,
            amount,
            route.uniV3Fee1,
            route.aeroStable1,
            route.aeroFactory1
        );

        _executeSwapLeg(
            route.router2,
            route.routerType2,
            route.intermediateToken,
            route.asset,
            intermediateBalance,
            route.uniV3Fee2,
            route.aeroStable2,
            route.aeroFactory2
        );

        uint256 currentBalance = IERC20(asset).balanceOf(address(this));
        require(currentBalance >= totalDebt + route.minProfit, "Arbitraj yetersiz kar: Revert");

        IERC20(asset).forceApprove(address(POOL), totalDebt);

        uint256 netProfit = currentBalance - totalDebt;
        if (netProfit > 0) {
            IERC20(asset).safeTransfer(owner(), netProfit);
        }

        emit ArbitrageExecuted(asset, amount, totalDebt, currentBalance, netProfit);
        return true;
    }

    function _executeSwapLeg(
        address router,
        uint8 routerType,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint24 uniV3Fee,
        bool aeroStable,
        address aeroFactory
    ) internal returns (uint256 amountOut) {
        IERC20(tokenIn).forceApprove(router, amountIn);

        if (routerType == DEX_TYPE_UNISWAP_V3) {
            ISwapRouterBase02.ExactInputSingleParams memory params = ISwapRouterBase02.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: uniV3Fee,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });
            amountOut = ISwapRouterBase02(router).exactInputSingle(params);
        } else if (routerType == DEX_TYPE_AERODROME) {
            IAerodromeRouter.Route[] memory routes = new IAerodromeRouter.Route[](1);
            routes[0] = IAerodromeRouter.Route({
                from: tokenIn,
                to: tokenOut,
                stable: aeroStable,
                factory: aeroFactory
            });
            uint256[] memory amounts = IAerodromeRouter(router).swapExactTokensForTokens(
                amountIn,
                0,
                routes,
                address(this),
                block.timestamp + 300
            );
            amountOut = amounts[amounts.length - 1];
        } else {
            revert("Bilinmeyen DEX tipi");
        }
    }

    function emergencyWithdraw(address token) external onlyOwner {
        uint256 balance = IERC20(token).balanceOf(address(this));
        if (balance > 0) {
            IERC20(token).safeTransfer(owner(), balance);
        }
    }

    function emergencyWithdrawETH() external onlyOwner {
        uint256 balance = address(this).balance;
        if (balance > 0) {
            payable(owner()).transfer(balance);
        }
    }

    receive() external payable {}
}
