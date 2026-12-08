/* Firefox's and Zen's settings as cards in Lima's Settings, in Lima's
 * controls: a switch, a menu, a number, a text field or a colour, with the
 * same one-line description everywhere. Which card and group each sits in,
 * and whether it's behind Advanced, comes from browser-settings.sys.mjs.
 * LimaParent's `browserSetting` and `browserSettingAction` read and change
 * them; nothing else can. */
import { BROWSER_ACTIONS, BROWSER_SETTINGS } from "./browser-settings.sys.mjs";
import { bridge, el, errorText } from "./lib.js";

const LOCKED = "Lima keeps this setting as it is.";

function described(setting) {
  return el("span", { class: "grow browser-setting-text" }, el("span", { text: setting.title }),
    el("small", { class: "muted", text: setting.description }));
}

/** One control. Returns { node, paint(state) }. */
function control(setting, status) {
  const save = async value => {
    try {
      const state = await bridge.browser("browserSetting", { id: setting.id, value });
      paint(state);
      status.textContent = "";
    } catch (error) { status.textContent = `${setting.title}: ${errorText(error)}`; }
  };
  let input;
  let node;
  if (setting.type === "bool") {
    input = el("input", { type: "checkbox", onchange: () => save(input.checked) });
    node = el("label", { class: "toggle browser-setting", "data-setting": setting.id }, input, described(setting));
  } else {
    if (setting.type === "choice") {
      input = el("select", { "aria-label": setting.title, onchange: () => save(input.value) },
        setting.choices.map(([value, label]) => el("option", { value: String(value), text: label })));
    } else if (setting.type === "int") {
      input = el("input", { type: "number", min: setting.min, max: setting.max, step: 1, class: "browser-setting-number", "aria-label": setting.title,
        onchange: () => save(Number(input.value)) });
    } else if (setting.type === "color") {
      input = el("input", { type: "color", "aria-label": setting.title, onchange: () => save(input.value) });
    } else {
      input = el("input", { type: "text", "aria-label": setting.title, placeholder: setting.default || "", spellcheck: "false",
        onchange: () => save(input.value) });
    }
    node = el("label", { class: "row browser-setting", "data-setting": setting.id }, described(setting), input,
      setting.unit ? el("span", { class: "muted", text: setting.unit }) : null);
  }
  function paint(state) {
    if (!state) return;
    if (setting.type === "bool") input.checked = !!state.value;
    else if (document.activeElement !== input) input.value = String(state.value ?? "");
    input.disabled = !!state.locked;
    node.title = state.locked ? LOCKED : "";
  }
  return { node, paint };
}

/** A picker or a button for a setting that isn't one preference. */
function actionControl(action, status) {
  const note = el("small", { class: "muted" });
  const text = el("span", { class: "grow browser-setting-text" }, el("span", { text: action.title }), el("small", { class: "muted", text: action.description }), note);
  const run = async (change = null, value = undefined) => {
    try {
      const result = await bridge.browser("browserSettingAction", { id: action.id, change, value });
      paint(result);
      status.textContent = "";
    } catch (error) { status.textContent = `${action.title}: ${errorText(error)}`; }
  };
  const button = (label, change) => el("button", { type: "button", class: "ghost", onclick: () => run(change) }, label);
  let select = null;
  const controls = {
    defaultBrowser: () => [button("Make Lima the Default", "set")],
    downloadFolder: () => [button("Choose…", "pick")],
    defaultZoom: () => [select = el("select", { "aria-label": action.title, onchange: () => run("set", Number(select.value)) })],
    searchEngine: () => [select = el("select", { "aria-label": action.title, onchange: () => run("set", select.value) })],
    privateSearchEngine: () => [select = el("select", { "aria-label": action.title, onchange: () => run("set", select.value) })],
    savedLogins: () => [button("Open…", "open")],
    certificates: () => [button("View Certificates…", "open")],
    securityDevices: () => [button("Open…", "open")],
    syncAccount: () => [button("Sign In…", "signIn"), button("Manage Account…", "manage")],
  }[action.action]?.() ?? [];
  const node = el("div", { class: "row browser-setting", "data-setting": action.id }, text, ...controls);
  function paint(result) {
    if (!result) return;
    note.textContent = result.label ?? "";
    note.hidden = !result.label;
    if (select && result.choices) {
      select.replaceChildren(...result.choices.map(([value, label]) => el("option", { value: String(value), text: label })));
      select.value = String(result.value ?? "");
    }
    if (action.action === "defaultBrowser") controls[0].hidden = !!result.value;
    if (action.action === "syncAccount") { controls[0].hidden = !!result.value; controls[1].hidden = !result.value; }
  }
  run();
  return node;
}

/** The cards for one Settings group: { cards, advanced } (each a list of
 * [title, node]). Values load once for the whole group. */
export function browserSettingCards(section) {
  const items = [...BROWSER_SETTINGS.filter(setting => setting.section === section).map(setting => ({ setting })),
    ...BROWSER_ACTIONS.filter(action => action.section === section).map(action => ({ action }))];
  const status = el("p", { class: "muted browser-settings-status", role: "status" });
  const painters = new Map();
  const groups = { cards: new Map(), advanced: new Map() };
  for (const item of items) {
    const entry = item.setting ?? item.action;
    const target = groups[entry.advanced ? "advanced" : "cards"];
    if (!target.has(entry.card)) target.set(entry.card, []);
    if (item.setting) {
      const made = control(item.setting, status);
      painters.set(item.setting.id, made.paint);
      target.get(entry.card).push(made.node);
    } else target.get(entry.card).push(actionControl(item.action, status));
  }
  if (painters.size) {
    bridge.browser("browserSetting", { section }).then(states => {
      for (const state of states ?? []) painters.get(state.id)?.(state);
    }).catch(error => { status.textContent = errorText(error); });
  }
  const list = map => [...map].map(([title, nodes]) => [title, nodes]);
  const cards = list(groups.cards);
  const advanced = list(groups.advanced);
  // One status line for the group, under its first card.
  (cards[0] ?? advanced[0])?.[1].push(status);
  return { cards, advanced };
}
