import type { PaymentRecipient } from '@/lib/types/album';
import type { BoostMetadata } from '@/lib/types/boost';
import { getSiteName } from '@/lib/site-config';

/**
 * The records on one keysend of a boost: the boostagram (bLIP-10, 7629169), the message (7629171),
 * the Sphinx record (133773310), and the payee's own record when its feed names one. Every keysend of
 * the app gets its records here. `scripts/check-boost-payments.ts` holds the assertions.
 */

const TLV_BOOSTAGRAM = 7629169;
const TLV_TIP_NOTE = 7629171;
const TLV_SPHINX = 133773310;

// customKey values that a feed must not set: the app writes the first three, and the last
// is the preimage of the keysend itself, which the wallet writes.
const OWN_RECORDS = [TLV_BOOSTAGRAM, TLV_TIP_NOTE, TLV_SPHINX, 5482373484];
/** Custom records start here (BOLT 1); a wallet refuses a payment with a lower one. */
const FIRST_CUSTOM_RECORD = 65536;
/** All records together must fit in about 1300 bytes, or the payment fails. A real id has 1 to 36. */
const MAX_CUSTOM_VALUE_BYTES = 128;

/** A record as NWC `pay_keysend` takes it: the value is hex. */
export interface TlvRecord {
  type: number;
  value: string;
}

const toHex = (text: string) => Buffer.from(text, 'utf8').toString('hex');

/**
 * The payee's own record: `customKey` and `customValue` in the feed. A shared node (Wavlake 16180339,
 * Alby 696969, Fountain 906608) reads there which of its users gets the sats. It goes on this payee's
 * keysend and on no other. Until 2026-12-19 the app left it out, so those nodes got sats with no name.
 * A pair that cannot be sent gives no record, and the payment goes out without it.
 */
export function customRecordOf(recipient?: { customKey?: unknown; customValue?: unknown }): TlvRecord | null {
  const key = String(recipient?.customKey ?? '').trim();
  const value = recipient?.customValue;
  if (!/^[1-9]\d*$/.test(key) || typeof value !== 'string' || !value.trim()) return null;
  const type = Number(key);
  // 2 ** 53 - 1: Number.MAX_SAFE_INTEGER. A larger one would become another number
  if (type < FIRST_CUSTOM_RECORD || type > 9007199254740991 || OWN_RECORDS.indexOf(type) !== -1) return null;
  if (Buffer.byteLength(value, 'utf8') > MAX_CUSTOM_VALUE_BYTES) return null;
  return { type, value: toHex(value) };
}

/** The records of the keysend that pays `amountSats` of a `totalSats` boost to `recipient`. */
export function boostRecords({ metadata, description, recipient, amountSats, totalSats }: {
  metadata?: BoostMetadata;
  /** The note of a payment that is no boost (no `metadata`). */
  description: string;
  recipient: PaymentRecipient;
  amountSats: number;
  totalSats: number;
}): TlvRecord[] {
  const records: TlvRecord[] = [];

  if (metadata) {
    const appName = metadata.appName || getSiteName();
    const boostagram = {
      podcast: metadata.artist || 'Unknown Artist',
      episode: metadata.title || 'Unknown Title',
      action: 'boost',
      app_name: appName,
      // Use actual feed URL from metadata for proper Helipad recognition
      feed: metadata.feedUrl || '',
      url: metadata.feedUrl || '',
      message: metadata.message || '',
      ...(metadata.timestamp && { ts: metadata.timestamp }),
      ...(metadata.feedUrl && { feedId: metadata.feedUrl }),
      // Add Helipad-specific GUID fields
      ...(metadata.itemGuid && { episode_guid: metadata.itemGuid }),
      ...(metadata.itemGuid && { remote_item_guid: metadata.itemGuid }),
      ...(metadata.podcastFeedGuid && { remote_feed_guid: metadata.podcastFeedGuid }),
      ...(metadata.album && { album: metadata.album }),
      value_msat_total: totalSats * 1000, // The whole boost
      sender_name: metadata.senderName || 'Anonymous',
      uuid: `boost-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      app_version: '1.0.0',
      value_msat: amountSats * 1000, // This payment
      name: recipient.name || 'Recipient'
    };
    records.push({ type: TLV_BOOSTAGRAM, value: toHex(JSON.stringify(boostagram)) });

    if (metadata.message) {
      records.push({ type: TLV_TIP_NOTE, value: toHex(metadata.message) });
    }

    const sphinx = {
      podcast: metadata.artist || 'Unknown Artist',
      episode: metadata.title || 'Unknown Title',
      action: 'boost',
      app: appName,
      message: metadata.message || '',
      amount: totalSats,
      sender: metadata.senderName || 'Anonymous',
      ...(metadata.timestamp && { timestamp: metadata.timestamp })
    };
    records.push({ type: TLV_SPHINX, value: toHex(JSON.stringify(sphinx)) });
  } else {
    records.push({ type: TLV_TIP_NOTE, value: toHex(`${description} - ${recipient.name || 'Recipient'}`) });
  }

  const own = customRecordOf(recipient);
  if (own) records.push(own);
  return records;
}

/** The same records for WebLN `keysend({ customRecords })`: text by number. The wallet encodes it. */
export function toWebLNRecords(records: TlvRecord[]): Record<number, string> {
  const customRecords: Record<number, string> = {};
  records.forEach(({ type, value }) => {
    customRecords[type] = Buffer.from(value, 'hex').toString('utf8');
  });
  return customRecords;
}
