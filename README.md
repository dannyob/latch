# Latch

Encrypted content on IPFS for a private group. Members log in with
Google or GitHub, and the browser decrypts content client-side using
a service worker backed by [Helia](https://github.com/ipfs/helia).

## How it works

A publisher encrypts HTML files with [age](https://age-encryption.org/)
and pins them to IPFS. The hosted reader at `latch.example` (a
Cloudflare Worker) handles OAuth login and group membership. When a
member visits a URL like `latch.example/ipfs/bafyXYZ/article.html`,
a service worker fetches the content from IPFS, decrypts it in the
browser, and renders it in a sandboxed iframe.

The server holds a shared age keypair. It distributes the secret key
to authenticated group members via IndexedDB. The server never sees
the decrypted content — decryption happens entirely in the browser.

## Quick start

### Prerequisites

- Go 1.21+
- Node.js 18+
- [age](https://github.com/FiloSottile/age) (`brew install age`)
- A Cloudflare account (for deployment)
- Google and/or GitHub OAuth credentials

### Generate a server keypair

```bash
make keygen
```

This creates `server.pub` (public key, used by the publisher) and
`server.key` (secret key, given to the Cloudflare Worker).

### Encrypt content

```bash
make encrypt FILES="article.html images/" OUTPUT=my-content
```

Or use the CLI directly:

```bash
make cli
./cmd/latch/latch --server-key server.pub -o my-content article.html images/
```

Output is a directory of `.age` files plus a placeholder `index.html`.
Pin it to IPFS with your preferred tooling:

```bash
ipfs add -r my-content/
```

### Set up the hosted reader

```bash
cp .env.example .env
# Edit .env with your Cloudflare account, OAuth credentials, etc.

make setup          # Create D1 database
make init-db        # Initialize tables
make set-secrets    # Push secrets to Cloudflare
make deploy-worker  # Deploy
```

### Manage group members

```bash
make add-member ID=danny@spesh.com
make add-member ID=github:alice PROVIDER=github
make list-members
make remove-member ID=danny@spesh.com
```

### Local development

```bash
make dev-worker     # Start local dev server on localhost:8787
```

## Project structure

```
cmd/latch/          Go CLI for encrypting files with age
worker/
  src/              Cloudflare Worker (OAuth, membership, key delivery)
  static/           Page shell, service worker, iframe bridge
    index.html      Login UI + sandboxed reader
    sw-src.js       Service worker source (bundled via esbuild)
    sw.js           Bundled service worker (Helia + age decryption)
    bridge.js       Injected into sandboxed iframes for postMessage
docs/
  superpowers/
    specs/          Design documents
    plans/          Implementation plans
```

## Security model

Content is encrypted at rest on IPFS. Only authenticated group members
receive the decryption key. Decryption happens in the browser — the
IPFS network and gateway operators see only ciphertext.

All IPFS-sourced HTML (encrypted or not) is rendered in a sandboxed
iframe with a restrictive Content-Security-Policy. No IPFS-sourced
script runs at the `latch.example` origin.

The server holds the shared secret key. If compromised, the attacker
can decrypt current content. Rotating the key and re-encrypting
limits the blast radius. The same codebase can be self-hosted to
eliminate trust in the hosted instance.

For the full security analysis, see
[docs/superpowers/specs/2026-03-20-latch-mvp-design.md](docs/superpowers/specs/2026-03-20-latch-mvp-design.md).

## Design history

The original latch design (v1) attempted to use Ethereum wallet
addresses as PKI, with EIP-5630 for browser-based decryption. No
wallet ever implemented it. The v2 design explored per-user age keys
with OpenPubKey proofs, passkey-based key management, and various
service worker architectures. The MVP simplifies to a single shared
key distributed via OAuth, with experimental per-user key tracking
to inform future work.

See [docs/superpowers/specs/2026-03-19-latch-v2-design.md](docs/superpowers/specs/2026-03-19-latch-v2-design.md)
for the full v2 design, including the design history appendix.

## License

AGPL-3.0-or-later
