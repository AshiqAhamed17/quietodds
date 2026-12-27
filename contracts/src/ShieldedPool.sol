// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {PoseidonT5} from "poseidon-solidity/PoseidonT5.sol";
import {PoseidonT6} from "poseidon-solidity/PoseidonT6.sol";
import {PoseidonMerkleTree} from "./PoseidonMerkleTree.sol";
import {IVerifier} from "./interfaces/IVerifier.sol";
import {Markets} from "./Markets.sol";
import {BatchSwapper} from "./BatchSwapper.sol";

/// @title ShieldedPool
/// @notice The private balance behind QuietOdds. Users deposit once, then bet,
///         claim and withdraw with zero-knowledge proofs, so no bet, side or
///         payout can be linked to the depositor.
///
///         Every holding is a leaf in one Poseidon tree (see circuits/lib):
///           balance  = H(1, asset, amount, precommitment)
///           position = H(2, market, side, stake, precommitment)
///           ticket   = H(3, batch, amountIn, precommitment)
///         The contract builds every leaf whose amount is public itself, so a
///         client can never mint value; leaves with hidden amounts (change,
///         payouts) are proven well-formed by the circuits.
///
///         Guard rails for a capped launch: the owner can pause new deposits
///         and cap them per deposit and in total, per asset. Nothing the owner
///         can do touches money already in: spends (withdrawals, bets, batch
///         joins) and redeems never check the pause or the caps.
contract ShieldedPool is PoseidonMerkleTree, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant TAG_BALANCE = 1;
    uint256 public constant TAG_POSITION = 2;
    uint256 public constant TAG_TICKET = 3;

    uint256 public constant ASSET_USDC = 1;
    uint256 public constant ASSET_WETH = 2;

    uint256 public constant ACTION_WITHDRAW = 1;
    uint256 public constant ACTION_BET = 2;
    uint256 public constant ACTION_BATCH_JOIN = 3;

    /// Matches the circuits' range checks: balances are u128, stakes u96.
    uint256 internal constant MAX_AMOUNT = 2 ** 96 - 1;

    /// Public inputs of the `spend` circuit, in circuit order.
    struct SpendArgs {
        uint256 root;
        uint256 nullifierHash;
        uint256 asset;
        uint256 changeCommitment;
        uint256 publicAmount;
        uint256 actionType;
        uint256 actionParam1;
        uint256 actionParam2;
        uint256 outPrecommitment;
        address relayer;
        uint256 fee;
        address recipient;
    }

    /// Caller-supplied public inputs of the `redeem` circuit. The ratio, side
    /// rule and output asset are filled in from contract state.
    struct RedeemArgs {
        uint256 root;
        uint256 nullifierHash;
        uint256 kind;
        uint256 id;
        uint256 outCommitment;
        address relayer;
        uint256 fee;
    }

    IVerifier public immutable spendVerifier;
    /// Two-note join-split: `spend` with a second input note.
    IVerifier public immutable spend2Verifier;
    IVerifier public immutable redeemVerifier;
    Markets public immutable markets;
    BatchSwapper public immutable batches;

    /// Per-asset deposit limits, in the asset's base units. 0 means no limit.
    struct Limits {
        uint128 maxDeposit; // largest single deposit
        uint128 tvlCap; // most the pool may hold of this asset after a deposit
    }

    mapping(uint256 assetId => IERC20) public assets;
    mapping(uint256 nullifierHash => bool) public nullified;
    mapping(uint256 assetId => Limits) public limits;
    /// Stops new deposits only. Exits are never paused.
    bool public depositsPaused;

    event Deposit(address indexed from, uint256 indexed asset, uint256 amount, uint256 leafIndex);
    event Spend(uint256 indexed nullifierHash, uint256 indexed actionType, uint256 asset, uint256 publicAmount);
    /// Emitted with `Spend` by `spend2`, for its second input note.
    event SpendSecondNote(uint256 indexed nullifierHash2, uint256 indexed nullifierHash);
    event Redeem(uint256 indexed nullifierHash, uint256 indexed kind, uint256 indexed id);
    event Withdrawal(address indexed recipient, uint256 indexed asset, uint256 amount);
    event DepositsPaused(bool paused);
    event LimitsSet(uint256 indexed asset, uint256 maxDeposit, uint256 tvlCap);

    error UnknownAsset();
    error BadAmount();
    error UnknownRoot();
    error NullifierSpent();
    error WrongRelayer();
    error InvalidProof();
    error UnknownAction();
    error BetsAreUsdcOnly();
    error ZeroRecipient();
    error BadKind();
    error NotBatches();
    error DepositsArePaused();
    error AboveMaxDeposit();
    error AboveTvlCap();
    error SameNoteTwice();

    constructor(
        address owner_,
        IVerifier spendVerifier_,
        IVerifier spend2Verifier_,
        IVerifier redeemVerifier_,
        Markets markets_,
        BatchSwapper batches_,
        IERC20 usdc,
        IERC20 weth
    ) Ownable(owner_) {
        spendVerifier = spendVerifier_;
        spend2Verifier = spend2Verifier_;
        redeemVerifier = redeemVerifier_;
        markets = markets_;
        batches = batches_;
        assets[ASSET_USDC] = usdc;
        assets[ASSET_WETH] = weth;
    }

    // --- guard rails (owner) -------------------------------------------------

    function setDepositsPaused(bool paused) external onlyOwner {
        depositsPaused = paused;
        emit DepositsPaused(paused);
    }

    /// @notice Caps deposits of `asset`; 0 lifts a limit. Lowering the TVL cap
    ///         below what the pool holds only blocks new deposits.
    function setLimits(uint256 asset, uint128 maxDeposit, uint128 tvlCap) external onlyOwner {
        _token(asset);
        limits[asset] = Limits(maxDeposit, tvlCap);
        emit LimitsSet(asset, maxDeposit, tvlCap);
    }

    // --- deposit -------------------------------------------------------------

    /// @notice Shields `amount` of `asset` into a new private balance note.
    ///         Public: who deposited how much. Hidden: everything after.
    /// @param precommitment H(nullifier, secret), derived from the user's keys.
    /// @param ciphertext The note encrypted to the user's viewing key (backup).
    function deposit(uint256 asset, uint256 amount, uint256 precommitment, bytes calldata ciphertext)
        external
        nonReentrant
        returns (uint256 leafIndex)
    {
        IERC20 token = _token(asset);
        if (amount == 0 || amount > MAX_AMOUNT) revert BadAmount();
        if (precommitment >= SNARK_FIELD) revert NotInField();
        _checkLimits(token, asset, amount);

        token.safeTransferFrom(msg.sender, address(this), amount);
        leafIndex = _insert(PoseidonT5.hash([TAG_BALANCE, asset, amount, precommitment]), ciphertext);
        emit Deposit(msg.sender, asset, amount, leafIndex);
    }

    // --- spend ---------------------------------------------------------------

    /// @notice Spends one balance note: a hidden change note goes back into the
    ///         tree and `publicAmount` is routed by the action. Usually sent by
    ///         a relayer, so the user's wallet never appears.
    /// @param changeCiphertext Backup of the change note for the owner.
    /// @param outCiphertext Backup of the action's output note (position or ticket), if any.
    function spend(
        SpendArgs calldata a,
        bytes calldata proof,
        bytes calldata changeCiphertext,
        bytes calldata outCiphertext
    ) external nonReentrant {
        IERC20 token = _token(a.asset);
        _checkNullifier(a.root, a.nullifierHash, a.relayer);
        _verify(spendVerifier, proof, _spendInputs(a, 12));
        nullified[a.nullifierHash] = true;
        _route(token, a, changeCiphertext, outCiphertext);
    }

    /// @notice `spend` with two input notes of the same asset, so an action
    ///         can use more than the largest single note. Both notes are
    ///         proven under `a.root`; their sum splits exactly like `spend`.
    /// @param nullifierHash2 The second note's nullifier hash (public input 12).
    function spend2(
        SpendArgs calldata a,
        uint256 nullifierHash2,
        bytes calldata proof,
        bytes calldata changeCiphertext,
        bytes calldata outCiphertext
    ) external nonReentrant {
        IERC20 token = _token(a.asset);
        _checkNullifier(a.root, a.nullifierHash, a.relayer);
        if (nullified[nullifierHash2]) revert NullifierSpent();
        // The circuit enforces this too; checked here so one note can never be burned for two.
        if (nullifierHash2 == a.nullifierHash) revert SameNoteTwice();
        bytes32[] memory inputs = _spendInputs(a, 13);
        inputs[12] = bytes32(nullifierHash2);
        _verify(spend2Verifier, proof, inputs);
        nullified[a.nullifierHash] = true;
        nullified[nullifierHash2] = true;
        emit SpendSecondNote(nullifierHash2, a.nullifierHash);
        _route(token, a, changeCiphertext, outCiphertext);
    }

    // --- redeem --------------------------------------------------------------

    /// @notice Turns a winning (or refunded) position, or an executed batch
    ///         ticket, into a hidden balance note. The payout ratio comes from
    ///         Markets or BatchSwapper, never from the caller, so a losing
    ///         position cannot produce a valid proof and a ticket can only claim
    ///         its pro-rata share: floor(amountIn * amountOut / totalIn).
    function redeem(RedeemArgs calldata a, bytes calldata proof, bytes calldata outCiphertext) external nonReentrant {
        _checkNullifier(a.root, a.nullifierHash, a.relayer);
        if (a.fee > MAX_AMOUNT) revert BadAmount();

        uint256 num;
        uint256 den;
        uint256 requiredSide;
        bool anySide;
        uint256 assetOut;
        if (a.kind == TAG_POSITION) {
            uint8 side;
            (num, den, side, anySide) = markets.redeemTerms(a.id);
            requiredSide = side;
            assetOut = ASSET_USDC;
        } else if (a.kind == TAG_TICKET) {
            // Tickets carry no side; the circuit skips the side rule for them.
            (num, den, assetOut) = batches.redeemTerms(a.id);
            anySide = true;
        } else {
            revert BadKind();
        }

        bytes32[] memory inputs = new bytes32[](12);
        inputs[0] = bytes32(a.root);
        inputs[1] = bytes32(a.nullifierHash);
        inputs[2] = bytes32(a.kind);
        inputs[3] = bytes32(a.id);
        inputs[4] = bytes32(requiredSide);
        inputs[5] = bytes32(anySide ? uint256(1) : 0);
        inputs[6] = bytes32(num);
        inputs[7] = bytes32(den);
        inputs[8] = bytes32(assetOut);
        inputs[9] = bytes32(a.outCommitment);
        inputs[10] = bytes32(uint256(uint160(a.relayer)));
        inputs[11] = bytes32(a.fee);
        _verify(redeemVerifier, proof, inputs);

        nullified[a.nullifierHash] = true;
        _insert(a.outCommitment, outCiphertext);
        if (a.fee > 0) _token(assetOut).safeTransfer(msg.sender, a.fee);
        emit Redeem(a.nullifierHash, a.kind, a.id);
    }

    // --- batch swaps ---------------------------------------------------------

    /// @notice Hands a batch's pooled input to the BatchSwapper for its one
    ///         swap. The output comes back here before the call returns.
    function releaseToBatches(uint256 asset, uint256 amount) external nonReentrant {
        if (msg.sender != address(batches)) revert NotBatches();
        _token(asset).safeTransfer(msg.sender, amount);
    }

    /// @notice Hands the markets' accrued 1% protocol fee (USDC that sits here,
    ///         set aside from resolved pots) to the BatchSwapper, which donates
    ///         it to the v4 pool's LPs.
    function releaseFees() external nonReentrant returns (uint256 amount) {
        if (msg.sender != address(batches)) revert NotBatches();
        amount = markets.takeFees();
        if (amount > 0) assets[ASSET_USDC].safeTransfer(msg.sender, amount);
    }

    // --- internals -----------------------------------------------------------

    /// @dev `spend`'s twelve public inputs, in circuit order, in an array of
    ///      `len` (spend2 appends its second nullifier hash).
    function _spendInputs(SpendArgs calldata a, uint256 len) internal pure returns (bytes32[] memory inputs) {
        if (a.publicAmount > MAX_AMOUNT || a.fee > MAX_AMOUNT) revert BadAmount();
        inputs = new bytes32[](len);
        inputs[0] = bytes32(a.root);
        inputs[1] = bytes32(a.nullifierHash);
        inputs[2] = bytes32(a.asset);
        inputs[3] = bytes32(a.changeCommitment);
        inputs[4] = bytes32(a.publicAmount);
        inputs[5] = bytes32(a.actionType);
        inputs[6] = bytes32(a.actionParam1);
        inputs[7] = bytes32(a.actionParam2);
        inputs[8] = bytes32(a.outPrecommitment);
        inputs[9] = bytes32(uint256(uint160(a.relayer)));
        inputs[10] = bytes32(a.fee);
        inputs[11] = bytes32(uint256(uint160(a.recipient)));
    }

    /// @dev After a verified spend: insert the change note, route
    ///      `publicAmount` by the action, pay the relayer.
    function _route(IERC20 token, SpendArgs calldata a, bytes calldata changeCiphertext, bytes calldata outCiphertext)
        internal
    {
        _insert(a.changeCommitment, changeCiphertext);

        if (a.actionType == ACTION_WITHDRAW) {
            if (a.recipient == address(0)) revert ZeroRecipient();
            token.safeTransfer(a.recipient, a.publicAmount);
            emit Withdrawal(a.recipient, a.asset, a.publicAmount);
        } else if (a.actionType == ACTION_BET) {
            if (a.asset != ASSET_USDC) revert BetsAreUsdcOnly();
            if (a.publicAmount == 0 || a.actionParam2 >= markets.MAX_SIDES()) revert BadAmount();
            if (a.outPrecommitment >= SNARK_FIELD) revert NotInField();
            markets.addBet(a.actionParam1, uint8(a.actionParam2), a.publicAmount);
            _insert(
                PoseidonT6.hash([TAG_POSITION, a.actionParam1, a.actionParam2, a.publicAmount, a.outPrecommitment]),
                outCiphertext
            );
        } else if (a.actionType == ACTION_BATCH_JOIN) {
            // BatchSwapper checks the batch is open and takes this asset.
            if (a.outPrecommitment >= SNARK_FIELD) revert NotInField();
            batches.join(a.actionParam1, a.asset, a.publicAmount);
            _insert(PoseidonT5.hash([TAG_TICKET, a.actionParam1, a.publicAmount, a.outPrecommitment]), outCiphertext);
        } else {
            revert UnknownAction();
        }

        if (a.fee > 0) token.safeTransfer(msg.sender, a.fee);
        emit Spend(a.nullifierHash, a.actionType, a.asset, a.publicAmount);
    }

    /// @dev The TVL is the pool's token balance: open stakes and batch inputs
    ///      included, since they sit here too. A direct transfer counts toward
    ///      it, so a donation can only use up cap, never move money.
    function _checkLimits(IERC20 token, uint256 asset, uint256 amount) internal view {
        if (depositsPaused) revert DepositsArePaused();
        Limits memory l = limits[asset];
        if (l.maxDeposit != 0 && amount > l.maxDeposit) revert AboveMaxDeposit();
        if (l.tvlCap != 0 && token.balanceOf(address(this)) + amount > l.tvlCap) revert AboveTvlCap();
    }

    function _token(uint256 asset) internal view returns (IERC20 token) {
        token = assets[asset];
        if (address(token) == address(0)) revert UnknownAsset();
    }

    /// @dev `relayer == 0` lets anyone submit (self-relay); otherwise only the
    ///      named relayer can, so a front-runner cannot steal its fee.
    function _checkNullifier(uint256 root, uint256 nullifierHash, address relayer) internal view {
        if (!isKnownRoot(root)) revert UnknownRoot();
        if (nullified[nullifierHash]) revert NullifierSpent();
        if (relayer != address(0) && relayer != msg.sender) revert WrongRelayer();
    }

    function _verify(IVerifier verifier, bytes calldata proof, bytes32[] memory inputs) internal view {
        for (uint256 i = 0; i < inputs.length; i++) {
            if (uint256(inputs[i]) >= SNARK_FIELD) revert NotInField();
        }
        // The generated verifiers revert on a bad proof; treat `false` the same.
        try verifier.verify(proof, inputs) returns (bool ok) {
            if (!ok) revert InvalidProof();
        } catch {
            revert InvalidProof();
        }
    }
}
