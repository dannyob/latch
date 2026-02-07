# Latch: Encrypted IPFS Content Reader

## Design Document v0.4

---

## 1. Overview

Latch is a system for serving encrypted content over IPFS, where decryption
happens transparently in a client-side reader application. The goal: publish
documents where we can give a list of people who can read them, and those
readers can read them in an ordinary browser with a minimum of trust.

### The Unsolved Problem

This document was originally written with confidence that Ethereum addresses
could serve as a public key infrastructure, with the wallet handling decryption
natively via EIP-5630. That confidence was misplaced. As of early 2026:

- **EIP-5630** (`eth_performECDH`) remains a Draft EIP with zero wallet
  implementations. No major wallet exposes an ECDH or decryption primitive
  against the user's secp256k1 key.
- **EIP-1024** (`eth_decrypt` / `eth_getEncryptionPublicKey`) was deprecated
  by MetaMask in 2022, then quietly reimplemented as a pre-installed Snap
  (`@metamask/message-signing-snap`) using a different key derivation path,
  breaking compatibility. The Snap also produces domain-specific keys,
  making it unsuitable for cross-origin use.
- **No browser-based decryption path exists** for Ethereum/Filecoin wallets
  that doesn't require the recipient to take some action first (signing a
  message to derive a key, installing a Snap, or registering a public key
  somewhere).

The broader picture is not much better. Despite decades of work on public key
infrastructure, there is no universal, discoverable, browser-accessible system
for "encrypt a message to this person." The closest we have is a patchwork of
platform-specific key discovery mechanisms, each with significant limitations.

This document records the current state of the landscape and the design
decisions made so far, in the hope that others building similar systems can
benefit from the analysis.

### What Does Work

The core architecture is sound. The parts that work well:

- **The polyglot document format** (HTML + embedded IPLD metadata) works. A
  single CID resolves to a self-contained, bootable HTML file.
- **The service worker decrypt-on-fetch pattern** works. Once a session key
  is available, transparent decryption of IPFS content in the browser is
  straightforward using `@helia/verified-fetch` and the Web Crypto API.
- **age encryption** works. For users who have (or can generate) age keys,
  end-to-end encryption with zero third-party trust is fully implementable
  today. The age format is simple, audited, and has good JS implementations.
- **SSH key discovery** works. GitHub, GitLab, and Codeberg expose SSH
  public keys at predictable URLs. Ed25519 SSH keys can be converted to
  X25519 keys suitable for age-compatible encryption. This is the largest
  "zero-action encrypt-to" PKI that actually exists (~15-30M keys).
- **Collections with shared session keys** work. The multi-page model with
  tiered access is a good design that minimizes user interaction.
- **Multiple access methods** work. The `<link rel="access">` pattern
  supports both static envelopes (fetched and decrypted locally) and
  interactive endpoints (popup + postMessage), allowing different identity
  providers to coexist.

### Core Principles

- **Every encrypted document is a self-contained, bootable HTML file.** A
  single CID on IPFS resolves to a file that can be opened directly in any
  browser.
- **Once the reader is running, subsequent content loads are seamless.** A
  service worker handles IPFS content retrieval and transparent decryption.
- **The reader can be hosted anywhere.** The reader shell is a static HTML
  file. Anyone can host it on their own domain, on localhost, or on IPFS
  itself.
- **Access control is pluggable.** Content is encrypted with a symmetric
  session key. The mechanism by which a reader obtains that session key is
  defined externally via `<link rel="access">` references, allowing
  different access control strategies to coexist.
- **Minimum trust.** Where possible, decryption is purely client-side with
  no third-party involvement. Where that isn't possible, the trust
  requirements are explicit and the reader is hostable by the end-user.

### Standards Alignment

| Concern                | Standard / Specification                     |
|------------------------|----------------------------------------------|
| Identity (internal)    | `did:key` (self-certifying, curve-agnostic)  |
| Identity (user-facing) | `gh:user`, `gl:user`, `kb:user`, `age1...`, `0x...`, ENS names |
| Public key discovery   | GitHub `username.keys`, Keybase API, on-chain tx recovery |
| Session key encryption | age X25519, ECIES on secp256k1 (multiple methods per envelope) |
| Content encryption     | AES-256-GCM (symmetric, using session key)   |
| Structured data        | IPLD, DAG-JSON                               |
| Content addressing     | CID (Multiformats)                           |
| Content retrieval      | `@helia/verified-fetch`                      |
| Collection structure   | IPLD DAG (root node linking to child pages)  |
| Access control (static)| Multi-recipient access envelope              |
| Access control (interactive) | `<link rel="access">` + popup/postMessage |
| Web linking            | RFC 8288, `<link rel="access">`              |
| In-page navigation     | htmx                                         |
| Wallet interaction     | EIP-1193, `personal_sign` (EIP-191)          |

---

## 2. The PKI Landscape (February 2026)

The central challenge of latch — and of encrypted communication in general —
is discovering a public key for the intended recipient. This section surveys
every plausible key discovery mechanism we found, with an honest assessment
of each.

### 2.1 What We Need

For each identity source, two questions matter:

1. **Can the publisher encrypt to the recipient without their prior action?**
   ("Zero-action encrypt-to")
2. **Can the recipient decrypt in a browser?**

Both must be "yes" for a seamless experience.

### 2.2 Identity Sources

#### GitHub / GitLab / Codeberg SSH Keys

**Encrypt-to: Yes. Decrypt: One-time setup.**

Every GitHub user with an SSH key has their public key exposed at
`https://github.com/<username>.keys`. GitLab and Codeberg offer the same.
Ed25519 SSH keys (the most common type for newer keys) can be converted
to X25519 keys suitable for age-compatible encryption. This conversion is
one-way (Ed25519 → SHA-512 → X25519), so the derived key cannot be used
to impersonate the user on SSH.

This is the largest zero-action PKI that exists: roughly 15-30 million
discoverable keys.

**The browser gap:** SSH private keys can't be used directly in a browser.
The recipient must run a one-time local command to derive a latch identity:

```bash
latch identity from-ssh ~/.ssh/id_ed25519
# Outputs an age-compatible X25519 secret key
# Stored locally; used by the browser reader
```

The derived secret key is strictly weaker than the SSH key (can decrypt
latch content, cannot authenticate to SSH servers). This is a security
feature: compromising the latch identity does not compromise SSH access.

**Recipient format:** `gh:username`, `gl:username`, `cb:username`

**Resolution:** Fetch `https://github.com/<username>.keys`, filter for
Ed25519 keys (`ssh-ed25519 ...`), convert to X25519 public key, encrypt
via age.

#### Keybase NaCl Device Keys

**Encrypt-to: Yes. Decrypt: Complex.**

Keybase's API is still operational (as of February 2026, six years after
Zoom's acquisition). Every Keybase user has per-device Curve25519 DH
encryption keys, accessible via unauthenticated API:

```
GET https://keybase.io/_/api/1.0/user/lookup.json?usernames=<name>&fields=public_keys,devices
```

Device encryption keys have KID prefix `0121`; stripping the prefix and
suffix yields a raw 32-byte X25519 public key. Cross-platform resolution
also works (`?github=<handle>`, `?twitter=<handle>`).

Must encrypt to all active device keys (like saltpack does) so any device
can decrypt.

**Risks:** Keybase is in maintenance/zombie mode. The API could be shut
down with little warning. Cache key mappings locally after first
resolution. ~300K peak users; real active user count is likely lower.

**Recipient format:** `kb:username`

#### Ethereum / Filecoin Wallet Addresses

**Encrypt-to: Partially. Decrypt: Blocked on wallet support.**

The publisher side works today: for any Ethereum address that has sent at
least one on-chain transaction, the secp256k1 public key can be recovered
from the ECDSA signature. With the public key, the publisher can perform
ECIES encryption (ephemeral ECDH + symmetric encryption). For Filecoin,
`f410`/`0x` (FEVM) addresses use the same secp256k1 keys.

The recipient side is stuck: decrypting requires the wallet to perform
ECDH with its private key, and no wallet exposes this operation:

- **EIP-5630** (`eth_performECDH`): Draft since 2022, zero implementations.
- **EIP-1024** (`eth_decrypt`): Deprecated by MetaMask in 2022.
- **`@metamask/message-signing-snap`**: Reimplements EIP-1024 as a
  pre-installed Snap, but uses a different key derivation
  (`snap_getEntropy`, not the account key) and produces domain-specific
  keys. It is essentially the old deprecated API repackaged — the source
  code literally contains a file named `ERC1024.ts`.

**Interim path: `personal_sign` key derivation.** The recipient signs a
deterministic, domain-bound message; the signature is passed through
HKDF-SHA256 to derive an X25519 private key. This is proven by
Ceramic/3ID and is the most widely deployed pattern. Security requires:

- Domain name in the signed message (prevents cross-site replay)
- Version number for key rotation
- HKDF, not raw hash, for proper key derivation

The downside: the publisher can't encrypt to the recipient until the
recipient has derived and published their key somewhere. This breaks the
"zero-action" model.

**Filecoin-specific notes:**
- `f410`/`0x` (FEVM): Same secp256k1 keys as Ethereum. `personal_sign`
  works identically.
- `f1` (secp256k1): Works via filsnap Snap but uses different keys.
- `f3` (BLS12-381): Incompatible with this entire approach.

**Recipient format:** `0x...`, `name.eth`, `f410...`

See also: [Safe Foundation: The State of Encryption in Web3](https://safefoundation.org/blog/safe-research-the-state-of-encryption-in-web3)

#### Bluesky `did:plc`

**Encrypt-to: No. Decrypt: No.**

Every Bluesky user (~40M) has a `did:plc:` identifier resolvable via
unauthenticated API at `plc.directory`. However, the key in the DID
document (`#atproto` verification method) is a signing key held by the
user's PDS server, not by the user. Encrypting to it would give the PDS
operator the ability to decrypt — not the user.

There are no key agreement (encryption) keys in Bluesky DID documents.
The rotation keys (which the user may control) are not exposed publicly.

Bluesky's identity layer is valuable for discovering people, but provides
no usable encryption keys. A future AT Protocol lexicon for user-published
encryption keys could change this.

**Recipient format:** Not currently supported. `bsky:handle` reserved
for future use.

#### age Public Keys (Direct)

**Encrypt-to: Yes. Decrypt: Yes.**

The simplest path. The recipient generates an age keypair and shares
their public key (`age1...`). The publisher encrypts directly. The
recipient loads their secret key into the browser reader (paste or file
select). Decryption is entirely local, zero popups, zero third parties.

This is the power-user path and the only one that fully works today with
no platform dependencies. It is also the fallback for all other identity
sources: every other path ultimately produces an age-compatible X25519
key.

**Recipient format:** `age1...`

### 2.3 Summary Table

| Source | Encrypt-to (publisher) | Decrypt (reader) | Key pool | Status |
|--------|----------------------|------------------|----------|--------|
| `gh:user` (SSH) | Zero-action | One-time `from-ssh` | ~15-30M | Works today |
| `kb:user` (Keybase) | Zero-action | Key extract needed | ~300K | Works, fragile |
| `0x...` (Ethereum) | Zero-action (if transacted) | Blocked on EIP-5630 | Huge | Encrypt works, decrypt stuck |
| `age1...` (direct) | Zero-action | Zero-action | Small | Fully works |
| `bsky:handle` | No keys available | No keys available | 40M identities | Not viable |

### 2.4 The `did:key` Normalization Layer

Internally, latch normalizes all recipient identifiers to `did:key` in
access envelopes. `did:key` is a self-certifying DID method where the
identifier IS the public key (multicodec-encoded, multibase-encoded):

```
age1ql3z7hjy54...  →  did:key:z6LSbysY2xFN...  (X25519)
gh:dannyob         →  did:key:z6LSbysY2xFN...  (Ed25519→X25519)
0xDannyAddress     →  did:key:zQ3shP2mLnK...   (secp256k1)
```

Human-friendly identifiers (`gh:dannyob`, `dannyob.eth`) are resolved at
publish time. The access envelope contains only `did:key` entries. This
means:

- After publishing, the envelope is self-contained and self-certifying
- No platform trust is needed at read time
- Christine Lemmer-Webber's criticism of `did:web` (that it's just a URL
  with extra steps, not self-certifying) does not apply — `did:key`
  IS the key

---

## 3. Architecture Overview

```
┌─────────────────────────────────────────────────────┐
│  Browser (any origin hosting the reader)            │
│                                                     │
│  ┌───────────────┐    ┌──────────────────────────┐  │
│  │  Reader Shell  │    │  Service Worker           │  │
│  │  (HTML + htmx) │◄──►│  - @helia/verified-fetch  │  │
│  │               │    │  - Decrypt-on-fetch        │  │
│  │  Identity     │    │  - Session key cache       │  │
│  │  (wallet/key) │    │  - Access envelope resolver │  │
│  └───────────────┘    └──────────────────────────┘  │
│         │                        │                   │
│         │ postMessage            │ fetch/decrypt     │
│         ▼                        ▼                   │
│  ┌─────────────────────────────────────────────────┐│
│  │  Rendered decrypted content                      ││
│  │  (htmx handles navigation between pages)         ││
│  └─────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────┘
         │                        │
         │                        │ IPFS network
         ▼                        ▼
  ┌──────────────┐    ┌────────────────────────┐
  │  Identity    │    │  IPFS Nodes            │
  │  Provider    │    │  - Encrypted pages     │
  │  (wallet,    │    │  - Access envelopes    │
  │   age key,   │    │  - Collection roots    │
  │   popup)     │    └────────────────────────┘
  └──────────────┘
```

### Components

1. **Encrypted Document**: A self-contained HTML file stored on IPFS.
   Contains embedded IPLD metadata (DAG-JSON), a bootstrap script, and a
   reference to an encrypted content payload (stored as a separate IPFS
   block, linked by CID — not inline base64).

2. **Collection Root**: An IPLD node that groups multiple encrypted pages
   under a single access envelope. Unlocking the root unlocks all pages.

3. **Reader Shell**: A single-page application that registers the service
   worker, manages identity (wallet or age key), and provides the
   htmx-powered content viewport.

4. **Service Worker**: Uses `@helia/verified-fetch` for IPFS content
   retrieval, with a decrypt-on-fetch layer. Caches session keys in
   IndexedDB. Intercepts requests for encrypted IPFS content, decrypts
   transparently, and returns plaintext to the page.

5. **Access Envelope**: A DAG-JSON resource containing the session key
   encrypted to one or more recipients. Referenced by the collection root
   or by individual documents. Recipients are identified by `did:key`.

---

## 4. Content Model

### 4.1 Standalone Document

A single encrypted page with its own access envelope.

```
Standalone Document (bafyDocCID)
  ├── IPLD metadata:
  │     ├── version: 1
  │     ├── contentType: "text/html"
  │     ├── algorithm: "aes-256-gcm"
  │     ├── access: [
  │     │     { href: { "/": "bafyAccessEnvelope" },
  │     │       type: "application/access-envelope+json" },
  │     │     { href: "https://login.example.com/unlock/doc123",
  │     │       type: "text/html",
  │     │       title: "Sign in with Google" }
  │     │   ]
  │     ├── sessionKeyId: "sk-abc123"
  │     └── payload: { "/": "bafyEncryptedPayloadCID" }
  ├── Bootstrap / reader shell (HTML + JS)
  └── <link rel="access"> tags (mirroring IPLD access array)
```

Note: the encrypted payload is a separate IPFS block linked by CID, not
inline base64. This avoids the 33% size overhead of base64 encoding and
allows the payload to be fetched and cached independently.

### 4.2 Collection (Multi-Page Document)

Multiple encrypted pages sharing a session key, organized under a root
node. Suitable for books, periodicals, and documentation sites.

```
Collection Root (bafyRootCID)
  ├── IPLD metadata:
  │     ├── version: 1
  │     ├── type: "collection"
  │     ├── algorithm: "aes-256-gcm"
  │     ├── keys:
  │     │     ├── "free": { access: [...] }
  │     │     └── "paid": { access: [...] }
  │     └── meta:
  │           ├── title: "The Protocol Wars"
  │           ├── author: "dannyob.eth"
  │           └── toc: [...]
  ├── pages:
  │     ├── "chapter-1": { cid: { "/": "bafyCh1" }, keyId: "free" }
  │     ├── "chapter-2": { cid: { "/": "bafyCh2" }, keyId: "free" }
  │     ├── "chapter-3": { cid: { "/": "bafyCh3" }, keyId: "paid" }
  │     └── "appendix":  { cid: { "/": "bafyApp" }, keyId: "free" }
  ├── Bootstrap / reader shell
  └── Encrypted content (e.g. table of contents page)
```

Each child page references back to the root:

```
Child Page (bafyCh3)
  ├── IPLD metadata:
  │     ├── version: 1
  │     ├── contentType: "text/html"
  │     ├── algorithm: "aes-256-gcm"
  │     ├── root: { "/": "bafyRootCID" }
  │     ├── sessionKeyId: "paid"
  │     └── payload: { "/": "bafyEncryptedPayloadCID" }
  ├── Bootstrap / reader shell
  └── (no access info — follows root link)
```

### 4.3 Session Key Resolution

The service worker resolves session keys by following this chain:

```
Request to decrypt a page:
  │
  ├─ Does the page have a sessionKeyId?
  │   │
  │   ├─ Is that key already cached in IndexedDB?
  │   │   └─ YES → decrypt immediately (no interaction)
  │   │
  │   └─ NO → Does the page have an "access" array?
  │       │
  │       ├─ YES → try each access method in order
  │       │
  │       └─ NO → Does the page have a "root" field?
  │           │
  │           ├─ YES → fetch the root, find the key entry,
  │           │        try its access methods
  │           │
  │           └─ NO → cannot decrypt, show access-denied UI
```

### 4.4 Multiple Access Tiers

A collection can define multiple session keys with different access:

| Key ID   | Recipients                        | Encrypts              |
|----------|-----------------------------------|-----------------------|
| `"free"` | Public (or wide distribution)     | Chapters 1-2, Appendix |
| `"paid"` | Subscriber identities             | Chapters 3-5          |
| `"vip"`  | VIP-tier identities               | Bonus content         |

---

## 5. Access Methods

Access methods define how the reader obtains a session key. Latch
supports multiple access methods per document, specified both in IPLD
metadata (canonical, for the reader) and as `<link rel="access">` tags
in the HTML (for web discoverability by external tools).

### 5.1 Static Access Envelopes

The primary access method. A DAG-JSON IPLD node containing the session
key encrypted to a list of recipients. Fetched and decrypted entirely
client-side — no third party involved.

```html
<link rel="access" href="ipfs://bafyEnvelope"
      type="application/access-envelope+json"
      title="Unlock with your key">
```

In IPLD metadata:

```json
{
  "href": { "/": "bafyEnvelope" },
  "type": "application/access-envelope+json"
}
```

The reader fetches the envelope, finds a recipient entry matching the
user's identity, and decrypts the session key locally.

### 5.2 Interactive Access Endpoints

For identity providers that require user interaction (OAuth, payment,
etc.), the access link points to an HTTPS URL that handles authentication
and returns the session key via `postMessage`.

```html
<link rel="access" href="https://login.example.com/unlock/doc123"
      type="text/html"
      title="Sign in with Google">
<link rel="access" href="https://pay.example.com/unlock/doc123"
      type="text/html"
      title="Purchase access ($5)">
```

The reader opens the URL in a popup. The endpoint handles authentication
(Google login, Stripe payment, etc.) and posts the session key back:

```javascript
// In the popup (the access endpoint's page):
window.opener.postMessage({
  type: 'SESSION_KEY',
  key: sessionKeyBase64
}, readerOrigin);
```

The reader listens for the message, verifies the origin, closes the
popup, and caches the session key.

**Trust model:** Interactive endpoints require trusting the endpoint
operator with the session key. This is a different trust model from
static envelopes (where decryption is purely local). The `type` attribute
distinguishes them: `application/access-envelope+json` for static,
`text/html` for interactive.

### 5.3 Threshold Decryption Networks (Lit Protocol, TACo)

Systems like Lit Protocol and Threshold Network's TACo can serve as
interactive access endpoints. They add capabilities that static envelopes
can't provide:

- **Token gating:** "Hold this NFT to read"
- **Dynamic access:** DAO membership, on-chain conditions checked at
  decrypt time
- **Revocable access:** Conditions can change without republishing
- **Time-locked access:** Content unlocks at a specific time

These are implemented as interactive access endpoints: the reader loads
the Lit/TACo SDK and communicates with the threshold network to obtain
decryption shares.

**Tradeoffs:**
- Per-read cost (Lit requires LITKEY tokens; TACo requires ritual setup)
- Liveness dependency (if the network is down, content is unreadable)
- SDK size (~500KB+ for Lit, vs latch's target of small bootstrap)
- Trust in threshold node operators (2/3 honest assumption)
- Network migration risk (Lit shut down V0 in February 2026)

These should be optional, lazily-loaded access methods, not the primary
decryption path.

### 5.4 Multiple Access Methods per Document

A document can offer multiple access methods. The reader tries them in
preference order:

```json
"access": [
  {
    "href": { "/": "bafyEnvelope" },
    "type": "application/access-envelope+json",
    "title": "Unlock with your key"
  },
  {
    "href": "https://login.example.com/unlock/doc123",
    "type": "text/html",
    "title": "Sign in with Google"
  },
  {
    "href": "https://lit-gateway.example/unlock/doc123",
    "type": "text/html",
    "title": "Unlock with Filecoin wallet"
  }
]
```

Corresponding HTML:

```html
<link rel="access" href="ipfs://bafyEnvelope"
      type="application/access-envelope+json"
      title="Unlock with your key">
<link rel="access" href="https://login.example.com/unlock/doc123"
      type="text/html"
      title="Sign in with Google">
<link rel="access" href="https://lit-gateway.example/unlock/doc123"
      type="text/html"
      title="Unlock with Filecoin wallet">
```

The `type` attribute (MIME type per RFC 8288) distinguishes static
envelopes from interactive endpoints. The `title` attribute provides
user-facing labels. This is standard HTML; multiple `<link>` elements
with the same `rel` value are explicitly supported by the spec.

---

## 6. The Polyglot Document Format (IPLD-in-HTML)

Each encrypted document is simultaneously:

- **Valid HTML** renderable by any browser
- **A container for a DAG-JSON IPLD node** parseable by IPLD-aware tools

### 6.1 File Structure

```html
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">

  <!--
    IPLD Metadata Block
    ====================
    Browsers treat unknown script types as inert data blocks.
    IPLD-aware tools can extract and parse this directly.
  -->
  <script type="application/ipld+dag-json" id="ipld-metadata">
  {
    "version": 1,
    "contentType": "text/html",
    "algorithm": "aes-256-gcm",
    "root": { "/": "bafyRootCID" },
    "sessionKeyId": "paid",
    "payload": { "/": "bafyEncryptedPayloadCID" },
    "access": [
      {
        "href": { "/": "bafyAccessEnvelopeCID" },
        "type": "application/access-envelope+json"
      }
    ],
    "meta": {
      "title": "Chapter 3: The Protocol Wars",
      "author": "dannyob.eth"
    }
  }
  </script>

  <!--
    Access Links (mirrors the IPLD access array for web discoverability)
  -->
  <link rel="access" href="ipfs://bafyAccessEnvelopeCID"
        type="application/access-envelope+json"
        title="Unlock with your key">

</head>
<body>

  <div id="reader-shell">
    <div id="content">
      <!-- Decrypted content is rendered here -->
    </div>
  </div>

  <!-- Inlined bootstrap script -->
  <script>
  (function() {
    if (window.__readerActive) return;
    window.__readerActive = true;
    bootReader();

    async function bootReader() {
      // 1. Register the service worker
      const reg = await navigator.serviceWorker.register('/sw.js');
      if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      await navigator.serviceWorker.ready;

      // 2. Parse IPLD metadata
      const metaEl = document.querySelector(
        '[type="application/ipld+dag-json"]'
      );
      const metadata = JSON.parse(metaEl.textContent);

      // 3. Check for cached session key
      let sessionKey = await askSW({
        type: 'GET_CACHED_KEY',
        keyId: metadata.sessionKeyId
      });

      // 4. If not cached, try access methods
      if (!sessionKey) {
        sessionKey = await resolveSessionKey(metadata);
        await askSW({
          type: 'CACHE_KEY',
          keyId: metadata.sessionKeyId,
          key: sessionKey
        });
      }

      // 5. Fetch and decrypt the payload (separate IPFS block)
      const ciphertext = await fetchCID(metadata.payload);
      const plaintext = await decrypt(
        ciphertext, sessionKey, metadata.algorithm
      );
      document.getElementById('content').innerHTML = plaintext;

      // 6. Initialize htmx
      htmx.process(document.getElementById('content'));
    }

    async function resolveSessionKey(metadata) {
      // Try each access method in order
      for (const method of metadata.access) {
        try {
          if (method.type === 'application/access-envelope+json') {
            return await decryptStaticEnvelope(method.href);
          } else if (method.type === 'text/html') {
            return await interactiveAccess(method.href);
          }
        } catch (e) {
          continue; // Try next method
        }
      }
      throw new Error('No access method succeeded');
    }

    async function interactiveAccess(url) {
      const popup = window.open(url);
      return new Promise((resolve, reject) => {
        window.addEventListener('message', (e) => {
          if (e.origin === new URL(url).origin
              && e.data?.type === 'SESSION_KEY') {
            popup.close();
            resolve(e.data.key);
          }
        });
        // Timeout after 5 minutes
        setTimeout(() => { popup.close(); reject('Timeout'); }, 300000);
      });
    }
  })();
  </script>

</body>
</html>
```

### 6.2 IPLD Metadata Schema

| Field          | Type        | Required | Description |
|----------------|-------------|----------|-------------|
| `version`      | integer     | yes      | Schema version. Currently `1`. |
| `contentType`  | string      | yes      | MIME type of the decrypted payload. |
| `algorithm`    | string      | yes      | Content encryption algorithm. `"aes-256-gcm"` for v1. |
| `access`       | array       | cond.    | Array of access method objects (on standalone docs / roots). |
| `root`         | IPLD Link   | cond.    | CID link to collection root (on child pages). |
| `sessionKeyId` | string      | yes      | Identifier for the session key. |
| `payload`      | IPLD Link   | yes      | CID link to the encrypted content block. |
| `iv`           | IPLD Bytes  | cond.    | Initialization vector, if not prepended to ciphertext. |
| `meta`         | object      | no       | Plaintext metadata (title, author, etc.). |

Access method objects:

| Field   | Type   | Required | Description |
|---------|--------|----------|-------------|
| `href`  | Link or string | yes | IPLD CID link (static) or HTTPS URL (interactive). |
| `type`  | string | yes      | MIME type. `application/access-envelope+json` or `text/html`. |
| `title` | string | no       | User-facing label (e.g. "Sign in with Google"). |

### 6.3 Plaintext Metadata

The `meta` field is intentionally unencrypted:

- Search indexers can catalog encrypted content by title, author, date
- Reader UIs can display document titles before decryption
- IPLD queries can filter and organize encrypted documents without keys
- Table of contents rendering before unlocking

---

## 7. Access Envelope Format

The access envelope is a standalone DAG-JSON file on IPFS, separate from
the encrypted content. This separation is fundamental:

- **Content is immutable.** Adding or removing readers doesn't change the
  encrypted payload or its CID.
- **Access is mutable.** The envelope can be republished as a new CID.

### 7.1 Format

```json
{
  "version": 1,
  "type": "access-envelope",
  "sessionKeyId": "sk-a1b2c3d4",
  "algorithm": "aes-256-gcm",
  "created": "2026-02-06T12:00:00Z",
  "recipients": [
    {
      "id": "did:key:z6LSbysY2xFNq3KBaCS...",
      "method": "age-x25519",
      "label": "gh:dannyob",
      "encryptedSessionKey": { "/": { "bytes": "7Ks9fG3h..." } }
    },
    {
      "id": "did:key:z6LSm4Nj8R2pF7xWbQK...",
      "method": "age-x25519",
      "label": "gh:alice",
      "encryptedSessionKey": { "/": { "bytes": "mN4pQ7rS..." } }
    },
    {
      "id": "did:key:zQ3shP2mLnKGkzE8vY...",
      "method": "ecies-secp256k1",
      "label": "dannyob.eth",
      "ephemeralPublicKey": "04a1b2c3d4e5f6...",
      "encryptedSessionKey": { "/": { "bytes": "xY8zW2vU..." } }
    },
    {
      "id": "did:key:zQ3shP2mLnKGkzE8vY...",
      "method": "personal-sign-derive",
      "label": "dannyob.eth",
      "domain": "reader.example.com",
      "version": 1,
      "encryptedSessionKey": { "/": { "bytes": "aB3cD4eF..." } }
    },
    {
      "id": "did:key:z6LSxyz123...",
      "method": "age-x25519",
      "label": "age1ql3z7hjy54...",
      "encryptedSessionKey": { "/": { "bytes": "pQ9rS0tU..." } }
    }
  ]
}
```

### 7.2 Recipient Methods

| Method | Key Type | Description | Status |
|--------|----------|-------------|--------|
| `age-x25519` | X25519 | Session key encrypted via age-compatible X25519 ECDH + ChaCha20-Poly1305. Works for SSH-derived keys, Keybase keys, and direct age keys. | Works today |
| `ecies-secp256k1` | secp256k1 | ECIES using the recipient's secp256k1 public key. Publisher can encrypt; recipient needs EIP-5630 `eth_performECDH` to decrypt. | Encrypt works; decrypt blocked |
| `personal-sign-derive` | secp256k1 (derived) | Session key encrypted with a symmetric key derived from a `personal_sign` signature via HKDF-SHA256. | Works today (requires recipient setup) |

A single recipient can have multiple method entries (e.g. both
`ecies-secp256k1` and `personal-sign-derive` for the same Ethereum
address). The reader tries methods in preference order.

### 7.3 Recipient Fields

| Field | Description |
|-------|-------------|
| `id` | `did:key` identifier (self-certifying, contains the public key). |
| `method` | Encryption method (see table above). |
| `label` | Human-readable label (informational; the original identifier before resolution). |
| `encryptedSessionKey` | The session key, encrypted to this recipient. IPLD Bytes. |
| `ephemeralPublicKey` | Publisher's ephemeral public key (ECIES methods only). |
| `domain` | Domain binding (personal-sign-derive only). |
| `version` | Key derivation version (personal-sign-derive only). |

### 7.4 Decryption Procedure

The reader tries available methods based on loaded credentials:

1. **age-x25519** — if the reader has an age secret key loaded, try
   matching recipients. Zero popups, instant.
2. **ecies-secp256k1** — if the reader has a wallet connected and the
   wallet supports `eth_performECDH` (EIP-5630), try it. One popup.
   (Currently no wallet supports this.)
3. **personal-sign-derive** — if the reader has a wallet connected, sign
   the deterministic message and derive the key. One popup.

### 7.5 Updating Access

Because the envelope is separate from the content:

```bash
# Add a new reader
$ latch access add \
    --envelope ./published/article.access.json \
    --add gh:carol \
    --output ./published/article.access.v2.json

# Publish updated envelope to IPFS
$ ipfs add ./published/article.access.v2.json
```

The encrypted content and its CID remain unchanged.

---

## 8. Encryption

### 8.1 Content Encryption (Symmetric)

**Algorithm:** AES-256-GCM

- 256-bit symmetric key (the session key)
- 96-bit random IV per encryption operation
- Authenticated encryption (GCM tag provides integrity)
- Native Web Crypto API support (`crypto.subtle.encrypt`)

Ciphertext format: `[12 bytes IV] [N bytes ciphertext + tag]`

The encrypted content is stored as a separate IPFS block, linked by CID
from the IPLD metadata's `payload` field.

### 8.2 Session Key Encryption

#### age-x25519

X25519 ECDH + ChaCha20-Poly1305, compatible with the age encryption
format. Used for all X25519-based recipients (SSH-derived, Keybase,
direct age keys).

This is the primary method. All identity sources that provide or can
derive an X25519 public key use this path.

#### ecies-secp256k1

ECIES on secp256k1 per EIP-5630:

```
1. Publisher generates ephemeral secp256k1 keypair (eSK, ePK)
2. ECDH: sharedSecret = ECDH(eSK, recipientPublicKey)
3. KDF: encKey = HKDF-SHA256(sharedSecret)
4. Encrypt: encryptedSessionKey = AES-256-GCM(encKey, sessionKey)
5. Output: (ePK, encryptedSessionKey)
```

Publisher side works today. Recipient side requires wallet to perform
ECDH (step 2 in reverse), which no wallet currently supports.

#### personal-sign-derive

Fallback for Ethereum/Filecoin wallets:

```
1. Sign deterministic message:
   "Generate your latch encryption identity.\n\n
    Domain: <reader-origin>\nVersion: 1"
2. Derive key: HKDF-SHA256(
     IKM = signature_bytes,
     salt = domain_string,
     info = "latch-encryption-v1",
     length = 32
   )
3. Decrypt: sessionKey = AES-256-GCM-decrypt(derivedKey, encryptedSessionKey)
```

Security requirements:
- Domain must be in the signed message (prevents cross-site replay)
- Version number for rotation
- HKDF, not raw hash
- User must never sign the same message for a malicious dApp

See: [Safe Foundation analysis](https://safefoundation.org/blog/safe-research-the-state-of-encryption-in-web3)

### 8.3 Forward Secrecy

Latch does not provide forward secrecy. If a recipient's private key is
compromised, all past content encrypted to that key is readable. This is
an inherent limitation of the "publish once, read forever" model: the
content is immutable on IPFS and the session key is encrypted once at
publish time.

For use cases requiring forward secrecy, the interactive access method
(Section 5.2) can implement rotating keys on the server side.

---

## 9. Publishing Workflow

### 9.1 Command-Line Tool

```bash
# Publish a standalone encrypted document
$ latch publish \
    --input article.html \
    --recipients gh:dannyob,gh:alice,age1ql3z7hjy54... \
    --output ./published/

# Output:
#   ./published/article.encrypted.html
#   ./published/article.payload.bin
#   ./published/article.access.json

# Publish a collection
$ latch publish-collection \
    --config collection.yaml \
    --output ./published/
```

### 9.2 Recipient Resolution

The CLI resolves recipients based on format:

| Format | Resolution |
|--------|-----------|
| `gh:username` | Fetch `https://github.com/<username>.keys`, extract Ed25519, convert to X25519 |
| `gl:username` | Fetch `https://gitlab.com/<username>.keys`, same conversion |
| `kb:username` | Fetch Keybase API, extract Curve25519 device encryption keys, encrypt to all active devices |
| `age1...` | Decode Bech32 X25519 public key directly |
| `0x...` | Recover secp256k1 public key from on-chain transaction |
| `name.eth` | Resolve ENS → address → secp256k1 public key recovery |

All resolved keys are normalized to `did:key` in the access envelope.

### 9.3 Identity Derivation

For users whose keys come from other systems:

```bash
# Derive a latch identity from an SSH key (one-time)
$ latch identity from-ssh ~/.ssh/id_ed25519
# Writes age-compatible secret key to ~/.config/latch/identity

# Derive a latch identity from an Ethereum wallet (one-time)
# (Signs a message via personal_sign, derives X25519 key via HKDF)
$ latch identity from-wallet
# Requires MetaMask or similar; writes derived key

# Show your latch public key (for sharing with publishers)
$ latch identity show
# age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p
```

---

## 10. Service Worker Architecture

### 10.1 Role

The service worker has two jobs:

1. **IPFS Content Retrieval**: Uses `@helia/verified-fetch` to fetch
   content from the IPFS network.
2. **Transparent Decryption Layer**: Detects encrypted content, resolves
   session keys, decrypts, and returns plaintext.

### 10.2 Fetch Interception Flow

```
Page/htmx requests /ipfs/bafyChapter3
  │
  ├─ Fetch raw bytes via @helia/verified-fetch
  │
  ├─ Is this an encrypted document?
  │   (Check for application/ipld+dag-json script tag)
  │   │
  │   ├─ NO → return raw bytes
  │   │
  │   └─ YES → Parse IPLD metadata
  │       │
  │       ├─ Is sessionKeyId cached?
  │       │   ├─ YES → fetch payload CID, decrypt
  │       │   └─ NO → resolve key via access methods
  │       │       ├─ SUCCESS → cache key, fetch payload, decrypt
  │       │       └─ NEEDS INTERACTION → postMessage to page
  │       │
  │       ├─ Is request from htmx? (HX-Request header)
  │       │   ├─ YES → return decrypted content only
  │       │   └─ NO → return full HTML document
  │       │
  │       └─ Set Content-Type from metadata
```

### 10.3 Wallet Interaction from Service Worker

Service workers cannot access `window.ethereum`. When the SW needs a
wallet operation:

1. SW sends `postMessage` to the page: `{ type: 'WALLET_NEEDED', ... }`
2. Page handles wallet interaction (connect, sign, etc.)
3. Page sends result back to SW
4. SW caches key and completes the request

### 10.4 Session Key Cache

```
IndexedDB: "latch-reader"
│
├── Store: "session-keys"
│   key: sessionKeyId → { sessionKey, obtainedAt, accessCid, rootCid }
│
├── Store: "identity"
│   connectedAddress, agePublicKey, method, connectedAt
│
└── Store: "settings"
    autoLockMinutes, ...
```

### 10.5 Bootstrap (First Load)

When a user opens an encrypted document directly:

1. Bootstrap script runs in the page
2. Registers service worker with `skipWaiting()` + `clients.claim()`
3. Performs first-load decryption in the page context (SW may not be ready)
4. Renders decrypted content
5. Hands session key to the now-active SW for caching

Subsequent navigations go through the service worker.

---

## 11. htmx Integration

Once the reader is booted, navigation uses standard htmx:

```html
<a hx-get="/ipfs/bafyNextChapterCID"
   hx-target="#content"
   hx-swap="innerHTML"
   hx-push-url="true">
  Next Chapter →
</a>
```

The service worker intercepts, decrypts (using cached key), strips the
bootstrap wrapper, and returns the content fragment. The user sees a
seamless page transition.

htmx requests are detected via `HX-Request: true` header:
- **htmx**: return decrypted content only (no bootstrap wrapper)
- **Direct navigation**: return full HTML (with bootstrap)

---

## 12. Trust Model

Latch offers a spectrum of trust levels depending on the access method:

### Self-Sovereign (Zero Third-Party Trust)

**age-x25519 with self-hosted reader.**

The reader is a static HTML file hosted by the user (or loaded from
IPFS). Decryption is purely local using a secret key the user controls.
No wallet, no service, no network dependency beyond IPFS itself.

Trust requirements: the reader JavaScript is not tampered with. Mitigated
by loading the reader from a content-addressed CID on IPFS.

### Platform-Assisted (Trust at Publish Time Only)

**SSH key discovery via GitHub, then age-x25519 decryption.**

The publisher trusts GitHub to return the correct SSH public key for
`gh:dannyob` at publish time. After that, the access envelope is
self-contained: the `did:key` in the envelope IS the key, and
verification is purely cryptographic. If GitHub lies about the key,
the wrong person gets access — but this is a publish-time risk, not a
read-time risk.

### Platform-Dependent (Ongoing Trust)

**Interactive access via OAuth, Lit Protocol, etc.**

The reader trusts the access endpoint to authenticate correctly and
return the session key only to authorized users. This trust is required
on every read, not just at publish time. The endpoint operator could
deny access, leak keys, or shut down.

### Reader Origin Trust

The reader application (the bootstrap JavaScript) has access to session
keys and decrypted content. A compromised reader origin could exfiltrate
both. Mitigations:

- Self-host the reader
- Load the reader from IPFS (content-addressed, tamper-evident)
- Verify the reader's hash/CID against a known-good value
- Future: perform decryption in the service worker only, with the
  page never seeing the session key directly

---

## 13. Security Considerations

### Protected Against

- Unauthorized access: users without a listed identity cannot decrypt
- IPFS gateway operators and pinning services see only ciphertext
- Network observers see encrypted bytes (plus transport-layer encryption)

### NOT Protected Against

- Compromised reader origin (mitigated by self-hosting / IPFS CID)
- Browser-level attacks (extensions, compromised browsers)
- Authorized readers sharing decrypted content (not a DRM system)
- Metadata leakage (the `meta` field is plaintext by design)
- Recipient list visibility: `did:key` entries in the envelope reveal
  which keys have access (though not necessarily which humans, unless
  the `label` field is populated)
- Forward secrecy: compromised key exposes all past content (inherent
  in publish-once model)
- `personal_sign` phishing: if a user signs the latch derivation message
  on a malicious site with the same domain, the attacker gets the same
  key (mitigated by SIWE-style domain binding and clear message text)

---

## 14. Open Questions

1. **`<link rel="access">` registration.** Should this be proposed as a
   formal link relation type via the IANA registry (per RFC 8288)?

2. **EIP-5630 adoption.** The entire Ethereum/Filecoin decrypt path
   depends on wallets implementing `eth_performECDH`. As of February
   2026, no wallet has done so. Monitor and simplify as adoption grows.

3. **Keybase longevity.** The API works today but could shut down without
   warning. Cache key mappings locally. Consider Keyoxide as a fallback.

4. **Passkey PRF extension.** WebAuthn's PRF extension allows deriving
   deterministic 32-byte secrets from passkeys. Browser support is
   improving (Chrome 132+, Safari 18+). This could be another identity
   path, though it has the same asymmetry problem (no zero-action
   encrypt-to).

5. **Bluesky encryption keys.** If AT Protocol adds a lexicon for
   user-published encryption keys (held by the user, not the PDS),
   `bsky:handle` could become a viable recipient format. 40M potential
   identities.

6. **Content-addressed payload vs inline.** The current design stores
   encrypted content as a separate IPFS block linked by CID. This avoids
   base64 bloat (33% overhead) but means two fetches for a standalone
   document. Profile to see if inlining small payloads is worthwhile.

7. **Bootstrap size target.** The original 15KB gzipped target for the
   bootstrap may be unrealistic if it needs to include `@helia/verified-fetch`
   or wallet interaction code. Measure and adjust.

8. **Recipient list privacy.** The access envelope reveals `did:key`
   entries for all recipients. Explore stealth addresses or zero-knowledge
   set membership proofs to hide the list.

9. **Group key rotation.** For subscription content with changing
   recipient lists, re-encrypting the envelope for every change is
   cumbersome. Investigate broadcast encryption or key encapsulation
   mechanisms for dynamic groups.

10. **Non-HTML content.** Encrypted images, JSON, or binary data cannot
    bootstrap a reader. They require an already-running reader or a link
    to one.

---

## Appendix A: Glossary

| Term | Definition |
|------|-----------|
| **age** | A modern file encryption tool and format by Filippo Valsorda. Uses X25519 keys. |
| **CID** | Content Identifier. A self-describing hash addressing content on IPFS. |
| **`did:key`** | Self-certifying DID method where the identifier contains the public key. |
| **DAG-JSON** | An IPLD codec encoding data as JSON with CID links and byte literals. |
| **ECIES** | Elliptic Curve Integrated Encryption Scheme. Asymmetric encryption using elliptic curves. |
| **EIP-5630** | Draft EIP proposing `eth_performECDH` for wallet-based ECDH. Unimplemented. |
| **ENS** | Ethereum Name Service. Human-readable names for Ethereum addresses. |
| **Helia** | Active JS IPFS implementation, successor to deprecated js-ipfs. |
| **HKDF** | HMAC-based Key Derivation Function (RFC 5869). |
| **htmx** | Lightweight JS library enabling AJAX navigation via HTML attributes. |
| **IPLD** | InterPlanetary Linked Data. Data model for content-addressed structures. |
| **Lit Protocol** | Decentralized threshold cryptography network for access control. |
| **Polyglot document** | A file valid in multiple formats simultaneously. |
| **`personal_sign`** | EIP-191 wallet method for signing arbitrary messages. |
| **Session key** | Symmetric key (AES-256) used to encrypt content. |
| **Service Worker** | Browser-based programmable proxy intercepting network requests. |
| **TACo** | Threshold Access Control by Threshold Network. Alternative to Lit. |
| **UCAN** | User Controlled Authorization Network. Capability-based auth. |
| **`@helia/verified-fetch`** | IPFS content retrieval library for browsers, with CID verification. |

## Appendix B: Related Projects and Prior Art

- [age](https://age-encryption.org/) — modern file encryption with X25519
- [@helia/verified-fetch](https://github.com/ipfs/helia-verified-fetch) — browser IPFS content retrieval
- [EIP-5630](https://eips.ethereum.org/EIPS/eip-5630) — proposed wallet ECDH standard (unimplemented)
- [Ceramic Network / 3ID](https://ceramic.network/) — pioneered `personal_sign` key derivation
- [Lit Protocol](https://litprotocol.com/) — threshold cryptography access control
- [Threshold Network TACo](https://docs.taco.build) — threshold access control (NuCypher successor)
- [Safe Foundation: State of Encryption in Web3](https://safefoundation.org/blog/safe-research-the-state-of-encryption-in-web3) — landscape analysis (2025)
- [Keybase](https://keybase.io/) — cross-platform identity-to-key mapping (maintenance mode)
- [Keyoxide](https://keyoxide.org/) — decentralized Keybase alternative using OpenPGP notations
- [UCAN spec](https://ucan.xyz/) — capability-based authorization
- [did:key method](https://w3c-ccg.github.io/did-method-key/) — self-certifying DID method
- [RFC 8288](https://www.rfc-editor.org/rfc/rfc8288) — Web Linking (link relations)
- [htmx](https://htmx.org/) — HTML-driven AJAX
- [eciesjs](https://github.com/ecies/js) — ECIES for secp256k1 in JavaScript
- Justine Tunney's [Cosmopolitan](https://justine.lol/cosmopolitan/) — inspiration for polyglot format
