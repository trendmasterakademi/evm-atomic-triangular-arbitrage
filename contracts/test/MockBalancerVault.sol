// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../interfaces/IBalancerVault.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract MockBalancerVault is IBalancerVault {
    using SafeERC20 for IERC20;

    function flashLoan(
        IFlashLoanRecipient recipient,
        IERC20[] memory tokens,
        uint256[] memory amounts,
        bytes memory userData
    ) external override {
        uint256[] memory feeAmounts = new uint256[](tokens.length);

        // Balancer has 0% flash loan fee
        for (uint256 i = 0; i < tokens.length; i++) {
            feeAmounts[i] = 0;
            // Transfer flash loan capital to recipient
            tokens[i].safeTransfer(address(recipient), amounts[i]);
        }

        // Invoke recipient's callback
        recipient.receiveFlashLoan(tokens, amounts, feeAmounts, userData);

        // Verify recipient repaid the loan
        // (In real Balancer Vault, it pulls or verifies balance)
    }
}
