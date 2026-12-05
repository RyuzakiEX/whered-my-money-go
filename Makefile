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

# The same wrapper the npm db scripts use: it runs the pinned CLI and, if that
# is not installed, says `npm ci` (where bare `npx supabase` would download
# whatever version is latest). On a failure it points at Docker and the docs.
SUPABASE := node scripts/require-supabase.mjs
# The id goes into the docker commands below unquoted, so only a plain id is
# read at all: anything else (a quote, a semicolon) matches nothing, and make
# stops here instead of passing it to a shell. `tr` drops a CRLF's \r, which
# would otherwise make a valid id look invalid.
PROJECT_ID := $(shell tr -d '\r' < supabase/config.toml | sed -n 's/^project_id = "\([A-Za-z0-9_-]*\)"$$/\1/p')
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
# Matched by repository, with or without a registry host in front:
# public.ecr.aws/supabase/postgres, ghcr.io/supabase/…, or Docker Hub's
# supabase/postgres. Removed by image ID, so an untagged (<none>) image goes too.
SUPABASE_IMAGES = docker images --format '{{.ID}} {{.Repository}}' \
	  | awk '$$2 ~ /(^|\/)supabase\//' | cut -d' ' -f1 | sort -u

db-purge: db-down ## db-down, then delete the Supabase images too (GBs; re-pulled on next start)
	@ids=$$($(SUPABASE_IMAGES)); \
	  if [ -z "$$ids" ]; then echo "No Supabase images to remove."; exit 0; fi; \
	  docker rmi $$ids >/dev/null \
	    || echo "Some images could not be removed; docker's reason is above."; \
	  echo "Supabase images left: $$($(SUPABASE_IMAGES) | wc -l)"

db-reset: ## Rebuild the database from the migrations and seed
	npm run db:reset

db-status: ## Show the stack's URLs and keys, or that it is not running
	$(SUPABASE) status
