/* Settings → Privacy & Security (site permissions, defaults, site data,
 * blocked sites), Settings → Data & Backup → Delete Data, and the Blocked
 * page. LimaPrivacy and LimaDataControls do the work in the browser. */
import { bridge, call, el, errorText, icon, relativeTime, setPage } from "./lib.js";
import { learnedHabits } from "./learning.sys.mjs";
import { filterSites } from "./site-permissions.sys.mjs";

const privacy = (action, data = {}) => bridge.browser("privacy", { action, ...data });

function bytes(value) {
  if (!Number.isFinite(value) || value <= 0) return "";
  const units = ["KB", "MB", "GB"];
  let amount = value / 1000, unit = 0;
  while (amount >= 1000 && unit < units.length - 1) { amount /= 1000; unit++; }
  return `${amount >= 100 ? Math.round(amount) : amount.toFixed(1)} ${units[unit]}`;
}

/** Every site's permissions, each changeable or removable in place. */
export function sitePermissionSettings() {
  const filter = el("input", { type: "search", placeholder: "Filter by site or permission, like “notifications”", "aria-label": "Filter site permissions" });
  const list = el("ul", { class: "list site-permission-list", "aria-label": "Site permissions" });
  const status = el("p", { class: "muted", role: "status" });
  // The site panel's All Site Settings… opens this filtered to its site.
  try { filter.value = new URLSearchParams(globalThis.location?.search ?? "").get("site") ?? ""; } catch {}
  let sites = [];
  function paint() {
    const shown = filterSites(sites, filter.value);
    list.replaceChildren(...shown.map(site => el("li", { class: "site-permission-site", "data-origin": site.origin },
      el("div", { class: "row" }, el("strong", { class: "grow", text: site.host }),
        el("button", { type: "button", class: "ghost", title: `Remove every permission ${site.host} has, so it asks again`,
          onclick: async () => { try { sites = await privacy("resetSite", { origin: site.origin }); status.textContent = `${site.host} will ask again.`; paint(); } catch (error) { status.textContent = errorText(error); } } }, "Reset")),
      el("ul", { class: "site-permission-rows" }, site.permissions.map(item => el("li", { class: "row", "data-type": item.type },
        el("span", { class: "grow", text: item.label }),
        item.choices.length
          ? el("select", { "aria-label": `${item.label} on ${site.host}`, onchange: async event => {
            try { sites = await privacy("setPermission", { origin: site.origin, type: item.type, capability: Number(event.target.value) }); status.textContent = `${item.label} on ${site.host}: ${event.target.selectedOptions[0].textContent}`; }
            catch (error) { status.textContent = errorText(error); }
          } }, item.choices.map(([value, label]) => el("option", { value: String(value), text: label, selected: value === item.capability })))
          : el("span", { class: "muted", text: item.state }),
        el("button", { type: "button", class: "ghost icon-only", "aria-label": `Remove ${item.label} for ${site.host}`, title: "Remove: the site asks again",
          onclick: async () => {
            try { sites = await privacy("setPermission", { origin: site.origin, type: item.type, capability: null }); status.textContent = `Removed ${item.label} for ${site.host}.`; paint(); }
            catch (error) { status.textContent = errorText(error); }
          } }, icon("close"))))))));
    if (!sites.length) list.replaceChildren(el("li", { class: "muted", text: "No site has a permission yet. When you allow or block one, it shows here." }));
    else if (!shown.length) list.replaceChildren(el("li", { class: "muted", text: "No site matches." }));
  }
  filter.addEventListener("input", paint);
  privacy("permissions").then(found => { sites = found; paint(); }).catch(error => { status.textContent = errorText(error); });
  return el("div", { class: "site-permissions" },
    el("p", { class: "muted", text: "What you've allowed or blocked for each site. Private windows forget theirs when they close. Apps connected to Lima have their own access, in Settings → Integrations." }),
    filter, list, status);
}

/** What a site gets before you decide: camera, notifications, autoplay, tracking. */
export function siteDefaultSettings() {
  const root = el("div", { class: "site-defaults" });
  const status = el("p", { class: "muted", role: "status" });
  function paint(defaults) {
    root.replaceChildren(...defaults.map(item => el("div", { class: "site-default" },
      el("label", { class: "row" }, el("span", { class: "grow", text: item.label }),
        el("select", { "aria-label": `${item.label} for new sites`, onchange: async event => {
          const value = typeof item.value === "number" ? Number(event.target.value) : event.target.value;
          try { paint(await privacy("setDefault", { key: item.key, value })); status.textContent = `${item.label}: ${event.target.selectedOptions[0].textContent}`; }
          catch (error) { status.textContent = errorText(error); }
        } }, item.choices.map(([value, label]) => el("option", { value: String(value), text: label, selected: value === item.value })))),
      item.hint ? el("small", { class: "muted", text: item.hint }) : null)), status);
  }
  privacy("defaults").then(paint).catch(error => root.replaceChildren(el("p", { class: "error", text: errorText(error) })));
  return el("div", {},
    el("p", { class: "muted", text: "What sites get until you choose for them. Cookies stay with the site that set them; Forget clears one site's cookies and data." }),
    root);
}

/** Sites keeping cookies or data on this Mac, with Forget. */
export function siteDataSettings() {
  const list = el("ul", { class: "list site-data-list", "aria-label": "Sites storing data" });
  const status = el("p", { class: "muted", role: "status" });
  const filter = el("input", { type: "search", placeholder: "Filter sites", "aria-label": "Filter sites storing data", hidden: true });
  let sites = [];
  const paint = () => {
    const words = filter.value.trim().toLowerCase();
    const shown = sites.filter(site => !words || site.host.includes(words)).slice(0, 200);
    list.replaceChildren(...shown.map(site => el("li", { class: "row", "data-host": site.host },
      el("span", { class: "grow" }, el("strong", { text: site.host }),
        el("span", { class: "muted", text: ` · ${[bytes(site.usage), site.cookies ? `${site.cookies} cookie${site.cookies === 1 ? "" : "s"}` : "", site.lastAccessed ? `used ${relativeTime(site.lastAccessed)}` : ""].filter(Boolean).join(" · ")}` })),
      el("button", { type: "button", class: "ghost", title: "Clear this site's cookies, storage and caches. History and permissions stay.", onclick: async () => {
        if (!confirm(`Forget ${site.host}? Its cookies, storage and caches are deleted, so you'll be signed out there. History and permissions stay.`)) return;
        try { await privacy("forgetSite", { host: site.host }); sites = sites.filter(other => other !== site); status.textContent = `Forgot ${site.host}.`; paint(); }
        catch (error) { status.textContent = errorText(error); }
      } }, "Forget…"))));
    if (!sites.length) list.replaceChildren(el("li", { class: "muted", text: "No site is storing data." }));
  };
  const show = el("button", { type: "button", class: "ghost", onclick: async () => {
    show.disabled = true;
    status.textContent = "Looking…";
    try { sites = await privacy("sitesWithData"); status.textContent = ""; filter.hidden = false; show.hidden = true; paint(); }
    catch (error) { status.textContent = errorText(error); show.disabled = false; }
  } }, "Show Sites Storing Data");
  return el("div", {}, show, filter, list, status);
}

/** Sites Lima won't open, with temporary exceptions from the Blocked page. */
export function blockedSiteSettings() {
  const area = el("textarea", { rows: 3, placeholder: "One site per line, like news.example.com", "aria-label": "Blocked sites" });
  const status = el("p", { class: "muted", role: "status" });
  const paint = state => {
    area.value = state.sites.join("\n");
    status.textContent = state.exceptions.length
      ? `Allowed for now: ${state.exceptions.map(item => `${item.site} until ${new Date(item.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`).join(", ")}.`
      : state.sites.length ? `${state.sites.length} site${state.sites.length === 1 ? "" : "s"} blocked.` : "";
  };
  const save = el("button", { type: "button", class: "ghost", onclick: async () => {
    try { paint(await privacy("setBlocked", { text: area.value })); } catch (error) { status.textContent = errorText(error); }
  } }, "Save");
  privacy("blocked").then(paint).catch(() => {});
  return el("div", {},
    el("p", { class: "muted", text: "Lima shows a Blocked page instead of these sites and their subdomains. From there you can allow one for 15 minutes or for the rest of the day." }),
    area, el("div", { class: "row" }, save), status);
}

/** Settings → Data & Backup: delete one kind of data at a time. */
export function dataDeletionSettings() {
  const list = el("ul", { class: "list data-categories", "aria-label": "Data Lima keeps" });
  const status = el("p", { class: "muted", role: "status" });
  const amount = row => [row.count ? `${row.count} ${row.count === 1 ? "item" : "items"}` : "", bytes(row.bytes)].filter(Boolean).join(" · ") || "Empty";
  async function draw() {
    const rows = await bridge.browser("browserData", { action: "categories" });
    list.replaceChildren(...rows.map(row => el("li", { class: "row", "data-category": row.id },
      el("span", { class: "grow" }, el("strong", { text: row.title }), el("span", { class: "muted", text: ` · ${amount(row)}` }), el("br"),
        el("small", { class: "muted", text: row.detail })),
      el("button", { type: "button", class: "ghost danger", "aria-label": `Delete ${row.title}`, disabled: row.count === 0 && !row.bytes, onclick: async () => {
        if (!confirm(`Delete ${row.title.toLowerCase()}? ${row.detail}`)) return;
        try {
          const result = await bridge.browser("browserData", { action: "delete", id: row.id });
          status.textContent = result?.backup ? `Deleted. A backup from just now is in the list above if you want them back.` : `Deleted ${row.title.toLowerCase()}.`;
          await draw();
        } catch (error) { status.textContent = errorText(error); }
      } }, "Delete…"))));
  }
  draw().catch(error => { status.textContent = errorText(error); });
  return el("div", {}, el("p", { class: "muted", text: "Each kind of data Lima keeps on this Mac. Delete one without touching the rest." }), list, status);
}

/** Settings → Privacy & Security → "What Lima has learned": the clearest
 * privacy screen on the Mac. The switch, four promises, each learned habit
 * in plain words with its evidence and Forget, the actions it learned from
 * with Undo on each, and Reset. All of it is read from LimaLearning's real
 * snapshot; nothing here is invented or sent anywhere. */
export function learningSettings() {
  const status = el("p", { class: "muted learning-status", role: "status" });
  const box = el("input", { type: "checkbox", id: "lima-learning-enabled" });
  const count = el("p", { class: "learning-count" });
  const habits = el("div", { class: "learning-habits" });
  const recent = el("div", { class: "learning-recent" });
  // What you taught Lima Search on purpose: kept and used whether or not
  // learning is on, so they're listed either way.
  const taught = el("div", { class: "learning-taught" });
  const reset = el("button", { type: "button", class: "ghost danger", disabled: true }, "Reset Everything It Learned…");
  let snapshot = null;
  const act = async (method, params, done) => {
    try { snapshot = await call(method, params); paint(); status.textContent = done; }
    catch (error) { status.textContent = errorText(error); }
  };
  function paint() {
    const view = learnedHabits(snapshot);
    const lessons = snapshot?.lessons ?? [];
    reset.disabled = !view.habits && !view.recent.length && !lessons.length;
    taught.replaceChildren(...(lessons.length ? [el("h3", { text: "What you taught Search" }),
      el("p", { class: "muted", text: "Results you put first, or said Not This to, from “Not what you're looking for?” in Lima Search. They work whether or not learning is on, until you forget them." }),
      el("ul", { class: "learning-items" }, lessons.map(lesson => el("li", { class: "learning-item", "data-lesson": String(lesson.id) },
        el("span", { class: "learning-words" }, el("span", { class: "learning-habit", text: lesson.text }), el("small", { class: "muted", text: relativeTime(lesson.at) })),
        el("button", { type: "button", class: "ghost", "aria-label": `Forget: ${lesson.text}`,
          onclick: () => act("learning.forget", { lesson: lesson.id }, `Forgot: ${lesson.text}.`) }, "Forget"))))] : []));
    count.replaceChildren(view.habits
      ? el("span", {}, el("strong", { text: `${view.habits} ${view.habits === 1 ? "habit" : "habits"}` }),
        ` learned from ${view.actions} ${view.actions === 1 ? "thing" : "things"} you did. All of it is below, and all of it stays on this Mac.`)
      : el("span", { text: box.checked ? "Nothing learned yet. File a tab or note, or choose a result in Lima Search, and it shows here."
        : "Lima hasn't learned anything. Turn this on and it starts with what you do from then on." }));
    habits.replaceChildren(...view.groups.map(group => el("section", { class: "learning-model", "data-model": group.id },
      el("h3", { text: group.title }),
      el("ul", { class: "learning-items" }, group.items.map(item => el("li", { class: "learning-item", "data-context": item.context, "data-label": item.label },
        el("span", { class: "learning-meter", title: `${Math.round(item.strength * 100)}% sure`, style: `--strength: ${item.strength}`, "aria-hidden": "true" }),
        el("span", { class: "learning-words" }, el("span", { class: "learning-habit", text: item.text }), el("small", { class: "muted", text: item.evidence })),
        el("button", { type: "button", class: "ghost", "aria-label": `Forget: ${item.text}`,
          onclick: () => act("learning.forget", { model: item.model, context: item.context, label: item.label }, `Forgot: ${item.text}.`) }, "Forget")))))));
    recent.replaceChildren(...(view.recent.length ? [el("h3", { text: "What it learned from, most recent first" }),
      el("ul", { class: "learning-items" }, view.recent.map(event => el("li", { class: "learning-item", "data-event": String(event.id) },
        el("span", { class: "learning-words" }, el("span", { text: event.summary }), el("small", { class: "muted", text: relativeTime(event.at) })),
        el("button", { type: "button", class: "ghost", "aria-label": `Undo: ${event.summary}`,
          onclick: () => act("learning.rollback", { id: event.id }, "Undone. Lima no longer learns from that.") }, "Undo"))))] : []));
  }
  const load = () => call("learning.snapshot").then(next => { snapshot = next; paint(); }).catch(error => { status.textContent = errorText(error); });
  box.addEventListener("change", async () => {
    try {
      await bridge.browser("browsingPrefs", { key: "learnFromOrganizing", value: box.checked });
      status.textContent = box.checked ? "On. Lima learns from what you do from now on."
        : "Off. Lima stops learning and stops using what it learned. What you taught Search keeps working. Reset deletes it all.";
      setTimeout(load, 300);
    } catch (error) { status.textContent = errorText(error); }
  });
  reset.addEventListener("click", () => {
    if (confirm("Reset what Lima learned? Everything it learned, and what you taught Search, is deleted. Your folders, notes and rules stay as they are.")) {
      act("learning.reset", {}, "Reset. Lima has forgotten everything it learned.");
    }
  });
  bridge.browser("browsingPrefs", {}).then(prefs => { box.checked = prefs?.learnFromOrganizing === true; load(); }).catch(load);
  const promise = (glyph, title, text) => el("li", {}, icon(glyph), el("span", {}, el("strong", { text: title }), el("small", { class: "muted", text })));
  return el("div", { class: "learning-settings" },
    el("label", { class: "row appearance-checkbox setting-check" }, box,
      el("span", {}, el("strong", { text: "Learn from how I organize" }),
        el("small", { class: "muted", text: "Lima learns where you file tabs and notes and what you choose, to place and rank things your way. Off until you turn it on." }))),
    el("ul", { class: "learning-promises" },
      promise("lock", "Only on this Mac", "Nothing is uploaded, and there's no generative AI or cloud."),
      promise("rule", "Only what you do on purpose", "Filing, choosing a result or command, bringing a page back."),
      promise("folder", "Your rules win", "Folder Rules come first. It never closes, moves or deletes anything by itself."),
      promise("eye-off", "Never private windows", "Nothing you do in a private window teaches it.")),
    el("h3", { class: "learning-heading", text: "What Lima has learned" }), count, habits, taught, recent,
    el("div", { class: "row learning-reset" }, reset), status);
}

/** Settings → Privacy → Ad blocking: uBlock Origin's, as you'd set it up
 * yourself (LimaAdBlock). Its own button beside the address turns it off
 * for a site; its dashboard has the lists and everything else. */
export function adBlockSettings() {
  const adBlock = change => bridge.browser("adBlock", change ?? {});
  const status = el("p", { class: "muted", role: "status" });
  // Disabled until uBlock Origin's state arrives, so it never shows off for a moment.
  const box = el("input", { type: "checkbox", id: "lima-adblock-enabled", disabled: true });
  const about = el("p", { class: "muted" });
  const open = el("button", { type: "button", class: "ghost", disabled: true, onclick: () => run({ open: true }, "") }, "Open uBlock Origin Settings");
  const paint = state => {
    box.checked = !!state.active;
    box.disabled = !state.installed;
    open.disabled = !state.active;
    about.textContent = state.installed
      ? `uBlock Origin ${state.version ?? ""} blocks ads and trackers. It keeps its own filter lists up to date.`
      : "uBlock Origin isn't installed. Add it from Firefox Add-ons to block ads and trackers.";
  };
  const run = async (change, done) => {
    status.textContent = "";
    try { paint(await adBlock(change)); status.textContent = done; } catch (error) { status.textContent = errorText(error); adBlock().then(paint).catch(() => {}); }
  };
  box.addEventListener("change", () => run({ enabled: box.checked }, box.checked ? "uBlock Origin is on." : "uBlock Origin is off. Pages load their ads again."));
  adBlock().then(paint).catch(error => { status.textContent = errorText(error); });
  return el("div", { class: "adblock-settings" },
    el("label", { class: "toggle" }, box, "Block ads and trackers with uBlock Origin"),
    el("p", { class: "muted", text: "If a site doesn't work, click uBlock Origin's button beside the address and turn it off for that site." }),
    el("div", { class: "row" }, open), about, status);
}

/** The page shown in place of a site you blocked. */
export function renderBlocked(app) {
  const params = new URLSearchParams(location.search);
  const site = params.get("site") ?? "";
  setPage("Blocked", "lock");
  const status = el("p", { class: "muted", role: "status" });
  // Blocked by a focus session: it says when the site opens again.
  const focusUntil = Number(params.get("focus")) || 0;
  if (focusUntil) {
    const at = new Date(focusUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    app.replaceChildren(el("main", { class: "page narrow blocked-page" },
      el("h1", {}, icon("clock"), ` You're focusing`),
      el("p", { class: "muted", text: `${site} opens again at ${at}, when your focus session ends.` }),
      el("div", { class: "row" },
        el("button", { type: "button", class: "primary", onclick: () => bridge.browser("blockedLeave", {}).catch(() => history.back()) }, "Go Back"),
        el("button", { type: "button", class: "ghost", onclick: async () => {
          try { await bridge.browser("blockedEndFocus", {}); } catch (error) { status.textContent = errorText(error); }
        } }, "End Focus Session")),
      status));
    return;
  }
  const allow = (data, label) => el("button", { type: "button", class: "ghost", onclick: async () => {
    try { await bridge.browser("blockedAllow", data); } catch (error) { status.textContent = errorText(error); }
  } }, label);
  app.replaceChildren(el("main", { class: "page narrow blocked-page" },
    el("h1", {}, icon("lock"), ` ${site} is blocked`),
    el("p", { class: "muted", text: "You asked Lima not to open this site. Change the list in Settings → Privacy & Security." }),
    el("div", { class: "row" },
      el("button", { type: "button", class: "primary", onclick: () => bridge.browser("blockedLeave", {}).catch(() => history.back()) }, "Go Back"),
      allow({ minutes: 15 }, "Allow for 15 Minutes"), allow({ today: true }, "Allow for Today")),
    status));
}
