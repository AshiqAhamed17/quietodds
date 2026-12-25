// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IGloamVault} from "../../src/interfaces/IGloamVault.sol";

/// Stands in for a Gloam vault with the rules the bridge relies on. A "proof" is the
/// hash of what the real proof binds: unshield [root, nullifier, asset, amount, to],
/// shield (commitment, amount, asset). Unshield keeps a cash-out fee in bps.
contract MockGloamVault is IGloamVault {
    IERC20 public immutable token;
    uint256 public feeBps;
    mapping(bytes32 => bool) public spent;
    mapping(bytes32 => uint256) public shielded;

    error BadProof();
    error Spent();

    constructor(IERC20 token_) {
        token = token_;
    }

    function setFeeBps(uint256 bps) external {
        feeBps = bps;
    }

    function unshieldProof(bytes32 root, bytes32 nullifier, address asset, uint256 amount, address to)
        public
        pure
        returns (bytes memory)
    {
        return abi.encode(keccak256(abi.encode(root, nullifier, asset, amount, to)));
    }

    function shieldProof(bytes32 commitment, uint256 amount, address asset) public pure returns (bytes memory) {
        return abi.encode(keccak256(abi.encode(commitment, amount, asset)));
    }

    function unshield(bytes calldata proof, bytes32 root, bytes32 nullifier, address asset, address to, uint256 amount)
        external
    {
        if (keccak256(proof) != keccak256(unshieldProof(root, nullifier, asset, amount, to))) revert BadProof();
        if (spent[nullifier]) revert Spent();
        spent[nullifier] = true;
        token.transfer(to, amount - (amount * feeBps) / 10_000);
    }

    function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes calldata proof) external payable {
        if (keccak256(proof) != keccak256(shieldProof(commitment, amount, asset))) revert BadProof();
        token.transferFrom(msg.sender, address(this), amount);
        shielded[commitment] = amount;
    }
}
