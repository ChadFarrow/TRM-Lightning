# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

TRM-Lightning is a Next.js 15 (App Router) Value4Value music and podcast platform with Bitcoin Lightning Network payments, Nostr integration, and Podcasting 2.0 support. It's a template for artists and podcasters to monetize content through RSS feeds.

- **Repository**: https://github.com/ChadFarrow/TRM-Lightning
- **Deployment**: https://vercel.com/chadfs-projects/trm-lightning

## Commands

```bash
npm run dev              # Start development server (localhost:3000)
npm run build            # Build for production (runs prebuild RSS parsing first)
npm run lint             # Run ESLint
npm run dev:lightning    # Dev with Lightning payments enabled
npm run dev:basic        # Dev without Lightning features
npm run test-feeds       # Test RSS feed parsing
npx tsx scripts/check-boost-payments.ts   # Who a boost pays, its records, where its note goes (no network)
node scripts/e2e-boost-payments.mjs       # The same in a browser with a fake wallet (macOS); build first, see its header
```

## Architecture

### Data Flow: RSS → Display

```
feeds.json / podcast-feeds.json (feed URLs)
    ↓
Build-time: scripts/build-rss-data.ts, scripts/build-podcast-data.ts
    ↓
rss-parser.ts / podcast-parser.ts (XML → objects)
    ↓
Color extraction (colorthief from album art)
Chapter pre-fetching (podcast chapters JSON)
    ↓
public/static-albums.json, public/data/albums-with-colors.json
public/static-podcasts.json (includes pre-fetched chapters)
    ↓
React components (runtime fallback via /api/fetch-rss if static data missing)
```

### Key Directories

- **`/app`** - Next.js App Router pages and API routes
- **`/components`** - React components (45+)
- **`/contexts`** - State management (AudioContext, LightningContext, BitcoinConnectContext)
- **`/lib`** - Services, parsers, utilities, and type definitions
- **`/data`** - Feed configuration files (feeds.json, podcast-feeds.json)
- **`/public`** - Static assets and generated JSON data

### Core Services (`/lib`)

| Service | Purpose |
|---------|---------|
| `rss-parser.ts` | Generic RSS/Atom parsing for music albums |
| `podcast-parser.ts` | Podcasting 2.0 parsing (chapters, transcripts, persons, value splits) |
| `podcasts-service.ts` | Podcast aggregation with 5-min memory cache |
| `albums-service.ts` | Album aggregation and color extraction |
| `nwc-service.ts` | Nostr Wallet Connect (NIP-47) for Lightning payments |
| `boost-to-nostr-service.ts` | Posts boosts to Nostr network (Kind 1, 9734, 9735) |
| `enclosure-utils.ts` | Alternate enclosure helpers (labels, source selection, media type detection) |
| `html-utils.ts` | HTML stripping and entity decoding for RSS descriptions |

### Context Providers

- **AudioContext** - Unified audio/video playback, playlist management, Media Session API, `switchSource()` for alternate enclosure toggling
- **LightningContext** - Feature toggle for Lightning payments
- **BitcoinConnectContext** - NWC wallet connection state

### API Routes (`/app/api`)

- `/api/fetch-rss` - RSS proxy (security, CORS, 30s timeout)
- `/api/proxy-image`, `/api/proxy-video` - Media CORS bypass
- `/api/proxy-chapters` - Podcast chapter JSON fetching
- `/api/albums`, `/api/publishers` - Data endpoints
- `/api/nostr/publish` - Signs a boost note with the site's key and waits for the relays (`lib/relay-publish.ts`; checks: `node --experimental-strip-types scripts/check-relay-publish.mjs`)

### Podcasting 2.0 Features Implemented

Chapters, transcripts (SRT/VTT/JSON), value splits, value time splits, persons (guests/hosts), alternate enclosures (HLS/video with audio/video toggle in player), GUID for Nostr tagging, location, license, funding links, soundbites.

### Payment Flow

User boost → BitcoinConnect UI → Extract podcast:value splits → NWC wallet → Lightning invoice → Payment → Nostr boost event (Kind 1) → Confetti

- `lib/payment-recipient-utils.ts` is the one list of payees, for every path. A song or an episode pays its own value block, else the one of its album or show; an album pays its own, else its first song's. Read `value`, not the stored `paymentRecipients`: old caches of that list have no `customKey`/`customValue`. Never merge two rows: two users of one shared node (Fountain, Alby) have the same address.
- `lib/boost-records.ts` is the one builder of the keysend records. Each payee's `customKey`/`customValue` goes in that payee's own keysend, or a shared node cannot tell whose sats they are. `value_msat` is this payment, `value_msat_total` the whole boost. NWC takes hex, WebLN takes text (`toWebLNRecords`).
- `lib/lnurl-invoice.ts` reads the amount of an invoice. `LNURLService` refuses an invoice for any other amount than the one it asked for.
- A payee whose payment fails stops no other payee, and the listener reads who it was (`tellProblems` in `components/BitcoinConnect.tsx`). So never skip a node in the code because it is offline: one node got nothing that way from September 2025 to December 2026, long after it was back.
- The player carries each song's payees in its queue (`paymentRecipients` of the `Track` in `contexts/AudioContext.tsx`). Each place that makes a queue must set it, or Now Playing sends nothing and says that the feed names nobody. The home page does it once, for all its queues (`withTrackRecipients`); podcasts do it in `episodeToTrack`.
- `lib/value-block.ts` reads `podcast:value` for both parsers: only the rows that are direct children. The rows in a `podcast:valueTimeSplit` are the payees of a song in the show, and `getElementsByTagName` finds them too. A boost of the show is not for them.
- A chapter inside a `podcast:valueTimeSplit` pays the payees of that split. A split with a `podcast:remoteItem` has none here, so its chapter has no boost button.
- `lib/outbound-guard.ts` says where a boost note may go. Only the production deployment on Vercel (`VERCEL_ENV`) sends to public relays, from the browser and from `/api/nostr/publish`. Anywhere else a marked test note goes to the relay that a test runs on this machine (`NOSTR_TEST_RELAYS`), or nothing is sent. Nobody can take a note back. The build log says which of the two a deployment is (`Boost notes:`).

## Environment Variables

```bash
NEXT_PUBLIC_SITE_NAME          # Site title
NEXT_PUBLIC_SITE_URL           # Deployment URL
NEXT_PUBLIC_ENABLE_LIGHTNING   # Enable Lightning payments (true/false)
SITE_NOSTR_NSEC                # Site's Nostr private key. Server only: /api/nostr/publish signs boost notes with it
NEXT_PUBLIC_SITE_NOSTR_NPUB    # The same identity's public key. The browser and /boosts use it
```

Never give a private key a `NEXT_PUBLIC_` name: Next puts those values in the code that visitors download. `lib/check-public-env.js` stops the build then (checks: `node scripts/check-public-env.js`).

## Key Patterns

- All external RSS fetches go through `/api/fetch-rss` for security and caching
- Album data pre-parsed at build time via `scripts/build-rss-data.ts`
- Podcast data pre-parsed at build time via `scripts/build-podcast-data.ts` (includes chapters for 158+ episodes)
- To refresh static podcast data: `npx tsx scripts/build-podcast-data.ts` then commit `public/static-podcasts.json`. A build on Vercel does it too (`prebuild`), and uses the committed file when a feed does not answer
- `.vercelignore` leaves out `scripts/*`: a script that the build runs needs its own `!` line there. Without it the build goes on and the data stays old
- `podcasts-service.ts` loads from `static-podcasts.json` first, falls back to runtime RSS fetch
- Track objects have `mediaType: 'audio' | 'video'` for unified playback, `alternateEnclosures` for format switching, and `chapters` for pre-loaded chapter data
- NowPlayingScreen shows chapter title, tick marks on progress bar, and chapter artwork
- Color extraction skips GIF images (unstable colors from animation); falls back to album cover art
- RSS descriptions are cleaned via `stripHtml()` from `lib/html-utils.ts`
- HLS streams supported via hls.js
- PWA support with next-pwa (service worker currently disabled)
