-include .env
export

.PHONY: all cli worker dev-worker deploy-worker keygen encrypt clean

all: cli worker

# --- Go CLI ---

cli:
	cd cmd/latch && go build -o latch .

cli-test:
	cd cmd/latch && go test ./...

# --- Cloudflare Worker ---

worker: worker/node_modules build-sw
	cd worker && npx wrangler deploy --dry-run

worker/node_modules: worker/package.json
	cd worker && npm install

build-sw: worker/node_modules
	cd worker && npx esbuild static/sw-src.js --bundle --outfile=static/sw.js --format=esm --platform=browser

dev-worker: worker/node_modules
	cd worker && npx wrangler dev

deploy-worker: worker/node_modules
	cd worker && npx wrangler deploy

init-db:
	cd worker && npx wrangler d1 execute latch-db --file=src/schema.sql

# --- Utilities ---

keygen:
	@echo "Generating server keypair..."
	@age-keygen 2>server.key | tee server.pub
	@echo "Public key saved to server.pub"
	@echo "Secret key saved to server.key (keep this safe)"

encrypt: cli
	./cmd/latch/latch --server-key server.pub -o $(or $(OUTPUT),output) $(FILES)

clean:
	\rm -f cmd/latch/latch
	\rm -rf worker/dist worker/.wrangler
