// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../interfaces/IDexRouters.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract MockDexRouter is ISwapRouter, IUniswapV2Router02 {
    using SafeERC20 for IERC20;

    // Rate mapping: keccak256(tokenIn, tokenOut) => multiplier (scaled by 1e6)
    mapping(bytes32 => uint256) public rates;

    function setRate(address tokenIn, address tokenOut, uint256 rateScaled1e6) external {
        rates[keccak256(abi.encodePacked(tokenIn, tokenOut))] = rateScaled1e6;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        IERC20(params.tokenIn).safeTransferFrom(msg.sender, address(this), params.amountIn);

        uint256 rate = rates[keccak256(abi.encodePacked(params.tokenIn, params.tokenOut))];
        if (rate == 0) rate = 1e6; // Default 1:1

        amountOut = (params.amountIn * rate) / 1e6;
        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 /* amountOutMin */,
        address[] calldata path,
        address to,
        uint256 /* deadline */
    ) external override returns (uint256[] memory amounts) {
        address tokenIn = path[0];
        address tokenOut = path[path.length - 1];

        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);

        uint256 rate = rates[keccak256(abi.encodePacked(tokenIn, tokenOut))];
        if (rate == 0) rate = 1e6;

        uint256 amountOut = (amountIn * rate) / 1e6;
        IERC20(tokenOut).safeTransfer(to, amountOut);

        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = amountOut;
    }
}
