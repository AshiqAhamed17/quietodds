// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IGloamVault} from "./interfaces/IGloamVault.sol";
import {ShieldedPool} from "./ShieldedPool.sol";

/// @notice A one-use address that hands its USDC to whoever deploys it (the bridge),
///         then leaves no code behind.
contract GloamDrop {
    constructor(IERC20 token) {
        require(token.transfer(msg.sender, token.balanceOf(address(this))), "drop transfer failed");
        assembly {
            return(0, 0)
        }
    }
}

/// @title GloamBridge
/// @notice Moves USDC between Gloam (gloam.trade) and a private QuietOdds balance.
///
///         Gloam's unshield proof binds only [root, nullifier, asset, amount, to],
///         and a QuietOdds withdraw binds only its recipient. So the recipient is a
///         drop: a CREATE2 address whose salt is the hash of where the money must
///         go next (the new note, the relayer and its fee). Whoever pays into a drop
///         and whoever collects it, the money can only end up at that destination.
///
///         - Fund from Gloam: unshield a Gloam note to a drop and, in the same call,
///           collect it and deposit into ShieldedPool.
///         - Cash out to Gloam: a QuietOdds withdraw pays a drop; `cashOutToGloam`
///           collects it and shields it into a Gloam note.
///
///         Anyone can call either: the destination is fixed by the salt, so a front-
///         runner gains nothing. No admin; holds nothing between calls.
contract GloamBridge is ReentrancyGuard {
    using SafeERC20 for IERC20;

    IGloamVault public immutable vault;
    ShieldedPool public immutable shieldedPool;
    IERC20 public immutable usdc;
    /// keccak256 of GloamDrop's creation code with `usdc` as its argument.
    bytes32 public immutable dropCodeHash;

    /// A new private QuietOdds note, paid for from Gloam.
    struct IntoQuietOdds {
        /// What the note holds (the ciphertext must encrypt this amount).
        uint256 amount;
        uint256 precommitment;
        bytes ciphertext;
        /// Gets `fee`, plus anything above amount + fee (a cash-out fee lower than expected).
        address relayer;
        uint256 fee;
    }

    /// A new Gloam note, paid for from a QuietOdds withdraw.
    struct IntoGloam {
        uint256 amount;
        bytes32 commitment;
        address relayer;
        uint256 fee;
    }

    /// Gloam unshield arguments; `to` is always the drop and `asset` USDC.
    struct Unshield {
        bytes proof;
        bytes32 root;
        bytes32 nullifier;
        /// The whole Gloam note; the drop receives this minus Gloam's cash-out fee.
        uint256 amount;
    }

    event FundedFromGloam(address indexed drop, uint256 indexed leafIndex, uint256 received, uint256 fee);
    event CashedOutToGloam(address indexed drop, bytes32 indexed commitment, uint256 received, uint256 fee);

    error Short(uint256 received, uint256 needed);

    constructor(IGloamVault vault_, ShieldedPool shieldedPool_) {
        vault = vault_;
        shieldedPool = shieldedPool_;
        usdc = shieldedPool_.assets(shieldedPool_.ASSET_USDC());
        dropCodeHash = keccak256(abi.encodePacked(type(GloamDrop).creationCode, abi.encode(usdc)));
        usdc.forceApprove(address(shieldedPool_), type(uint256).max);
        usdc.forceApprove(address(vault_), type(uint256).max);
    }

    // --- drops ---------------------------------------------------------------

    function saltIntoQuietOdds(IntoQuietOdds calldata p) public pure returns (bytes32) {
        return keccak256(abi.encode("quietodds", p.amount, p.precommitment, keccak256(p.ciphertext), p.relayer, p.fee));
    }

    function saltIntoGloam(IntoGloam calldata p) public pure returns (bytes32) {
        return keccak256(abi.encode("gloam", p.amount, p.commitment, p.relayer, p.fee));
    }

    /// The drop for `salt`: pay into it before it is collected, never after.
    function dropAddress(bytes32 salt) public view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, dropCodeHash)))));
    }

    // --- Gloam → QuietOdds -----------------------------------------------------

    /// @param u The Gloam unshield to the drop. Empty `proof` if someone already sent it.
    /// @return leafIndex The new note's position in the QuietOdds tree.
    function fundFromGloam(Unshield calldata u, IntoQuietOdds calldata p)
        external
        nonReentrant
        returns (uint256 leafIndex)
    {
        bytes32 salt = saltIntoQuietOdds(p);
        address drop = dropAddress(salt);
        if (u.proof.length != 0) vault.unshield(u.proof, u.root, u.nullifier, address(usdc), drop, u.amount);
        uint256 received = _collect(salt, p.amount + p.fee);
        _payRelayer(p.relayer, received - p.amount);
        leafIndex = shieldedPool.deposit(shieldedPool.ASSET_USDC(), p.amount, p.precommitment, p.ciphertext);
        emit FundedFromGloam(drop, leafIndex, received, received - p.amount);
    }

    // --- QuietOdds → Gloam -----------------------------------------------------

    /// @param shieldProof Gloam's shield proof for (p.amount, USDC, p.commitment).
    function cashOutToGloam(IntoGloam calldata p, bytes calldata shieldProof) external nonReentrant {
        bytes32 salt = saltIntoGloam(p);
        uint256 received = _collect(salt, p.amount + p.fee);
        _payRelayer(p.relayer, received - p.amount);
        vault.shieldBound(address(usdc), p.amount, p.commitment, shieldProof);
        emit CashedOutToGloam(dropAddress(salt), p.commitment, received, received - p.amount);
    }

    // --- internals -------------------------------------------------------------

    /// Deploys the drop, which hands over its USDC. Reverts (and so undoes an
    /// unshield in the same call) unless it held at least `needed`; the money then
    /// stays at the drop for a later try.
    function _collect(bytes32 salt, uint256 needed) internal returns (uint256 received) {
        uint256 before = usdc.balanceOf(address(this));
        new GloamDrop{salt: salt}(usdc);
        received = usdc.balanceOf(address(this)) - before;
        if (received < needed) revert Short(received, needed);
    }

    /// Self-submits name no relayer: anything over the amount goes to the caller.
    function _payRelayer(address relayer, uint256 value) internal {
        if (value != 0) usdc.safeTransfer(relayer == address(0) ? msg.sender : relayer, value);
    }
}
