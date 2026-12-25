// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// The part of a Gloam vault (ShieldPoolPayments, gloam.trade) that QuietOdds calls.
/// `unshield` spends a whole note and pays `amount` minus the vault's cash-out fee to
/// `to`; its proof binds [root, nullifier, asset, amount, to]. `shieldBound` pulls
/// `amount` of `asset` from the caller into a new note `commitment`; its proof binds
/// the commitment to (amount, asset).
interface IGloamVault {
    function unshield(bytes calldata proof, bytes32 root, bytes32 nullifier, address asset, address to, uint256 amount)
        external;

    function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes calldata proof) external payable;
}
