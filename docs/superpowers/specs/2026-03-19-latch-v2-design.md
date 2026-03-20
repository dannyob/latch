# Latch v2: Simplified Encrypted IPFS Publishing

## 1. Overview

Latch v2 is a system for publishing encrypted HTML content to IPFS, where
readers decrypt in the browser using a personal key managed by a hosted
IPFS gateway with built-in decryption.

The hosted gateway (`latch.example`) serves as both the key directory and
the reader. Users register via OAuth, their age secret key is stored in
the browser's IndexedDB on `latch.example`, and encrypted IPFS content
is fetched, decrypted, and rendered transparently. The same codebase can
be self-hosted for zero-trust operation.

### What Changed From v1

The original latch design relied on wallet-based PKI (EIP-5630) that no
wallet ever implemented. v2 replaces it with:

- **Key discovery:** OAuth login + public directory with OpenPubKey proofs
- **Reader:** A service-worker-based IPFS gateway with a decryption layer
- **Encryption:** age envelopes for key wrapping + AES-256-GCM for content
- **Publishing:** Go CLI or browser-based publisher, identical output
- **Distribution:** Encrypted UnixFS directories on IPFS

### Core Principles

- Decryption is purely client-side
- The reader/gateway can be self-hosted (same codebase as the hosted version)
- Access control is based on age X25519 keys
- The key directory server never sees private keys
- OpenPubKey proofs make identity-to-key bindings verifiable without
  trusting the directory operator

## 2. System Architecture

```
+----------------------------------------------+
|  latch.example                               |
|  (hosted IPFS gateway + key directory)       |
|                                              |
|  +------------------+ +-------------------+  |
|  | Key Directory    | | Service Worker    |  |
|  | - OAuth login    | | - Helia/verified- |  |
|  | - id->pubkey     | |   fetch for IPFS  |  |
|  | - PK Token proofs| | - .enc detection  |  |
|  | - directory API  | |   + decryption    |  |
|  +------------------+ | - session key     |  |
|                       |   cache           |  |
|  Age secret key in    | - sandboxed       |  |
|  IndexedDB (never     |   iframe render   |  |
|  leaves this origin)  +-------------------+  |
+------+-------+------+----------+-------------+
       |       |      |          |
 lookup|       |lookup|    Helia |
       |       |      |  (P2P)  |
+------v---+ +-v----+ |  +------v-----------+
| latch    | |Browser| |  | IPFS Network     |
| CLI (Go) | |Publi- | |  | - Encrypted files|
|          | |sher   | |  | - age envelopes  |
+----------+ +-------+ |  | - UnixFS dirs    |
                        |  +------------------+
               +--------v--------+
               | Self-hosted     |
               | (same codebase) |
               | OR              |
               | Local HTML file |
               | (offline,       |
               |  zero-trust)    |
               +-----------------+
```

### Flow

1. **Registration:** User visits `latch.example`, logs in with Google or
   GitHub. Browser generates an X25519 keypair. Public key is published
   to the directory with an OpenPubKey PK Token proof. The age secret key
   is stored in IndexedDB on `latch.example`. User is offered a backup
   download of a local HTML reader file with the key embedded.

2. **Publishing (CLI):** Publisher runs `latch`, specifying recipients by
   email or `github:username`. CLI fetches public keys from the directory,
   encrypts content, writes a UnixFS-ready directory. Publisher pins to
   IPFS using their own tooling.

3. **Publishing (browser):** Same as CLI, but in a web UI on
   `latch.example`. Downloads a zip of the output directory.

4. **Reading (hosted):** User navigates to
   `latch.example/ipfs/bafyXYZ/chapter-2.html`. The service worker
   intercepts, fetches the content via Helia from the IPFS network,
   detects `.enc` files, decrypts using the cached session key (or
   unwraps from `envelope.age` using the age key in IndexedDB), and
   renders in a sandboxed iframe. Clean URLs, no key pasting, no popups.

5. **Reading (self-hosted):** Same as hosted, on a different domain.
   User registers their key on that instance.

6. **Reading (local HTML file):** User opens their downloaded reader
   file, enters a CID. The file uses Helia to fetch and decrypt IPFS
   content directly. No server dependency.

## 3. Key Directory

The key directory is part of the `latch.example` web application (or
any self-hosted instance).

### Registration Flow (OpenPubKey)

1. User visits `latch.example`
2. Browser generates an X25519 keypair using `age-encryption` JS
3. User clicks "Sign in with Google" or "Sign in with GitHub"
4. Browser initiates the OIDC flow with `nonce = hash(age_public_key)`
5. The OIDC provider (Google, GitHub) returns an ID Token signed with
   its RSA key. The token contains the nonce, binding the provider's
   signature to the user's age public key -- without the provider
   knowing.
6. Browser creates a PK Token (per OpenPubKey protocol):
   a. Takes the OIDC ID Token
   b. Replaces the provider's RSA signature with a GQ signature --
      a zero-knowledge proof that the provider signed the token,
      without revealing the actual signature (which could be replayed)
   c. Adds a second signature using the user's age key, proving they
      control the key committed to in the nonce
7. Browser sends the PK Token + public key to the server
8. Server validates the PK Token (GQ signature against provider's JWKS,
   nonce binding, email/username claim) and stores the entry
9. Age secret key is stored in IndexedDB on `latch.example`
10. User is offered: "Download your backup reader" -- a local HTML file
    with the key embedded, for offline/zero-trust use

### Identifiers

- **Google OAuth:** The verified email address (e.g. `danny@spesh.com`)
- **GitHub OAuth:** `github:username` (e.g. `github:dannyob`). GitHub does
  not guarantee email access, so we use the username.

Users who log in with both providers can choose to associate the same
public key with both identities. The UI warns that this publicly links
the two identities in the directory.

### API Endpoints

- `GET /auth/google` -- initiate Google OAuth
- `GET /auth/github` -- initiate GitHub OAuth
- `GET /auth/callback` -- OAuth callback
- `POST /keys` -- register a public key (authenticated, Bearer token)
- `GET /keys?id=alice@example.com` -- look up a single key (public)
- `GET /keys?id=alice@example.com,github:bob` -- batch lookup (public)
- `GET /directory.json` -- full static snapshot (public)

The OIDC flow uses the authorization code flow with PKCE
(`code_verifier`/`code_challenge`) and `state` parameter validation.
The server exchanges the authorization code for an ID Token and returns
it to the browser (via a page that passes the token to client-side JS).
The browser then constructs the PK Token client-side from the raw ID
Token. The `POST /keys` endpoint accepts a Bearer token (JWT issued by
the server during the OAuth callback) for authentication — not a cookie,
eliminating CSRF risk.

### Static Snapshot

```json
{
  "version": 1,
  "exported": "2026-03-20T12:00:00Z",
  "keys": {
    "alice@example.com": {
      "pubkey": "age1ql3z7hjy54...",
      "provider": "google",
      "registered": "2026-03-15T10:00:00Z",
      "pk_token": "eyJhbGciOiJHUSIs..."
    },
    "github:dannyob": {
      "pubkey": "age1xyx9887...",
      "provider": "github",
      "registered": "2026-03-16T14:00:00Z",
      "pk_token": "eyJhbGciOiJHUSIs..."
    }
  }
}
```

Regenerated on every key registration. The Go CLI downloads this and
works offline.

### OpenPubKey PK Token Proofs

Each directory entry includes an OpenPubKey PK Token. This is a modified
OIDC ID Token where:

1. The provider's RSA signature has been replaced with a GQ signature
   (Guillou-Quisquater) -- a zero-knowledge proof that the provider
   signed the token, without revealing the signature itself
2. The OIDC `nonce` claim contains `hash(age_public_key)`, binding the
   provider's attestation to the user's age key
3. A second signature from the user's key proves possession

**Verification (by publisher):**

1. Decode the PK Token (JWT format)
2. Fetch the provider's public JWKS (Google/GitHub publish these)
3. Verify the GQ signature against the provider's RSA public key
4. Check that `nonce == hash(pubkey)` -- confirms the pubkey is bound
5. Check the identity claim (`email` for Google, `login` for GitHub)
6. If all checks pass, the directory entry is trustworthy regardless of
   whether the directory operator is honest

**Why GQ instead of the raw OIDC signature:** The original OIDC signature
could be replayed to impersonate the user at other services that accept
OIDC tokens. The GQ signature proves the provider signed the token
without revealing the signature, eliminating this replay risk.

**Security note on timing side-channels:** OpenPubKey's GQ implementation
migrated signing operations to `filippo.io/bigmod` (constant-time) in
2023. The verification path still uses `math/big`, but verification only
processes public inputs, so timing leaks are not exploitable. The
project's umbrella crypto review (issue #11) remains open but the
current state is adequate for our use case.

**Reference:** https://github.com/openpubkey/openpubkey

### What the Key Directory Does NOT Do

- Store private keys (they live in the user's browser IndexedDB)
- Need access to TLS session internals (proofs are client-generated)
- Handle key recovery (not in initial release)

## 4. Encryption

Two layers with a clean separation.

### Content Encryption (AES-256-GCM)

- Publisher generates a random 256-bit session key
- Each file is encrypted: `[12-byte IV][ciphertext][16-byte GCM tag]`
  (IV prepended, 128-bit authentication tag appended — this is the
  default layout for Web Crypto API's AES-GCM)
- IVs MUST come from `crypto.getRandomValues()` (browser) or
  `crypto/rand` (Go)
- No additional framing or headers — the `.enc` file is raw bytes
- The encrypted blob is stored as `<filename>.enc` in the output directory

### Key Wrapping (age)

- The session key (32 bytes) is the "message" encrypted by age
- Multi-recipient: one age file, multiple X25519 recipients
- Standard age format — one stanza per recipient, each containing an
  ephemeral X25519 share. The reader calls `age.decrypt(envelope, key)`
  which tries all stanzas automatically. No recipient identifiers are
  stored in the envelope (unlike the v1 design's custom DAG-JSON format
  with `did:key` entries).
- The Go CLI uses `filippo.io/age`, the browser publisher uses
  `age-encryption` JS — both produce byte-identical format
- The age-encrypted blob is stored as `envelope.age` in the output
  directory

### Why This Split

- Adding or removing recipients means re-encrypting the envelope only.
  The `.enc` files do not change.
- age handles multi-recipient crypto (ECDH, key wrapping). We treat it
  as a black box.
- Content encryption uses the fastest browser primitive (native AES-GCM).

## 5. Output Format (UnixFS Directory)

### Standalone Document

```
bafyDocCID/
  +-- index.html           polyglot: human-readable explanation
  |                         + bootstrap JS + reader SPA
  +-- envelope.age          session key encrypted to recipients
  +-- index.html.enc        the encrypted content
```

### Collection

```
bafyCollectionCID/
  +-- index.html           bootstrap + table of contents
  +-- envelope.age         one session key for the whole collection
  +-- chapter-1.html.enc
  +-- chapter-2.html.enc
  +-- chapter-3.html.enc
  +-- images/
      +-- photo.png.enc
      +-- diagram.svg.enc
```

### Conventions

- Encrypted files use the `.enc` suffix appended to the original filename.
- The reader derives the content type from the inner extension:
  `.html.enc` -> `text/html`, `.png.enc` -> `image/png`.
- Unencrypted files (e.g. CSS, fonts) can coexist in the directory.
- One envelope per directory, one session key, all-or-nothing access.

## 6. Hosted Reader (latch.example)

The primary reading experience. `latch.example` is an IPFS gateway with
a decryption layer, backed by a service worker.

### URL Scheme

```
https://latch.example/ipfs/bafyCollectionCID/chapter-2.html
```

Clean, shareable URLs. No hash fragments, no custom protocols. Works
in every browser.

### Service Worker

The service worker is installed when the user first visits
`latch.example`. It combines IPFS gateway functionality with decryption.

The SW has two roles:

1. **IPFS fetch:** Uses `@helia/verified-fetch` to retrieve content
   from the IPFS network peer-to-peer, verified against the CID.
2. **Decryption:** Detects `.enc` files, decrypts with the cached
   session key, and returns plaintext bytes.

The SW returns raw `Response` objects. It does NOT render iframes —
that is the page JS's responsibility (see Content Isolation below).

```
Incoming request: /ipfs/bafyXYZ/chapter-2.html
  |
  +-- Helia verified-fetch resolves the CID and path
  |
  +-- Is this an HTML file (by extension or content type)?
  |   +-- YES: return a response that tells the page JS to
  |   |   render this content in the sandboxed iframe
  |   |   (whether encrypted or not — ALL IPFS-sourced HTML
  |   |   is untrusted and must be sandboxed)
  |   +-- NO: is it a .enc file?
  |       +-- YES: decrypt, return with derived content type
  |       +-- NO: return raw bytes (images, CSS, fonts, etc.)
  |
  +-- For decryption, if no session key cached:
      +-- Fetch ./envelope.age from the same CID directory
      +-- Decrypt with age secret key from IndexedDB
      +-- Cache session key (keyed by SHA-256 of envelope)
```

**All HTML from IPFS paths is treated as untrusted.** This includes
the polyglot `index.html` in each CID directory and any unencrypted
HTML files. A malicious CID could contain an unencrypted HTML file
with key-stealing JS; if served directly at the `latch.example` origin,
it would have access to IndexedDB. The SW prevents this by routing all
IPFS-sourced HTML through the sandboxed iframe.

Non-HTML content (images, CSS, fonts, JSON) is served directly. These
content types cannot execute JS and do not pose an origin-privilege
risk.

**Unauthenticated users:** If no age secret key is found in IndexedDB
(user hasn't registered), the SW returns a page explaining that the
content is encrypted and offering login/registration. Encrypted content
is not served without a key.

### Content Isolation (Sandboxed Iframe)

The page JS (not the service worker) renders all IPFS-sourced HTML in
an `<iframe>` with `sandbox="allow-scripts"` and WITHOUT
`allow-same-origin` or `allow-popups`. A Content-Security-Policy meta
tag is injected into the srcdoc:

```html
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; script-src 'unsafe-inline';
               style-src 'unsafe-inline'">
```

The sandbox attribute (without `allow-same-origin`) gives the iframe an
opaque origin, preventing access to `latch.example`'s IndexedDB, cookies,
and DOM. The CSP blocks network requests (`fetch`, XHR, WebSocket,
`sendBeacon`, and resource loads via `<img>`, `<script src>`, etc.).
The two mechanisms provide defense in depth.

Note: `sandbox="allow-scripts"` without `allow-same-origin` does NOT
by itself block outbound network requests — `fetch()` to absolute URLs
would still succeed from an opaque origin. The CSP `default-src 'none'`
is what blocks network access. Both are required.

**postMessage bridge** between the iframe and the parent page:

- **Links:** An injected script intercepts link clicks and posts
  `{type: 'navigate', href}` to the parent. The parent fetches the
  content via the SW, and updates the iframe's `srcdoc`. The browser
  URL updates via `history.pushState`.
- **Encrypted subresources:** The injected script posts
  `{type: 'resource', src}` to the parent. The parent fetches the
  `.enc` version, decrypts, and posts back a blob URL.
- **External links** (`https://...`) are posted to the parent, which
  opens them via `window.open` with `noopener`.

**postMessage validation (parent side):**

The parent validates all incoming messages:

- `event.origin` must be `"null"` (the string — this is what sandboxed
  iframes without `allow-same-origin` report)
- A per-session nonce is included in each message and verified, to
  prevent spoofing from other iframes or windows
- Path validation uses a strict whitelist after URL-decoding:
  only characters matching `^[a-zA-Z0-9_\-./]+$` are allowed.
  Specifically rejected: `..` sequences (after decoding), paths
  starting with `//`, absolute URLs, `data:` URIs, `javascript:` URIs,
  `blob:` URIs, backslashes, null bytes, `%`-encoded characters that
  decode to any of the above
- Paths must resolve within the CID directory (no traversal above root)

### Why the Shared-Origin Problem Goes Away

On a public IPFS gateway like `ipfs.io`, any CID can serve arbitrary JS
that reads IndexedDB -- a malicious CID could steal cached session keys.

On `latch.example`, the service worker ensures that ALL IPFS-sourced
HTML (encrypted or not) is rendered in the sandboxed iframe. No
IPFS-sourced JS ever runs at the `latch.example` origin. The age
secret key and session keys in IndexedDB are only accessible to the
service worker and the trusted page JS (which is served from the SW's
cache, not from IPFS CIDs).

### Session Key Caching

Session keys are cached in IndexedDB, keyed by the SHA-256 hash of
`envelope.age`. Different documents on the same origin do not collide.
The age secret key is also in IndexedDB, stored at registration time.

### Offline Support

Once the service worker is installed, `latch.example` works offline:

- The SW and reader JS are cached by the service worker
- Helia can fetch from IPFS peers directly (no server needed)
- The age key is in IndexedDB (local)
- Previously read content may be in the Helia blockstore cache

If the `latch.example` server goes down, existing users are unaffected.
The SW continues running cached code. New users cannot register, but
existing users can read content.

### Server Compromise Model

If `latch.example` is compromised:

- **The attacker cannot extract age secret keys.** They are in
  IndexedDB on the user's browser, not on the server.
- **The attacker can push a malicious SW update.** The new SW takes
  effect on the user's next navigation to `latch.example` (not 24
  hours — a malicious SW can call `skipWaiting()` + `clients.claim()`
  to activate immediately). The protection window is only until the
  user's next visit.
- **Mitigation:** Self-host the same codebase on your own domain.
  The encrypted content on IPFS is domain-independent. The page JS
  should NOT call `registration.update()` proactively, to avoid
  shortening the window further.

## 7. Local HTML Reader (Zero-Trust Fallback)

For users who do not want to depend on any hosted service, the local
HTML reader file provides a fully self-contained reading experience.

### What It Contains

- The user's age secret key (embedded at download time)
- Helia verified-fetch (for P2P IPFS content retrieval)
- The reader SPA (sandboxed iframe rendering, decryption)
- A CID input field

### Usage

1. Open the file in a browser (file:// or localhost)
2. Enter a CID
3. Content is fetched from IPFS via Helia, decrypted, and rendered

No server dependency. No key pasting. The key is in the file, and the
file is the reader.

### When to Use

- When `latch.example` is down or untrusted
- For maximum security (no origin, no server)
- Offline reading (with IPFS peers available on local network)
- As a backup if the user clears browser data (losing the key from
  `latch.example`'s IndexedDB)

### Limitations

- No clean URL scheme (user pastes CIDs manually)
- No service worker on `file://` (Helia runs in page JS)
- Reader code is frozen at download time (no automatic updates)

### Security of the Local File

The age secret key is embedded in the HTML file. Threats:

- **Browser extensions** with `file://*` permissions can read the DOM
  and extract the key when the file is open
- **Firefox `file://` origin sharing:** by default, a local HTML file
  can read other files in the same directory. Do not store the reader
  alongside untrusted HTML files.
- **Filesystem exposure:** backup systems, cloud sync (Dropbox, iCloud),
  search indexes, and browser history may create copies or references

The key within the file is encrypted with a user-chosen passphrase
(scrypt KDF). Opening the reader prompts for the passphrase before
deriving the age secret key. This protects against passive exposure
(the file is useless without the passphrase) while keeping the
zero-trust, offline model intact.

Users should: not store this file in cloud-synced directories, use
full-disk encryption, and be aware that browser extensions can access
`file://` pages.

## 8. Polyglot index.html (Raw Gateway Fallback)

Every encrypted UnixFS directory includes an `index.html` that works
on any raw IPFS gateway. It is both human-readable documentation and a
functional reader.

### What It Does

When opened on a raw gateway (e.g. `ipfs.io/ipfs/bafyXYZ/index.html`):

1. Explains what this encrypted content is
2. Offers a key input UI (paste box + file picker)
3. Fetches `./envelope.age` and `.enc` files via normal `fetch()`
   (the gateway resolves them from the UnixFS directory)
4. Decrypts and renders in a sandboxed iframe

This is the least convenient path (requires key paste, no clean URLs)
but works everywhere with no dependencies.

The polyglot reader MUST NOT write to IndexedDB or localStorage. The
session key is held in JS memory only, scoped to the page lifetime.
This prevents a malicious CID on the same shared gateway origin from
reading cached keys. The age secret key entered by paste is also
memory-only and discarded on page unload.

### IPLD Metadata Block

```html
<script type="application/ipld+dag-json" id="latch-metadata">
{
  "version": 2,
  "type": "standalone",
  "meta": {
    "title": "My Secret Article",
    "author": "danny@spesh.com"
  }
}
</script>
```

For collections, `type` is `"collection"` and `meta` may include a `toc`
array. The `version` field allows future readers to detect format changes.

## 9. Publish Tool (Go CLI)

### Usage

```bash
# Standalone document
$ latch article.html -t danny@spesh.com,github:alice

# Collection from a directory
$ latch ./chapters/ -t danny@spesh.com,github:alice

# Multiple files
$ latch ch1.html ch2.html images/*.png -t @readers.txt

# Explicit output directory
$ latch article.html -t @readers.txt -o ./published/

# Default output: directory named after root CID
```

### Flags

  (positional)    Input files or directories. Also --input.
  --to, -t        Recipients: comma-separated identifiers, or @filename
                  for a file with one identifier per line.
  --output, -o    Output directory. Default: root CID as directory name.

### Recipient File Format

```
# readers.txt
danny@spesh.com
github:alice
github:bob
age1ql3z7hjy54...
# comments and blank lines ignored
```

### What It Does

1. Fetch the directory (download `directory.json` or query the API) to
   resolve identifiers to age public keys. Bare `age1...` keys are used
   directly. Verify PK Tokens against provider JWKS.
2. Generate a random 256-bit AES session key. IVs for each file MUST
   come from `crypto/rand`.
3. Encrypt each input file with AES-256-GCM. Write as `<name>.enc`.
4. Build the age envelope. Encrypt the session key to all recipients
   using `filippo.io/age`. Write as `envelope.age`.
5. Generate `index.html` with the reader SPA inlined. For collections,
   include a table of contents derived from the input files.
6. Write the output directory.

The Go binary ships with the reader JS embedded via Go's `embed` package.

If a recipient identifier is not found in the directory, the CLI errors
with a message naming the missing identifiers. It does not silently skip
them.

### IPFS Pinning

Not built in. Users pin with their own tooling:

```bash
$ ipfs add -r ./bafyabc123/
```

## 10. Browser Publisher

A page on `latch.example` (or self-hosted). Produces identical output
to the Go CLI.

### UI

1. **Recipients:** Text area for identifiers. Fetches and verifies
   public keys from the directory API.
2. **Content:** Paste HTML into an editor, or drag-and-drop files.
3. **Encrypt:** Runs encryption locally in the browser.
4. **Output:** Downloads a zip of the output directory.

### Crypto

Identical to the Go CLI:

- `age-encryption` JS for the envelope
- Web Crypto AES-GCM for content encryption
- Same `index.html` template with reader JS inlined

### Shared Reader Code

The reader JS is a standalone module used by the Go CLI (embedded at
compile time), the browser publisher (imported at build time), the
hosted service worker, and the local HTML reader. One source of truth.

## 11. Collections

A collection is a directory with multiple encrypted files sharing one
session key and one envelope.

### Publishing

```bash
$ latch ./chapters/ -t @readers.txt
```

### Updating Recipients

Re-run `latch` with the same input and a new `-t` list. This
re-encrypts everything (new session key, new `.enc` files, new CID).
Envelope-only rekeying is a planned future improvement.

### Navigation

On `latch.example`, links between pages are normal `<a>` tags. The
service worker intercepts requests, detects `.enc` files, and decrypts
transparently. The URL updates naturally:

```
latch.example/ipfs/bafyXYZ/chapter-1.html
latch.example/ipfs/bafyXYZ/chapter-2.html
```

On raw gateways, the `index.html` reader handles navigation via the
sandboxed iframe's postMessage bridge.

### Limitations (initial release)

- No access tiers (one key, one envelope, all-or-nothing)
- No incremental updates (adding a chapter = re-publish everything)
- No ordering metadata beyond the TOC in `index.html`

## 12. Trust Model

### Three Tiers

**Tier 1: Zero trust (local HTML reader).**
The user opens their local reader file. Decryption is entirely local.
No server contacted. Key is embedded in the file. IPFS content is
fetched peer-to-peer via Helia and verified by CID.

**Tier 2: Trust the hosted origin (latch.example).**
The user reads via `latch.example`. The service worker handles IPFS
fetch and decryption. The age secret key is in IndexedDB on that
origin. Trust requirements: the SW code is not tampered with. A
compromised server could push a malicious SW update, but the old SW
continues running until the browser checks for updates. Self-hosting
the same codebase eliminates this risk.

**Tier 3: Trust a raw IPFS gateway.**
The user pastes their key into the `index.html` reader on a third-party
gateway. The gateway sees the encrypted bytes but not the key or
plaintext. However, a malicious `index.html` on the same gateway origin
could read IndexedDB. Session keys should not be cached on shared
gateways.

### Trust at Publish Time

The publisher verifies PK Tokens from the directory against the OIDC
provider's public JWKS keys. This proves the identity-to-key binding
without trusting the directory operator.

## 13. Security Considerations

### Protected Against

- Unauthorized access: users without a listed key cannot decrypt
- IPFS gateway operators see only ciphertext
- Network observers see encrypted bytes
- The key directory server never sees private keys
- Malicious decrypted content: sandboxed iframe with CSP prevents
  access to session keys, IndexedDB, and network requests
- Directory poisoning: OpenPubKey PK Token verification ensures the
  directory cannot forge identity-to-key bindings
- Key phishing (hosted path): the age secret key never leaves
  `latch.example`'s IndexedDB, is never displayed or pasted

### NOT Protected Against

- Compromised `latch.example` pushing a malicious SW update
  (mitigated by self-hosting, and by SW update delay)
- Browser-level attacks (extensions, compromised browsers)
- Authorized readers sharing decrypted content (not a DRM system)
- Key loss if browser data is cleared (mitigated by local HTML backup)
- Forward secrecy (compromised key exposes all past content)
- Compromised OIDC account (attacker could re-register a new key)

## 14. Open Problems

### Service worker update security

A compromised `latch.example` server can push a malicious service worker
update that takes effect on the user's next visit (via `skipWaiting()`
+ `clients.claim()`). The protection window is not 24 hours — it is
until the next navigation. Self-hosting is the primary mitigation.
Future work: signed SW bundles, SW hash pinning (page JS verifies the
SW's hash before allowing key access).

### PK Token lifetime and key revocation

PK Tokens persist in the directory after the underlying OIDC token
expires. There is no revocation mechanism. A user whose key is
compromised cannot invalidate the old key without re-registering.
Future work: a revoke endpoint, staleness detection based on OIDC
`iat` timestamp, periodic re-attestation, TOFU-style key continuity
checks in the CLI (warn if a key changes for a known identity).

### Helia libp2p attack surface

Running Helia in the service worker adds the libp2p networking stack
(WebRTC/WebTransport, multistream-select, yamux) to the trusted
codebase. A malicious IPFS peer cannot serve wrong content (CID
verification catches this) but could exploit bugs in the transport
layer. The SW has access to the age secret key in IndexedDB, so a
transport-layer exploit could be serious. Consider restricting peer
connections to known bootstrap nodes.

### OIDC account takeover

If an attacker compromises a user's Google/GitHub account, they can
register a new age keypair. Publishers who encrypt after the takeover
will encrypt to the attacker's key. The new PK Token is valid. Future
work: notify users on key change, key continuity checks in the CLI.

### AES-GCM nonce reuse under rekeying

Random 96-bit IVs are safe for document collections (birthday bound
~2^48). If envelope-only rekeying is added later, re-encrypting a file
under the same session key requires a fresh IV. This must be enforced.

### AES-GCM without AAD

The encrypted format does not bind ciphertext to filenames via
Additional Authenticated Data. An attacker who controls the CID
directory structure could swap encrypted files (e.g. swap
`chapter-1.html.enc` and `chapter-2.html.enc`) — both decrypt
successfully but display wrong content. Future work: use the file
path within the CID directory as AAD.

### OpenPubKey maturity

OpenPubKey's umbrella cryptography review (issue #11) remains open.
Adequate for our use case but worth monitoring.

## 15. Not in Initial Release

- Multiple access tiers (free/paid/vip)
- Key recovery
- Envelope-only re-keying
- Key revocation
- IPNS for mutable content pointers
- Passkey PRF extension for key derivation (eliminates key storage)

## 16. Dependencies

### latch.example (Cloudflare Worker or self-hosted, TypeScript)

- Cloudflare Workers runtime (or any JS server runtime)
- D1 or equivalent SQLite for directory storage
- `@helia/verified-fetch` for IPFS content retrieval in the SW
- `age-encryption` npm package (client-side key operations)
- OpenPubKey client library (PK Token generation + GQ signing)

### Go CLI

- `filippo.io/age` -- reference age implementation
- `github.com/openpubkey/openpubkey` -- PK Token verification + GQ
- `crypto/aes`, `crypto/cipher` -- AES-256-GCM (standard library)
- `net/http` -- directory API client (standard library)
- `embed` -- reader JS embedding (standard library)

### Browser Reader and Publisher

- `age-encryption` npm package (~30KB minified)
- Web Crypto API (built into browsers)

### Local HTML Reader (additional)

- `@helia/verified-fetch` (bundled into the HTML file)

### IPFS

- Users' own IPFS tooling for pinning (kubo, filecoin-pin, etc.)

## Appendix: Design History

### v1: Wallet-based PKI (February 2026)

The original latch design relied on Ethereum wallet addresses as PKI,
with EIP-5630 (`eth_performECDH`) for browser-based decryption. No
wallet ever implemented EIP-5630. See `README.md` for the full
landscape analysis.

### v2 iteration 1: TLSNotary-style GQ proofs from Cloudflare Worker

Proposed generating GQ proofs during OAuth callback on the Cloudflare
Worker. Infeasible: Workers run above TLS termination. Replaced with
OpenPubKey's client-side approach.

### v2 iteration 2: SPA reader with no service worker

An early v2 design avoided service workers entirely, using a pure SPA
reader with hash-based navigation. This worked but couldn't provide
clean URLs or transparent subresource decryption. Replaced with the
hosted gateway model where the service worker handles IPFS fetch and
decryption, while the SPA reader remains as the raw-gateway fallback.

### v2 iteration 3: innerHTML rendering with data-enc-src rewriting

Decrypted HTML was rendered via `innerHTML` with `<img src>` rewritten
to `data-enc-src` at publish time. Security review identified this as
an XSS vector and the rewriting was incomplete (missed CSS `url()`,
`<link>`, `<video poster>`, etc.). Replaced with sandboxed iframe
rendering with CSP.

### v2 iteration 4: Passkey-based key management

Explored using WebAuthn passkeys with the PRF extension to derive age
keys, eliminating key storage and paste-based input. The passkey would
be bound to `keys.latch.example`, with a popup relay for cross-origin
reading. Analysis showed that a compromised popup origin could use the
passkey to decrypt content independently (the PRF output is available
to the popup's JS). The hosted gateway model achieves similar UX
(no key pasting, key stays in IndexedDB) with a simpler architecture.
Passkey PRF remains a potential future enhancement.
