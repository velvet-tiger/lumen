# Development entry points. `make setup` once, then `make dev`.
#
# The app owns its containers, its .env and its database, so the commands for
# those are in apps/literad/Makefile. This file passes them on, and holds the
# commands for the whole repository.

APP := apps/literad
APP_TARGETS := up down reset migrate dev worker invite seed admin bootstrap member revoke reinstate build db-generate-instance psql status

.DEFAULT_GOAL := help
.PHONY: help setup test typecheck lint audit verify-packages db-generate $(APP_TARGETS)

help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' Makefile $(APP)/Makefile \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-21s\033[0m %s\n", $$1, $$2}'

setup: ## Install dependencies, create apps/literad/.env with a new SECRET_ENCRYPTION_KEY, start Postgres and object storage, and migrate
	npm install
	@$(MAKE) --no-print-directory -C $(APP) create-env
	@$(MAKE) --no-print-directory migrate

# make itself passes a variable set on the command line, such as EMAIL=..., to
# the app's Makefile.
$(APP_TARGETS):
	@$(MAKE) --no-print-directory -C $(APP) $@

test: up ## Start Postgres and object storage, then run the tests
	npm test

typecheck: ## Typecheck the packages and the app
	npm run typecheck

lint: ## Run oxlint
	npm run lint

# Needs the network. `npm audit` alone misses the OAuth provider fork.
audit: ## Look for security advisories against every package, and against the upstream version of the OAuth provider fork
	npm run audit

# Needs the network: the new app installs from npm.
verify-packages: up ## Build and pack the packages, then install and run them in a new app outside this repository
	node verify-packages.ts

db-generate: ## Generate a core migration from the Drizzle schema
	npm run db:generate
