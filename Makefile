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
	cd worker && npx esbuild static/sw-src.js --bundle --outfile=static/sw.js --format=iife --platform=browser \
		--conditions=require --minify

dev-worker: worker/node_modules
	cd worker && npx wrangler dev

deploy-worker: worker/node_modules
	cd worker && npx wrangler deploy

init-db:
	cd worker && npx wrangler d1 execute latch-db --file=src/schema.sql

# --- Utilities ---

keygen:
	@echo "Generating server keypair..."
	@age-keygen 2>/dev/null >server.key
	@grep 'public key' server.key | sed 's/.*: //' > server.pub
	@echo "Public key saved to server.pub"
	@echo "Secret key saved to server.key (keep this safe)"

encrypt: cli
	./cmd/latch/latch --server-key server.pub -o $(or $(OUTPUT),output) $(FILES)

clean:
	\rm -f cmd/latch/latch
	\rm -rf worker/dist worker/.wrangler

# --- Setup and Deployment ---

setup: worker/node_modules
	@echo "Creating D1 database (if needed)..."
	cd worker && npx wrangler d1 create latch-db || true
	@echo ""
	@echo "Next steps:"
	@echo "  1. Copy the database_id from above into worker/wrangler.jsonc"
	@echo "  2. Run: make init-db"
	@echo "  3. Run: make set-secrets"

set-secrets:
	@echo "Setting Cloudflare Worker secrets from .env..."
	echo "$(GOOGLE_CLIENT_ID)" | (cd worker && npx wrangler secret put GOOGLE_CLIENT_ID)
	echo "$(GOOGLE_CLIENT_SECRET)" | (cd worker && npx wrangler secret put GOOGLE_CLIENT_SECRET)
	echo "$(GITHUB_CLIENT_ID)" | (cd worker && npx wrangler secret put GITHUB_CLIENT_ID)
	echo "$(GITHUB_CLIENT_SECRET)" | (cd worker && npx wrangler secret put GITHUB_CLIENT_SECRET)
	@echo "Setting server age secret key..."
	cat server.key | (cd worker && npx wrangler secret put LATCH_AGE_SECRET_KEY)

# --- Group Management ---

add-member:
	@test -n "$(ID)" || (echo "Usage: make add-member ID=danny@spesh.com PROVIDER=google" && exit 1)
	cd worker && npx wrangler d1 execute latch-db --command "INSERT INTO members (id, provider, added_by) VALUES ('$(ID)', '$(or $(PROVIDER),google)', 'admin')"

remove-member:
	@test -n "$(ID)" || (echo "Usage: make remove-member ID=danny@spesh.com" && exit 1)
	cd worker && npx wrangler d1 execute latch-db --command "DELETE FROM members WHERE id = '$(ID)'"

list-members:
	cd worker && npx wrangler d1 execute latch-db --command "SELECT * FROM members"

# --- Metrics ---

key-metrics:
	cd worker && npx wrangler d1 execute latch-db --command "SELECT * FROM user_keys ORDER BY last_seen_at DESC"
