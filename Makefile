SHELL := /bin/zsh

# Local mock-update loop for the desktop app.
#
# electron-updater polls a feed URL baked into the app at build time. Building
# with --mock-updates points that feed at a local static server (generic
# provider, default http://localhost:3000) instead of GitHub Releases, so
# serving release-mock/ exercises check -> download -> install end to end with
# no GitHub round trip.
#
# The one hard requirement is signing: Squirrel.Mac refuses to install a bundle
# whose signature seals no resources ("code has no resources but signature
# indicates they must be present"), which rules out the default adhoc build
# entirely. Old and new builds must also share the certificate. Builds for your
# own Macs use an Apple Development certificate, which is free: macOS remembers
# access to saved passwords by Apple team, but for a self-signed app by exact
# build, so it would ask for the login password after every update. Builds pick
# it up via T3CODE_DESKTOP_IDENTITY (see scripts/build-desktop-artifact.ts).

UPSTREAM_VERSION := $(shell node -p 'require("./apps/server/package.json").version')
APP_NAME ?= $(shell node -p 'require("./apps/desktop/package.json").productName')
APP_PATH ?= /Applications/$(APP_NAME).app
ARCH     ?= arm64
PORT     ?= 3000
# Signs builds for your own Macs, by hash because a renewed certificate keeps its
# name. It contains your email address, so `make update-release` never uses it.
# While your Macs share certificates it is the one they agreed on, looked up once.
IDENTITY ?= $(eval IDENTITY := $(or $(call LISTED,builds),$(shell security find-identity -v -p codesigning | awk '/"Apple Development: /{print $$2; exit}')))$(IDENTITY)
# Self-signed, for public releases. Set to a name or a hash, it wins over the one
# your Macs agreed on.
PUBLIC_IDENTITY ?= T3 Code Local Signing
PUBLIC_IS_DEFAULT = $(filter file,$(origin PUBLIC_IDENTITY))
LISTED = $(if $(wildcard node_modules/.pnpm),$(firstword $(shell $(DESKTOP_BUILDS) certificate $(1))))
# By hash, since a new one has the same name. The same one in two keychains is
# listed twice.
PUBLIC_HASH ?= $(eval PUBLIC_HASH := $(or $(if $(PUBLIC_IS_DEFAULT),$(call LISTED,releases)),$(shell security find-identity -v -p codesigning | grep -F "$(PUBLIC_IDENTITY)" | awk '{print $$2; exit}')))$(PUBLIC_HASH)
PUBLIC_UNDECIDED = Your Macs have different certificates for public releases. Choose one in T3 Code, under Settings > Environments > Updates on your Macs.
KEYCHAIN ?= $(HOME)/Library/Keychains/login.keychain-db
# Carries both certificates from one Mac to another.
CERT_FILE ?= $(HOME)/Downloads/t3code-signing.p12
MOCK_DIR := release-mock
MANIFEST := $(MOCK_DIR)/latest-mac.yml
# Fingerprint of the source the last mock release was built from: HEAD plus
# uncommitted and untracked changes, so local edits count as changes too. The
# second line is that HEAD, so a later build can tell if it would drop commits.
SOURCE_STAMP := $(MOCK_DIR)/.source-fingerprint
SOURCE_FINGERPRINT = { git rev-parse HEAD; git diff HEAD; git ls-files --others --exclude-standard | git hash-object --stdin-paths; } | shasum | cut -d' ' -f1

# SKIP_BUILD=1 reuses the previous apps/*/dist output (~60s faster); the app
# version is stamped at packaging time, so reusing dist is safe for update
# payloads. Set to 0 for a clean rebuild.
SKIP_BUILD ?= 0
# FORCE=1 lets update-next rebuild even when nothing changed since the last one.
FORCE ?= 0
# DRY_RUN=1 makes update-release prepare the public download without uploading it.
DRY_RUN ?= 0
# Builds kept in release-mock after each build (~150 MB each). Whatever a feed
# manifest or the installed app points at is always kept on top of these.
KEEP_RELEASES ?= 3
# A second Mac that gets a copy of every build, so either one can build and each
# serves its own app. Set PEER_SSH (user@host) and PEER_DIR (its checkout) in this
# per-machine file; without them nothing is copied. Both Macs must sign with the
# same certificate.
-include $(HOME)/.config/t3code/update-peer.mk
PEER_SSH ?=
PEER_DIR ?=
PEER_KEY ?= $(HOME)/.ssh/t3_update_sync
PEER_SSH_CMD = ssh -i $(PEER_KEY) -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=10
PEER_MOCK = $(PEER_DIR)/$(MOCK_DIR)
# Fails only when the other Mac cannot be read; no manifest there reads as empty.
PEER_MANIFEST = $(PEER_SSH_CMD) $(PEER_SSH) 'ls $(PEER_DIR) >/dev/null && if [ -e $(PEER_MOCK)/latest-mac.yml ]; then cat $(PEER_MOCK)/latest-mac.yml; fi'
# Offers builds to linked machines and storage devices, and finds the newest among them.
DESKTOP_BUILDS = node apps/server/src/bin.ts desktop-builds
REQUIRE_PEER = if [ -z "$(PEER_SSH)" ] || [ -z "$(PEER_DIR)" ]; then echo "No other Mac configured: set PEER_SSH and PEER_DIR in ~/.config/t3code/update-peer.mk"; exit 1; fi
# The repo's pinned vite-plus, not whatever `vp` is on PATH: an older global
# install can't parse newer task configs and fails to load the task graph.
# Deferred so a fresh checkout falls back to the global one for its first
# install, then picks up the local binary in later recipes.
VP = $(if $(wildcard node_modules/.bin/vp),./node_modules/.bin/vp,vp)

.DEFAULT_GOAL := help

.PHONY: help deps phone update-cert update-cert-here update-cert-export update-cert-import update-config update-install update-next update-prune update-publish update-pull update-push update-release update-setup update-serve update-serve-stop update-status

##@ Local update loop

help: ## Show the available targets
	@printf "\n\033[1mt3code\033[0m — local update loop\n\n"
	@awk 'BEGIN {FS = ":.*##"} \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5); next } \
		/^[a-zA-Z0-9_.%-]+:.*##/ { printf "  \033[36m%-22s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@printf "\n\033[1mKnobs\033[0m\n"
	@printf "  \033[36mSKIP_BUILD=1\033[0m           reuse compiled dist (~60s faster)\n"
	@printf "  \033[36mIDENTITY=name\033[0m          sign with this certificate, not the one your Macs share\n"
	@printf "  \033[36mPUBLIC_IDENTITY=name\033[0m   the same for a public release\n"
	@printf "  \033[36mPORT=3000\033[0m              mock update server port (baked into builds)\n"
	@printf "  \033[36mARCH=arm64|x64\033[0m         build architecture\n"
	@printf "  \033[36mFORCE=1\033[0m                update-next even with no changes since the last build\n"
	@printf "\n\033[1mFirst run\033[0m\n"
	@printf "  make update-cert            get the certificates your Macs share, or set up the first ones\n"
	@printf "  make update-cert-export     on a Mac that has them, to copy them to another\n"
	@printf "  make update-cert-import     on the other Mac\n"
	@printf "  make update-build-$(UPSTREAM_VERSION)-fork.$$(date +%Y%m%d).1    build the first version\n"
	@printf "  make update-install-$(UPSTREAM_VERSION)-fork.$$(date +%Y%m%d).1  install it once by hand\n"
	@printf "  make update-setup           install the feed and periodic sync on a paired Mac\n"
	@printf "  make update-serve           start the feed on :3000\n"
	@printf "\n\033[1mEvery update after that\033[0m\n"
	@printf "  make update-next            build the next dated fork version\n"
	@printf "  then click the rocket in the app\n"
	@printf "  make update-install         or install it by hand if the app can't update itself\n\n"
	@printf "\033[1mPublic release\033[0m\n"
	@printf "  make update-release         publish the last build on GitHub (DRY_RUN=1 to only prepare it)\n\n"
	@printf "  make phone                  rebuild and install the iPhone app (see apps/mobile/README.md)\n\n"

phone: deps ## Build and install a self-contained Personal Team iPhone app
	node scripts/update-phone.ts

update-cert: deps ## Get the signing certificates your Macs share, or create what this Mac can
	@if [ -n "$(PUBLIC_IS_DEFAULT)" ]; then SHARED="$$($(DESKTOP_BUILDS) certificates)" || exit 1; fi; \
	if [ "$$SHARED" != done ]; then $(MAKE) --no-print-directory update-cert-here; fi

# For Macs that share no certificates, where what this one has is all there is to know.
#
# CA:true + trustRoot are both required: find-identity -p codesigning runs a
# policy eval that drops the cert unless it anchors code-signing trust, and
# electron-builder falls back to adhoc when the identity isn't listed.
update-cert-here:
	@if [ -z "$(IDENTITY)" ]; then \
		echo "No Apple Development certificate on this Mac. All your Macs must share one."; \
		echo "  If another of your Macs has it:  run 'make update-cert-export' there, then 'make update-cert-import' here."; \
		echo "  If none has it:                  Xcode > Settings > Accounts > Manage Certificates > + > Apple Development."; \
		echo "                                   It is free. Then run 'make update-cert' again."; \
		exit 1; \
	fi; \
	printf "  ok    certificate for your own Macs\n"
	@set -e; \
	if security find-identity -v -p codesigning | grep -qF "$(PUBLIC_IDENTITY)"; then \
		printf "  ok    certificate for public releases\n"; \
		exit 0; \
	fi; \
	TMP="$$(mktemp -d)"; \
	trap 'rm -rf "$$TMP"' EXIT; \
	if security find-certificate -c "$(PUBLIC_IDENTITY)" -p "$(KEYCHAIN)" > "$$TMP/cert.pem" 2>/dev/null; then \
		echo "--> Trusting \"$(PUBLIC_IDENTITY)\" on this Mac"; \
		security add-trusted-cert -r trustRoot -p codeSign -k "$(KEYCHAIN)" "$$TMP/cert.pem"; \
		exit 0; \
	fi; \
	echo "--> Generating self-signed cert \"$(PUBLIC_IDENTITY)\""; \
	openssl req -x509 -newkey rsa:2048 -nodes \
	  -keyout "$$TMP/key.pem" -out "$$TMP/cert.pem" -days 3650 \
	  -subj "/CN=$(PUBLIC_IDENTITY)" \
	  -addext "extendedKeyUsage=critical,codeSigning" \
	  -addext "keyUsage=critical,digitalSignature,keyCertSign" \
	  -addext "basicConstraints=critical,CA:true" >/dev/null 2>&1; \
	openssl pkcs12 -export -out "$$TMP/cert.p12" \
	  -inkey "$$TMP/key.pem" -in "$$TMP/cert.pem" -password pass:t3code \
	  -name "$(PUBLIC_IDENTITY)" >/dev/null 2>&1; \
	security import "$$TMP/cert.p12" -k "$(KEYCHAIN)" -P t3code -A; \
	security add-trusted-cert -r trustRoot -p codeSign -k "$(KEYCHAIN)" "$$TMP/cert.pem"; \
	security find-identity -v -p codesigning | grep -F "$(PUBLIC_IDENTITY)" && \
	echo "--> Installed + trusted for code signing"

update-cert-export: ## Save this Mac's signing certificates to a file for another Mac
	@if [ -z "$(IDENTITY)" ]; then echo "No Apple Development certificate on this Mac — run 'make update-cert'."; exit 1; fi
	@if [ -z "$(PUBLIC_HASH)" ]; then echo "No certificate for public releases on this Mac — run 'make update-cert'."; exit 1; fi
	@if [ "$(PUBLIC_HASH)" = undecided ]; then echo "$(PUBLIC_UNDECIDED)"; exit 1; fi
	@swift -suppress-warnings apps/server/src/desktopBuilds/exportSigningCertificates.raw.swift "$(CERT_FILE)" "$(KEYCHAIN)" "$(IDENTITY)" "$(PUBLIC_HASH)"
	@echo "Saved $(CERT_FILE)."
	@echo "Copy it to the other Mac, then run 'make update-cert-import' there. Delete the file from both Macs afterwards:"
	@echo "anyone with it and its password can sign apps as you."

# Without -P, macOS asks for the file's password in its own window.
update-cert-import: ## Add the signing certificates another Mac exported
	@if [ ! -f "$(CERT_FILE)" ]; then \
		echo "No $(CERT_FILE) — run 'make update-cert-export' on the other Mac first, or pass CERT_FILE=path."; \
		exit 1; \
	fi
	@security import "$(CERT_FILE)" -k "$(KEYCHAIN)" -T /usr/bin/codesign
	@$(MAKE) --no-print-directory update-cert
	@echo "Delete $(CERT_FILE) from both Macs now. If the first build asks to use the key, choose Always Allow."

# pnpm copies the lockfile it installed into node_modules/.pnpm/lock.yaml, so a
# byte comparison tells us whether `vp i` has anything to do. Comparing content
# rather than mtimes means switching branches back and forth stays a no-op.
deps: ## Run 'vp i' only if pnpm-lock.yaml changed since the last install
	@if cmp -s pnpm-lock.yaml node_modules/.pnpm/lock.yaml; then \
		printf "  ok    dependencies up to date\n"; \
	else \
		echo "--> pnpm-lock.yaml changed, running vp i"; \
		$(VP) i; \
	fi

# Without these values a build still succeeds, but with T3 Connect turned off.
# A fresh checkout has no .env, and the defaults it needs are public, so they are
# filled in from .env.example. SKIP_BUILD=1 packages old output, so that must
# contain the current key too.
update-config: ## Make sure builds will include the T3 Connect config
	@[ -e .env ] || { cp .env.example .env; echo "--> Created .env from .env.example"; }
	@KEY="$$(node --input-type=module -e 'import { loadRepoEnv } from "./scripts/lib/public-config.ts"; const env = loadRepoEnv(); const missing = ["T3CODE_CLERK_PUBLISHABLE_KEY", "T3CODE_CLERK_JWT_TEMPLATE", "T3CODE_CLERK_CLI_OAUTH_CLIENT_ID", "T3CODE_RELAY_URL"].filter((name) => !env[name]?.trim()); if (missing.length > 0) { console.error("Missing T3 Connect config: " + missing.join(", ")); process.exit(1); } console.log(env.T3CODE_CLERK_PUBLISHABLE_KEY);')" || { \
		echo "T3 Connect sign-in would not work in this build. Copy the missing values from .env.example into $(CURDIR)/.env."; \
		exit 1; \
	}; \
	if [ "$(SKIP_BUILD)" = 1 ]; then \
		for dir in apps/web/dist apps/server/dist apps/desktop/dist-electron; do \
			if ! grep -rqF -- "$$KEY" "$$dir" 2>/dev/null; then \
				echo "$$dir was not compiled with the current T3 Connect config. Build again without SKIP_BUILD=1."; \
				exit 1; \
			fi; \
		done; \
	fi; \
	printf "  ok    T3 Connect config present\n"

update-build-%: update-config deps ## Build version % into release-mock (signed, mock feed, zip)
	@if [ -z "$(IDENTITY)" ]; then \
		echo "No Apple Development certificate on this Mac — run 'make update-cert' to set one up."; \
		exit 1; \
	elif ! security find-identity -v -p codesigning | grep -qF "$(IDENTITY)"; then \
		echo "No certificate \"$(IDENTITY)\" on this Mac. Run 'make update-cert' to get the one your Macs share."; \
		exit 1; \
	fi
	T3CODE_DESKTOP_IDENTITY="$(IDENTITY)" T3CODE_DESKTOP_KEEP_UNSIGNED=1 \
	  $(VP) run dist:desktop:artifact \
	  --platform mac --target zip --arch $(ARCH) \
	  --linked-updates \
	  $(if $(filter 1,$(SKIP_BUILD)),--skip-build,) \
	  --build-version $*
	@{ $(SOURCE_FINGERPRINT); git rev-parse HEAD; } > $(SOURCE_STAMP)
	@cp $(SOURCE_STAMP) $(MOCK_DIR)/unsigned/
	@echo "--> $(MANIFEST) now advertises $*"
	@$(MAKE) --no-print-directory update-prune
	@$(MAKE) --no-print-directory update-publish || \
		echo "!!  $* is built but not offered to your other machines. Run 'make update-publish' to try again."

update-publish: deps ## Offer the last build to linked machines and storage devices
	@$(DESKTOP_BUILDS) publish $(MOCK_DIR)

update-release: deps ## Publish this Mac's last build as a GitHub release
	@PUBLIC_IDENTITY="$(if $(PUBLIC_IS_DEFAULT),,$(PUBLIC_IDENTITY))" node scripts/release-desktop-build.ts $(if $(filter 1,$(DRY_RUN)),--dry-run)

# The installed version's zip and blockmap stay so differential updates from it
# still work; DMGs are left over from older builds and always go.
update-prune: ## Delete all but the newest $(KEEP_RELEASES) builds in release-mock
	@set -e; cd $(MOCK_DIR); \
	INSTALLED="$$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' '$(APP_PATH)/Contents/Info.plist' 2>/dev/null || true)"; \
	KEEP="$$( { ls -t | grep -E -- '-$(ARCH)\.zip$$' | head -n $(KEEP_RELEASES); \
		awk '/^path:/{print $$2}' $$(ls | grep -E '\.yml$$') /dev/null; \
		if [ -n "$$INSTALLED" ]; then echo "T3-Code-$$INSTALLED-$(ARCH).zip"; fi; } | sort -u)"; \
	ls | grep -E '\.(zip|dmg)$$' | while read -r f; do \
		if ! printf '%s\n' "$$KEEP" | grep -qxF "$$f"; then rm -f "$$f" "$$f.blockmap"; echo "$$f"; fi; \
	done | wc -l | tr -d ' ' | xargs -I{} echo "--> pruned {} old builds from $(MOCK_DIR), kept: $$(printf '%s\n' "$$KEEP" | tr '\n' ' ')"

update-next: ## Build the next upstream-based dated fork version
	@set -e; \
	if [ -n "$(PEER_SSH)" ]; then \
		$(MAKE) --no-print-directory update-pull || \
			echo "!!  Could not check the other Mac. If it has a newer build, this version number may be reused."; \
	fi; \
	CUR="$$(awk '/^version:/{print $$2; exit}' $(MANIFEST) 2>/dev/null || true)"; \
	BUILT="$$(sed -n 1p $(SOURCE_STAMP) 2>/dev/null || true)"; \
	RELEASED="$$(sed -n 2p $(SOURCE_STAMP) 2>/dev/null || true)"; \
	FLEET="$$($(DESKTOP_BUILDS) latest)" || \
		echo "!!  Could not check your other machines. If one has a newer build, this version number may be reused."; \
	THEIRS="$$(printf '%s\n' "$$FLEET" | awk '/^version:/{print $$2; exit}')"; \
	if [ -n "$$THEIRS" ] && [ "$$THEIRS" != "$$CUR" ] && [ "$$(printf '%s\n' "$$CUR" "$$THEIRS" | sort -V | tail -n 1)" = "$$THEIRS" ]; then \
		CUR="$$THEIRS"; \
		BUILT="$$(printf '%s\n' "$$FLEET" | sed -n 's/^sourceFingerprint: "\(.*\)"$$/\1/p')"; \
		RELEASED="$$(printf '%s\n' "$$FLEET" | sed -n 's/^sourceCommit: "\(.*\)"$$/\1/p')"; \
	fi; \
	if [ -z "$$CUR" ]; then \
		echo "No $(MANIFEST) — run 'make update-build-X.Y.Z' to seed it first."; \
		exit 1; \
	fi; \
	if [ "$(FORCE)" != 1 ] && [ "$$($(SOURCE_FINGERPRINT))" = "$$BUILT" ]; then \
		echo "No changes since $$CUR was built — nothing to release. FORCE=1 to rebuild anyway."; \
		exit 1; \
	fi; \
	if [ -n "$$RELEASED" ] && [ "$(FORCE)" != 1 ]; then \
		git cat-file -e "$$RELEASED^{commit}" 2>/dev/null || git fetch -q origin || true; \
		MISSING="$$(git rev-list --count "HEAD..$$RELEASED" 2>/dev/null || echo unknown)"; \
		if [ "$$MISSING" = unknown ]; then \
			echo "$$CUR was built from $$RELEASED, which is not on origin. Push it from the other Mac, or FORCE=1 to build anyway."; \
			exit 1; \
		elif [ "$$MISSING" != 0 ]; then \
			echo "This checkout is missing $$MISSING commits that $$CUR was built with, so it would ship older code as a newer version."; \
			echo "Update it to include $$RELEASED, or FORCE=1 to build anyway."; \
			exit 1; \
		fi; \
	fi; \
	NEXT="$$(CUR="$$CUR" RELEASE_DATE="$$(date +%Y%m%d)" node --input-type=module -e 'import pkg from "./apps/server/package.json" with { type: "json" }; import { nextForkVersion } from "./scripts/next-fork-version.ts"; console.log(nextForkVersion(pkg.version, process.env.CUR, process.env.RELEASE_DATE))')"; \
	echo "--> $$CUR -> $$NEXT"; \
	$(MAKE) --no-print-directory update-build-$$NEXT SKIP_BUILD=$(SKIP_BUILD); \
	if [ -n "$(PEER_SSH)" ]; then \
		$(MAKE) --no-print-directory update-push || \
			echo "!!  $$NEXT is ready here but did not reach the other Mac. Run 'make update-push' when it is awake."; \
	fi

# The manifest goes last in both directions, so a feed never advertises a build
# that has not finished copying. The fingerprint travels with it so the other Mac
# also knows that source is already released.
update-pull: ## Copy the other Mac's build here if it is newer
	@set -e; $(REQUIRE_PEER); \
	REMOTE="$$($(PEER_MANIFEST))"; \
	THEIRS="$$(printf '%s\n' "$$REMOTE" | awk '/^version:/{print $$2; exit}')"; \
	OURS="$$(awk '/^version:/{print $$2; exit}' $(MANIFEST) 2>/dev/null || true)"; \
	if [ -z "$$THEIRS" ] || [ "$$(printf '%s\n' "$$OURS" "$$THEIRS" | sort -V | tail -n 1)" = "$$OURS" ]; then \
		echo "  ok    nothing newer on the other Mac"; exit 0; \
	fi; \
	ZIP="$$(printf '%s\n' "$$REMOTE" | awk '/^path:/{print $$2; exit}')"; \
	echo "--> Copying $$THEIRS from the other Mac"; \
	mkdir -p $(MOCK_DIR); \
	for f in "$$ZIP" "$$ZIP.blockmap" .source-fingerprint latest-mac.yml; do \
		rsync -t -e "$(PEER_SSH_CMD)" "$(PEER_SSH):$(PEER_MOCK)/$$f" $(MOCK_DIR)/; \
	done; \
	echo "--> $(MANIFEST) now advertises $$THEIRS"

update-push: ## Copy this Mac's build to the other Mac
	@set -e; $(REQUIRE_PEER); \
	OURS="$$(awk '/^version:/{print $$2; exit}' $(MANIFEST) 2>/dev/null || true)"; \
	if [ -z "$$OURS" ]; then echo "No $(MANIFEST) — run 'make update-next' first."; exit 1; fi; \
	REMOTE="$$($(PEER_MANIFEST))"; \
	THEIRS="$$(printf '%s\n' "$$REMOTE" | awk '/^version:/{print $$2; exit}')"; \
	if [ "$$REMOTE" = "$$(cat $(MANIFEST))" ]; then \
		echo "  ok    the other Mac already has $$OURS"; exit 0; \
	fi; \
	if [ "$$OURS" = "$$THEIRS" ]; then \
		echo "The other Mac has a different build also called $$OURS. Run 'make update-next FORCE=1' to replace both."; exit 1; \
	fi; \
	if [ "$$(printf '%s\n' "$$OURS" "$$THEIRS" | sort -V | tail -n 1)" != "$$OURS" ]; then \
		echo "The other Mac has a newer build ($$THEIRS) — run 'make update-pull' instead."; exit 1; \
	fi; \
	ZIP="$$(awk '/^path:/{print $$2; exit}' $(MANIFEST))"; \
	echo "--> Copying $$OURS to the other Mac"; \
	$(PEER_SSH_CMD) $(PEER_SSH) 'mkdir -p $(PEER_MOCK)'; \
	for f in "$$ZIP" "$$ZIP.blockmap" .source-fingerprint latest-mac.yml; do \
		rsync -t -e "$(PEER_SSH_CMD)" "$(MOCK_DIR)/$$f" "$(PEER_SSH):$(PEER_MOCK)/"; \
	done; \
	echo "--> The other Mac now advertises $$OURS"; \
	$(PEER_SSH_CMD) $(PEER_SSH) "make -C $(PEER_DIR) --no-print-directory update-prune APP_NAME='$(APP_NAME)' 2>/dev/null" || \
		echo "!!  Copied, but old builds there were not pruned."

# The app holds its single-instance lock on the running process, so the new
# bundle must be swapped in while it is not running; osascript quits cleanly.
# pgrep takes a regex, so the brackets in "(Beta)" are escaped. Without -a it
# skips its own ancestors, which include the app when make runs in its terminal.
update-install-%: ## Install version % from release-mock into /Applications
	@set -e; \
	ZIP="$(MOCK_DIR)/T3-Code-$*-$(ARCH).zip"; \
	if [ ! -f "$$ZIP" ]; then \
		echo "No $$ZIP — run 'make update-build-$*' first."; \
		exit 1; \
	fi; \
	RUNNING="^$$(printf '%s' '$(APP_PATH)/Contents/MacOS/' | sed 's/[][(){}.*+?^$$|\\]/\\&/g')"; \
	if pgrep -af "$$RUNNING" >/dev/null; then \
		echo "Quitting the running app…"; \
		osascript -e 'quit app "$(APP_NAME)"' >/dev/null 2>&1 || true; \
		for i in {1..30}; do pgrep -af "$$RUNNING" >/dev/null || break; sleep 1; done; \
		if pgrep -af "$$RUNNING" >/dev/null; then \
			echo "$(APP_NAME) is still open, so nothing was replaced. Quit it, then run this again."; \
			exit 1; \
		fi; \
	fi; \
	TMP="$$(mktemp -d)"; \
	trap 'rm -rf "$$TMP"' EXIT; \
	unzip -o -q "$$ZIP" -d "$$TMP"; \
	rm -rf "$(APP_PATH)"; \
	cp -R "$$TMP/$(APP_NAME).app" /Applications/; \
	INSTALLED="$$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' '$(APP_PATH)/Contents/Info.plist' 2>/dev/null)"; \
	if [ "$$INSTALLED" != "$*" ]; then \
		echo "Install verification failed: expected $*, found $$INSTALLED"; \
		exit 1; \
	fi; \
	echo "Installed $(APP_PATH) ($$INSTALLED)"

update-install: ## Install the version release-mock/latest-mac.yml advertises
	@set -e; \
	CUR="$$(awk '/^version:/{print $$2; exit}' $(MANIFEST) 2>/dev/null || true)"; \
	if [ -z "$$CUR" ]; then \
		echo "No $(MANIFEST) — run 'make update-next' first."; \
		exit 1; \
	fi; \
	$(MAKE) --no-print-directory update-install-$$CUR

update-setup: ## Install the per-user macOS feed and peer sync jobs
	@$(REQUIRE_PEER)
	@zsh scripts/setup-update-agents.zsh "$(PORT)" "$(PEER_KEY)"

update-serve: ## Serve release-mock/ on :$(PORT) in the background
	@if lsof -ti :$(PORT) -sTCP:LISTEN >/dev/null 2>&1; then \
		echo "Something is already listening on :$(PORT)."; \
		echo "Restart with 'make update-serve-stop && make update-serve'."; \
	else \
		T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT=$(PORT) \
		nohup node scripts/mock-update-server.ts > /tmp/t3-mock-update-server.log 2>&1 & \
		sleep 1; \
		if curl -sf "http://localhost:$(PORT)/latest-mac.yml" >/dev/null; then \
			echo "Serving $(MOCK_DIR) on :$(PORT) (log: /tmp/t3-mock-update-server.log)"; \
		else \
			echo "Server failed to start — see /tmp/t3-mock-update-server.log"; exit 1; \
		fi; \
	fi

update-serve-stop: ## Stop the mock update server
	@PID="$$(lsof -ti :$(PORT) -sTCP:LISTEN 2>/dev/null | head -n 1)"; \
	if [ -z "$$PID" ]; then echo "Nothing listening on :$(PORT)"; exit 0; fi; \
	if ps -p "$$PID" -o command= | grep -q "mock-update-server"; then \
		kill "$$PID" && echo "Stopped mock update server (pid $$PID)"; \
	else \
		echo "Port $(PORT) is held by something else, leaving it alone:"; \
		ps -p "$$PID" -o pid=,command=; \
		exit 1; \
	fi

update-status: ## Show installed version, advertised version, cert + server state
	@printf "\033[1mInstalled\033[0m\n"
	@INSTALLED="$$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' '$(APP_PATH)/Contents/Info.plist' 2>/dev/null || echo 'not installed')"; \
	printf "  version     %s\n" "$$INSTALLED"; \
	FEED="$$(awk '/^url:/{print $$2; exit}' '$(APP_PATH)/Contents/Resources/app-update.yml' 2>/dev/null)"; \
	printf "  feed        %s\n" "$${FEED:-none baked in}"; \
	SIG="$$(codesign -dv '$(APP_PATH)' 2>&1 | sed -n 's/^Signature=\(.*\)/\1/p; s/^Signature size=.*/signed/p' | head -n1)"; \
	printf "  signature   %s\n" "$${SIG:-unknown}"
	@printf "\033[1mAdvertised\033[0m\n"
	@ADV="$$(awk '/^version:/{print $$2; exit}' $(MANIFEST) 2>/dev/null)"; \
	printf "  version     %s\n" "$${ADV:-no manifest}"
	@printf "\033[1mEnvironment\033[0m\n"
	@if [ -n "$(IDENTITY)" ] && security find-identity -v -p codesigning | grep -qF "$(IDENTITY)"; then \
		printf "  ok    certificate for your own Macs\n"; \
	else \
		printf "  MISS  no certificate for your own Macs, so this one cannot build updates — run: make update-cert\n"; \
	fi
	@if [ "$(PUBLIC_HASH)" = undecided ]; then \
		printf "  MISS  %s\n" "$(PUBLIC_UNDECIDED)"; \
	elif [ -n "$(PUBLIC_HASH)" ] && security find-identity -v -p codesigning | grep -qF "$(PUBLIC_HASH)"; then \
		printf "  ok    certificate for public releases\n"; \
	else \
		printf "  MISS  no certificate for public releases — run: make update-cert\n"; \
	fi
	@if lsof -ti :$(PORT) -sTCP:LISTEN >/dev/null 2>&1; then \
		printf "  ok    update server listening on :$(PORT)\n"; \
	else \
		printf "  MISS  no server — run: make update-serve\n"; \
	fi
	@printf "\n"
