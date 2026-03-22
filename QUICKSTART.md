# Quickstart: Local Development

## Prerequisites

- Go (for the CLI)
- Node.js + npm
- [age](https://github.com/FiloSottile/age) (`brew install age`)
- Wrangler (`npm install -g wrangler`)
- A local IPFS node (optional, for end-to-end testing)
- Google and/or GitHub OAuth app credentials

## 1. Clone and configure

```bash
cp .env.example .env
# Fill in your OAuth credentials and Cloudflare account details in .env
```

## 2. Generate a server keypair

```bash
make keygen
```

This creates `server.pub` (public key) and `server.key` (secret key). Copy the `age1...` public key from `server.pub` into `.env` as `LATCH_SERVER_PUBKEY`.

## 3. Install worker dependencies

```bash
cd worker && npm install && cd ..
```

Or just:

```bash
make worker/node_modules
```

## 4. Build the service worker

```bash
make build-sw
```

This bundles `worker/static/sw-src.js` (Helia + age decryption) into `worker/static/sw.js`.

## 5. Initialize the local D1 database

```bash
make init-db
```

This creates the `members` and `user_keys` tables in the local D1 dev database.

## 6. Add yourself as a member

```bash
make add-member ID=you@example.com PROVIDER=google
# or
make add-member ID=github:yourusername PROVIDER=github
```

## 7. Start the local dev server

```bash
make dev-worker
```

This runs `wrangler dev`, which starts a local server at `http://localhost:8787` with a local D1 database.

## 8. Build the Go CLI

```bash
make cli
```

## 9. Create test content and encrypt

```bash
mkdir -p test-content
echo '<html><body><h1>Secret Page</h1><p>If you can read this, decryption worked.</p></body></html>' > test-content/secret.html
make encrypt FILES="test-content/secret.html" OUTPUT=test-output
```

Check that `test-output/secret.html.age` and `test-output/index.html` exist.

## 10. Pin to local IPFS (optional)

If you have a local IPFS node:

```bash
ipfs add -r test-output/
```

Note the CID it prints.

## 11. Test the full flow

1. Visit `http://localhost:8787/` — you should see the login page
2. Log in via Google or GitHub (your OAuth app must have `http://localhost:8787/auth/callback` as a redirect URI)
3. Navigate to `http://localhost:8787/ipfs/<CID>/secret.html`
4. You should see the decrypted content rendered in the iframe

## 12. Check key metrics (optional)

```bash
make key-metrics
```

Shows per-user key tracking entries.

## Running tests

```bash
# Go CLI tests
make cli-test

# Worker tests
cd worker && npx vitest run
```
