// next.config.js calls this, so it runs for `next build`, `next dev` and `next start`. CommonJS, no imports.
// Assertions: node scripts/check-public-env.js

/**
 * Next puts the value of every NEXT_PUBLIC_ variable in the code that each visitor gets. So the build stops when
 * one of them holds a private Nostr key. The message names the variable and never shows the value.
 */
function assertNoPublicPrivateKey(env) {
  const names = Object.keys(env).filter((name) => name.startsWith('NEXT_PUBLIC_') && env[name]
    && (name === 'NEXT_PUBLIC_SITE_NOSTR_NSEC' || /nsec1[02-9ac-hj-np-z]{58}/i.test(env[name])));
  if (names.length === 0) return;
  throw new Error(`${names.join(', ')}: a private key must not have a name that starts with NEXT_PUBLIC_, because every visitor of the site can read that value. `
    + 'Remove the variable, make a new key (node scripts/generate-nostr-keys.js), and set SITE_NOSTR_NSEC (private) and NEXT_PUBLIC_SITE_NOSTR_NPUB (public). See "Nostr Integration" in README.md.');
}

module.exports = { assertNoPublicPrivateKey };
