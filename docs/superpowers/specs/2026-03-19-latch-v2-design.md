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

### OAuth Flow

1. User visits the key directory (e.g. `keys.latch.example`)
2. Clicks "Sign in with Google" or "Sign in with GitHub"
3. Cloudflare Worker handles the OAuth redirect dance
4. On successful auth, the browser generates an X25519 keypair using
   `age-encryption` JS
5. Browser sends the public key to the Worker
6. Worker stores the mapping in D1 (Cloudflare's SQLite)
7. Browser displays the secret key: "Save this key. You will need it to
   read encrypted content. We do not store it and cannot recover it."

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
  "exported": "2026-03-19T12:00:00Z",
  "keys": {
    "alice@example.com": {
      "pubkey": "age1ql3z7hjy54...",
      "provider": "google",
      "registered": "2026-03-15T10:00:00Z",
      "proof": {
        "type": "gq",
        "signature": "base64-encoded-gq-signature...",
        "tls_cert_hash": "sha256:abcdef..."
      }
    },
    "github:dannyob": {
      "pubkey": "age1xyx9887...",
      "provider": "github",
      "registered": "2026-03-16T14:00:00Z",
      "proof": {
        "type": "gq",
        "signature": "base64-encoded-gq-signature...",
        "tls_cert_hash": "sha256:123456..."
      }
    }
  }
}
```

Regenerated on every key registration. The Go CLI downloads this and works
offline.

### GQ Signature Proofs

Each directory entry includes a GQ signature proof (Guillou-Quisquater,
as used by TLSNotary/DECO). The proof attests that the OAuth provider
(Google, GitHub) authenticated this user during the session in which the
public key was registered.

**What the proof covers:**

- The OAuth provider authenticated this identity (email or username)
- The user submitted this public key during that authenticated session
- The TLS certificate hash anchors the proof to a specific server cert

**What it does not cover:**

- Whether the user still controls the private key
- Whether the user's OAuth account has been compromised since registration

**How it works:** During the OAuth callback, the Cloudflare Worker captures
the TLS session data needed to construct a GQ signature proof. The proof
is stored alongside the public key in D1 and included in the static
snapshot.

**v1 status:** Proofs are generated and stored in the directory. The Go CLI
and browser publisher do not yet verify them -- they are included in the
data model so that verification can be added without changing the format.
A future `--verify-proofs` flag on the CLI will check GQ signatures before
encrypting.

Publishers who want to verify bindings out-of-band in v1 can compare the
`age1...` public key directly with the recipient.

### What This Service Does NOT Do

- Store private keys
- Store or serve content
- Verify email beyond what the OAuth provider guarantees (but GQ proofs
  make the OAuth attestation transferable and independently verifiable)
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
  +-- Render decrypted HTML into #content div
  |
  +-- Walk rendered DOM:
  |   +-- <a href="./chapter-3.html"> -> rewrite to click handler
  |   |   (fetch .enc, decrypt, render, update location.hash)
  |   +-- <img data-enc-src="./photo.png"> -> fetch .enc,
  |   |   decrypt, create blob URL, set src
  |   +-- other subresources similarly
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

### Subresource Handling

The publish tool rewrites subresource references in HTML:

- `<img src="photo.png">` becomes `<img data-enc-src="photo.png">`
- `<a href="chapter-2.html">` left as-is (reader intercepts clicks)
- External links (`https://...`) left as-is

The reader, after decrypting and rendering HTML, walks the DOM and handles
`data-enc-src` attributes: fetch the `.enc` version, decrypt, create a blob
URL, set the real `src`.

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

The session key is cached in IndexedDB, which is scoped to the origin.
A user who reads a document on `ipfs.io` will need to re-enter their key
if they open the same CID on `dweb.link`. This is expected: the age secret
key lives in a file the user controls, and pasting it again is quick.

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
2. Generate a random 256-bit AES session key.
3. Encrypt each input file with AES-256-GCM. Write as `<name>.enc`.
4. Rewrite HTML subresource references (`src` -> `data-enc-src`).
5. Build the age envelope. Encrypt the session key to all recipients
   using `filippo.io/age`. Write as `envelope.age`.
6. Generate `index.html` with the reader SPA inlined. For collections,
   include a table of contents derived from the input files.
7. Write the output directory.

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

The publisher trusts `directory.json` to map identifiers to the right
public keys. The directory includes GQ signature proofs that make the
OAuth provider's attestation transferable: a publisher can verify that
Google or GitHub really did authenticate the claimed identity during key
registration, without trusting the directory operator.

**With GQ proof verification (future):** The directory becomes a
convenience layer for aggregation and caching. The trust anchor is the
OAuth provider's TLS certificate, not the directory operator. A
compromised directory cannot substitute a fake public key without
invalidating the GQ proof.

**Without GQ proof verification (v1):** The proofs are stored but not
checked by the CLI. The directory is trusted infrastructure. Publishers
who want stronger assurance can verify keys out-of-band.

**What GQ proofs do not cover:** A compromised OAuth account (e.g.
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

### NOT Protected Against

- Compromised reader origin (mitigated by content addressing on IPFS)
- Browser-level attacks (extensions, compromised browsers)
- Authorized readers sharing decrypted content (not a DRM system)
- Key loss (no recovery in v1)
- Directory poisoning (wrong pubkey published for a user -- mitigated
  by GQ proofs once verification is implemented)
- Forward secrecy (compromised key exposes all past content)

## 13. Open Problems

This design was reviewed for security and consistency. Several problems
were identified that are not yet resolved. They are recorded here honestly
so future work can address them.

### CRITICAL: XSS via decrypted HTML rendering

The reader renders decrypted HTML into the page via `innerHTML`. This
means any executable content in the decrypted HTML (script tags, event
handlers like `onerror`, iframes) runs in the reader's origin context
with access to:

- The session key in IndexedDB
- Any other cached keys for that origin
- The ability to exfiltrate decrypted content

The threat model assumes the publisher is trusted, but this breaks down
if a publisher's build pipeline is compromised, or in multi-author
collections where one author is malicious.

**Possible mitigations:**

- Sanitize decrypted HTML with DOMPurify before rendering
- Render in a sandboxed `<iframe srcdoc="...">` without `allow-same-origin`,
  isolating the content from the reader's IndexedDB and JS context
- Both have tradeoffs: DOMPurify may strip legitimate content; sandboxed
  iframes complicate the SPA navigation model

**Status:** Unsolved. Must be addressed before production use.

### HIGH: GQ proofs cannot be generated from a Cloudflare Worker

The spec describes GQ signature proofs generated by the Cloudflare Worker
during OAuth callback. This is architecturally infeasible:

1. Cloudflare Workers do not have access to TLS session internals. They
   run above TLS termination. The `fetch()` API does not expose handshake
   data, session keys, or TLS transcripts.
2. GQ proofs (as used by TLSNotary) require the TLS session key. In
   TLSNotary, this is achieved through multi-party computation between
   the client and a notary during the TLS handshake.
3. The proof would need to be generated on the client side (browser),
   not the server. This requires a fundamentally different architecture:
   a TLSNotary browser extension or WASM-based MPC protocol.
4. Even if the Worker could capture TLS data, the proof would attest
   that Cloudflare's infrastructure talked to Google, not that a
   specific user action occurred. The Worker could fabricate any
   OAuth response.

**Possible alternatives:**

- Client-side TLSNotary (browser extension prototypes exist)
- The directory operator signs each entry with a known key, and the
  publisher decides whether to trust that operator (simpler, honest
  about the trust model, actually buildable)
- TOFU (trust on first use) key pinning in the CLI: remember the first
  key seen for an identity, warn on change (the SSH model)

**Status:** The GQ proof fields in `directory.json` are aspirational.
The mechanism described in this spec cannot work as written. The data
model is preserved so that a working proof mechanism can be slotted in
later without format changes.

### HIGH: Shared-origin IndexedDB exposure on public gateways

Session keys cached in IndexedDB on a public IPFS gateway (e.g.
`ipfs.io`) are readable by any other page served from that gateway.
An attacker can publish a malicious CID whose `index.html` reads all
IndexedDB entries for `ipfs.io`, exfiltrating cached session keys for
every document the victim has read on that gateway.

**Possible mitigations:**

- Encrypt IndexedDB values with a key derived from the user's age
  secret key (but the secret key is not retained after envelope
  decryption)
- Do not cache session keys on shared origins (require key re-entry
  every time on `ipfs.io`, only cache on self-hosted origins)
- Warn users to prefer self-hosted or localhost reader instances

**Status:** Unsolved. The design as written is unsafe on shared IPFS
gateways.

### MEDIUM: Subresource rewriting is incomplete

The `data-enc-src` rewrite covers `<img src>` but not other resource
loading vectors:

- `<link rel="stylesheet" href="style.css">` — fetched before JS runs
- `<video poster="thumb.png">` — poster attribute triggers fetch
- CSS `url()` in inline `<style>` blocks — fetched on parse
- `<source src="audio.mp3">` in `<audio>`/`<video>`

On an IPFS gateway, these fetch the `.enc` file as raw bytes (garbage,
not a security hole per se). The real risk is information leakage: the
fetch requests reveal the existence and filenames of encrypted resources
to the gateway operator.

**Possible mitigations:**

- Rewrite all resource-loading attributes, not just `src`
- Inline CSS `url()` references as data URIs after decryption
- Accept that some resource types need the sandboxed iframe approach
  (which prevents premature fetching entirely)

**Status:** Partially addressed. Needs a comprehensive list of
resource-loading vectors to rewrite.

### MEDIUM: AES-GCM nonce uniqueness

The spec uses random 96-bit IVs with a single session key shared across
a collection. AES-GCM is catastrophically broken on nonce reuse. With
random IVs, the birthday bound is ~2^48 encryptions, which is safe for
document collections. However:

- The spec does not mandate that IVs come from `crypto.getRandomValues()`
- If envelope-only rekeying is added later, re-encrypting a file under
  the same session key requires a fresh IV, and this must be enforced

**Status:** Safe in practice for v1 (small collections, random IVs).
Should be explicitly specified.

### MEDIUM: IndexedDB cache not keyed by document

The spec says session keys are cached in IndexedDB but does not specify
the cache key. If keyed only by origin, reading Document A on `ipfs.io`
would cache its session key, and opening Document B on the same origin
would find a cached key that fails to decrypt. The cache must be keyed
by CID or envelope hash.

**Status:** Implementation detail, but must be resolved.

## 14. Not in v1

- Multiple access tiers (free/paid/vip)
- GQ proof verification in the CLI (`--verify-proofs`)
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

### Go CLI

- `filippo.io/age` -- reference age implementation
- `crypto/aes`, `crypto/cipher` -- AES-256-GCM (standard library)
- `net/http` -- directory API client (standard library)
- `embed` -- reader JS embedding (standard library)

### Browser Reader and Publisher

- `age-encryption` npm package (~30KB minified)
- Web Crypto API (built into browsers)

### IPFS

- Users' own IPFS tooling for pinning (kubo, filecoin-pin, etc.)
