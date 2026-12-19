import type { PaymentRecipient } from '@/lib/types/album';
import type { RSSValue } from '@/lib/rss-parser';

/**
 * Who a boost pays: one list for every place that boosts (album page, home page, Now Playing).
 * Each row of the feed is one payment, with its own `type`, `customKey` and `customValue`. Rows are never
 * merged: two users of one shared node (Fountain) have the same address and another `customValue`.
 */

/** A song or an album, as the parser, the caches and the player hold it. */
interface Payable {
  value?: RSSValue;
  paymentRecipients?: PaymentRecipient[];
}

/**
 * The rows of a podcast:value block that can be paid, or undefined when there are none. A row says itself
 * how it is paid, in `type`. The block's `method` does not: Wavlake writes "keysend" above two addresses.
 */
export function recipientsOfValue(value?: RSSValue): PaymentRecipient[] | undefined {
  if (!value || value.type !== 'lightning') return undefined;
  const rows = (value.recipients || [])
    .filter((r) => r.address?.trim() && r.split > 0 && (r.type === 'node' || r.type === 'lnaddress'))
    .map(({ address, split, name, fee, type, customKey, customValue }) => ({ address: address.trim(), split, name, fee, type, customKey, customValue }));
  return rows.length > 0 ? rows : undefined;
}

// `value` first: the caches of before 2026-12-19 have `paymentRecipients` without customKey and customValue
const ownRecipients = (item?: Payable | null) =>
  item ? recipientsOfValue(item.value) || (item.paymentRecipients?.length ? item.paymentRecipients : undefined) : undefined;

/** Who a boost of the whole album pays: the album's own block, else the block of its first song. */
export function extractPaymentRecipients(album?: (Payable & { tracks?: Payable[] }) | null): PaymentRecipient[] | null {
  return ownRecipients(album) || ownRecipients(album?.tracks?.[0]) || null;
}

/**
 * Who a boost of this song pays: the song's own block, else the album's. A song in the player has no album,
 * so each place that starts a queue puts this list in the song's `paymentRecipients`.
 */
export function extractTrackPaymentRecipients(track?: Payable | null, album?: Payable | null): PaymentRecipient[] | null {
  return ownRecipients(track) || ownRecipients(album) || null;
}

/** The album with the payees set in each of its songs, for a page that makes many queues from its albums. */
export function withTrackRecipients<A extends Payable & { tracks: Payable[] }>(album: A): A {
  return { ...album, tracks: album.tracks.map((track) => ({ ...track, paymentRecipients: extractTrackPaymentRecipients(track, album) || undefined })) };
}

/**
 * Why a boost of these sats pays nobody. Undefined when it pays somebody. Then send nothing, and show this.
 * Never name a payee in the code for such a song: until 2026-12-19 one node got the whole boost then.
 */
export function whyNobodyIsPaid(sats: number, recipients?: PaymentRecipient[] | null): string | undefined {
  const rows = (recipients || []).filter((r) => r.split > 0);
  if (rows.length === 0) return 'its feed names nobody to pay';
  const totalSplit = rows.reduce((sum, r) => sum + r.split, 0);
  if (rows.some((r) => Math.floor((sats * r.split) / totalSplit) > 0)) return undefined;
  return `${sats} ${sats === 1 ? 'sat is' : 'sats are'} less than 1 sat for each of its ${rows.length} payees`;
}
