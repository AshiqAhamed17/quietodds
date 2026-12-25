// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// Stands in for Gloam's payment-message board: anyone posts a sealed ticket for a commitment.
contract MockPayMemo {
    event PaymentMemo(bytes32 indexed paymentCommitment, bytes memo);

    uint256 public count;

    function postMemo(bytes32 paymentCommitment, bytes calldata memo) external {
        count++;
        emit PaymentMemo(paymentCommitment, memo);
    }
}
