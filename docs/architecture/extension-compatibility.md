# Extension compatibility

Lima is a repack of Zen's release build, so add-ons work as they do in Firefox and Zen: WebExtensions from addons.mozilla.org install and update normally, and Lima's overlay doesn't change the add-on manager, the content-script machinery or the toolbar buttons.

## What is checked on every packaged build

`browser/tests/browser_checks.py` builds an unsigned Manifest V2 add-on on the fly (a toolbar button and a content script that renames the page) and:

- loads it with `AddonManager.installTemporaryAddon`, as `about:debugging` → Load Temporary Add-on does;
- opens a page and checks the content script ran (the tab's title changes);
- checks the add-on's toolbar button is in the window (Zen puts it in the site panel's add-on list until you pin it);
- packs the same files into an `.xpi` and checks a permanent install is **refused**, because `xpinstall.signatures.required` is locked on in release builds. Lima doesn't loosen this.

Lima's tab context menu keeps items that add-ons add (`LimaSidebar` puts them just before the Close group), and `context_menus.py` checks every item in the tab, folder and sidebar menus works.

## What can't be checked offline

The test machine has no network access in CI, so popular add-ons (uBlock Origin, Bitwarden, 1Password, Dark Reader, Vimium, Refined GitHub) aren't downloaded and exercised automatically. They use the same APIs the test add-on uses (content scripts, browser actions, storage), plus a few the test doesn't touch: native messaging (password managers talk to their desktop app; Gecko looks for their manifests in `~/Library/Application Support/Mozilla/NativeMessagingHosts`, which should apply to Lima as to Zen, but this hasn't been tried with a real password manager), `webRequest` blocking (uBlock) and `declarativeNetRequest`. Checking those needs a person with the add-ons installed on a signed build: install each from addons.mozilla.org, use it on a page, restart Lima and confirm it's still enabled.

## For developers

To try your own add-on, open `about:debugging#/runtime/this-firefox` and choose **Load Temporary Add-on…**. It stays until you quit Lima. To keep an add-on permanently, sign it through addons.mozilla.org (it can stay unlisted).
