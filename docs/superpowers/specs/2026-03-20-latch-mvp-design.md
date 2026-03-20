# Latch MVP: Encrypted IPFS Content for a Private Group

## 1. Overview

Latch encrypts HTML content on IPFS so that only members of a private
group can read it. The hosted reader at `latch.example` handles OAuth
login, group membership, and client-side decryption via a service worker.

The server holds an age keypair. The publisher encrypts content to
the server's public key. When a group member logs in, the server sends
the corresponding secret key to their browser, where it is stored in
IndexedDB. The service worker fetches content from IPFS via Helia,
decrypts in the browser with that key, and renders in a sandboxed
iframe.

An experimental subsystem tracks per-user age keypairs generated in
the browser. These keys are not used for decryption. They exist to
gather data on key persistence in IndexedDB across sessions, devices,
and browser updates, to inform future work on per-user encryption.

## 2. Architecture

```
Publisher
  |
  +-- latch CLI: encrypt files with age to server's public key
  +-- pin to IPFS (user's own tooling)

latch.example
  |
  +-- Cloudflare Worker
  |   +-- OAuth (Google/GitHub)
  |   +-- group membership (D1)
  |   +-- distributes shared age key to members
  |   +-- stores experimental per-user pubkeys + metrics
  |
  +-- Service Worker (in user's browser)
  |   +-- Helia verified-fetch (P2P IPFS retrieval)
  |   +-- .age file detection + decryption
  |   +-- sandboxed iframe rendering + CSP
  |
  +-- Page Shell
      +-- login UI
      +-- iframe viewport
      +-- experimental key generation
```

## 3. Publish (Go CLI)

### Usage

```bash
# Encrypt files for the group
$ latch article.html images/photo.png

# With explicit output directory
$ latch ./chapters/ -o ./published/
```

### What It Does

1. Read the server's age public key from config
   (`~/.config/latch/server.pub` or `--server-key`)
2. Encrypt each input file with age. Write as `<name>.age`.
3. Generate a placeholder `index.html` that says "This content is
   encrypted. Visit latch.example to read it." The placeholder uses
   a relative URL (`./`) so it works regardless of which CID or
   gateway serves it.
4. Write the output directory.

### Output Format

```
output/
  +-- index.html          placeholder with link to latch.example
  +-- article.html.age    age-encrypted
  +-- images/
      +-- photo.png.age   age-encrypted
```

Files are encrypted directly with age to one recipient (the server's
public key). No session keys, no envelopes, no intermediate format.

### IPFS Pinning

Not built in. Users pin with their own tooling:

```bash
$ ipfs add -r ./output/
```

### Key Rotation

When group membership changes and the publisher wants to exclude former
members, generate a new server keypair, re-encrypt all content, and
re-publish. This produces new CIDs, breaking existing links. Old CIDs
with the old key remain readable to anyone who retained the old key.
New content uses the new key, and the server distributes the new secret
key to current members on their next login.

## 4. Hosted Reader (latch.example)

### OAuth Login

1. User visits `latch.example`
2. Clicks "Sign in with Google" or "Sign in with GitHub"
3. Cloudflare Worker handles the OAuth flow (authorization code + PKCE,
   `state` parameter validation, Bearer token auth)
4. Worker checks D1 for group membership
5. If member: returns the shared age secret key to the browser
6. Browser stores the key in IndexedDB

### Service Worker

Installed on first visit. Combines IPFS gateway and decryption:

```
Request: /ipfs/bafyXYZ/article.html
  |
  +-- Try fetching article.html.age via Helia
  |   +-- SUCCESS: decrypt, serve as text/html
  |   +-- NOT FOUND: try fetching article.html
  |       +-- SUCCESS (HTML/SVG): render in sandboxed iframe
  |       +-- SUCCESS (other): serve directly
  |       +-- NOT FOUND: 404
```

Detection is speculative: the SW tries the `.age` variant first, falls
back to the literal path. Helia's blockstore caches directory metadata
after the first fetch, so subsequent lookups are local.

Content type is derived from the original filename before the `.age`
suffix: `.html.age` becomes `text/html`, `.png.age` becomes
`image/png`.

All HTML and SVG from IPFS paths is rendered in the sandboxed iframe,
whether encrypted or not. No IPFS-sourced script runs at the
`latch.example` origin.

**Key delivery:** After OAuth, the page shell receives the age secret
key from the Cloudflare Worker and writes it to IndexedDB. The SW reads
from IndexedDB when it needs to decrypt. The page shell and SW share
the same origin and IndexedDB database.

If no age key is in IndexedDB (user not logged in, or key cleared),
the SW returns a login prompt instead of encrypted content.

### Content Isolation

The page JS renders IPFS-sourced HTML in an `<iframe>` with
`sandbox="allow-scripts"` (no `allow-same-origin`, no `allow-popups`).
A CSP meta tag is injected:

```html
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; script-src 'unsafe-inline';
               style-src 'unsafe-inline'; img-src blob:">
```

The `img-src blob:` directive allows images delivered through the
postMessage bridge as blob URLs. All other network-initiated loads
are blocked. The sandbox gives the iframe an opaque origin (no
IndexedDB access). Both sandbox and CSP are required: the sandbox
alone does not block outbound `fetch()`.

Navigation and subresources are handled via postMessage between the
iframe and the parent page. The parent validates all messages: origin
must be `"null"`, paths must match `^[a-zA-Z0-9_\-./]+$` after
URL-decoding, no `..` traversal, no absolute URLs, no `data:`/`blob:`
/`javascript:` URIs.

### URL Scheme

```
https://latch.example/ipfs/bafyXYZ/article.html
```

Clean URLs. The SW intercepts all `/ipfs/*` requests. Links within
encrypted content work naturally through the postMessage bridge.

### Offline Support

Once installed, the SW works without the server. Helia fetches from
IPFS peers directly. The age key is in IndexedDB. New users cannot
log in while the server is down, but existing users can read content.

## 5. Group Management

Group membership is stored in D1. Managed by the publisher (you)
via a simple admin interface or direct D1 queries.

```sql
CREATE TABLE members (
    id TEXT PRIMARY KEY,         -- "danny@spesh.com" or "github:alice"
    provider TEXT NOT NULL,      -- "google" or "github"
    added_at TEXT NOT NULL,
    added_by TEXT NOT NULL
);
```

When a user logs in via OAuth, the Worker checks whether their
identifier exists in the `members` table. If yes, the shared age
key is returned. If no, they see a "you don't have access" page.

The age key in IndexedDB serves as the session. There is no
separate session cookie or JWT for ongoing access. If the key is
present, the user can decrypt. If it is cleared (browser data wipe,
new device), the user must log in again. Revoking a user means
rotating the server key and re-encrypting content.

Adding/removing members is an admin operation, not self-service.

## 6. Experimental: Per-User Key Tracking

On successful login, the browser also:

1. Checks IndexedDB for an existing per-user age keypair
2. If none exists, generates one using `age-encryption` JS
3. Sends the public key to the server
4. Server stores it in D1 alongside metrics

```sql
CREATE TABLE user_keys (
    id TEXT PRIMARY KEY,         -- same as members.id
    pubkey TEXT NOT NULL,        -- age1...
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    times_seen INTEGER DEFAULT 1,
    generation INTEGER DEFAULT 1 -- increments when key is regenerated
);
```

On each login, the server compares the submitted pubkey to the stored
one. If it matches, `last_seen_at` and `times_seen` are updated. If
it differs, the old key is replaced, `generation` is incremented, and
a key-loss event is logged.

These keys are not used for decryption. They will inform whether
per-user encryption is viable (how often do users lose keys?) before
building that feature.

## 7. Security

### Protected Against

- Unauthorized access: non-members cannot decrypt (no key)
- IPFS nodes and gateways: see only encrypted bytes
- Malicious IPFS content: all HTML/SVG sandboxed with CSP
- Network observers: encrypted in transit (HTTPS + encrypted at rest)

### NOT Protected Against

- The server operator (holds the shared key, can decrypt everything)
- Former members who retained the old key (until key rotation)
- Browser-level attacks (extensions, compromised browsers)
- Members sharing decrypted content
- Server compromise (attacker gets the shared key; mitigated by
  self-hosting the same codebase)

### Server Compromise

The shared age key is on the server. If compromised, the attacker
gets the key and can decrypt all current content. This is acceptable
for the MVP threat model. Mitigation: rotate the key regularly,
re-encrypt content, and limit the blast radius of any single key.

A compromised server can also push a malicious service worker update
that takes effect on a user's next visit. Self-hosting eliminates
this risk.

## 8. Dependencies

### Go CLI

- `filippo.io/age` (or shell out to `age` binary)
- `embed` for the placeholder index.html template

### latch.example (Cloudflare Worker)

- Cloudflare Workers runtime
- D1 for group membership and key metrics
- `age-encryption` npm package (key generation for experimental tracking)

### Service Worker

- `@helia/verified-fetch` for IPFS content retrieval
- `age-encryption` npm package for decryption

### Page Shell

- `age-encryption` npm package (experimental key generation)

## 9. Future Work

The full design is in `2026-03-19-latch-v2-design.md`. The MVP is
a stepping stone. The path from here:

1. Gather key persistence data from the experimental tracking
2. If keys persist reliably: encrypt to per-user keys (the server
   key becomes a fallback)
3. Add OpenPubKey PK Token proofs to the directory
4. Add a browser publisher
5. Add per-file access control
6. Add envelope-only rekeying
