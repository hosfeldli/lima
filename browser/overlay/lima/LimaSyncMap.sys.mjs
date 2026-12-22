/* Sync: its own window (chrome://lima/content/sync-map.xhtml), opened from
 * Settings → Sync, ⌘K and the app menu.
 *
 * Without sync, it walks you through turning it on: Turn On Sync on the
 * first Mac (a code), Join with that code on the next, then pick what syncs
 * (Everything, Just my containers, Just my notes and recipes, or each kind).
 *
 * With sync on, it's the map: a column per Mac with its containers, and a
 * line for each link. Only container to container: drag a container onto a
 * container on another Mac to link them; click a line or a container for
 * what it syncs with, to unlink it, or to let the two share sign-ins.
 * Everything you can drag you can also do from the panel on the right with
 * the keyboard. Turn Off Sync ends it on this Mac. What a link means is in
 * ui/sync-map.sys.mjs; LimaSync stores and applies it. */

import { OFF_BY_DEFAULT, SYNC_KINDS, syncStatusText } from "resource://lima/ui/sync-kinds.sys.mjs";
import { buildMap, linksText, presetOf, suggestions, SYNC_PRESETS, targetsFor } from "resource://lima/ui/sync-map.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaNotebookSync: "resource://lima/LimaNotebookSync.sys.mjs",
  LimaSync: "resource://lima/LimaSync.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const URL_ = "chrome://lima/content/sync-map.xhtml";
const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const DRAG_AFTER = 4;
const COLORS = new Set(["red", "orange", "yellow", "green", "turquoise", "blue", "purple", "pink"]);

const log = message => Services.console.logStringMessage(`[lima] sync map: ${message}`);
const call = (method, params) => lazy.LimaBridge.request(method, params);
const errorText = error => String(error?.message ?? error ?? "Something went wrong.").replace(/^Error: /, "");

let current = null;

class SyncWindow {
  constructor(win, opener) {
    this.win = win;
    this.opener = opener;
    this.doc = win.document;
    this.root = this.doc.getElementById("lima-sync-root");
    this.status = null;
    this.notebook = {};
    this.map = null;
    this.selected = null;
    this.sheet = false;
    this.message = "";
    this.confirm = null;
    this.confirmOff = false;
    this.busy = false;
  }

  h(tag, attrs = {}, ...children) {
    const node = this.doc.createElementNS(HTML, tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (name === "text") node.textContent = value;
      else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value === true ? "" : String(value));
    }
    node.append(...children.flat().filter(child => child != null && child !== false));
    return node;
  }

  start() {
    const root = this.doc.documentElement;
    root.setAttribute("lima-theme", lazy.LimaAppearance.theme());
    const unwatch = lazy.LimaAppearance.subscribe(theme => root.setAttribute("lima-theme", theme));
    const unlisten = lazy.LimaBridge.onEvent(({ event, data }) => {
      if (event === "sync.remote" && data?.what === "records") this.win.setTimeout(() => this.refresh(), 1200);
    });
    this.win.addEventListener("resize", () => this.drawLines());
    this.win.addEventListener("keydown", event => this.key(event));
    this.win.addEventListener("unload", () => { unwatch(); unlisten(); if (current === this) current = null; }, { once: true });
    this.root.append(this.h("p", { class: "sync-loading", text: "Loading…" }));
    return this.refresh();
  }

  key(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (this.drag) return this.endDrag(null);
      if (this.sheet || this.selected || this.confirm || this.confirmOff) {
        this.sheet = false; this.selected = null; this.confirm = null; this.confirmOff = false;
        return this.render();
      }
      this.win.close();
    } else if (event.metaKey && event.key === "w") {
      event.preventDefault();
      this.win.close();
    }
  }

  async refresh() {
    try {
      const [state, notebook] = await Promise.all([lazy.LimaSync.mapState(this.browserWindow()),
        call("notes.sync.status").catch(() => ({}))]);
      this.status = state.status;
      this.notebook = notebook ?? {};
      this.map = state.status.paired ? buildMap(state.macs, state.links, state.status.mac, state.mine) : null;
      if (this.selected && !this.stillThere(this.selected)) this.selected = null;
    } catch (error) {
      this.message = errorText(error);
    }
    this.render();
  }

  /** The browser window sync reads and changes: never a private one or Mini Lima. */
  browserWindow() {
    const usable = win => win && !win.closed && win.gBrowser && !win.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    if (usable(this.opener)) return this.opener;
    for (const win of Services.wm.getEnumerator("navigator:browser")) if (usable(win)) return win;
    return null;
  }

  stillThere(selected) {
    return selected.edge ? this.map?.edges.some(edge => edge.id === selected.edge) : this.map?.nodes.has(selected.node);
  }

  /** Runs one change, says what went wrong, and redraws. */
  async act(run, done = "") {
    if (this.busy) return;
    this.busy = true;
    this.message = "";
    this.root.setAttribute("busy", "true");
    try {
      const result = await run();
      this.message = typeof done === "function" ? done(result) : done;
    } catch (error) {
      this.message = errorText(error);
      log(this.message);
    } finally {
      this.busy = false;
      this.root.removeAttribute("busy");
    }
    await this.refresh();
  }

  render() {
    const status = this.status;
    const header = this.h("header", { class: "sync-header" },
      this.h("div", { class: "sync-title" }, this.h("h1", { text: "Sync" }),
        this.h("p", { class: "sync-status", role: "status", text: this.message || (status ? syncStatusText(status) : "") })),
      status?.paired ? this.h("div", { class: "sync-actions" },
        this.h("button", { type: "button", class: "sync-what", "aria-expanded": this.sheet ? "true" : "false", onclick: () => { this.sheet = !this.sheet; this.render(); } }, "What Syncs…"),
        this.h("button", { type: "button", class: "sync-now", onclick: () => this.act(() => lazy.LimaSync.syncNow(this.browserWindow()),
          result => `${result?.applied ?? 0} received, ${result?.sent ?? 0} sent.`) }, "Sync Now"),
        this.h("button", { type: "button", class: "sync-turn-off", onclick: () => { this.confirmOff = true; this.render(); } }, "Turn Off Sync…")) : null,
      this.confirmOff && status?.paired ? this.h("div", { class: "sync-confirm sync-off-confirm", role: "alert" },
        this.h("p", { text: "This Mac stops syncing and its copy leaves Lima's server. Your tabs, folders, notes and recipes here stay as they are, and your other Macs keep theirs. To sync again, turn it on and enter a code." }),
        this.h("button", { type: "button", class: "primary sync-confirm-off", onclick: () => this.act(async () => {
          this.confirmOff = false;
          this.sheet = false;
          this.selected = null;
          await lazy.LimaSync.turnOff();
        }, "Sync is off on this Mac.") }, "Turn Off Sync"),
        this.h("button", { type: "button", onclick: () => { this.confirmOff = false; this.render(); } }, "Cancel")) : null);
    const body = !status ? this.h("p", { class: "sync-loading", text: "Loading…" })
      : !status.available ? this.h("div", { class: "sync-setup" }, this.h("p", { text: "Sync isn't available on this Mac right now." }))
      : !status.paired ? this.setup()
      : this.h("div", { class: "sync-body" }, this.mapView(), this.inspector());
    this.root.replaceChildren(header, body, ...(this.sheet && status?.paired ? [this.whatSyncs()] : []));
    if (status?.paired) this.win.requestAnimationFrame(() => this.drawLines());
  }

  // MARK: Setting up

  setup() {
    const code = this.h("input", { type: "text", class: "sync-join-code", placeholder: "Code from your other Mac", "aria-label": "Sync code from your other Mac",
      autocomplete: "off", spellcheck: "false" });
    const join = () => this.act(async () => {
      if (!code.value.trim()) throw new Error("Type the code your other Mac shows.");
      await call("sync.pair", { code: code.value.trim() });
      this.sheet = true;
      await lazy.LimaSync.syncNow(this.browserWindow());
    }, "Joined. Choose what syncs.");
    code.addEventListener("keydown", event => { if (event.key === "Enter") join(); });
    return this.h("div", { class: "sync-setup" },
      this.h("h2", { text: "Sync your Macs" }),
      this.h("p", { class: "muted", text: "Your notes, recipes, settings and the containers you link, on each of your Macs. Your main sidebar stays on each Mac. Sealed on this Mac first: Lima's server can't read it." }),
      this.h("div", { class: "sync-choices" },
        this.h("section", { class: "sync-choice" },
          this.h("h3", { text: "Start here" }),
          this.h("p", { class: "muted", text: "On your first Mac. You'll get a code for the others." }),
          this.h("button", { type: "button", class: "primary sync-turn-on", onclick: () => this.act(async () => {
            await call("sync.pair", { code: "" });
            this.sheet = true;
          }, "Sync is on. Choose what syncs, then enter the code on your other Mac.") }, "Turn On Sync")),
        this.h("section", { class: "sync-choice" },
          this.h("h3", { text: "Join" }),
          this.h("p", { class: "muted", text: "Already on with another Mac? Type the code it shows in Sync." }),
          this.h("div", { class: "sync-join-row" }, code, this.h("button", { type: "button", class: "sync-join", onclick: join }, "Join")))));
  }

  /** What syncs: a ready-made choice, or a switch per kind. */
  whatSyncs() {
    const on = this.kindsOn();
    const kinds = SYNC_KINDS.map(kind => kind.id);
    const preset = presetOf(on, kinds);
    const presets = this.h("div", { class: "sync-presets", role: "radiogroup", "aria-label": "What syncs" },
      ...SYNC_PRESETS.map(item => this.h("button", { type: "button", role: "radio", class: "sync-preset", "data-preset": item.id,
        "aria-checked": item.id === preset ? "true" : "false", onclick: () => this.act(() => this.applyPreset(item), `${item.title}: done.`) },
      this.h("strong", { text: item.title }), this.h("small", { class: "muted", text: item.detail }))),
      this.h("span", { class: "sync-preset-custom", hidden: preset !== "custom", text: "Your own choice" }));
    const switches = this.h("div", { class: "sync-kinds" }, ...SYNC_KINDS.map(kind => {
      const input = this.h("input", { type: "checkbox", "data-kind": kind.id, checked: !!on[kind.id] });
      input.addEventListener("change", () => {
        if (kind.id === "cookies" && input.checked) { input.checked = false; this.confirm = { kind: "cookies" }; return this.render(); }
        this.act(() => this.setKind(kind.id, input.checked));
      });
      return this.h("label", { class: "sync-kind" }, input, this.h("span", {}, this.h("strong", { text: kind.title }), this.h("small", { class: "muted", text: kind.detail })));
    }));
    const close = () => { this.sheet = false; this.render(); };
    const scrim = this.h("div", { class: "sync-scrim" },
      this.h("section", { class: "sync-sheet", role: "dialog", "aria-modal": "true", "aria-label": "What syncs" },
        this.h("h2", { text: "What syncs" }), presets, this.confirmSignIns(), switches,
        this.h("div", { class: "sync-sheet-end" }, this.h("button", { type: "button", class: "primary sync-sheet-done", onclick: close }, "Done"))));
    scrim.addEventListener("click", event => { if (event.target === scrim) close(); });
    return scrim;
  }

  confirmSignIns() {
    if (!this.confirm) return null;
    return this.h("div", { class: "sync-confirm", role: "alert" },
      this.h("p", { text: "Your other Macs will be signed in wherever a linked container shares sign-ins, within seconds. Sealed on your Mac; Lima's server can't read it. The vault and private windows never share." }),
      this.h("button", { type: "button", class: "primary sync-confirm-cookies", onclick: () => this.act(async () => {
        const pending = this.confirm;
        this.confirm = null;
        await this.setKind("cookies", true);
        if (pending.edge) await lazy.LimaSync.setSignIns(this.browserWindow(), pending.edge, true);
      }) }, "Share Sign-ins"),
      this.h("button", { type: "button", onclick: () => { this.confirm = null; this.render(); } }, "Cancel"));
  }

  kindsOn() {
    const on = {};
    for (const kind of SYNC_KINDS) {
      on[kind.id] = kind.id === "notebook" ? !!this.notebook.enabled : this.status?.kinds?.[kind.id] ?? !OFF_BY_DEFAULT.includes(kind.id);
    }
    return on;
  }

  async setKind(kind, on) {
    if (kind === "notebook") {
      if (on) await lazy.LimaNotebookSync.enable(""); else await lazy.LimaNotebookSync.disable({});
      return;
    }
    await call("sync.setKind", { kind, on });
    if (on) await lazy.LimaSync.syncNow(this.browserWindow());
  }

  async applyPreset(preset) {
    const on = this.kindsOn();
    for (const kind of SYNC_KINDS) {
      if (kind.id === "cookies") continue;
      const want = preset.kinds.includes(kind.id);
      if (!!on[kind.id] !== want) await this.setKind(kind.id, want);
    }
  }

  // MARK: The map

  mapView() {
    const map = this.map;
    const tips = suggestions(map);
    const others = map.macs.filter(mac => !mac.me);
    const columns = map.macs.map(mac => this.column(mac));
    if (!others.length) {
      columns.push(this.h("section", { class: "sync-mac sync-mac-waiting", "aria-label": "Your other Mac" },
        this.h("h2", { text: "Your other Mac" }),
        this.h("p", { class: "muted", text: "Open Sync there (⌘K, Sync), choose Join and type:" }),
        this.h("p", { class: "sync-code" }, this.h("code", { text: this.status.code ?? "" }),
          this.h("button", { type: "button", onclick: () => this.copy(this.status.code) }, "Copy")),
        this.h("p", { class: "muted", text: "It appears here with its containers. Drag a container onto one of its containers to sync them." })));
    }
    this.board = this.h("div", { class: "sync-board", style: `--columns: ${columns.length}` }, ...columns);
    this.svg = this.doc.createElementNS(SVG, "svg");
    this.svg.setAttribute("class", "sync-lines");
    this.svg.setAttribute("aria-hidden", "true");
    this.board.prepend(this.svg);
    const scroller = this.h("div", { class: "sync-scroller" }, this.board);
    scroller.addEventListener("scroll", () => this.drawLines());
    return this.h("div", { class: "sync-map" },
      tips.length ? this.h("div", { class: "sync-tip" },
        this.h("span", { text: tips.length === 1 ? `${tips[0].name} is a container here and on ${tips[0].mac}.` : `${tips.length} containers have the same name on your other Macs.` }),
        this.h("button", { type: "button", class: "sync-link-same", onclick: () => this.act(async () => {
          for (const tip of tips) await lazy.LimaSync.connect(this.browserWindow(), tip.a, tip.b);
        }, tips.length === 1 ? "Linked." : "Linked them all.") }, tips.length === 1 ? "Link Them" : "Link All")) : null,
      scroller,
      this.h("p", { class: "sync-hint muted", text: "Drag a container onto a container on another Mac to sync them. Click a line to change it." }));
  }

  copy(text) {
    try {
      Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(String(text ?? ""));
      this.message = "Code copied.";
    } catch (error) { this.message = errorText(error); }
    this.render();
  }

  column(mac) {
    const section = (title, nodes) => nodes.length ? this.h("div", { class: "sync-group" },
      this.h("h3", { text: title }), ...nodes.map(node => this.nodeButton(node))) : null;
    return this.h("section", { class: "sync-mac", "data-mac": mac.id, "aria-label": mac.name },
      this.h("header", {},
        this.h("h2", { text: mac.name }),
        mac.me ? this.h("span", { class: "sync-tag", text: "This Mac" })
          : this.h("button", { type: "button", class: "sync-forget", title: `Take ${mac.name} off the map`, "aria-label": `Take ${mac.name} off the map`,
            onclick: () => this.act(() => lazy.LimaSync.forgetMac(this.browserWindow(), mac.id), `${mac.name} is off the map.`) }, "Remove")),
      section("Containers", mac.containers),
      !mac.containers.length ? this.h("p", { class: "muted", text: "No containers yet." }) : null);
  }

  nodeButton(node) {
    const linked = this.map.edges.some(edge => edge.a === node.id || edge.b === node.id);
    const selected = this.selected?.node === node.id;
    const dot = this.h("span", { class: "sync-dot", "data-color": COLORS.has(node.color) ? node.color : "grey" });
    const button = this.h("button", { type: "button", class: "sync-node", "data-node": node.id, "data-type": node.type,
      "aria-pressed": selected ? "true" : "false", "data-linked": linked ? "true" : "false",
      "aria-label": `Container ${node.name}: ${linksText(this.map, node.id)}` },
    dot, this.h("span", { class: "sync-name", text: node.name }));
    button.addEventListener("pointerdown", event => this.pointerDown(event, node));
    button.addEventListener("click", event => {
      if (this.dragged) { this.dragged = false; event.preventDefault(); return; }
      this.selected = selected ? null : { node: node.id };
      this.render();
    });
    return button;
  }

  // MARK: Lines

  anchor(id, toward) {
    const node = this.board?.querySelector(`[data-node="${CSS.escape(id)}"]`);
    if (!node) return null;
    const box = node.getBoundingClientRect(), base = this.board.getBoundingClientRect();
    const left = toward != null && toward < box.left + box.width / 2;
    return { x: (left ? box.left : box.right) - base.left, y: box.top + box.height / 2 - base.top };
  }

  curve(a, b) {
    const bend = Math.max(40, Math.abs(b.x - a.x) / 2);
    const out = b.x >= a.x ? 1 : -1;
    return `M ${a.x} ${a.y} C ${a.x + bend * out} ${a.y}, ${b.x - bend * out} ${b.y}, ${b.x} ${b.y}`;
  }

  drawLines() {
    if (!this.svg || !this.board?.isConnected) return;
    const base = this.board.getBoundingClientRect();
    this.svg.setAttribute("width", String(this.board.scrollWidth));
    this.svg.setAttribute("height", String(this.board.scrollHeight));
    this.svg.replaceChildren();
    for (const edge of this.map.edges) {
      const boxA = this.board.querySelector(`[data-node="${CSS.escape(edge.a)}"]`)?.getBoundingClientRect();
      const boxB = this.board.querySelector(`[data-node="${CSS.escape(edge.b)}"]`)?.getBoundingClientRect();
      if (!boxA || !boxB) continue;
      const a = this.anchor(edge.a, boxB.left + boxB.width / 2), b = this.anchor(edge.b, boxA.left + boxA.width / 2);
      const d = this.curve(a, b);
      const group = this.doc.createElementNS(SVG, "g");
      group.setAttribute("class", `sync-line by-${edge.by}${this.selected?.edge === edge.id ? " selected" : ""}${edge.cookies ? " cookies" : ""}`);
      group.setAttribute("data-edge", edge.id);
      for (const kind of ["hit", "stroke"]) {
        const path = this.doc.createElementNS(SVG, "path");
        path.setAttribute("d", d);
        path.setAttribute("class", kind);
        group.append(path);
      }
      if (edge.cookies) {
        const badge = this.doc.createElementNS(SVG, "circle");
        badge.setAttribute("cx", String((a.x + b.x) / 2));
        badge.setAttribute("cy", String((a.y + b.y) / 2));
        badge.setAttribute("r", "5");
        badge.setAttribute("class", "badge");
        group.append(badge);
      }
      group.addEventListener("click", () => { this.selected = { edge: edge.id }; this.render(); });
      this.svg.append(group);
    }
    if (this.drag?.to) {
      const path = this.doc.createElementNS(SVG, "path");
      const from = this.anchor(this.drag.node.id, this.drag.to.x + base.left);
      if (from) {
        path.setAttribute("d", this.curve(from, this.drag.to));
        path.setAttribute("class", "sync-drag-line");
        this.svg.append(path);
      }
    }
  }

  pointerDown(event, node) {
    if (event.button !== 0) return;
    this.drag = { node, x: event.clientX, y: event.clientY, moving: false, pointer: event.pointerId, target: event.currentTarget };
    const move = moved => this.pointerMove(moved);
    const up = released => {
      this.win.removeEventListener("pointermove", move);
      this.win.removeEventListener("pointerup", up);
      this.endDrag(released);
    };
    this.win.addEventListener("pointermove", move);
    this.win.addEventListener("pointerup", up);
  }

  pointerMove(event) {
    const drag = this.drag;
    if (!drag) return;
    if (!drag.moving) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_AFTER) return;
      drag.moving = true;
      this.root.setAttribute("dragging", "true");
      for (const target of targetsFor(this.map, drag.node.id)) {
        const button = this.board.querySelector(`[data-node="${CSS.escape(target.node.id)}"]`);
        button?.setAttribute("data-drop", target.linked ? "linked" : target.problem ? "blocked" : "ok");
        if (target.problem) button?.setAttribute("title", target.problem);
      }
    }
    const base = this.board.getBoundingClientRect();
    drag.to = { x: event.clientX - base.left, y: event.clientY - base.top };
    this.drawLines();
  }

  endDrag(event) {
    const drag = this.drag;
    this.drag = null;
    this.root.removeAttribute("dragging");
    for (const button of this.board?.querySelectorAll("[data-drop]") ?? []) { button.removeAttribute("data-drop"); button.removeAttribute("title"); }
    if (!drag?.moving) { this.drawLines(); return; }
    this.dragged = true;
    this.win.setTimeout(() => { this.dragged = false; }, 0);
    // The node the pointer was released on (nothing captures it), else whatever is under it.
    const over = event?.target?.closest?.(".sync-node") ?? (event ? this.doc.elementFromPoint(event.clientX, event.clientY)?.closest?.(".sync-node") : null);
    const target = over && targetsFor(this.map, drag.node.id).find(item => item.node.id === over.dataset.node);
    if (!target) { this.drawLines(); return; }
    if (target.problem || target.linked) {
      this.message = target.problem ?? "Those already sync.";
      this.render();
      return;
    }
    this.selected = { node: drag.node.id };
    this.act(() => lazy.LimaSync.connect(this.browserWindow(), drag.node.id, target.node.id), `${drag.node.name} and ${target.node.name} sync now.`);
  }

  // MARK: The panel

  inspector() {
    const map = this.map;
    const panel = this.h("aside", { class: "sync-inspector", "aria-label": "Selected" });
    if (this.selected?.edge) {
      const edge = map.edges.find(item => item.id === this.selected.edge);
      if (edge) panel.append(...this.edgePanel(edge));
    } else if (this.selected?.node) {
      const node = map.nodes.get(this.selected.node);
      if (node) panel.append(...this.nodePanel(node));
    }
    if (!panel.childNodes.length) {
      panel.append(this.h("h2", { text: "How it works" }),
        this.h("p", { class: "muted", text: "Drag a container onto a container on another Mac: their folders and tabs sync, nested and in order, each Mac's in its own container." }),
        this.h("p", { class: "muted", text: "A container stays on its Mac until you link it. Pinned tabs, folders and the Shelf outside containers stay on each Mac." }),
        this.h("p", { class: "muted", text: "Click a container or a line to change it. The vault never syncs." }));
    }
    return panel;
  }

  macName(id) {
    return this.map.macs.find(mac => mac.id === id)?.name ?? "another Mac";
  }

  describe(node) {
    return `Container on ${this.map.macs.find(mac => mac.id === node.mac)?.me ? "this Mac" : this.macName(node.mac)}`;
  }

  edgeRow(edge, from) {
    const other = this.map.nodes.get(edge.a === from ? edge.b : edge.a);
    return this.h("li", { class: "sync-link" },
      this.h("button", { type: "button", class: "link", onclick: () => { this.selected = { edge: edge.id }; this.render(); } },
        `${other.name} on ${this.macName(other.mac)}`),
      this.h("small", { class: "muted", text: edge.cookies ? "Linked, with sign-ins" : "Linked" }),
      this.h("button", { type: "button", class: "sync-disconnect", onclick: () => this.act(() => lazy.LimaSync.disconnect(this.browserWindow(), edge.id), "They no longer sync.") }, "Disconnect"));
  }

  nodePanel(node) {
    const edges = this.map.edges.filter(edge => edge.a === node.id || edge.b === node.id);
    const targets = targetsFor(this.map, node.id).filter(target => !target.linked);
    const byMac = new Map();
    for (const target of targets) {
      if (!byMac.has(target.node.mac)) byMac.set(target.node.mac, []);
      byMac.get(target.node.mac).push(target);
    }
    return [
      this.h("h2", { text: node.name }),
      this.h("p", { class: "muted", text: this.describe(node) }),
      this.h("h3", { text: "Syncs with" }),
      edges.length ? this.h("ul", { class: "sync-links" }, ...edges.map(edge => this.edgeRow(edge, node.id)))
        : this.h("p", { class: "muted", text: "Only on its Mac. Link it to a container on another Mac to sync its folders and tabs." }),
      byMac.size ? this.h("h3", { text: "Connect to" }) : null,
      ...[...byMac].map(([mac, list]) => this.h("div", { class: "sync-targets", "aria-label": this.macName(mac) },
        this.h("small", { class: "muted", text: this.macName(mac) }),
        ...list.map(target => this.h("button", { type: "button", class: "sync-target", "data-target": target.node.id, disabled: !!target.problem,
          title: target.problem ?? "", onclick: () => this.act(() => lazy.LimaSync.connect(this.browserWindow(), node.id, target.node.id),
            `${node.name} and ${target.node.name} sync now.`) }, target.node.name)))),
    ];
  }

  edgePanel(edge) {
    const a = this.map.nodes.get(edge.a), b = this.map.nodes.get(edge.b);
    const cookiesOn = !!this.status?.kinds?.cookies;
    const signIns = this.h("input", { type: "checkbox", class: "sync-sign-ins", checked: edge.cookies });
    signIns.addEventListener("change", () => {
      if (signIns.checked && !cookiesOn) { signIns.checked = false; this.confirm = { kind: "cookies", edge: edge.id }; return this.render(); }
      this.act(() => lazy.LimaSync.setSignIns(this.browserWindow(), edge.id, signIns.checked), signIns.checked ? "They share sign-ins." : "Sign-ins stay on each Mac.");
    });
    return [
      this.h("h2", { text: `${a.name} ↔ ${b.name}` }),
      this.h("p", { class: "muted", text: `${this.describe(a)}, with ${b.name} on ${this.macName(b.mac)}.` }),
      this.h("p", { text: "Their folders and tabs sync, nested and in order, each Mac's in its own container." }),
      this.h("label", { class: "sync-kind" }, signIns, this.h("span", {}, this.h("strong", { text: "Share sign-ins" }),
        this.h("small", { class: "muted", text: "Their cookies, sealed, within seconds. Never the vault or private windows." }))),
      this.confirmSignIns(),
      this.h("div", { class: "sync-panel-end" },
        this.h("button", { type: "button", class: "sync-disconnect", onclick: () => this.act(() => lazy.LimaSync.disconnect(this.browserWindow(), edge.id), "They no longer sync.") }, "Disconnect")),
    ];
  }
}

export const LimaSyncMap = {
  /** Opens Sync (or brings it forward). */
  async open(opener = null) {
    if (current && !current.win.closed) {
      current.win.focus();
      return current;
    }
    const features = "chrome,dialog=no,titlebar,close,resizable,minimizable,centerscreen,width=1040,height=700";
    const win = Services.ww.openWindow(opener, URL_, "_blank", features, null);
    if (win.document.readyState !== "complete" || win.document.documentURI !== URL_) {
      await new Promise(resolve => win.addEventListener("load", resolve, { once: true }));
    }
    current = new SyncWindow(win, opener);
    await current.start();
    return current;
  },

  /** The open window, for tests. */
  get view() {
    return current && !current.win.closed ? current : null;
  },
};
