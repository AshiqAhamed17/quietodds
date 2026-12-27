// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ShieldedPool} from "../src/ShieldedPool.sol";
import {BatchSwapper} from "../src/BatchSwapper.sol";
import {Markets} from "../src/Markets.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {GloamBridge} from "../src/GloamBridge.sol";
import {MockGloamVault} from "./mocks/MockGloamVault.sol";
import {TestToken} from "./ShieldedPool.t.sol";

contract GloamBridgeTest is Test {
    ShieldedPool pool;
    MockGloamVault vault;
    GloamBridge bridge;
    TestToken usdc;

    address relayer = makeAddr("relayer");
    bytes32 constant ROOT = bytes32(uint256(1));
    bytes32 constant NULLIFIER = bytes32(uint256(2));
    uint256 constant NOTE = 10e6; // the Gloam note being unshielded

    function setUp() public {
        usdc = new TestToken("USDC", 6);
        pool = new ShieldedPool(
            address(this),
            IVerifier(address(0)),
            IVerifier(address(0)),
            IVerifier(address(0)),
            Markets(address(0)),
            BatchSwapper(payable(address(0))),
            IERC20(address(usdc)),
            IERC20(address(new TestToken("WETH", 18)))
        );
        vault = new MockGloamVault(IERC20(address(usdc)));
        bridge = new GloamBridge(vault, pool);
        usdc.mint(address(vault), 1_000e6);
        vault.setFeeBps(25); // 0.25%, as on Gloam's testnets
    }

    // --- Gloam → QuietOdds -----------------------------------------------------

    /// What a 10 USDC note pays out after a 0.25% cash-out fee, less a 0.05 relayer fee.
    function _into(uint256 precommitment) internal view returns (GloamBridge.IntoQuietOdds memory) {
        return GloamBridge.IntoQuietOdds({
            amount: NOTE - (NOTE * 25) / 10_000 - 0.05e6,
            precommitment: precommitment,
            ciphertext: hex"c0ffee",
            relayer: relayer,
            fee: 0.05e6
        });
    }

    function _unshield(address drop) internal view returns (GloamBridge.Unshield memory) {
        return
            GloamBridge.Unshield(vault.unshieldProof(ROOT, NULLIFIER, address(usdc), NOTE, drop), ROOT, NULLIFIER, NOTE);
    }

    function _drop(GloamBridge.IntoQuietOdds memory p) internal view returns (address) {
        return bridge.dropAddress(bridge.saltIntoQuietOdds(p));
    }

    function test_FundsAPrivateNoteFromAGloamNote() public {
        GloamBridge.IntoQuietOdds memory p = _into(123);
        address drop = _drop(p);

        vm.prank(relayer);
        uint256 leafIndex = bridge.fundFromGloam(_unshield(drop), p);

        assertEq(leafIndex, 0);
        assertEq(usdc.balanceOf(address(pool)), p.amount);
        assertEq(usdc.balanceOf(relayer), 0.05e6);
        assertEq(usdc.balanceOf(address(bridge)), 0, "bridge keeps nothing");
        assertEq(usdc.balanceOf(drop), 0);
        assertEq(drop.code.length, 0, "the drop leaves no code");
    }

    /// Someone sends the unshield straight to the vault: the money waits at the drop,
    /// and collecting it (by anyone) can only create the user's note.
    function test_FrontRunUnshieldStillFundsTheUser() public {
        GloamBridge.IntoQuietOdds memory p = _into(123);
        address drop = _drop(p);
        GloamBridge.Unshield memory u = _unshield(drop);
        vault.unshield(u.proof, u.root, u.nullifier, address(usdc), drop, u.amount);

        GloamBridge.Unshield memory none;
        vm.prank(makeAddr("anyone"));
        bridge.fundFromGloam(none, p);
        assertEq(usdc.balanceOf(address(pool)), p.amount);
        assertEq(usdc.balanceOf(relayer), 0.05e6);
    }

    /// The same unshield with another precommitment points at another drop.
    function test_CantRedirectAnotherUsersDrop() public {
        GloamBridge.IntoQuietOdds memory p = _into(123);
        GloamBridge.Unshield memory u = _unshield(_drop(p));

        vm.expectRevert(MockGloamVault.BadProof.selector);
        bridge.fundFromGloam(u, _into(666));

        GloamBridge.Unshield memory none;
        vm.expectRevert(abi.encodeWithSelector(GloamBridge.Short.selector, 0, p.amount + p.fee));
        bridge.fundFromGloam(none, _into(666));
    }

    /// A cash-out fee above what the user planned for: the whole call reverts and
    /// the Gloam note stays unspent.
    function test_ShortPayoutUndoesTheUnshield() public {
        vault.setFeeBps(100);
        GloamBridge.IntoQuietOdds memory p = _into(123);
        GloamBridge.Unshield memory u = _unshield(_drop(p));
        vm.expectRevert();
        bridge.fundFromGloam(u, p);
        assertFalse(vault.spent(NULLIFIER));
    }

    /// A lower fee than planned leaves a little extra: it goes to the relayer.
    function test_SurplusGoesToTheRelayer() public {
        GloamBridge.IntoQuietOdds memory p = _into(123);
        vault.setFeeBps(0);
        bridge.fundFromGloam(_unshield(_drop(p)), p);
        assertEq(usdc.balanceOf(relayer), NOTE - p.amount);
    }

    function test_SelfSubmitPaysTheCaller() public {
        GloamBridge.IntoQuietOdds memory p = _into(123);
        p.relayer = address(0);
        p.fee = 0;
        address me = makeAddr("me");
        GloamBridge.Unshield memory u = _unshield(_drop(p));
        vm.prank(me);
        bridge.fundFromGloam(u, p);
        assertEq(usdc.balanceOf(me), 0.05e6, "the planned fee comes back as surplus");
    }

    function test_DropCollectsOnce() public {
        GloamBridge.IntoQuietOdds memory p = _into(123);
        bridge.fundFromGloam(_unshield(_drop(p)), p);
        GloamBridge.Unshield memory none;
        vm.expectRevert();
        bridge.fundFromGloam(none, p);
    }

    // --- QuietOdds → Gloam -----------------------------------------------------

    function _out() internal pure returns (GloamBridge.IntoGloam memory) {
        return
            GloamBridge.IntoGloam({
                amount: 5e6, commitment: bytes32(uint256(77)), relayer: address(0xBEEF), fee: 0.05e6
            });
    }

    function test_CashesOutIntoAGloamNote() public {
        GloamBridge.IntoGloam memory p = _out();
        address drop = bridge.dropAddress(bridge.saltIntoGloam(p));
        usdc.mint(drop, p.amount + p.fee); // what the QuietOdds withdraw pays

        bridge.cashOutToGloam(p, vault.shieldProof(p.commitment, p.amount, address(usdc)));

        assertEq(vault.shielded(p.commitment), p.amount);
        assertEq(usdc.balanceOf(p.relayer), p.fee);
        assertEq(usdc.balanceOf(address(bridge)), 0);
        assertEq(usdc.balanceOf(drop), 0);
    }

    /// A bad shield proof reverts the whole call: the money stays at the drop.
    function test_BadShieldProofLeavesTheMoneyAtTheDrop() public {
        GloamBridge.IntoGloam memory p = _out();
        address drop = bridge.dropAddress(bridge.saltIntoGloam(p));
        usdc.mint(drop, p.amount + p.fee);

        bytes memory wrong = vault.shieldProof(bytes32(uint256(666)), p.amount, address(usdc));
        vm.expectRevert(MockGloamVault.BadProof.selector);
        bridge.cashOutToGloam(p, wrong);
        assertEq(usdc.balanceOf(drop), p.amount + p.fee);

        bridge.cashOutToGloam(p, vault.shieldProof(p.commitment, p.amount, address(usdc)));
        assertEq(vault.shielded(p.commitment), p.amount);
    }

    function test_DropAddressIsWhereTheDropDeploys() public {
        GloamBridge.IntoGloam memory p = _out();
        bytes32 salt = bridge.saltIntoGloam(p);
        address predicted = bridge.dropAddress(salt);
        usdc.mint(predicted, p.amount + p.fee);
        bridge.cashOutToGloam(p, vault.shieldProof(p.commitment, p.amount, address(usdc)));
        assertEq(usdc.balanceOf(predicted), 0, "the predicted address was the one emptied");
    }
}
