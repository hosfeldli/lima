# Firefox and Zen pages in Lima

Liam (Dec 16 and 17): "There are still too many firefox and zen pages that pop up. They need to all be removed and replaced with better Lima pages", and "Replace the firefox cannot load page with a Lima version that's better and has built-in games and details and console insights."

This is every Firefox or Zen page or dialog a person can reach in the packaged app, roughly in the order people meet them, with what Lima did before and what it does now. The rule from AGENTS.md holds: Zen's and Firefox's behaviour stays underneath. Lima either sends the address to its own page (when its page does the whole job) or dresses Firefox's page in Lima's look and words while Firefox's own buttons keep working (when the page carries security choices or behaviour Lima shouldn't redo). The reasons for each override are in [browser-overrides.md](browser-overrides.md#pages-and-other-surfaces).

The inventory was taken from Lima 6.4.7 (Zen 1.26b, Firefox 162) by loading each address in a packaged Lima and recording where it ended up, its title and its process (Dec 20, 2026). `browser/tests/lima_pages.py` checks the results below.

## How it works

`LimaFirefoxPages.sys.mjs` registers one window actor, `LimaFirefoxPage`, on Firefox's pages (`MATCHES` there). Its child (`actors/LimaFirefoxPageChild.sys.mjs`) loads `ui/theme.css` and `ui/firefox-pages.css` as author sheets with `windowUtils` (so the pages' own content security policy is unchanged), sets `data-lima-page` and Lima's theme, and adds Lima's heading. Words and rules live in pure modules the Node tests run: `ui/error-page.sys.mjs` (what each error says, Console insights, the game) and `ui/firefox-pages.sys.mjs` (the other pages and the redirects). The parent (`actors/LimaFirefoxPageParent.sys.mjs`) answers only for its own tab and only while the document is one of these pages; every address it acts on comes from the tab, never from the page, because an error page lives in the failed site's process.

## The cannot-load page

| What you see | Before | Now |
| --- | --- | --- |
| Firefox's "Hmm. We're having trouble finding that site." and its siblings (`about:neterror`: no such site, refused, timed out, reset, offline, proxy, captive portal, redirect loop, bad address, file not found, blocked port and the rest) | Firefox's page with Zen's styling | **Lima's page.** A label with the "l." mark, a plain title ("Lima can't find example.com", "example.com isn't answering", "You're offline"), one sentence on what happened, what to try, and the actions: Firefox's own **Try Again** (moved into Lima's row, so it is Firefox's button with Firefox's behaviour), **Open Saved Copy** when Read Later kept one, and **Check Connection** (`LimaConnectionCheck`: your network's DNS against Lima's, proxy, VPN, certificate). Under it: **Details** (the address, Firefox's error code, the time, and Firefox's own explanation, moved there) and **Console insights** (what `LimaSiteHealth` kept for this tab: each failed page, script, fetch or image with its answer, protocol and server, newest first; whether macOS sees a network; DNS over HTTPS, proxy and any site fix). For network failures, **Lime Orbit**, a small original game, plays while you wait. `LimaNetworkRecovery` still reloads these pages when the network comes back. |
| A certificate error (`about:certerror`: expired, unknown issuer, self-signed, wrong name, a network inspecting connections) | Firefox's "Warning: Potential Security Risk Ahead" | **Lima's heading and words** ("This connection isn't private", why in one line), with **Firefox's own** Go Back and Advanced. Advanced still opens Firefox's panel, and Accept the Risk appears only where Firefox offers it (never for HSTS sites). Lima adds no button past the warning, no game and no saved copy. |
| A secure connection that failed (`nssFailure2`) | Firefox's page | Lima's page with Try Again and Check Connection; no game. |
| Safe Browsing (`about:blocked`: deceptive, malware, unwanted, harmful) | Firefox's red page | **Lima's heading** ("Lima stopped a deceptive site") over **Firefox's own** Go Back, See Details and its own link to continue (shown only when `browser.safebrowsing.allowOverride` allows it, as in Firefox). No Lima actions are added. |
| HTTPS-Only (`about:httpsonlyerror`, only with HTTPS-Only Mode on) | Firefox's page | Lima's heading over Firefox's Go Back and Continue to HTTP Site. |

Firefox 162 also has a newer error card (`security.certerrors.felt-privacy-v1`). Lima keeps it off by default so the page it dresses is the one it was built for; both pages make the same choices. If Firefox removes the older page, `lima_pages.py` fails and the actor needs to follow.

### Lime Orbit

A lime runs round a ring on one of two tracks; lost packets sit on the ring. Space, Return, ↑, ↓, a click or a tap moves the lime to the other track. Each packet passed is a point; each lap the lime speeds up and more packets appear (always spaced so a switch fits between them). Esc ends a run. It starts only when you press **Play Lime Orbit**, draws with Lima's tokens on a canvas, keeps your best score in `lima.errorPage.orbitBest` (not from private windows), and the state is pure (`ui/error-page.sys.mjs`) so `error-page.test.mjs` plays it.

## Other pages

| Page | How people reach it | Before | Now |
| --- | --- | --- | --- |
| New tab (`about:newtab`, `about:home`; also `about:welcome`, which opens it) | Zen's flow when "Use Zen's address field" is on, Welcome's last step, a restored blank tab, a link | Firefox's new-tab page | **Lima's start:** the "l." mark and a search field that opens Lima Search (⌘T). Firefox's page is still there, hidden, so its preloading and the address field work as before. |
| Private window (`about:privatebrowsing`) | Every private window (⇧⌘P) | Firefox's page with its fox and promo | **Lima's start:** "This window is private", what Lima forgets when you close it, and the search field. Typed in an ordinary window it says "This window isn't private". |
| Tab crashed (`about:tabcrashed`) | A tab's process crashed twice within a minute (`LimaTabCrash` reloads the first time by itself) | Firefox's "Gah. Your tab just crashed." | **Lima's heading** ("This tab crashed", why Lima waited) over Firefox's Restore This Tab and Close Tab. |
| Session restore (`about:sessionrestore`) | After Lima itself crashed and session restore asks | Firefox's page | **Lima's heading** ("Lima closed unexpectedly") over Firefox's list and buttons. |
| Restart required (`about:restartrequired`) | Firefox's files changed under a running Lima | Firefox's page | **Lima's heading** ("Lima needs to restart") over Firefox's Restart. |
| Refresh done (`about:welcomeback`) | After resetting a profile | Firefox's page | Lima's heading over Firefox's choices. |
| Settings (`about:preferences`, `about:settings`, Zen's settings window, ⌘,) | Menus, links, ⌘, | Already Lima's Settings (`LimaSettingsRoute`) | Unchanged. Support can still open the originals from Settings → About Lima → Diagnostics. |
| Firefox View (`about:firefoxview`) | A link or a typed address | Firefox View | **Opens Browsing Rewind** (`about:lima?view=rewind`), which has your recent and closed pages. |
| Zen's welcome (onboarding) and Firefox's `about:welcome` | First launch | Already off (`zen.welcome-screen.seen`, `browser.aboutwelcome.enabled` locked in `lima.cfg`); Lima's Welcome runs instead | Unchanged. |
| Zen's update and "what's new" notices, Firefox's post-update pages | After an update | Already off (`lima.cfg`); Lima's What's New | Unchanged. |
| Page Info window | ⌘I, menus | Already Lima's inspector (`LimaPageInspector`) | Unchanged. |
| Find bar | ⌘F | Already Lima's find pill (`LimaFind`) | Unchanged. |
| Downloads (`about:downloads`, the Library's Downloads) | ⌘J with the sidebar hidden, a link | ⌘J opens Lima's panel; the page itself is Firefox's | Unchanged: the page is a plain list and Lima's panel is the usual way. |
| Bookmarks and History Library window, bookmark dialog | Menus only (their keys are removed) | Firefox's windows | Unchanged: Lima Search finds bookmarks and history; the menus are kept for people who use them. |
| Add-ons (`about:addons`) | Tools → Add-ons and Themes, an extension's Options | Firefox's page | **Kept as Firefox's.** Extensions' own options pages and permissions live there; Settings → Privacy & Security → Extensions covers what most people need. |
| Passwords (`about:logins`) | The key in the address field, Firefox's menus | Firefox's page | **Kept as Firefox's.** It is the password manager itself (import, export, breach alerts). |
| Protections dashboard (`about:protections`) | The shield's menu | Firefox's page | Kept: statistics only. |
| Certificate viewer (`about:certificate`) | View Certificate on a certificate error or the site panel | Firefox's page | Kept: it shows a certificate's fields exactly. |
| Troubleshooting, Profiles, Policies, Advanced Preferences, Robots (`about:support`, `about:profiles`, `about:policies`, `about:config`, `about:robots`) | Typed, or from support | Firefox's pages | Kept: support tools, not met in ordinary browsing. |
| `about:crashes`, `about:editprofile`, `about:profilemanager` | Typed | Not available in this build (an error page, or blank) | The error page is Lima's ("That address isn't valid"). |
| Firefox's prompts and dialogs (alerts, confirm, HTTP sign-in, "This page is asking you to confirm that you want to leave", permissions doorhangers, the download dialog) | Pages ask | Firefox's tab-modal prompts and doorhangers | Kept: they carry the page's own text and permission choices. Camera, microphone and location refusals already get Lima's bar (`LimaCallProtection`), and pop-ups open in Glance. |

## Not changed, and why

Lima doesn't replace a page that carries a security or account decision (certificates, Safe Browsing, passwords, add-on permissions, prompts) with one of its own, because a lookalike page would need to repeat Firefox's checks exactly. It dresses those pages and keeps Firefox's buttons. Support pages that people only reach by typing their address stay as they are.
