/* Settings for containers (LimaContainerRules, through the "containers"
 * browser request): Settings → Browsing → Containers has each container's
 * account label, toolbar tint and protections, the site rules and the apps
 * whose links open in a container, and moving the setup to another Mac;
 * Settings → Data has what each container stores, site by site. */
import { bridge, el, errorText } from "./lib.js";

const askContainers = payload => bridge.browser("containers", payload);

const CONTAINER_SELECTS = [
  ["adblock", "Ad blocking", [["standard", "uBlock Origin (as everywhere)"], ["strict", "Also block everything from other sites"]]],
  ["tracking", "Tracking protection", [["standard", "Standard (as everywhere)"], ["strict", "Strict: no cross-site cookies, trackers blocked"]]],
  ["dns", "Secure DNS", [["default", "As everywhere"], ["increased", "Increased: DNS over HTTPS when it works"], ["max", "Max: DNS over HTTPS only"], ["off", "Off: your network's DNS"]]],
];

function containerBytes(count) {
  if (!count) return "";
  const units = ["bytes", "KB", "MB", "GB"];
  let value = count, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${unit ? value.toFixed(value < 10 ? 1 : 0) : value} ${units[unit]}`;
}

/** Settings → Browsing → Containers. */
export function containerSettings() {
  const root = el("div", { class: "container-settings" });
  const status = el("p", { class: "muted", role: "status" });
  const run = async payload => {
    try { paint(await askContainers(payload)); status.textContent = ""; } catch (error) { status.textContent = errorText(error); }
  };
  function containerCard(item) {
    const { settings } = item;
    const save = patch => run({ action: "settings", id: item.id, settings: patch });
    const label = el("input", { type: "text", value: settings.label, placeholder: "Account, like alice@work.com", maxlength: "40",
      "aria-label": `Label for ${item.name}` });
    label.addEventListener("change", () => save({ label: label.value }));
    const box = (key, text) => {
      const input = el("input", { type: "checkbox", checked: settings[key] });
      input.addEventListener("change", () => save({ [key]: input.checked }));
      return el("label", { class: "toggle" }, input, text);
    };
    const choose = ([key, text, options]) => {
      const select = el("select", { "aria-label": `${text} for ${item.name}` }, options.map(([value, name]) => el("option", { value, text: name })));
      select.value = settings[key];
      select.addEventListener("change", () => save({ [key]: select.value }));
      return el("label", { class: "row" }, el("span", { class: "grow", text }), select);
    };
    const proxy = el("input", { type: "text", placeholder: "socks5://127.0.0.1:9050", value: settings.proxyText ?? "", "aria-label": `Proxy for ${item.name}` });
    proxy.addEventListener("change", () => save({ proxy: proxy.value.trim() || null }));
    return el("details", { class: "container-card", "data-container": String(item.id) },
      el("summary", {}, el("span", { class: "container-swatch", "data-color": item.color }), item.vault ? `${item.name} (vault)` : item.name),
      el("label", { class: "row" }, el("span", { class: "grow", text: "Label on its chip" }), label),
      box("tint", "Tint the toolbar in its colour"),
      box("forget", "Forget sites when their last tab here closes"),
      ...CONTAINER_SELECTS.map(choose),
      el("label", { class: "row" }, el("span", { class: "grow", text: "Proxy" }), proxy),
      el("p", { class: "muted", text: "uBlock Origin blocks ads in every container the same way; it can't tell containers apart, so its per-site switch applies everywhere. The stricter choices here are Lima's own and apply only to this container." }));
  }
  function paint(state) {
    if (!state?.containers) return;
    const lists = state.containers.map(item => ({ ...item, settings: { ...item.settings,
      proxyText: item.settings.proxy ? `${item.settings.proxy.type === "socks" ? "socks5" : item.settings.proxy.type}://${item.settings.proxy.host}:${item.settings.proxy.port}` : "" } }));
    const option = (id, name) => el("option", { value: String(id), text: name });
    const place = el("input", { type: "text", placeholder: "github.com, *.google.com or github.com/team", "aria-label": "Site" });
    const into = el("select", { "aria-label": "Container" }, lists.map(item => option(item.id, item.name)));
    const add = el("button", { type: "button", onclick: () => run({ action: "addRule", place: place.value, id: Number(into.value) }) }, "Add Rule");
    const rules = el("div", { class: "container-rules" }, state.rules.map(rule => el("div", { class: "row" },
      el("span", { class: "grow", text: `${rule.label} → ${lists.find(item => item.id === rule.container)?.name ?? "a container"}` }),
      el("button", { class: "ghost", type: "button", onclick: () => run({ action: "removeRule", host: rule.host, kind: rule.kind, path: rule.path }) }, "Remove"))));
    const apps = el("div", { class: "container-apps" }, Object.entries(state.apps).map(([bundleId, rule]) => el("div", { class: "row" },
      el("span", { class: "grow", text: `Links from ${rule.name} open in ${lists.find(item => item.id === rule.container)?.name ?? "a container"}` }),
      el("button", { class: "ghost", type: "button", onclick: () => run({ action: "appRule", bundleId, id: 0 }) }, "Remove"))));
    if (state.previousApp && !state.apps[state.previousApp.bundleId] && lists.length) {
      const pick = el("select", { "aria-label": `Container for links from ${state.previousApp.name}` }, lists.map(item => option(item.id, item.name)));
      apps.append(el("div", { class: "row" }, el("span", { class: "grow muted", text: `Links from ${state.previousApp.name}:` }), pick,
        el("button", { class: "ghost", type: "button", onclick: () => run({ action: "appRule", bundleId: state.previousApp.bundleId, name: state.previousApp.name, id: Number(pick.value) }) }, "Open in Container")));
    }
    const file = el("input", { type: "file", accept: "application/json,.json", hidden: true, "aria-label": "Container setup file" });
    file.addEventListener("change", async () => {
      const chosen = file.files?.[0];
      if (!chosen) return;
      try {
        const done = await askContainers({ action: "import", setup: await chosen.text() });
        status.textContent = `${done.created} made, ${done.updated} updated, ${done.rules} rules.`;
        paint(await askContainers({}));
      } catch (error) { status.textContent = errorText(error); }
      file.value = "";
    });
    const exportButton = el("button", { class: "ghost", type: "button", onclick: async () => {
      try {
        const setup = await askContainers({ action: "export" });
        const link = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(setup, null, 2)], { type: "application/json" })), download: "Lima Containers.json" });
        link.click();
        URL.revokeObjectURL(link.href);
      } catch (error) { status.textContent = errorText(error); }
    } }, "Export Setup…");
    root.replaceChildren(
      lists.length ? el("div", { class: "container-list" }, lists.map(containerCard))
        : el("p", { class: "muted", text: "No containers yet. Make one with ＋ → New Container in the sidebar." }),
      el("h3", { text: "Always open in a container" }),
      el("p", { class: "muted", text: "Links, addresses you type, Lima Search and links from other apps to these sites open in their container. The site panel (the icon at the end of the address) has the same choice for the page you're on." }),
      rules, lists.length ? el("div", { class: "row" }, place, into, add) : null,
      el("h3", { text: "Links from apps" }), apps,
      el("div", { class: "row" }, exportButton, el("button", { class: "ghost", type: "button", onclick: () => file.click() }, "Import Setup…"), file),
      el("p", { class: "muted", text: "The setup is names, colours, labels, these settings and rules. It never includes cookies, sign-ins or passwords." }),
      status);
  }
  askContainers({}).then(paint).catch(error => { status.textContent = errorText(error); root.replaceChildren(status); });
  root.append(status);
  return root;
}

/** Settings → Data: what each container keeps, by site, with Clear. The
 * card (made by `card(title, node)`) shows only once you have a container. */
export function containerStorage(card) {
  const root = el("div", { class: "container-storage" });
  const holder = card("Storage by container", root);
  holder.hidden = true;
  const paint = state => {
    const groups = (state?.containers ?? []).filter(item => item.sites.length || item.id);
    holder.hidden = !groups.some(item => item.id);
    root.replaceChildren(...groups.map(item => el("details", { class: "container-card", "data-container": String(item.id) },
      el("summary", {}, el("span", { class: "container-swatch", "data-color": item.color ?? "" }),
        `${item.name} · ${item.sites.length} ${item.sites.length === 1 ? "site" : "sites"}`),
      item.sites.length ? el("div", {}, item.sites.slice(0, 200).map(site => el("div", { class: "row" },
        el("span", { class: "grow", text: site.site }),
        el("span", { class: "muted", text: [containerBytes(site.bytes), site.cookies ? `${site.cookies} cookie${site.cookies === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ") }),
        el("button", { class: "ghost", type: "button", "aria-label": `Clear ${site.site} in ${item.name}`,
          onclick: () => { if (confirm(`Clear ${site.site} in ${item.name}? You're signed out of it there; other containers keep theirs.`)) askContainers({ action: "clearSite", id: item.id, site: site.site }).then(paint).catch(error => alert(errorText(error))); } }, "Clear"))))
        : el("p", { class: "muted", text: "Nothing stored." }))));
  };
  askContainers({ action: "storage" }).then(paint).catch(() => {});
  return holder;
}
