.DEFAULT_GOAL := help
.PHONY: help bootstrap native test browser browser-source source-prepare run lint release-check release-rehearsal visual visual-update ui-test recipe-sites mini-fullscreen phone phone-run phone-test phone-sync-test phone-tabs-test phone-testflight clean

help:
	@echo "make bootstrap  init submodules (Zen pinned in browser/lima.lock.json)"
	@echo "make native     build the Swift native runtime"
	@echo "make test       run native tests"
	@echo "make browser    repack the pinned Zen release into build/Lima.app"
	@echo "make browser-source  compile Gecko and package a source-built Lima.app"
	@echo "make source-prepare  verify and prepare the pinned engine source"
	@echo "make run        build and launch Lima with a disposable dev profile"
	@echo "make lint       lint workflows and release scripts"
	@echo "make ui-test    JavaScript unit tests and packaged browser regression tests"
	@echo "make recipe-sites  fetch 100 real recipe pages (once, into browser/.cache) and test Lima reads them"
	@echo "make visual     compare Lima's screens (light and dark) with the saved images; visual-update saves new ones"
	@echo "make release-rehearsal  signed local release build + updater integration tests (no upload)"
	@echo "make phone      build Lima for iPhone for the simulator; phone-run opens it in Simulator"
	@echo "make phone-testflight  archive Lima for iPhone and upload it to TestFlight (internal testers)"
	@echo "Releases: browser/scripts/release/release.sh help, docs/RELEASING.md"

bootstrap:
	git submodule update --init --depth 1

native:
	swift build --package-path native

test:
	swift test --package-path native

browser:
	browser/scripts/repack.sh

source-prepare:
	browser/scripts/build-source.sh prepare

browser-source:
	LIMA_BUILD_DIR="$(CURDIR)/build/source" browser/scripts/build-source.sh

run: browser
	mkdir -p build/dev-profile
	build/Lima.app/Contents/MacOS/lima -profile "$(CURDIR)/build/dev-profile" -no-remote

lint:
	actionlint .github/workflows/*.yml browser/engine-ci/*.yml
	shellcheck --severity=warning browser/scripts/*.sh browser/scripts/release/*.sh browser/scripts/hardware/*.sh services/report-intake/*.sh
	python3 -m py_compile browser/scripts/*.py browser/scripts/release/*.py browser/scripts/engine/*.py services/symbolicate/*.py
	python3 browser/scripts/engine/wrapper_check.py scan
	browser/scripts/release/release.sh check

ui-test: browser
	node --test browser/tests/*.test.mjs
	python3 browser/scripts/source_smoke.py build/Lima.app
	python3 browser/tests/site_media.py build/Lima.app
	python3 browser/tests/call_protection.py build/Lima.app
	python3 browser/tests/browser_parity.py build/Lima.app
	python3 browser/tests/ad_blocking.py build/Lima.app
	python3 browser/tests/documents.py build/Lima.app
	python3 browser/tests/reading_focus.py build/Lima.app
	python3 browser/tests/web_markdown.py build/Lima.app
	python3 browser/tests/browse_migration.py build/Lima.app
	python3 browser/tests/clear_restart.py build/Lima.app
	python3 browser/tests/clear_crash.py build/Lima.app
	python3 browser/tests/tabs_organize.py build/Lima.app
	python3 browser/tests/no_bookmarks.py build/Lima.app
	python3 browser/tests/shelf_sections.py build/Lima.app
	python3 browser/tests/tab_snooze.py build/Lima.app
	python3 browser/tests/rewind_sessions.py build/Lima.app
	python3 browser/tests/folder_rules.py build/Lima.app
	python3 browser/tests/learning.py build/Lima.app
	python3 browser/tests/mcp_presets_live.py build/Lima.app
	python3 browser/tests/zen_adapter.py build/Lima.app
	python3 browser/tests/security_review.py build/Lima.app
	python3 browser/tests/cleanup_actions.py build/Lima.app
	python3 browser/tests/cleanup_panel.py build/Lima.app
	python3 browser/tests/live_tabs.py build/Lima.app
	python3 browser/tests/mcp_access.py build/Lima.app
	python3 browser/tests/mcp_client.py build/Lima.app
	python3 browser/tests/privacy_controls.py build/Lima.app
	python3 browser/tests/settings_search.py build/Lima.app
	python3 browser/tests/mcp_server.py build/Lima.app
	python3 browser/tests/command_palette.py build/Lima.app
	python3 browser/tests/notebook_capture.py build/Lima.app
	python3 browser/tests/notes_share.py build/Lima.app
	python3 browser/tests/notebook_round4.py build/Lima.app
	python3 browser/tests/music_notes.py build/Lima.app
	python3 browser/tests/music_listen.py build/Lima.app
	python3 browser/tests/spotify_notes.py build/Lima.app
	python3 browser/tests/teach_lima.py build/Lima.app
	python3 browser/tests/site_health.py build/Lima.app
	python3 browser/tests/brand_motion.py build/Lima.app
	python3 browser/tests/google_today.py build/Lima.app
	python3 browser/tests/google_signin.py build/Lima.app
	python3 browser/tests/google_gws.py build/Lima.app
	python3 browser/tests/glance_popups.py build/Lima.app
	python3 browser/tests/browsing_extras.py build/Lima.app
	python3 browser/tests/context_menus.py build/Lima.app
	python3 browser/tests/browser_checks.py build/Lima.app
	python3 browser/tests/reduced_motion.py build/Lima.app
	python3 browser/tests/sidebar_access.py build/Lima.app
	python3 browser/tests/sidebar_popups.py build/Lima.app
	python3 browser/tests/app_lock.py build/Lima.app
	python3 browser/tests/censor_mode.py build/Lima.app
	python3 browser/tests/censor_locked.py build/Lima.app
	python3 browser/tests/location_access.py build/Lima.app
	python3 browser/tests/forget_on_close.py build/Lima.app
	python3 browser/tests/containers.py build/Lima.app
	python3 browser/tests/container_home.py build/Lima.app
	python3 browser/tests/container_tabs.py build/Lima.app
	python3 browser/tests/containers_rules.py build/Lima.app
	python3 browser/tests/vault_container.py build/Lima.app
	python3 browser/tests/hang_watchdog.py build/Lima.app
	python3 browser/tests/report_issue.py build/Lima.app
	python3 browser/tests/sync_everything.py build/Lima.app
	python3 browser/tests/sync_map.py build/Lima.app
	python3 browser/tests/sync_live.py build/Lima.app
	python3 browser/tests/self_repair.py build/Lima.app
	python3 browser/tests/auto_cleanup.py build/Lima.app
	python3 -m unittest services/report-intake/test_app.py
	python3 browser/tests/recipe_import.py build/Lima.app
	python3 browser/tests/cookbook.py build/Lima.app
	python3 browser/tests/keyboard_focus.py build/Lima.app
	python3 browser/tests/customize_drag.py build/Lima.app
	python3 browser/tests/settings_controls.py build/Lima.app
	python3 browser/tests/browser_features.py build/Lima.app
	python3 browser/tests/crash_recovery.py build/Lima.app
	python3 browser/tests/consolidation.py build/Lima.app
	python3 browser/tests/perf_budgets.py build/Lima.app
	python3 browser/tests/search_page_cleanup.py build/Lima.app
	python3 browser/tests/search_reading.py build/Lima.app
	python3 browser/tests/search_teach.py build/Lima.app
	python3 browser/tests/welcome_tour.py build/Lima.app
	python3 browser/tests/undo_shortcut.py build/Lima.app
	python3 browser/tests/shortcuts_actions.py build/Lima.app
	python3 browser/tests/security_local.py build/Lima.app
	python3 browser/tests/native_mac.py build/Lima.app
	python3 browser/tests/mini_lima.py build/Lima.app
	python3 browser/tests/safe_start.py build/Lima.app
	python3 browser/tests/action_replay.py build/Lima.app
	python3 browser/tests/reliability_features.py build/Lima.app
	python3 -m unittest services/symbolicate/test_symbolicate.py browser/scripts/release/test_release_tools.py
	python3 browser/tests/downloads_visual.py build/Lima.app
	python3 browser/tests/polish_details.py build/Lima.app
	python3 browser/tests/app_menu.py build/Lima.app
	python3 browser/tests/toolbar_tint.py build/Lima.app
	python3 browser/tests/notes_blocks.py build/Lima.app
	python3 browser/tests/find_pill.py build/Lima.app
	python3 browser/tests/file_isolation.py build/Lima.app
	python3 browser/tests/extension_check.py build/Lima.app
	python3 browser/tests/cert_memory.py build/Lima.app
	python3 browser/tests/connection_check.py build/Lima.app
	python3 browser/tests/fingerprint_noise.py build/Lima.app
	python3 browser/tests/note_scripts.py build/Lima.app
	python3 browser/tests/page_inspector.py build/Lima.app
	python3 browser/tests/page_popout.py build/Lima.app
	python3 browser/tests/page_watch.py build/Lima.app
	python3 browser/tests/tab_handoff.py build/Lima.app
	python3 browser/tests/read_memory.py build/Lima.app
	python3 browser/tests/tab_past.py build/Lima.app
	python3 browser/tests/page_changes.py build/Lima.app
	python3 browser/tests/tabs_text_search.py build/Lima.app
	python3 browser/tests/image_text.py build/Lima.app
	python3 browser/tests/site_panel.py build/Lima.app
	python3 browser/tests/search_cleanup_panel.py build/Lima.app
	python3 browser/tests/startup_cache.py build/Lima.app
	python3 browser/tests/parallel_downloads.py build/Lima.app
	python3 browser/tests/speed_network.py build/Lima.app
	python3 browser/tests/instant_restore.py build/Lima.app
	python3 browser/tests/tab_crash.py build/Lima.app
	python3 browser/tests/lima_pages.py build/Lima.app

# Real recipe pages: downloaded politely once into browser/.cache/recipe-corpus
# (gitignored, never committed), then read and checked against what a cook wrote.
recipe-sites:
	browser/scripts/recipe_corpus_fetch.sh
	node --test browser/tests/recipe-real-sites.test.mjs

# Mini Lima over a real full-screen app (needs a window server, not headless).
mini-fullscreen: browser
	python3 browser/tests/mini_fullscreen.py build/Lima.app

visual: browser
	python3 browser/tests/visual/visual.py build/Lima.app

visual-update: browser
	python3 browser/tests/visual/visual.py build/Lima.app --update

release-check:
	browser/scripts/release/release.sh check

release-rehearsal: browser
	browser/scripts/release/release.sh rehearse
	rm -rf build/rehearsal-candidate && mkdir -p build/rehearsal-candidate
	ditto -x -k dist/v$$(cat VERSION)/Lima-$$(cat VERSION).zip build/rehearsal-candidate
	LIMA_TEST_SIGNED_APP="$(CURDIR)/build/release/Lima.app" \
	LIMA_TEST_CANDIDATE_APP="$(CURDIR)/build/rehearsal-candidate/Lima.app" \
	LIMA_TEST_ADHOC_APP="$(CURDIR)/build/Lima.app" \
	swift test --package-path native --filter "[Uu]pdate|adHoc|installer"

PHONE_SIM ?= iPhone 18 Pro
PHONE_DD ?= build/phone

phone:
	xcodebuild -project phone/LimaPhone.xcodeproj -scheme LimaPhone -sdk iphonesimulator \
	  -destination 'platform=iOS Simulator,name=$(PHONE_SIM)' -derivedDataPath $(PHONE_DD) \
	  CODE_SIGNING_ALLOWED=NO build

# The phone's Swift Testing tests (stores, the module bridge, recipe scaling), in the visible Simulator.
# Signed to run locally: iOS runs Siri actions for a test only when it and the app are signed alike.
phone-test:
	open -a Simulator 2>/dev/null || open -a DeviceHub
	xcrun simctl boot '$(PHONE_SIM)' 2>/dev/null || true
	xcrun simctl bootstatus '$(PHONE_SIM)' -b
	# Face ID is enrolled and its prompts answered while the UI flows run.
	phone/scripts/sim_face_id.sh '$(PHONE_SIM)' 600 >/dev/null 2>&1 &
	sleep 5
	xcodebuild -project phone/LimaPhone.xcodeproj -scheme LimaPhone -sdk iphonesimulator \
	  -destination 'platform=iOS Simulator,name=$(PHONE_SIM)' -derivedDataPath $(PHONE_DD) \
	  CODE_SIGN_IDENTITY=- test
	node phone/scripts/recipe_bundle_check.mjs
	python3 phone/scripts/timer_sync_e2e.py '$(PHONE_SIM)'
	PHONE_DD=$(PHONE_DD) python3 phone/scripts/siri_actions.py '$(PHONE_SIM)'
	@if [ -d build/Lima.app ]; then python3 phone/scripts/notebook_sync_e2e.py '$(PHONE_SIM)' build/Lima.app; \
	else echo "notebook_sync_e2e.py skipped: make browser first"; fi

# Sync between the Macs and the phone through a local relay, in the visible Simulator: recipe
# timers with a "Mac" played in Python, then the Notebook and Cookbook with a real packaged
# Lima (make browser first; LIMA_TEST_VISIBLE=1 shows it).
phone-sync-test:
	python3 phone/scripts/timer_sync_e2e.py '$(PHONE_SIM)'
	python3 phone/scripts/notebook_sync_e2e.py '$(PHONE_SIM)' build/Lima.app

# The phone's pages as an iPhone container in packaged Lima (build/Lima.app, from
# `make browser`), both ways and live, through a local relay, in the visible Simulator.
phone-tabs-test:
	python3 browser/tests/phone_tabs.py build/Lima.app '$(PHONE_SIM)'

# Archives Lima for iPhone (Release) and uploads it to App Store Connect for
# TestFlight's internal testers; the build number is the upload time. Signing is
# automatic, with the Xcode account's cloud-managed distribution certificate.
PHONE_BUILD ?= $(shell date -u +%Y%m%d%H%M)
phone-testflight:
	phone/scripts/app_icon.sh
	rm -rf build/phone-archive
	xcodebuild -project phone/LimaPhone.xcodeproj -scheme LimaPhone -configuration Release \
	  -destination 'generic/platform=iOS' -archivePath build/phone-archive/Lima.xcarchive \
	  -allowProvisioningUpdates CURRENT_PROJECT_VERSION=$(PHONE_BUILD) archive
	xcodebuild -exportArchive -archivePath build/phone-archive/Lima.xcarchive \
	  -exportOptionsPlist phone/TestFlight.plist -exportPath build/phone-archive/export \
	  -allowProvisioningUpdates

# Opens the Simulator app on screen, so you can watch and use it.
phone-run: phone
	open -a Simulator 2>/dev/null || open -a DeviceHub
	xcrun simctl boot '$(PHONE_SIM)' 2>/dev/null || true
	xcrun simctl bootstatus '$(PHONE_SIM)' -b
	xcrun simctl install '$(PHONE_SIM)' $(PHONE_DD)/Build/Products/Debug-iphonesimulator/Lima.app
	xcrun simctl launch '$(PHONE_SIM)' dev.lima.phone

clean:
	rm -rf build dist native/.build
