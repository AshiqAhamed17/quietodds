//! spend2: the join-split version of `spend`. Consumes two balance notes of
//! the same asset (under one root) and splits their sum into
//!   - a hidden change note (same asset),
//!   - a public amount routed by `action_type`, exactly as in `spend`,
//!   - a fee paid to `relayer`.
//!
//! So a user with 49 + 128 USDC in two notes can bet or withdraw 170 in one
//! action, instead of being capped at their largest note.
//!
//! Public inputs are `spend`'s twelve, in the same order, plus the second
//! nullifier hash last, so the contract checks and routes both the same way.

use quietodds::merkle::{MERKLE_DEPTH, MerkleProof};
use quietodds::note::{assert_u128, balance_leaf, NoteSecrets};

fn main(
    // --- private: the first note being spent ---
    amount: Field,
    nullifier: Field,
    secret: Field,
    path_indices: [Field; MERKLE_DEPTH],
    path_siblings: [Field; MERKLE_DEPTH],
    // --- private: the second note being spent ---
    amount_2: Field,
    nullifier_2: Field,
    secret_2: Field,
    path_indices_2: [Field; MERKLE_DEPTH],
    path_siblings_2: [Field; MERKLE_DEPTH],
    // --- private: the change note ---
    change: Field,
    change_precommitment: Field,
    // --- public (spend's, in order) ---
    root: pub Field,
    nullifier_hash: pub Field,
    asset: pub Field,
    change_commitment: pub Field,
    public_amount: pub Field,
    action_type: pub Field,
    action_param1: pub Field,
    action_param2: pub Field,
    out_precommitment: pub Field,
    relayer: pub Field,
    fee: pub Field,
    recipient: pub Field,
    // --- public: the second note's nullifier ---
    nullifier_hash_2: pub Field,
) {
    let a = NoteSecrets { nullifier, secret };
    let b = NoteSecrets { nullifier: nullifier_2, secret: secret_2 };

    // 1. Both notes exist in the tree, under the same root and asset.
    let leaf_a = balance_leaf(asset, amount, a.precommitment());
    MerkleProof { indices: path_indices, siblings: path_siblings }.assert_member(leaf_a, root);
    let leaf_b = balance_leaf(asset, amount_2, b.precommitment());
    MerkleProof { indices: path_indices_2, siblings: path_siblings_2 }.assert_member(leaf_b, root);

    // 2. Their nullifiers are the ones being burned, and they differ: the same
    //    note can't be counted twice. (The hash ignores `secret`, so two notes
    //    sharing a nullifier collide here too.)
    assert(a.nullifier_hash() == nullifier_hash, "bad nullifier hash");
    assert(b.nullifier_hash() == nullifier_hash_2, "bad nullifier hash 2");
    assert(nullifier_hash != nullifier_hash_2, "same note twice");

    // 3. Value is conserved, with no field wraparound.
    assert_u128(amount);
    assert_u128(amount_2);
    assert_u128(change);
    assert_u128(public_amount);
    assert_u128(fee);
    assert(amount + amount_2 == change + public_amount + fee, "value not conserved");

    // 4. The change note is well formed.
    assert(balance_leaf(asset, change, change_precommitment) == change_commitment, "bad change commitment");

    // Bound as public inputs only; the contract interprets them.
    let _ = (action_type, action_param1, action_param2, out_precommitment, relayer, recipient);
}

// --- tests -----------------------------------------------------------------

global ASSET: Field = 1;
global AMOUNT_A: Field = 49_000_000; // 49 USDC
global AMOUNT_B: Field = 128_200_000; // 128.2 USDC
global A: NoteSecrets = NoteSecrets { nullifier: 11, secret: 22 };
global B: NoteSecrets = NoteSecrets { nullifier: 33, secret: 44 };

/// A two-leaf tree padded with fixed siblings: note A at index 0, B at index 1.
fn paths(leaf_a: Field, leaf_b: Field) -> ([Field; MERKLE_DEPTH], [Field; MERKLE_DEPTH], [Field; MERKLE_DEPTH], [Field; MERKLE_DEPTH]) {
    let mut sib_a = [0; MERKLE_DEPTH];
    let mut sib_b = [0; MERKLE_DEPTH];
    for i in 1..MERKLE_DEPTH {
        sib_a[i] = (i as Field) + 1000;
        sib_b[i] = (i as Field) + 1000;
    }
    sib_a[0] = leaf_b;
    sib_b[0] = leaf_a;
    let idx_a = [0; MERKLE_DEPTH];
    let mut idx_b = [0; MERKLE_DEPTH];
    idx_b[0] = 1;
    (idx_a, sib_a, idx_b, sib_b)
}

struct Case {
    amount: Field,
    amount_2: Field,
    b: NoteSecrets,
    change: Field,
    public_amount: Field,
    fee: Field,
    root_offset: Field,
    nh_2_offset: Field,
    change_pc: Field,
}

fn base() -> Case {
    // Withdraw 170 with a 1 USDC fee: more than either note alone.
    Case {
        amount: AMOUNT_A,
        amount_2: AMOUNT_B,
        b: B,
        change: 6_200_000,
        public_amount: 170_000_000,
        fee: 1_000_000,
        root_offset: 0,
        nh_2_offset: 0,
        change_pc: 77,
    }
}

fn run(c: Case) {
    // The tree always holds the real notes; `c` is what the prover claims.
    let leaf_a = balance_leaf(ASSET, AMOUNT_A, A.precommitment());
    let leaf_b = balance_leaf(ASSET, AMOUNT_B, c.b.precommitment());
    let (idx_a, sib_a, idx_b, sib_b) = paths(leaf_a, leaf_b);
    let root = MerkleProof { indices: idx_a, siblings: sib_a }.compute_root(leaf_a);
    main(
        c.amount,
        A.nullifier,
        A.secret,
        idx_a,
        sib_a,
        c.amount_2,
        c.b.nullifier,
        c.b.secret,
        idx_b,
        sib_b,
        c.change,
        c.change_pc,
        root + c.root_offset,
        A.nullifier_hash(),
        ASSET,
        balance_leaf(ASSET, c.change, 77),
        c.public_amount,
        1, // WITHDRAW
        0,
        0,
        0,
        0xabc,
        c.fee,
        0xcafe,
        c.b.nullifier_hash() + c.nh_2_offset,
    );
}

#[test]
fn joins_two_notes() {
    run(base());
}

#[test]
fn spends_both_notes_entirely() {
    let mut c = base();
    c.change = 0;
    c.public_amount = 176_200_000;
    run(c);
}

#[test(should_fail_with = "merkle membership proof failed")]
fn rejects_note_not_in_tree() {
    let mut c = base();
    c.root_offset = 1;
    run(c);
}

#[test(should_fail_with = "merkle membership proof failed")]
fn rejects_inflated_second_note() {
    let mut c = base();
    c.amount_2 = AMOUNT_B * 2;
    c.change = 134_400_000;
    run(c);
}

#[test(should_fail_with = "bad nullifier hash 2")]
fn rejects_wrong_second_nullifier_hash() {
    let mut c = base();
    c.nh_2_offset = 1;
    run(c);
}

#[test(should_fail_with = "same note twice")]
fn rejects_same_note_twice() {
    // A second note with A's nullifier: its hash equals the first one.
    let mut c = base();
    c.b = NoteSecrets { nullifier: A.nullifier, secret: 44 };
    run(c);
}

#[test(should_fail_with = "value not conserved")]
fn rejects_value_creation() {
    let mut c = base();
    c.change = 6_200_001;
    run(c);
}

#[test(should_fail)]
fn rejects_negative_change_wraparound() {
    // change = -1 in the field would "balance" a too-large public amount.
    let mut c = base();
    c.change = -1;
    c.public_amount = 177_200_001;
    c.fee = 0;
    run(c);
}

#[test(should_fail_with = "bad change commitment")]
fn rejects_mismatched_change_commitment() {
    let mut c = base();
    c.change_pc = 78;
    run(c);
}
