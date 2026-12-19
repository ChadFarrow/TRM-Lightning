// Assertions for lib/check-public-env.js: a private Nostr key in a NEXT_PUBLIC_ variable stops the build.
//
//   node scripts/check-public-env.js

const assert = require('node:assert');
const { generateSecretKey, getPublicKey, nip19 } = require('nostr-tools');
const { assertNoPublicPrivateKey } = require('../lib/check-public-env');

const key = generateSecretKey(); // a throwaway key
const nsec = nip19.nsecEncode(key);
const npub = nip19.npubEncode(getPublicKey(key));

for (const env of [{}, { SITE_NOSTR_NSEC: nsec, NEXT_PUBLIC_SITE_NOSTR_NPUB: npub }, { NEXT_PUBLIC_SITE_NOSTR_NSEC: '' }, { NEXT_PUBLIC_SITE_NAME: 'nsec1 is a prefix' }]) {
  assert.doesNotThrow(() => assertNoPublicPrivateKey(env), `${Object.keys(env)} is allowed`);
}
for (const [name, value] of [['NEXT_PUBLIC_SITE_NOSTR_NSEC', nsec], ['NEXT_PUBLIC_SITE_NOSTR_NSEC', 'a key in another form'], ['NEXT_PUBLIC_SITE_NOSTR_NPUB', nsec], ['NEXT_PUBLIC_OTHER', ` ${nsec.toUpperCase()}\n`]]) {
  assert.throws(() => assertNoPublicPrivateKey({ [name]: value }), (error) => {
    assert(error.message.startsWith(`${name}:`), 'the message names the variable');
    assert(!error.message.toLowerCase().includes(value.trim().toLowerCase()), 'the message does not show the value');
    return true;
  }, `${name} stops the build`);
}
console.log('✅ a private key in a NEXT_PUBLIC_ variable stops the build, and the message does not show it');
