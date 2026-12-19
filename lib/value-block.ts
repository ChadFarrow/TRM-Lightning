import type { RSSValue, RSSValueRecipient } from './rss-parser';

/**
 * Reads podcast:value, for the album parser and the podcast parser.
 *
 * The rows of a block are its direct children. A block can also hold podcast:valueTimeSplit elements, with the
 * payees of a song that plays in that part of the show. `getElementsByTagName` finds those rows too, and then a
 * boost of the show is split over every song in it. Checks: scripts/check-boost-payments.ts
 */

const childrenOf = (parent: Element, name: string) =>
  (Array.from(parent.childNodes) as Element[]).filter((node) => node.nodeName === `podcast:${name}` || node.nodeName === name);

/** The payees that are direct children of a podcast:value or a podcast:valueTimeSplit, as the feed has them. */
export function valueRowsOf(block: Element): RSSValueRecipient[] {
  return childrenOf(block, 'valueRecipient').flatMap((row) => {
    const text = (name: string) => row.getAttribute(name) || undefined;
    const [type, address, split] = [text('type'), text('address'), text('split')];
    if (!type || !address || !split) return [];
    return [{ type, address, split: parseInt(split, 10), name: text('name'), customKey: text('customKey'), customValue: text('customValue'), fee: text('fee')?.toLowerCase() === 'true' }];
  });
}

/**
 * The podcast:value block of an item or a channel. A channel with no block of its own has that of its first item
 * with one. A podcast:liveItem does not count: it is one show of the past, and it stays in the feed for months.
 */
export function valueBlockOf(parent: Element): RSSValue | undefined {
  const block = [parent, ...childrenOf(parent, 'item')].flatMap((element) => childrenOf(element, 'value'))[0];
  const type = block?.getAttribute('type');
  const method = block?.getAttribute('method');
  if (!type || !method) return undefined;
  const recipients = valueRowsOf(block);
  return recipients.length > 0 ? { type, method, suggested: block.getAttribute('suggested') || undefined, recipients } : undefined;
}
