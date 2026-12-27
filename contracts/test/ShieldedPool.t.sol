// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ShieldedPool} from "../src/ShieldedPool.sol";
import {BatchSwapper} from "../src/BatchSwapper.sol";
import {Markets} from "../src/Markets.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {SpendVerifier} from "../src/verifiers/SpendVerifier.sol";
import {Spend2Verifier} from "../src/verifiers/Spend2Verifier.sol";
import {RedeemVerifier} from "../src/verifiers/RedeemVerifier.sol";

contract TestToken is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory n, uint8 d) ERC20(n, n) {
        _dec = d;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Replays the story from scripts/gen-fixtures.mjs on-chain with real proofs.
contract ShieldedPoolTest is Test {
    ShieldedPool pool;
    Markets markets;
    TestToken usdc;
    TestToken weth;

    address relayer = address(0xbeef);
    address recipient = address(0xcafe);
    address resolver = makeAddr("resolver");
    address priya = makeAddr("priya");
    address arjun = makeAddr("arjun");
    uint64 closeTime;

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new TestToken("USDC", 6);
        weth = new TestToken("WETH", 18);
        markets = new Markets(address(this));
        pool = new ShieldedPool(
            address(this),
            IVerifier(address(new SpendVerifier())),
            IVerifier(address(new Spend2Verifier())),
            IVerifier(address(new RedeemVerifier())),
            markets,
            BatchSwapper(payable(address(0))),
            IERC20(address(usdc)),
            IERC20(address(weth))
        );
        markets.setPool(address(pool));
        markets.setResolver(resolver);
        closeTime = uint64(block.timestamp + 1 hours);
        markets.createMarket(
            "India vs Australia", "India|Australia", 2, closeTime, Markets.Source.Sports, "espn:1", address(0), 0
        );

        usdc.mint(priya, 100e6);
        usdc.mint(arjun, 100e6);
    }

    // --- fixture helpers -----------------------------------------------------

    function _fixture(string memory name) internal view returns (bytes memory proof, bytes32[] memory pi) {
        string memory json = vm.readFile(string.concat("test/fixtures/", name, ".json"));
        proof = vm.parseJsonBytes(json, ".proof");
        pi = vm.parseJsonBytes32Array(json, ".publicInputs");
    }

    function _spendArgs(bytes32[] memory pi) internal pure returns (ShieldedPool.SpendArgs memory a) {
        a.root = uint256(pi[0]);
        a.nullifierHash = uint256(pi[1]);
        a.asset = uint256(pi[2]);
        a.changeCommitment = uint256(pi[3]);
        a.publicAmount = uint256(pi[4]);
        a.actionType = uint256(pi[5]);
        a.actionParam1 = uint256(pi[6]);
        a.actionParam2 = uint256(pi[7]);
        a.outPrecommitment = uint256(pi[8]);
        a.relayer = address(uint160(uint256(pi[9])));
        a.fee = uint256(pi[10]);
        a.recipient = address(uint160(uint256(pi[11])));
    }

    function _redeemArgs(bytes32[] memory pi) internal pure returns (ShieldedPool.RedeemArgs memory a) {
        a.root = uint256(pi[0]);
        a.nullifierHash = uint256(pi[1]);
        a.kind = uint256(pi[2]);
        a.id = uint256(pi[3]);
        a.outCommitment = uint256(pi[9]);
        a.relayer = address(uint160(uint256(pi[10])));
        a.fee = uint256(pi[11]);
    }

    function _deposit(address who, string memory key) internal {
        string memory story = vm.readFile("test/fixtures/story.json");
        uint256 pc = vm.parseJsonUint(story, key);
        vm.startPrank(who);
        usdc.approve(address(pool), 100e6);
        pool.deposit(1, 100e6, pc, hex"aa");
        vm.stopPrank();
    }

    function _spend(string memory name) internal {
        (bytes memory proof, bytes32[] memory pi) = _fixture(name);
        vm.prank(relayer);
        pool.spend(_spendArgs(pi), proof, hex"bb", hex"cc");
    }

    function _redeem(string memory name) internal {
        (bytes memory proof, bytes32[] memory pi) = _fixture(name);
        vm.prank(relayer);
        pool.redeem(_redeemArgs(pi), proof, hex"dd");
    }

    function _bothBet() internal {
        _deposit(priya, ".priyaDepositPrecommitment");
        _spend("bet_priya");
        _deposit(arjun, ".arjunDepositPrecommitment");
        _spend("bet_arjun");
    }

    // --- deposit -------------------------------------------------------------

    function test_depositBuildsLeafOnChain() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        (, bytes32[] memory pi) = _fixture("bet_priya");
        assertEq(pool.getLastRoot(), uint256(pi[0]));
        assertEq(usdc.balanceOf(address(pool)), 100e6);
        assertEq(pool.nextLeafIndex(), 1);
    }

    function test_depositRejectsUnknownAssetAndZero() public {
        vm.startPrank(priya);
        usdc.approve(address(pool), 100e6);
        vm.expectRevert(ShieldedPool.UnknownAsset.selector);
        pool.deposit(9, 1e6, 1, "");
        vm.expectRevert(ShieldedPool.BadAmount.selector);
        pool.deposit(1, 0, 1, "");
        vm.stopPrank();
    }

    // --- guard rails ---------------------------------------------------------

    function test_pauseStopsDepositsOnly() public {
        pool.setDepositsPaused(true);
        vm.startPrank(priya);
        usdc.approve(address(pool), 100e6);
        vm.expectRevert(ShieldedPool.DepositsArePaused.selector);
        pool.deposit(1, 1e6, 1, "");
        vm.stopPrank();
        pool.setDepositsPaused(false);
        _deposit(priya, ".priyaDepositPrecommitment");
    }

    function test_maxDepositAndTvlCap() public {
        pool.setLimits(1, 60e6, 150e6);
        vm.startPrank(priya);
        usdc.approve(address(pool), 100e6);
        vm.expectRevert(ShieldedPool.AboveMaxDeposit.selector);
        pool.deposit(1, 60e6 + 1, 1, "");
        pool.deposit(1, 60e6, 1, "");
        vm.stopPrank();
        vm.startPrank(arjun);
        usdc.approve(address(pool), 100e6);
        pool.deposit(1, 60e6, 2, "");
        // 120 in, cap 150: 30 more fits, 30 + 1 doesn't.
        vm.expectRevert(ShieldedPool.AboveTvlCap.selector);
        pool.deposit(1, 30e6 + 1, 3, "");
        pool.deposit(1, 30e6, 3, "");
        vm.stopPrank();
        // Limits are per asset: WETH is still uncapped.
        weth.mint(arjun, 1000 ether);
        vm.startPrank(arjun);
        weth.approve(address(pool), 1000 ether);
        pool.deposit(2, 1000 ether, 4, "");
        vm.stopPrank();
    }

    function test_zeroLiftsLimits() public {
        pool.setLimits(1, 1, 1);
        pool.setLimits(1, 0, 0);
        _deposit(priya, ".priyaDepositPrecommitment");
    }

    function test_onlyOwnerSetsGuardRails() public {
        vm.startPrank(priya);
        vm.expectRevert();
        pool.setDepositsPaused(true);
        vm.expectRevert();
        pool.setLimits(1, 1, 1);
        vm.stopPrank();
        vm.expectRevert(ShieldedPool.UnknownAsset.selector);
        pool.setLimits(9, 1, 1);
    }

    /// The point of the guard rails: whatever the owner sets, money already in
    /// gets out. Bets, claims and withdrawals all run while paused and capped
    /// below what the pool holds.
    function test_exitsNeverPaused() public {
        _bothBet();
        pool.setDepositsPaused(true);
        pool.setLimits(1, 1, 1);
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);
        _redeem("redeem_priya_win");
        _spend("withdraw_priya");
        assertEq(usdc.balanceOf(recipient), 48e6);
    }

    // --- self-submit (no relayer) --------------------------------------------

    /// With the relayer down, a user proves with their own address as relayer
    /// and fee 0, then sends the transaction from that wallet.
    function test_selfSubmitWithoutFee() public {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);
        _redeem("redeem_priya_win");

        (bytes memory proof, bytes32[] memory pi) = _fixture("withdraw_priya_self");
        ShieldedPool.SpendArgs memory a = _spendArgs(pi);
        assertEq(a.relayer, address(0x5e1f));
        assertEq(a.fee, 0);
        vm.prank(address(0x5e1f));
        pool.spend(a, proof, "", "");
        assertEq(usdc.balanceOf(recipient), 49e6);
        assertEq(usdc.balanceOf(address(0x5e1f)), 0);
    }

    /// The proof names the self-submitter, so nobody else can send it, the
    /// relayer included.
    function test_selfSubmitProofOnlyFromThatWallet() public {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);
        _redeem("redeem_priya_win");

        (bytes memory proof, bytes32[] memory pi) = _fixture("withdraw_priya_self");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.WrongRelayer.selector);
        pool.spend(_spendArgs(pi), proof, "", "");
    }

    // --- spend2: two notes at once -------------------------------------------

    /// After her win Priya holds 128.2 (leaf 6) and 49 (leaf 1). One spend2
    /// withdraws 170, which neither note covers alone.
    function _readyForSpend2() internal returns (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);
        _redeem("redeem_priya_win");
        bytes32[] memory pi;
        (proof, pi) = _fixture("spend2_priya");
        a = _spendArgs(pi);
        nh2 = uint256(pi[12]);
    }

    function test_spend2JoinsTwoNotes() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) = _readyForSpend2();
        uint256 before = usdc.balanceOf(address(pool));
        vm.prank(relayer);
        pool.spend2(a, nh2, proof, hex"bb", "");

        assertEq(usdc.balanceOf(recipient), 170e6);
        assertEq(usdc.balanceOf(relayer), 3.5e6); // 1 + 1 + 0.5 earlier, 1 now
        assertEq(usdc.balanceOf(address(pool)), before - 171e6);
        assertTrue(pool.nullified(a.nullifierHash));
        assertTrue(pool.nullified(nh2));
        assertEq(pool.nextLeafIndex(), 8); // one change note
        // Left: Arjun's change 19 + Priya's change 6.2 + LP fee 1.3.
        assertEq(usdc.balanceOf(address(pool)), 19e6 + 6.2e6 + markets.feesAccrued());
    }

    /// Either note spent on its own first blocks the join: here the second.
    function test_spend2SecondNoteAlreadySpent() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) = _readyForSpend2();
        _spend("withdraw_priya"); // spends leaf 1, the join's second note
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.NullifierSpent.selector);
        pool.spend2(a, nh2, proof, "", "");
    }

    function test_spend2CannotRunTwice() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) = _readyForSpend2();
        vm.startPrank(relayer);
        pool.spend2(a, nh2, proof, "", "");
        vm.expectRevert(ShieldedPool.NullifierSpent.selector);
        pool.spend2(a, nh2, proof, "", "");
        vm.stopPrank();
    }

    function test_spend2SameNoteTwiceRejected() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a,) = _readyForSpend2();
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.SameNoteTwice.selector);
        pool.spend2(a, a.nullifierHash, proof, "", "");
    }

    function test_spend2TamperedSecondNullifierRejected() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) = _readyForSpend2();
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.spend2(a, nh2 + 1, proof, "", "");
    }

    function test_spend2TamperedAmountRejected() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) = _readyForSpend2();
        a.publicAmount = 171e6;
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.spend2(a, nh2, proof, "", "");
    }

    /// A spend2 proof doesn't pass as a one-note spend, nor the reverse.
    function test_spend2ProofsDontCrossVerifiers() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) = _readyForSpend2();
        vm.startPrank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.spend(a, proof, "", "");

        // withdraw_priya spends leaf 1; pair it with the unspent winnings note.
        (bytes memory proof1, bytes32[] memory pi1) = _fixture("withdraw_priya");
        assertTrue(uint256(pi1[1]) == nh2 && a.nullifierHash != nh2);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.spend2(_spendArgs(pi1), a.nullifierHash, proof1, "", "");
        vm.stopPrank();
    }

    function test_spend2OnlyNamedRelayer() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) = _readyForSpend2();
        vm.prank(makeAddr("frontrunner"));
        vm.expectRevert(ShieldedPool.WrongRelayer.selector);
        pool.spend2(a, nh2, proof, "", "");
    }

    function test_spend2Gas() public {
        (bytes memory proof, ShieldedPool.SpendArgs memory a, uint256 nh2) = _readyForSpend2();
        vm.prank(relayer);
        uint256 g = gasleft();
        pool.spend2(a, nh2, proof, "", "");
        emit log_named_uint("gas: two-note withdraw", g - gasleft());
    }

    // --- spend: bet ----------------------------------------------------------

    function test_privateBet() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        _spend("bet_priya");

        uint256[] memory totals = markets.getSideTotals(1);
        assertEq(totals[0], 50e6);
        assertEq(usdc.balanceOf(relayer), 1e6);
        assertEq(usdc.balanceOf(address(pool)), 99e6);
        // change leaf then position leaf, exactly as the fixtures expect
        assertEq(pool.nextLeafIndex(), 3);
        (, bytes32[] memory pi) = _fixture("bet_arjun");
        _deposit(arjun, ".arjunDepositPrecommitment");
        assertEq(pool.getLastRoot(), uint256(pi[0]));
    }

    function test_bothSidesBet() public {
        _bothBet();
        uint256[] memory totals = markets.getSideTotals(1);
        assertEq(totals[0], 50e6);
        assertEq(totals[1], 80e6);
        assertEq(markets.getMarket(1).pot, 130e6);
    }

    function test_nullifierCannotBeReused() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        _spend("bet_priya");
        (bytes memory proof, bytes32[] memory pi) = _fixture("bet_priya");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.NullifierSpent.selector);
        pool.spend(_spendArgs(pi), proof, "", "");
    }

    function test_unknownRootRejected() public {
        (bytes memory proof, bytes32[] memory pi) = _fixture("bet_priya");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.UnknownRoot.selector);
        pool.spend(_spendArgs(pi), proof, "", "");
    }

    function test_onlyNamedRelayerCanSubmit() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        (bytes memory proof, bytes32[] memory pi) = _fixture("bet_priya");
        vm.prank(makeAddr("frontrunner"));
        vm.expectRevert(ShieldedPool.WrongRelayer.selector);
        pool.spend(_spendArgs(pi), proof, "", "");
    }

    function test_tamperedFeeRejected() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        (bytes memory proof, bytes32[] memory pi) = _fixture("bet_priya");
        ShieldedPool.SpendArgs memory a = _spendArgs(pi);
        a.fee = 50e6;
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.spend(a, proof, "", "");
    }

    function test_tamperedSideRejected() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        (bytes memory proof, bytes32[] memory pi) = _fixture("bet_priya");
        ShieldedPool.SpendArgs memory a = _spendArgs(pi);
        a.actionParam2 = 1;
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.spend(a, proof, "", "");
    }

    function test_tamperedActionToWithdrawRejected() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        (bytes memory proof, bytes32[] memory pi) = _fixture("bet_priya");
        ShieldedPool.SpendArgs memory a = _spendArgs(pi);
        a.actionType = pool.ACTION_WITHDRAW();
        a.recipient = makeAddr("thief");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.spend(a, proof, "", "");
    }

    function test_betAfterCloseRejected() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        vm.warp(closeTime);
        (bytes memory proof, bytes32[] memory pi) = _fixture("bet_priya");
        vm.prank(relayer);
        vm.expectRevert(Markets.MarketClosed.selector);
        pool.spend(_spendArgs(pi), proof, "", "");
    }

    function test_onlyPoolCanAddBets() public {
        vm.expectRevert(Markets.NotPool.selector);
        markets.addBet(1, 0, 1_000e6);
    }

    // --- redeem --------------------------------------------------------------

    function test_winnerClaimsHiddenPayout() public {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);

        uint256 relayerBefore = usdc.balanceOf(relayer);
        _redeem("redeem_priya_win");
        assertEq(usdc.balanceOf(relayer) - relayerBefore, 0.5e6);
        assertEq(pool.nextLeafIndex(), 7);
        assertEq(pool.getLastRoot(), _rootAfter("withdraw_priya"));
    }

    function test_redeemBeforeResolutionRejected() public {
        _bothBet();
        (bytes memory proof, bytes32[] memory pi) = _fixture("redeem_priya_win");
        vm.prank(relayer);
        vm.expectRevert(Markets.NotFinal.selector);
        pool.redeem(_redeemArgs(pi), proof, "");
    }

    function test_winProofFailsWhenOtherSideWon() public {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 1);
        (bytes memory proof, bytes32[] memory pi) = _fixture("redeem_priya_win");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.redeem(_redeemArgs(pi), proof, "");
    }

    function test_cannotClaimTwice() public {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);
        _redeem("redeem_priya_win");
        (bytes memory proof, bytes32[] memory pi) = _fixture("redeem_priya_win");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.NullifierSpent.selector);
        pool.redeem(_redeemArgs(pi), proof, "");
    }

    function test_refundWhenCancelled() public {
        _bothBet();
        vm.prank(resolver);
        markets.cancel(1);
        _redeem("redeem_arjun_refund");
        assertEq(pool.nextLeafIndex(), 7);
    }

    function test_refundProofFailsOnResolvedMarket() public {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);
        (bytes memory proof, bytes32[] memory pi) = _fixture("redeem_arjun_refund");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.redeem(_redeemArgs(pi), proof, "");
    }

    function test_unknownRedeemKindRejected() public {
        _bothBet();
        (bytes memory proof, bytes32[] memory pi) = _fixture("redeem_priya_win");
        ShieldedPool.RedeemArgs memory a = _redeemArgs(pi);
        a.kind = 7;
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.BadKind.selector);
        pool.redeem(a, proof, "");
    }

    // --- withdraw + full story -----------------------------------------------

    function test_fullStoryAndSolvency() public {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);
        _redeem("redeem_priya_win");
        _spend("withdraw_priya");

        assertEq(usdc.balanceOf(recipient), 48e6);
        assertEq(pool.nextLeafIndex(), 8);

        // In: 200. Out: relayer fees 1 + 1 + 0.5 + 1, withdrawal 48.
        uint256 poolBalance = usdc.balanceOf(address(pool));
        assertEq(poolBalance, 148.5e6);
        // Owed: Priya's winnings 128.2 + Arjun's change 19 + Priya's 0 change
        // + protocol fee 1.3 for LPs. Rounding dust would stay in the pool.
        assertEq(poolBalance, 128.2e6 + 19e6 + 0 + markets.feesAccrued());
    }

    function test_tamperedRecipientRejected() public {
        _bothBet();
        vm.warp(closeTime);
        vm.prank(resolver);
        markets.resolve(1, 0);
        _redeem("redeem_priya_win");
        (bytes memory proof, bytes32[] memory pi) = _fixture("withdraw_priya");
        ShieldedPool.SpendArgs memory a = _spendArgs(pi);
        a.recipient = makeAddr("thief");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPool.InvalidProof.selector);
        pool.spend(a, proof, "", "");
    }

    function test_spendGas() public {
        _deposit(priya, ".priyaDepositPrecommitment");
        (bytes memory proof, bytes32[] memory pi) = _fixture("bet_priya");
        ShieldedPool.SpendArgs memory a = _spendArgs(pi);
        vm.prank(relayer);
        uint256 g = gasleft();
        pool.spend(a, proof, "", "");
        emit log_named_uint("gas: private bet", g - gasleft());
    }

    function _rootAfter(string memory name) internal view returns (uint256) {
        (, bytes32[] memory pi) = _fixture(name);
        return uint256(pi[0]);
    }
}
