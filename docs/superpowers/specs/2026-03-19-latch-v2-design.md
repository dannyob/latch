# Latch v2: Simplified Encrypted IPFS Publishing

## 1. Overview

Latch v2 is a system for publishing encrypted HTML content to IPFS, where
readers decrypt in the browser using a personal key obtained through an
OAuth-based key directory.

The original latch design struggled with PKI: there was no reliable way to
encrypt to someone without prior setup. v2 sidesteps this by running a key
directory service where users log in (Google, GitHub), generate a keypair in
the browser, and publish their public key. Publishers look up recipients by
email or GitHub username and encrypt to them.

### What Changed From v1

The original latch design was ambitious: wallet-based decryption, service
worker IPFS gateways, EIP-5630, threshold decryption networks. Most of that
was blocked on wallet support that never materialized.

v2 strips it down:

- **Key discovery:** OAuth login + public directory replaces wallet/SSH/Keybase PKI
- **Reader:** A single-page app in `index.html`, no service worker
- **Encryption:** age envelopes for key wrapping + AES-256-GCM for content
- **Publishing:** Go CLI or browser-based publisher, both produce identical output
- **Distribution:** Encrypted UnixFS directories on IPFS

### Core Principles (Unchanged)

- Every encrypted document is a self-contained, bootable HTML file
- Decryption is purely client-side
- The reader can be hosted anywhere (or opened from any IPFS gateway)
- Access control is based on age X25519 keys
- Minimum trust: the key directory server never sees private keys

## 2. System Architecture

Five components:

```
+----------------------+     +----------------------+
|  Key Directory       |     |  IPFS Network        |
|  (Cloudflare Worker) |     |                      |
|                      |     |  - Encrypted files   |
|  - Google/GitHub     |     |  - age envelopes     |
|    OAuth login       |     |  - UnixFS dirs       |
|  - id->pubkey        |     |                      |
|    registration      |     +------+-----^---------+
|  - directory API     |            |     |
|  - static snapshot   |      fetch |     | pin
|    export            |            |     |
+------+-------+-------+    +-------v-----+---------+
       |       |             |  Browser Reader       |
       |       |             |  (index.html SPA)     |
 lookup|       |lookup       |                       |
       |       |             |  - age-encryption JS  |
+------v---+ +-v----------+ |  - Web Crypto AES-GCM |
| latch    | | Browser    | |  - Key paste/file UI  |
| CLI (Go) | | Publisher  | |  - IndexedDB key cache|
|          | | (HTML+JS)  | |                       |
| age ref  | |            | +-----------------------+
| impl     | | age-encrypt|
| AES-GCM  | | JS + Web   |
| polyglot | | Crypto     |
| builder  | | same output|
+----------+ +------------+
```

### Flow

1. **Registration:** User visits the key directory, logs in with Google or
   GitHub. Browser generates an X25519 keypair using `age-encryption` JS.
   Public key is sent to the directory. User is shown their secret key and
   told to save it. The server never sees the private key.

2. **Publishing (CLI):** Publisher runs `latch`, specifying recipients by
   email or `github:username`. The CLI fetches public keys from the
   directory, generates a random AES-256 session key, encrypts content with
   AES-GCM, wraps the session key in an age envelope to all recipients,
   builds a polyglot HTML file, and writes a UnixFS-ready directory. The
   publisher pins to IPFS using their own tooling.

3. **Publishing (browser):** Same as CLI, but in a web UI. User drags in
   files, specifies recipients, downloads a zip of the output directory.

4. **Reading:** User opens the CID on any IPFS gateway. The `index.html`
   bootstraps the reader SPA. If no cached key, user pastes or picks their
   age secret key. The reader decrypts the envelope to obtain the session
   key, fetches and decrypts `.enc` files, renders HTML content. The session
   key is cached in IndexedDB for that origin. Navigation between pages is
   SPA-style with link interception.

## 3. Key Directory (Cloudflare Worker + D1)

### Registration Flow (OpenPubKey)

1. User visits the key directory (e.g. `keys.latch.example`)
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
7. Browser sends the PK Token + public key to the Cloudflare Worker
8. Worker validates the PK Token (GQ signature against provider's JWKS,
   nonce binding, email/username claim) and stores the entry in D1
9. Browser displays the secret key: "Save this key. You will need it to
   read encrypted content. We do not store it and cannot recover it."

**Key insight:** The Cloudflare Worker does not need access to TLS
session internals. The proof is constructed entirely client-side using
the standard OIDC token. The provider participates unknowingly through
its normal OIDC signing.

### Identifiers

- **Google OAuth:** The verified email address (e.g. `danny@spesh.com`)
- **GitHub OAuth:** `github:username` (e.g. `github:dannyob`). GitHub does
  not guarantee email access, so we use the username.

Users who log in with both providers can choose to associate the same public
key with both identities. The UI warns that this publicly links the two
identities in the directory.

### API Endpoints

- `GET /auth/google` -- initiate Google OAuth
- `GET /auth/github` -- initiate GitHub OAuth
- `GET /auth/callback` -- OAuth callback, returns JWT session token
- `POST /keys` -- register a public key (authenticated)
- `GET /keys?id=alice@example.com` -- look up a single key (public)
- `GET /keys?id=alice@example.com,github:bob` -- batch lookup (public)
- `GET /directory.json` -- full static snapshot (public)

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

Regenerated on every key registration. The Go CLI downloads this and works
offline.

### OpenPubKey PK Token Proofs

Each directory entry includes an OpenPubKey PK Token. This is a modified
OIDC ID Token where:

1. The provider's RSA signature has been replaced with a GQ signature
   (Guillou-Quisquater) -- a zero-knowledge proof that the provider
   signed the token, without revealing the signature itself
2. The OIDC `nonce` claim contains `hash(age_public_key)`, binding the
   provider's attestation to the user's age key
3. A second signature from the user's key proves possession

**What the proof covers:**

- The OIDC provider (Google, GitHub) authenticated this identity
- The user's age public key was committed to during that authentication
  (via the nonce binding)
- The user proved possession of the corresponding private key

**What it does not cover:**

- Whether the user still controls the private key
- Whether the user's OIDC account has been compromised since registration
- Key freshness (the OIDC token has a short expiry, but the PK Token
  persists in the directory after that)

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

### What This Service Does NOT Do

- Store private keys
- Store or serve content
- Need access to TLS session internals (proofs are client-generated)
- Handle key recovery (not in v1)

## 4. Encryption

Two layers with a clean separation.

### Content Encryption (AES-256-GCM)

- Publisher generates a random 256-bit session key
- Each file is encrypted: `[12-byte random IV][ciphertext + GCM tag]`
- The encrypted blob is stored as `<filename>.enc` in the output directory
- Decryption uses the Web Crypto API (`crypto.subtle`) in the browser

### Key Wrapping (age)

- The session key is the "message" encrypted by age
- Multi-recipient: one age file, multiple X25519 recipients
- Standard age format -- the Go CLI uses `filippo.io/age`, the browser
  publisher uses `age-encryption` JS, both produce identical output
- The age-encrypted blob is stored as `envelope.age` in the output directory

### Decryption in the Reader

1. Fetch `envelope.age`
2. Decrypt with `age-encryption` JS using the user's secret key to obtain
   the 32-byte session key
3. Fetch the target `.enc` file
4. Decrypt with `crypto.subtle.decrypt("AES-GCM", ...)` to obtain plaintext
5. Render

### Why This Split

- Adding or removing recipients means re-encrypting the envelope only.
  The `.enc` files do not change.
- age handles multi-recipient crypto (ECDH, key wrapping). We treat it as
  a black box.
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

## 6. Browser Reader (index.html)

A single-page application embedded in `index.html`. No service worker.

### Bootstrap Flow

```
index.html loads
  |
  +-- Check IndexedDB for cached session key
  |   +-- FOUND: skip to content load
  |   +-- NOT FOUND:
  |       +-- Show key input UI (paste box + file picker)
  |       +-- User provides age secret key
  |       +-- Fetch ./envelope.age, decrypt -> session key
  |       +-- Cache session key in IndexedDB
  |
  +-- Determine target content:
  |   +-- Hash fragment? (e.g. #chapter-2.html) -> load that
  |   +-- No fragment -> load index.html.enc (default content)
  |
  +-- Fetch target .enc file, decrypt with AES-GCM
  |
  +-- Render decrypted HTML into sandboxed iframe
  |   (srcdoc, no allow-same-origin -- content cannot access
  |    the parent frame's IndexedDB, JS context, or session keys)
  |
  +-- Iframe content communicates with parent via postMessage:
  |   +-- Link clicks: iframe posts {type: 'navigate', href: '...'}
  |   |   Parent fetches .enc, decrypts, updates iframe srcdoc
  |   +-- Encrypted subresources: iframe posts {type: 'resource', src: '...'}
  |       Parent fetches .enc, decrypts, posts back blob URL
  |
  +-- Done. Navigation is SPA-style from here.
```

### URL Scheme

The canonical shareable URL uses hash fragments:

```
/ipfs/bafyCollectionCID/index.html#chapter-2.html
```

The gateway serves `index.html` (the fragment is client-only). The reader
JS reads `location.hash` and loads the right content. Navigation updates
the hash.

Clean paths like `/ipfs/bafyCollectionCID/chapter-2.html` also work if
loaded through a hosting server that returns the bootstrap for all paths
(see Section 8). On a raw IPFS gateway, use the hash form.

### Content Isolation (Sandboxed Iframe)

Decrypted HTML is rendered in an `<iframe>` with the `sandbox` attribute
but WITHOUT `allow-same-origin`. This means:

- Content cannot access the parent frame's IndexedDB or session keys
- Content cannot run scripts that reach the reader's JS context
- A compromised publisher's HTML cannot exfiltrate keys
- CSS, images, and other subresources inside the iframe cannot trigger
  fetches to the network (the iframe has no origin)

The iframe uses `srcdoc` to receive decrypted HTML. Subresources and
navigation are handled via `postMessage` between the iframe and the
parent:

- **Links:** The publish tool injects a small script into the decrypted
  HTML that intercepts link clicks and posts `{type: 'navigate', href}`
  to the parent. The parent fetches the `.enc` file, decrypts, and
  updates the iframe's `srcdoc`.
- **Images and other resources:** The injected script rewrites resource
  URLs to placeholders, posts `{type: 'resource', src}` to the parent,
  and the parent responds with a blob URL after decryption. The script
  replaces the placeholder with the blob URL.
- **External links** (`https://...`) open in a new tab directly.

This eliminates the need for `data-enc-src` rewriting at publish time.
The publish tool leaves HTML unchanged; the reader handles everything
at render time via the iframe's injected script.

### What index.html Contains

- Human-readable explanation of what this encrypted content is
- The key input UI (paste box, file picker, unlock button)
- The reader SPA JavaScript
- `age-encryption` JS library (~30KB minified)
- IPLD metadata block (unencrypted, for discoverability)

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

### Session Key Caching

The session key is cached in IndexedDB, keyed by the SHA-256 hash of
`envelope.age`. This ensures different documents on the same origin
do not collide. IndexedDB is origin-scoped, so a user who reads a
document on `ipfs.io` will need to re-enter their age secret key if
they open the same CID on `dweb.link`.

The reader always looks for `./envelope.age` relative to `index.html`.

### Error Handling

If the user's key does not match any recipient in the envelope, age
decryption fails. The reader catches this and shows "Your key does not
match any recipient for this document" rather than a generic error. If
the key format is invalid (not an age secret key), the reader shows a
format error before attempting decryption.

### Compatibility

The reader works on any IPFS gateway that serves UnixFS directories. It
also works if the files are served from a regular HTTP server, a CDN, or
localhost. The only requirement is that `fetch('./envelope.age')` and
`fetch('./something.html.enc')` resolve relative to `index.html`.

If a service-worker-gateway (e.g. inbrowser.link) is active, the reader
works through it without conflict -- it just uses normal `fetch()` calls,
which the existing service worker handles for IPFS resolution.

## 7. Publish Tool (Go CLI)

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
   directly.
2. Generate a random 256-bit AES session key. IVs for each file MUST
   come from `crypto.getRandomValues()` (browser) or `crypto/rand` (Go).
3. Encrypt each input file with AES-256-GCM. Write as `<name>.enc`.
4. Build the age envelope. Encrypt the session key to all recipients
   using `filippo.io/age`. Write as `envelope.age`.
5. Generate `index.html` with the reader SPA inlined. For collections,
   include a table of contents derived from the input files.
6. Write the output directory.

The Go binary ships with the reader JS embedded via Go's `embed` package.

If a recipient identifier is not found in the directory, the CLI errors
with a message naming the missing identifiers. It does not silently skip
them -- partial encryption to a subset of intended recipients is worse
than failing loudly.

### IPFS Pinning

Not built in. Users pin with their own tooling:

```bash
$ ipfs add -r ./bafyabc123/
```

## 8. Browser Publisher

A static HTML page hosted alongside the key directory (or anywhere).
Produces identical output to the Go CLI.

### UI

1. **Recipients:** Text area for identifiers (one per line or
   comma-separated). Fetches public keys from the directory API.
2. **Content:** Paste HTML into an editor, or drag-and-drop files.
3. **Encrypt:** Runs encryption locally in the browser.
4. **Output:** Downloads a zip of the output directory.

### Crypto

Identical to the Go CLI:

- `age-encryption` JS for the envelope
- Web Crypto AES-GCM for content encryption
- Same subresource rewriting
- Same `index.html` template with reader JS inlined

### Shared Reader Code

The reader JS is a standalone module used by both the Go CLI (embedded at
compile time) and the browser publisher (imported at build time). One
source of truth.

## 9. Collections

A collection is a directory with multiple encrypted files sharing one
session key and one envelope.

### Publishing

```bash
$ latch ./chapters/ -t @readers.txt
```

The CLI encrypts every file in the directory, generates a TOC for
`index.html`, and writes the output.

### Updating Recipients

Re-run `latch` with the same input and a new `-t` list. In v1, this
re-encrypts everything (new session key, new envelope, new `.enc` files,
new CID). This is simple but wasteful -- the two-layer encryption design
means envelope-only rekeying is possible in principle (the `.enc` files
would not change), but that requires the publisher to retain the session
key from the original run. Envelope-only rekeying is a planned future
improvement.

### Navigation

Links between pages in a collection are normal `<a>` tags. The reader
intercepts clicks, fetches the `.enc` version, decrypts, and renders.
The URL hash updates to reflect the current page.

### Limitations (v1)

- No access tiers (one key, one envelope, all-or-nothing)
- No incremental updates (adding a chapter = re-publish everything)
- No ordering metadata beyond the TOC in `index.html`

## 10. Hosting Server (Optional)

An optional thin server (could be another Cloudflare Worker, or the same
one as the key directory) that makes clean URLs work.

It responds to any `/ipfs/*` path with the bootstrap HTML. The bootstrap
reads `location.pathname`, fetches the right `.enc` file via the reader
SPA, and loads the content.

This means every URL is a valid entry point:

```
https://reader.latch.example/ipfs/bafyCollectionCID/chapter-2.html
```

Without this server, users access content through a raw IPFS gateway using
the hash URL form:

```
https://ipfs.io/ipfs/bafyCollectionCID/index.html#chapter-2.html
```

Both work. The hosting server is a UX convenience, not a requirement.

## 11. Trust Model

### Zero Third-Party Trust (Reading)

Once the user has their age secret key and the encrypted content, decryption
is entirely local. No server is contacted. No wallet is needed. The reader
JS runs in the browser and uses Web Crypto.

### Trust at Registration Time

The key directory is trusted to correctly associate identifiers with public
keys. A compromised directory could publish a wrong public key, giving the
attacker access instead of the intended recipient. This is a one-time risk
at publish time: after the envelope is created, it contains the actual
public keys (not identifiers), so the directory is no longer in the loop.

### Trust at Publish Time

The publisher verifies PK Tokens from the directory against the OIDC
provider's public JWKS keys. This proves:

- Google/GitHub really did authenticate the claimed identity
- The age public key was bound to that identity during authentication
- The directory operator cannot substitute a fake public key without
  invalidating the PK Token

The directory is a convenience layer for aggregation and caching. The
trust anchor is the OIDC provider (Google, GitHub), not the directory
operator. A compromised directory can deny service (refuse to store
entries) but cannot forge identity-to-key bindings.

**What PK Tokens do not cover:** A compromised OIDC account (e.g.
someone hacks your Google account and re-registers with a new key).
This is outside the threat model -- it is the same risk as any
OAuth-based system.

### Reader Origin Trust

The `index.html` reader has access to the session key and decrypted content.
A tampered reader could exfiltrate both. Mitigations:

- Self-host the reader
- Load from IPFS (content-addressed, tamper-evident)
- The reader JS is embedded at publish time by the publisher, so the
  publisher controls what code runs

## 12. Security Considerations

### Protected Against

- Unauthorized access: users without a listed key cannot decrypt
- IPFS gateway operators see only ciphertext
- Network observers see encrypted bytes
- The key directory server never sees private keys
- Malicious decrypted content: sandboxed iframe prevents access to
  session keys, IndexedDB, and the reader's JS context

### NOT Protected Against

- Compromised reader origin (mitigated by content addressing on IPFS)
- Browser-level attacks (extensions, compromised browsers)
- Authorized readers sharing decrypted content (not a DRM system)
- Key loss (no recovery in v1)
- Directory poisoning (mitigated by OpenPubKey PK Token verification --
  a compromised directory cannot forge identity-to-key bindings)
- Forward secrecy (compromised key exposes all past content)

## 13. Open Problems

### Shared-origin IndexedDB exposure on public gateways

Session keys cached in IndexedDB on a public IPFS gateway (e.g.
`ipfs.io`) are readable by any other page served from that gateway.
An attacker can publish a malicious CID whose `index.html` reads all
IndexedDB entries for `ipfs.io`, exfiltrating cached session keys.

The sandboxed iframe protects against malicious _content_ accessing
IndexedDB, but a malicious `index.html` (a fake latch reader) on the
same gateway origin could still read the cache.

Possible mitigations:

- Do not cache session keys on shared origins (detect known public
  gateways, require key re-entry every time)
- Only cache on origins the user explicitly trusts (self-hosted,
  localhost)
- Encrypt cached session keys with a key derived from the user's age
  secret key (requires retaining a hash of the secret key for
  verification)

### OpenPubKey maturity

OpenPubKey's umbrella cryptography review (issue #11) remains open.
The signing path has been hardened (constant-time bigmod), and the
verification path only processes public inputs. Adequate for our use
case but worth monitoring.

### AES-GCM nonce reuse under rekeying

Random 96-bit IVs are safe for document collections (birthday bound
~2^48). If envelope-only rekeying is added later, re-encrypting a file
under the same session key requires a fresh IV. This must be enforced
in any future rekeying implementation.

## 14. Not in v1

- Multiple access tiers (free/paid/vip)
- Service worker decryption (progressive enhancement for later)
- Key recovery
- Envelope-only re-keying (`latch rekey`)
- Interactive access methods (OAuth popup, threshold decryption)
- IPNS for mutable content pointers
- Passkey PRF extension support

## 15. Dependencies

### Key Directory (Cloudflare Worker, TypeScript)

- Cloudflare Workers runtime
- D1 (Cloudflare SQLite) for storage
- `age-encryption` npm package (client-side keypair generation)
- OpenPubKey client library (client-side PK Token generation + GQ signing)

### Go CLI

- `filippo.io/age` -- reference age implementation
- `github.com/openpubkey/openpubkey` -- PK Token verification + GQ
- `crypto/aes`, `crypto/cipher` -- AES-256-GCM (standard library)
- `net/http` -- directory API client (standard library)
- `embed` -- reader JS embedding (standard library)

### Browser Reader and Publisher

- `age-encryption` npm package (~30KB minified)
- Web Crypto API (built into browsers)

### IPFS

- Users' own IPFS tooling for pinning (kubo, filecoin-pin, etc.)

## Appendix: Design History

This section records approaches that were tried and abandoned during the
design process.

### v1: Wallet-based PKI (February 2026)

The original latch design relied on Ethereum wallet addresses as PKI,
with EIP-5630 (`eth_performECDH`) for browser-based decryption. As of
early 2026, no wallet implements EIP-5630. The design also explored SSH
key discovery (GitHub `.keys` endpoints), Keybase device keys, and
Bluesky DID documents. See `README.md` for the full landscape analysis.

### v2 iteration 1: TLSNotary-style GQ proofs from Cloudflare Worker

The first iteration of the key directory proposed generating GQ proofs
(as used by TLSNotary/DECO) during OAuth callback on the Cloudflare
Worker. This was infeasible: Workers run above TLS termination and
cannot access session keys or handshake data needed for GQ proofs.
Replaced with OpenPubKey's client-side approach, which piggybacks on
standard OIDC tokens.

### v2 iteration 2: Service worker IPFS gateway with decryption layer

An early v2 design forked the `ipfs/service-worker-gateway` project to
add a decryption layer, enabling clean URLs and transparent subresource
decryption. This was dropped in favor of a simpler SPA reader with no
service worker dependency, to avoid conflicts with existing service
workers on third-party gateways (e.g. inbrowser.link) and to maintain
a single code path. Service worker integration remains a possible future
enhancement.

### v2 iteration 3: innerHTML rendering with data-enc-src rewriting

Decrypted HTML was rendered via `innerHTML` into a div, with
`<img src>` rewritten to `data-enc-src` at publish time to prevent
premature fetching. Security review identified this as a critical XSS
vector (malicious decrypted content could access session keys via
IndexedDB). The rewriting was also incomplete (missed CSS `url()`,
`<link>`, `<video poster>`, etc.). Replaced with sandboxed iframe
rendering, which isolates content from the reader's JS context and
eliminates the need for publish-time rewriting.
