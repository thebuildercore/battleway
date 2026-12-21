//! Local MagicSVM round-trip for the cross-runtime lifecycle:
//! `delegate_game` (base) -> real ER instruction (`settle_window`) ->
//! `finalize_game` (commit + undelegate back to base).
//!
//! Requires `anchor build` first so `target/deploy/battleway.so` exists.
//! Run with `cargo +stable test --manifest-path tests/magicsvm/Cargo.toml`.
//! Never deployed; devnet still checks live routing/ER propagation (T9).

#[cfg(test)]
mod tests {
    use magicsvm::{MagicSVM, TransactionTarget};
    use solana_account::Account;
    use solana_address::{address, Address};
    use solana_instruction::{AccountMeta, Instruction};
    use solana_keypair::Keypair;
    use solana_message::Message;
    use solana_rent::Rent;
    use solana_sdk_ids::system_program;
    use solana_signer::Signer;
    use solana_transaction::Transaction;
    use std::path::PathBuf;

    const BATTLEWAY_PROGRAM_ID: Address =
        address!("59EzMKfyRwBQbnnXr7wRPNovJ54WSAx1hxZyBu7iLx4m");
    const DELEGATION_PROGRAM_ID: Address =
        address!("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
    const MAGIC_PROGRAM_ID: Address = address!("Magic11111111111111111111111111111111111111");
    const MAGIC_CONTEXT_ID: Address = address!("MagicContext1111111111111111111111111111111");
    const ORACLE_PROGRAM_ID: Address = address!("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");
    const SOL_USD_FEED: Address = address!("ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu");

    const LOBBY_DISC: [u8; 8] = [167, 194, 217, 163, 92, 92, 103, 49];
    const GAME_DISC: [u8; 8] = [27, 90, 166, 125, 74, 100, 121, 18];
    const DELEGATE_GAME_DISC: [u8; 8] = [116, 183, 70, 107, 112, 223, 122, 210];
    const SETTLE_WINDOW_DISC: [u8; 8] = [136, 219, 61, 205, 163, 211, 235, 31];
    const FINALIZE_GAME_DISC: [u8; 8] = [203, 227, 3, 167, 186, 102, 76, 10];

    // Game layout offsets from the start of account data (8-byte discriminator).
    const GAME_STATUS_OFFSET: usize = 8 + 32;
    const GAME_PHASE_OFFSET: usize = GAME_STATUS_OFFSET + 1;

    fn fixture(rel: &str) -> Vec<u8> {
        let mut p = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        p.push(rel);
        std::fs::read(&p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()))
    }

    fn lobby_data(id: u64, player: Address, lobby_bump: u8, game: Address) -> Vec<u8> {
        let mut d = Vec::new();
        d.extend_from_slice(&LOBBY_DISC);
        d.extend_from_slice(&id.to_le_bytes());
        d.extend_from_slice(player.as_ref()); // creator
        d.extend_from_slice(&[0u8; 32]); // mint
        d.extend_from_slice(&1_000_000u64.to_le_bytes()); // stake_amount
        d.push(1); // LobbyStatus::Active
        for _ in 0..5 {
            d.extend_from_slice(player.as_ref());
        }
        d.push(5); // joined
        d.push(lobby_bump);
        d.extend_from_slice(&0i64.to_le_bytes()); // created_at
        d.extend_from_slice(game.as_ref());
        d
    }

    /// Live game in Moving phase: everyone predicted Down with 1 life.
    /// The fixture feed price (5_942_000_000) is above open_price (100), so
    /// `settle_window` eliminates all five players.
    fn moving_game_data(lobby: Address, game_bump: u8) -> Vec<u8> {
        let mut d = Vec::new();
        d.extend_from_slice(&GAME_DISC);
        d.extend_from_slice(lobby.as_ref());
        d.push(1); // GameStatus::Live
        d.push(2); // Phase::Moving
        for _ in 0..5 {
            d.extend_from_slice(lobby.as_ref());
        }
        d.extend_from_slice(&[1u8; 5]); // lives
        d.extend_from_slice(&[2u8; 5]); // predictions: all Down
        d.push(0); // winners_mask
        d.extend_from_slice(&1u32.to_le_bytes()); // window_index
        d.extend_from_slice(&5u32.to_le_bytes()); // interval_secs
        d.extend_from_slice(&0i64.to_le_bytes()); // commit_deadline
        d.extend_from_slice(&0i64.to_le_bytes()); // settle_at
        d.extend_from_slice(&0i64.to_le_bytes()); // started_at
        d.extend_from_slice(&1_000i64.to_le_bytes()); // round_ends_at
        d.extend_from_slice(&100i64.to_le_bytes()); // open_price
        d.extend_from_slice(&0i64.to_le_bytes()); // settle_price
        d.push(game_bump);
        d.extend_from_slice(&0i64.to_le_bytes()); // created_at
        d
    }

    fn account(data: Vec<u8>, owner: Address) -> Account {
        Account {
            lamports: Rent::default().minimum_balance(data.len()),
            data,
            owner,
            ..Default::default()
        }
    }

    fn pda(seeds: &[&[u8]], program: &Address) -> Address {
        Address::find_program_address(seeds, program).0
    }

    fn send(svm: &mut MagicSVM, target: TransactionTarget, payer: &Keypair, ix: Instruction) {
        let tx = Transaction::new(
            &[payer],
            Message::new(&[ix], Some(&payer.pubkey())),
            svm.latest_blockhash_for(target),
        );
        svm.send_transaction_to(target, tx).unwrap();
    }

    #[test]
    fn settle_on_er_then_finalize_commits_and_undelegates() {
        let payer = Keypair::new();
        let mut svm = MagicSVM::new();
        svm.add_program(
            BATTLEWAY_PROGRAM_ID,
            &fixture("../../target/deploy/battleway.so"),
        )
        .unwrap();
        svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();

        let lobby_id = 0u64;
        let lobby_id_bytes = lobby_id.to_le_bytes();
        let lobby_seeds = [b"lobby".as_ref(), lobby_id_bytes.as_ref()];
        let lobby = pda(&lobby_seeds, &BATTLEWAY_PROGRAM_ID);
        let lobby_bump =
            Address::find_program_address(&lobby_seeds, &BATTLEWAY_PROGRAM_ID).1;
        let game_seeds = [b"game".as_ref(), lobby.as_ref()];
        let game = pda(&game_seeds, &BATTLEWAY_PROGRAM_ID);
        let game_bump = Address::find_program_address(&game_seeds, &BATTLEWAY_PROGRAM_ID).1;

        svm.set_account(
            lobby,
            account(
                lobby_data(lobby_id, payer.pubkey(), lobby_bump, game),
                BATTLEWAY_PROGRAM_ID,
            ),
        )
        .unwrap();
        let game_initial = moving_game_data(lobby, game_bump);
        svm.set_account(game, account(game_initial.clone(), BATTLEWAY_PROGRAM_ID))
            .unwrap();
        svm.set_account(
            SOL_USD_FEED,
            account(fixture("../fixtures/sol_usd_feed.bin"), ORACLE_PROGRAM_ID),
        )
        .unwrap();

        let buffer = pda(&[b"buffer".as_ref(), game.as_ref()], &BATTLEWAY_PROGRAM_ID);
        let record = pda(
            &[b"delegation".as_ref(), game.as_ref()],
            &DELEGATION_PROGRAM_ID,
        );
        let metadata = pda(
            &[b"delegation-metadata".as_ref(), game.as_ref()],
            &DELEGATION_PROGRAM_ID,
        );
        send(
            &mut svm,
            TransactionTarget::Base,
            &payer,
            Instruction {
                program_id: BATTLEWAY_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(payer.pubkey(), true),
                    AccountMeta::new_readonly(lobby, false),
                    AccountMeta::new(buffer, false),
                    AccountMeta::new(record, false),
                    AccountMeta::new(metadata, false),
                    AccountMeta::new(game, false),
                    AccountMeta::new_readonly(BATTLEWAY_PROGRAM_ID, false),
                    AccountMeta::new_readonly(DELEGATION_PROGRAM_ID, false),
                    AccountMeta::new_readonly(system_program::id(), false),
                ],
                data: DELEGATE_GAME_DISC.to_vec(),
            },
        );
        assert_eq!(svm.get_account(&game).unwrap().owner, DELEGATION_PROGRAM_ID);
        assert_eq!(
            svm.get_account_for(TransactionTarget::Ephemeral, &game)
                .unwrap()
                .data,
            game_initial
        );

        send(
            &mut svm,
            TransactionTarget::Ephemeral,
            &payer,
            Instruction {
                program_id: BATTLEWAY_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(game, false),
                    AccountMeta::new_readonly(SOL_USD_FEED, false),
                ],
                data: SETTLE_WINDOW_DISC.to_vec(),
            },
        );
        let settled_er = svm
            .get_account_for(TransactionTarget::Ephemeral, &game)
            .unwrap();
        assert_eq!(settled_er.owner, BATTLEWAY_PROGRAM_ID);
        assert_ne!(settled_er.data, game_initial);
        assert_eq!(settled_er.data[GAME_STATUS_OFFSET], 2); // Finished
        assert_eq!(settled_er.data[GAME_PHASE_OFFSET], 0); // Idle
        assert_eq!(
            svm.get_account(&game).unwrap().owner,
            DELEGATION_PROGRAM_ID,
            "base stays delegated until finalize"
        );

        send(
            &mut svm,
            TransactionTarget::Ephemeral,
            &payer,
            Instruction {
                program_id: BATTLEWAY_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(payer.pubkey(), true),
                    AccountMeta::new(game, false),
                    AccountMeta::new_readonly(MAGIC_PROGRAM_ID, false),
                    AccountMeta::new(MAGIC_CONTEXT_ID, false),
                ],
                data: FINALIZE_GAME_DISC.to_vec(),
            },
        );

        let base_after = svm.get_account(&game).unwrap();
        assert_eq!(base_after.owner, BATTLEWAY_PROGRAM_ID);
        assert_eq!(base_after.data, settled_er.data);
        assert_eq!(base_after.data[GAME_STATUS_OFFSET], 2);
        assert_eq!(base_after.data[GAME_PHASE_OFFSET], 0);
    }
}
