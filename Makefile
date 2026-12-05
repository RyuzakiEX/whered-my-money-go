# Shortcuts for the local Supabase stack. `make` lists them.
#
# A thin wrapper, on purpose: every target calls the CLI pinned in
# devDependencies (`npx supabase`, never a global install) or an npm script,
# so package.json stays the one place the real commands live and CI, which
# never calls make, cannot drift from it. Everything here also works without
# make — the npm/npx command is in each target. See
# workflow/01-local-setup.md#make-shortcuts.
#
# Clean-up is scoped to THIS project, by the label the Supabase CLI puts on
# everything it creates. Other projects' containers and volumes are never
# touched.

SHELL := /bin/bash
.DEFAULT_GOAL := help

SUPABASE := npx supabase
# The id goes into the docker commands below unquoted, so only a plain id is
# read at all: anything else (a quote, a semicolon) matches nothing, and make
# stops here instead of passing it to a shell.
PROJECT_ID := $(shell sed -n 's/^project_id = "\([A-Za-z0-9_-]*\)"$$/\1/p' supabase/config.toml)
ifeq ($(PROJECT_ID),)
$(error supabase/config.toml needs project_id = "<letters, digits, - or _>"; run make from the repository root)
endif
LABEL := com.supabase.cli.project=$(PROJECT_ID)

.PHONY: help db-up db-stop db-down db-purge db-reset db-status

help: ## List the targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) \
	  | awk -F':.*## ' '{ printf "  make %-10s %s\n", $$1, $$2 }'

db-up: ## Start the local stack (first run pulls images)
	$(SUPABASE) start

db-stop: ## Stop the stack, KEEPING the data (next start takes seconds)
	$(SUPABASE) stop

db-down: ## Stop and delete this project's containers, volumes, and network
	$(SUPABASE) stop --no-backup
	@# `stop --no-backup` removes what the current config started. Sweep
	@# anything else still carrying this project's label too, such as a volume
	@# from a service since switched off (storage, edge runtime).
	@ids=$$(docker ps -aq --filter label=$(LABEL)); \
	  [ -z "$$ids" ] || docker rm -f $$ids >/dev/null
	@vols=$$(docker volume ls -q --filter label=$(LABEL)); \
	  [ -z "$$vols" ] || docker volume rm $$vols >/dev/null
	@nets=$$(docker network ls -q --filter label=$(LABEL)); \
	  [ -z "$$nets" ] || docker network rm $$nets >/dev/null
	@echo "Removed $(PROJECT_ID)'s containers, volumes, and network."

# Images are not per-project: another local Supabase project would re-pull
# them too. One still used by a running container is kept, not forced.
db-purge: db-down ## db-down, then delete the Supabase images too (GBs; re-pulled on next start)
	@imgs=$$(docker images --format '{{.Repository}}:{{.Tag}}' | grep '/supabase/' || true); \
	  if [ -z "$$imgs" ]; then echo "No Supabase images to remove."; exit 0; fi; \
	  docker rmi $$imgs >/dev/null 2>&1 \
	    || echo "Some images are in use by another project's containers; kept those."; \
	  echo "Supabase images left: $$(docker images --format '{{.Repository}}' | grep -c '/supabase/' || true)"

db-reset: ## Rebuild the database from the migrations and seed
	npm run db:reset

db-status: ## Show the stack's URLs and keys, or that it is not running
	$(SUPABASE) status
