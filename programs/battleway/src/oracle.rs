use anchor_lang::prelude::*;
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

use crate::errors::BattlewayError;

/// MagicBlock Pricing Oracle program (owner of the live feed accounts).
pub const PRICE_ORACLE_PROGRAM_ID: Pubkey =
    pubkey!("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");
/// SOL/USD feed account (also the stored feed_id).
pub const SOL_USD_FEED: Pubkey = pubkey!("ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu");
/// Exponent from the Pyth Lazer feed list (never the account's stored exponent).
pub const SOL_USD_EXPONENT: i32 = -8;
/// Maximum allowed age of the upstream publish time, in seconds.
pub const MAX_PRICE_AGE_SECONDS: i64 = 10;

/// Read the raw SOL/USD price (i64, same exponent for both reads) from an ER feed account.
/// Callers must read on the ER; base-layer copies are stale.
pub fn read_sol_usd(price_feed: &AccountInfo, now: i64) -> Result<i64> {
    require_keys_eq!(
        *price_feed.key,
        SOL_USD_FEED,
        BattlewayError::WrongOracleFeed
    );
    require_keys_eq!(
        *price_feed.owner,
        PRICE_ORACLE_PROGRAM_ID,
        BattlewayError::WrongOracleOwner
    );
    let data = price_feed.try_borrow_data()?;
    parse_sol_usd(&data, now)
}

/// Validate feed bytes without Anchor's owner/discriminator wrapper checks.
/// Live feeds are owned by the oracle program and use a PriceUpdateV3 discriminator
/// with a PriceUpdateV2-compatible layout, so decode unchecked.
pub fn parse_sol_usd(data: &[u8], now: i64) -> Result<i64> {
    let mut data = data;
    let update = PriceUpdateV2::try_deserialize_unchecked(&mut data)
        .map_err(|_| error!(BattlewayError::InvalidOracleData))?;

    require_keys_eq!(
        Pubkey::new_from_array(update.price_message.feed_id),
        SOL_USD_FEED,
        BattlewayError::WrongOracleFeed
    );
    require!(update.posted_slot > 0, BattlewayError::StaleOraclePrice);

    let message = update.price_message;
    require!(message.price > 0, BattlewayError::InvalidOraclePrice);
    require!(message.publish_time > 0, BattlewayError::StaleOraclePrice);
    require!(
        message.publish_time.saturating_add(MAX_PRICE_AGE_SECONDS) >= now,
        BattlewayError::StaleOraclePrice
    );

    Ok(message.price)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Live SOL/USD account dump from devnet-us ER (2026-12-19):
    // owner PriCems…, posted_slot 1366672762, publish_time 1797702432, price 5942000000.
    const FEED_BYTES: &[u8] = include_bytes!("../../../tests/fixtures/sol_usd_feed.bin");
    const PUBLISH_TIME: i64 = 1_797_702_432;
    const PRICE: i64 = 5_942_000_000;

    fn serialize_fixture(update: &PriceUpdateV2) -> Vec<u8> {
        let mut bytes = FEED_BYTES[..8].to_vec();
        update.serialize(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn parses_live_fixture_with_feed_list_exponent() {
        assert_eq!(SOL_USD_EXPONENT, -8);
        assert_eq!(
            parse_sol_usd(FEED_BYTES, PUBLISH_TIME + MAX_PRICE_AGE_SECONDS).unwrap(),
            PRICE
        );
    }

    #[test]
    fn rejects_stale_feed() {
        assert_eq!(
            parse_sol_usd(FEED_BYTES, PUBLISH_TIME + MAX_PRICE_AGE_SECONDS + 1),
            Err(error!(BattlewayError::StaleOraclePrice))
        );
    }

    #[test]
    fn rejects_zero_and_negative_price() {
        let mut update =
            PriceUpdateV2::try_deserialize_unchecked(&mut &FEED_BYTES[..]).unwrap();

        update.price_message.price = 0;
        let bytes = serialize_fixture(&update);
        assert_eq!(
            parse_sol_usd(&bytes, PUBLISH_TIME),
            Err(error!(BattlewayError::InvalidOraclePrice))
        );

        update.price_message.price = -1;
        let bytes = serialize_fixture(&update);
        assert_eq!(
            parse_sol_usd(&bytes, PUBLISH_TIME),
            Err(error!(BattlewayError::InvalidOraclePrice))
        );
    }

    #[test]
    fn rejects_wrong_feed_id_and_zero_posted_slot() {
        let mut update =
            PriceUpdateV2::try_deserialize_unchecked(&mut &FEED_BYTES[..]).unwrap();

        update.price_message.feed_id[0] ^= 1;
        let bytes = serialize_fixture(&update);
        assert_eq!(
            parse_sol_usd(&bytes, PUBLISH_TIME),
            Err(error!(BattlewayError::WrongOracleFeed))
        );

        let mut update =
            PriceUpdateV2::try_deserialize_unchecked(&mut &FEED_BYTES[..]).unwrap();
        update.posted_slot = 0;
        let bytes = serialize_fixture(&update);
        assert_eq!(
            parse_sol_usd(&bytes, PUBLISH_TIME),
            Err(error!(BattlewayError::StaleOraclePrice))
        );
    }

    #[test]
    fn rejects_truncated_data() {
        assert_eq!(
            parse_sol_usd(&FEED_BYTES[..40], PUBLISH_TIME),
            Err(error!(BattlewayError::InvalidOracleData))
        );
    }

    #[test]
    fn read_sol_usd_checks_key_owner_and_decodes() {
        let mut lamports = 0;
        let mut data = FEED_BYTES.to_vec();
        let mut key = SOL_USD_FEED;
        let mut owner = PRICE_ORACLE_PROGRAM_ID;
        let feed = AccountInfo::new(
            &key,
            false,
            false,
            &mut lamports,
            &mut data,
            &owner,
            false,
        );
        assert_eq!(read_sol_usd(&feed, PUBLISH_TIME).unwrap(), PRICE);

        key = Pubkey::new_unique();
        let wrong_key = AccountInfo::new(
            &key,
            false,
            false,
            &mut lamports,
            &mut data,
            &owner,
            false,
        );
        assert_eq!(
            read_sol_usd(&wrong_key, PUBLISH_TIME),
            Err(error!(BattlewayError::WrongOracleFeed))
        );

        owner = Pubkey::new_unique();
        let wrong_owner = AccountInfo::new(
            &SOL_USD_FEED,
            false,
            false,
            &mut lamports,
            &mut data,
            &owner,
            false,
        );
        assert_eq!(
            read_sol_usd(&wrong_owner, PUBLISH_TIME),
            Err(error!(BattlewayError::WrongOracleOwner))
        );
    }
}
