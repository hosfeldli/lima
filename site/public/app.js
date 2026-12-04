// lima.liamhosfeld.com: the live release details from the signed update
// feed, a "send to my Mac" fallback off the Mac, and the story: one Lima
// window and one drawing of what Lima has learned. On wide screens they stay
// pinned while the chapters scroll past; on narrow screens and under Reduce
// Motion every chapter gets its own copy, drawn at that chapter's state.
// The drawing follows the shape of Lima's learning.snapshot: contexts joined
// to labels, each with a strength of 1 − e^(−weight/2); one action adds 1.
(() => {
  "use strict";
  const FEED = "https://storage.googleapis.com/lima-updates-940267100054/stable/latest.json";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  /* Release: the version, date and size from the signed update feed. */
  fetch(FEED, { cache: "no-store" })
    .then(response => (response.ok ? response.json() : Promise.reject(response.status)))
    .then(feed => {
      if (!/^\d+\.\d+\.\d+$/.test(feed.version)) throw new Error("unexpected feed");
      const date = new Date(feed.publishedAt);
      const when = isNaN(date) ? "" : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
      const release = $("#release");
      if (release && document.documentElement.dataset.platform !== "other") {
        release.textContent = `Version ${feed.version}${when ? `, ${when}` : ""} · Free and open source · No account · Apple Silicon · macOS 14 or later`;
      }
      for (const node of $$("[data-version]")) node.textContent = `Version ${feed.version}`;
      for (const node of $$("[data-version-plain]")) node.textContent = `${feed.version}${when ? ` (${when})` : ""}`;
      if (Number.isFinite(feed.bytes)) for (const node of $$("[data-size]")) node.textContent = `${Math.round(feed.bytes / 1e6)} MB`;
      for (const node of $$("[data-sums]")) { node.href = FEED.replace(/latest\.json$/, `${feed.version}/SHA256SUMS`); node.hidden = false; }
      for (const node of $$("[data-notes]")) node.href = `https://github.com/hosfeldli/lima/releases/tag/v${feed.version}`;
    })
    .catch(() => { /* The download still works: /download/mac always points at the newest build. */ });

  /* Not on a Mac: the download buttons offer to send the link to one. */
  const mac = /Macintosh|Mac OS X/.test(navigator.userAgent) && navigator.maxTouchPoints < 2;
  if (!mac) {
    document.documentElement.dataset.platform = "other";
    for (const note of $$("[data-platform-note]")) note.textContent = "Lima is for Macs with Apple Silicon. Send yourself the link.";
    for (const link of $$("[data-download]")) {
      const label = [...link.childNodes].find(node => node.nodeType === 3 && node.textContent.trim());
      if (label) label.textContent = "Send to my Mac";
      link.addEventListener("click", async event => {
        event.preventDefault();
        const url = `${location.origin}/`;
        try {
          if (navigator.share) await navigator.share({ title: "Lima for Mac", url });
          else { await navigator.clipboard.writeText(url); if (label) label.textContent = "Link copied"; }
        } catch {}
      });
    }
  }

  /* The top bar gains its hairline once the page scrolls. */
  const bar = $(".topbar");
  if (bar) {
    const mark = () => bar.toggleAttribute("data-scrolled", scrollY > 8);
    addEventListener("scroll", mark, { passive: true });
    mark();
  }

  const story = $("[data-story]");
  const stageEl = $("[data-stage]");
  if (!story || !stageEl) return;

  const reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
  const wideQuery = matchMedia("(min-width: 1240px) and (min-height: 600px)");
  let reduced = reducedQuery.matches;

  /* ── Sample data ──────────────────────────────────────────────────── */
  // id: [title, favicon class, letter or #icon]
  const TABS = {
    fares: ["Three fares to Lisbon · Flyaway", "f-fly", "F"],
    guide: ["Four days in Lisbon · Lisbon Guide", "f-guide", "L"],
    lofi: ["lo-fi beats to study to", "f-yt", "#i-play"],
    lofi2: ["lo-fi beats to study to", "f-yt", "#i-play"],
    stay: ["Alfama flat with a view · Stays", "f-stay", "S"],
    stay2: ["Alfama flat with a view · Stays", "f-stay", "S"],
    pr: ["Pull request #214 · lima", "f-gh", "G"],
    issue: ["Issue #198: sidebar scroll", "f-gh", "G"],
    natayt: ["How to make pastéis de nata", "f-yt", "#i-play"],
    wx: ["Weather · Lisbon", "f-wx", "#i-sun"],
    pasta: ["Chicken pasta bake · Weekday Baker", "f-wkb", "W"],
    news: ["Markets close higher · The Ledger", "f-ledger", "L"],
    blank1: ["New Tab", "f-blank", "#i-plus"],
    blank2: ["New Tab", "f-blank", "#i-plus"],
    sheetpan: ["Sheet-pan chicken thighs · Weekday Baker", "f-wkb", "W"],
    creamy: ["Creamy chicken pasta · Bake Book", "f-bake", "B"],
    tiles: ["Terracotta floor tiles · Tile House", "f-tile", "T"],
    quotes: ["Cabinet quotes · Joinery Co.", "f-join", "J"],
    meet: ["Design review · Meet", "f-meet", "M"],
    nb: ["Lisbon fares · Notebook", "f-lima", "#i-note"],
    rw: ["Browsing Rewind", "f-lima", "#i-history"],
    set: ["Settings", "f-lima", "#i-gear"],
  };
  const FOLDERS = { cooking: { label: "Cooking" }, kitchen: { label: "Kitchen", rule: true } };

  // The drawing: one band per kind of thing Lima learns, in the order the
  // snapshot lists them, as the story reaches each.
  const BANDS = [
    { title: "Where you file tabs", ins: ["wb", "chicken", "pasta", "bake", "tile"], outs: ["cooking", "kitchen"] },
    { title: "What you pick in Search", ins: ["nata"], outs: ["tarts"] },
    { title: "Commands you run", ins: ["cam"], outs: ["camera"] },
    { title: "Where notes go", ins: ["lisbon", "fares"], outs: ["travel", "tag"] },
    { title: "Pages you bring back", ins: ["flyaway", "guide"], outs: ["back"] },
    { title: "Tabs you come back to", ins: ["github", "ledger"], outs: ["revisit"] },
  ];
  const LABELS = {
    wb: "weekdaybaker", chicken: "chicken", pasta: "pasta", bake: "bake", tile: "tilehouse",
    cooking: "Cooking", kitchen: "Kitchen", nata: "nata", tarts: "Custard tarts",
    cam: "cam", camera: "Camera", lisbon: "lisbon", fares: "fares", travel: "Travel", tag: "#lisbon",
    flyaway: "flyaway", guide: "lisbonguide", back: "brought back", github: "github.com", ledger: "theledger",
    revisit: "come back to", claude: "Claude", priv: "Private window",
  };
  const RULES = new Set(["tile>kitchen"]);
  // Kinds the story hasn't reached yet: drawn faint, as pencil.
  const FAINT = .34;
  const SMALL = .6;

  /* ── The chapters ─────────────────────────────────────────────────── */
  const K0 = [["cooking", []], ["kitchen", ["quotes"]]];
  const K2 = [["cooking", ["pasta"]], ["kitchen", ["quotes"]]];
  const K3 = [["cooking", ["pasta", "sheetpan", "creamy"]], ["kitchen", ["quotes", "tiles"]]];
  const GROUPS = [["Lisbon trip", ["guide", "stay", "wx"]], ["YouTube", ["lofi", "natayt"]], ["GitHub", ["pr", "issue"]]];
  const W2 = { "wb>cooking": .39, "chicken>cooking": .39, "pasta>cooking": .39, "bake>cooking": .39 };
  const W5 = { ...W2, "nata>tarts": .63 };
  const W6 = { ...W5, "cam>camera": .78 };
  const W7 = { ...W6, "lisbon>travel": .63, "fares>travel": .39, "lisbon>tag": .63 };
  const W8 = { ...W7, "flyaway>back": .63, "guide>back": .39 };
  const W9 = { ...W8, "github>revisit": .78 };
  const LATE = ["meet", "pr", "set"];

  const S3pre = {
    scene: ["fares"], focus: "sidebar",
    sb: { kept: K2, temp: ["fares", "news", "sheetpan", "creamy", "tiles", ...GROUPS], current: "fares" },
    net: { bands: 1, w: W2 },
  };
  const STEPS = [
    { scene: ["fares"], focus: "sidebar", broomCall: true,
      sb: { kept: K0, temp: ["fares", "guide", "lofi", "stay", "lofi2", "pr", "blank1", "pasta", "natayt", "issue", "wx", "stay2", "blank2", "news"], current: "fares" },
      net: { bands: 1, w: {} } },
    { scene: ["fares"], focus: "sidebar", working: true,
      sb: { kept: K0, temp: ["fares", "pasta", "news", ...GROUPS], current: "fares", drag: "pasta" },
      toast: { title: "7 tabs in 3 groups", detail: "4 tabs closed", undo: 0 },
      net: { bands: 1, w: {} } },
    { scene: ["fares"], focus: "sidebar",
      sb: { kept: K2, temp: ["fares", "news", ...GROUPS], current: "fares", flash: ["pasta"] },
      net: { bands: 1, w: W2, learn: Object.keys(W2) } },
    { scene: ["fares"], focus: "sidebar", working: true, via: S3pre,
      sb: { kept: K3, temp: ["fares", "news", ...GROUPS], current: "fares", flash: ["sheetpan", "creamy", "tiles"], ruleFired: true },
      toast: { title: "1 filed by rules", detail: "2 filed the way you do", undo: "3u" },
      net: { bands: 1, w: W2, fire: ["tile>kitchen", "wb>cooking", "chicken>cooking", "chicken>cooking", "pasta>cooking"] } },
    { scene: ["fares"], focus: "sidebar",
      sb: { kept: K3, temp: ["fares"], current: "fares", lock: ["fares"] },
      toast: { title: "8 tabs cleared", detail: "", undo: 3 },
      net: { bands: 1, w: W2 } },
    { scene: ["fares", "search"], focus: "page",
      sb: { kept: K3, temp: ["fares"], fold: true, current: "fares" },
      net: { bands: 2, w: W5, learn: ["nata>tarts"] } },
    { scene: ["fares", "cmd"], focus: "page",
      sb: { kept: K3, temp: ["fares"], fold: true, current: "fares" },
      net: { bands: 3, w: W6, learn: ["cam>camera"] } },
    { scene: ["note"], focus: "page",
      sb: { kept: K3, temp: ["fares", "nb"], fold: true, current: "nb" },
      net: { bands: 4, w: W7, learn: ["lisbon>travel", "fares>travel", "lisbon>tag"] } },
    { scene: ["rewind"], focus: "page",
      sb: { kept: K3, temp: ["fares", "nb", "rw"], fold: true, current: "rw" },
      net: { bands: 5, w: W8, learn: ["flyaway>back", "guide>back"] } },
    { scene: ["call"], focus: "sidebar", call: true,
      sb: { kept: K3, temp: ["meet", "fares", "guide", "pr", "news"], fold: true, current: "meet", lock: ["meet"], unloaded: ["fares", "guide", "news"] },
      net: { bands: 6, w: W9, learn: ["github>revisit"] } },
    { scene: ["apps"], focus: "page", call: true,
      sb: { kept: K3, temp: LATE, fold: true, current: "set" },
      net: { bands: 6, w: W9, boundary: true, out: ["claude"] } },
    { scene: ["privacy"], focus: "page", call: true,
      sb: { kept: K3, temp: LATE, fold: true, current: "set" },
      net: { bands: 6, w: W9, boundary: true, out: ["claude", "priv"] } },
  ];
  // What a toast's Undo or a button in a scene leads to. Undoing a Cleanup
  // that filed tabs the way you do is a correction: their lines lose what
  // those tabs gave them (−1 each), so only "bake" is left.
  const EXTRA = {
    "3u": { ...S3pre, toast: null, net: { bands: 1, w: { "bake>cooking": .39 } } },
    restored: { scene: ["rewind"], focus: "sidebar",
      sb: { kept: K3, temp: ["fares", "nb", "rw", "guide", "stay", "pr", "natayt"], fold: true, current: "rw", flash: ["guide", "stay", "pr", "natayt"] },
      net: { bands: 5, w: { ...W8, "flyaway>back": .78, "guide>back": .63 }, fire: ["flyaway>back", "guide>back"] } },
  };

  /* ── The drawing ──────────────────────────────────────────────────── */
  const palette = {};
  const readPalette = () => {
    const css = getComputedStyle(document.documentElement);
    for (const name of ["fg", "secondary", "muted", "signal", "signal-ink", "border", "paper", "surface", "bg"]) palette[name] = css.getPropertyValue(`--${name}`).trim() || "#888";
  };
  readPalette();
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
  const nets = new Set();

  const bezier = (p, t) => {
    const u = 1 - t;
    return [u * u * u * p[0] + 3 * u * u * t * p[2] + 3 * u * t * t * p[4] + t * t * t * p[6],
      u * u * u * p[1] + 3 * u * u * t * p[3] + 3 * u * t * t * p[5] + t * t * t * p[7]];
  };
  const ease = t => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

  class Net {
    constructor(canvas, countEl, wordEl) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.countEl = countEl;
      this.wordEl = wordEl;
      this.nodes = new Map();
      this.edges = new Map();
      this.bands = BANDS.map(() => ({ a: 0, ta: 1, o: 0, to: 0, y: 0, ty: 0, h: 0, th: 0, x: 0, tx: 0, w: 0, tw: 0 }));
      this.box = { a: 0, ta: 0 };
      this.pulses = [];
      this.spec = { bands: 1, w: {} };
      this.weights = {};
      this.W = 0; this.H = 0;
      for (const id of Object.keys(LABELS)) this.nodes.set(id, { id, x: 0, y: 0, tx: 0, ty: 0, a: 0, ta: 0, lit: 0 });
      BANDS.forEach((band, b) => {
        for (const from of band.ins) for (const to of band.outs) {
          const id = `${from}>${to}`;
          this.edges.set(id, { id, from, to, band: b, rule: RULES.has(id), s: 0, ts: 0, drawn: 1, a: 0, ta: 0 });
        }
      });
      for (const id of ["claude>", "priv>"]) this.edges.set(id, { id, from: id.slice(0, -1), to: null, blocked: true, s: 0, ts: 0, drawn: 1, a: 0, ta: 0 });
      new ResizeObserver(() => this.resize()).observe(canvas);
      nets.add(this);
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = Math.min(2, devicePixelRatio || 1);
      this.W = rect.width; this.H = rect.height; this.dpr = dpr;
      this.canvas.width = Math.round(rect.width * dpr);
      this.canvas.height = Math.round(rect.height * dpr);
      this.layout(true);
      this.draw();
    }

    set(spec, animate) {
      this.spec = spec;
      this.weights = { ...spec.w };
      const now = performance.now();
      BANDS.forEach((band, b) => {
        const on = b < spec.bands;
        this.bands[b].to = on ? 1 : 0;
        for (const id of [...band.ins, ...band.outs]) this.nodes.get(id).ta = on ? 1 : FAINT;
      });
      for (const id of ["claude", "priv"]) this.nodes.get(id).ta = spec.out?.includes(id) ? 1 : 0;
      this.box.ta = spec.boundary ? 1 : 0;
      for (const edge of this.edges.values()) {
        const on = edge.blocked ? spec.out?.includes(edge.from) : edge.band < spec.bands;
        edge.ta = on ? 1 : edge.blocked ? 0 : FAINT;
        edge.ts = edge.blocked ? (on ? 1 : 0) : edge.rule ? 1 : (this.weights[edge.id] ?? 0);
      }
      this.pulses = [];
      // Under Reduce Motion (or a still board) the lines a chapter used or
      // taught keep a fixed mark instead of a pulse.
      this.marked = new Set(animate && !reduced ? [] : [...(spec.fire ?? []), ...(spec.learn ?? [])]);
      if (animate && !reduced) {
        (spec.learn ?? []).forEach((id, i) => {
          const edge = this.edges.get(id);
          edge.s = 0; edge.drawn = 0; edge.delay = now + i * 150;
          this.pulses.push({ edge, start: now + i * 150, dur: 700 });
        });
        (spec.fire ?? []).forEach((id, i) => {
          const edge = this.edges.get(id);
          this.pulses.push({ edge, start: now + (edge.rule ? 0 : 220 + i * 100), dur: 650 });
        });
      }
      this.count();
      this.layout(!animate || reduced);
      if (!animate || reduced) this.settle();
      this.kick();
    }

    forget(id) {
      if (id === "*") for (const key of Object.keys(this.weights)) this.weights[key] = 0;
      else this.weights[id] = 0;
      for (const edge of this.edges.values()) if (!edge.rule && !edge.blocked) edge.ts = this.weights[edge.id] ?? 0;
      this.count();
      if (reduced) this.settle();
      this.kick();
    }

    count() {
      let n = 0;
      for (const edge of this.edges.values()) if (!edge.rule && !edge.blocked && edge.drawn >= 1 && (edge.ts > 0 || edge.s > .12)) n++;
      if (n === this.shownCount) return;
      this.shownCount = n;
      if (this.countEl) this.countEl.textContent = String(n);
      if (this.wordEl) this.wordEl.textContent = n === 1 ? "association" : "associations";
    }

    settle() {
      for (const node of this.nodes.values()) { node.a = node.ta; node.x = node.tx; node.y = node.ty; node.lit = 0; }
      for (const edge of this.edges.values()) { edge.a = edge.ta; edge.s = edge.ts; edge.drawn = 1; }
      for (const band of this.bands) { band.a = band.ta; band.o = band.to; band.y = band.ty; band.h = band.th; band.x = band.tx; band.w = band.tw; }
      this.box.a = this.box.ta;
      this.pulses = [];
    }

    /* Where everything sits: bands stacked down a tall sheet, or side by
     * side along a wide one (phones), contexts on one side, labels on the other. */
    layout(snap) {
      const { W, H } = this;
      if (!W || !H) return;
      const shown = BANDS.map((band, b) => b < this.spec.bands);
      const outs = this.spec.out ?? [];
      this.wide = W > H * 1.25;
      if (!this.wide) {
        const pad = 10, reserve = outs.length ? 66 : 0;
        let title = 24, gap = -3;
        const rows = BANDS.reduce((sum, band, b) => sum + Math.max(band.ins.length, band.outs.length) * (shown[b] ? 1 : SMALL), 0);
        let room = H - pad * 2 - BANDS.length * (title + 6) - (BANDS.length - 1) * gap - reserve - 6;
        let rowH = room / Math.max(rows, 1);
        if (rowH < 18) { title = 19; gap = -3; room = H - pad * 2 - BANDS.length * (title + 6) - (BANDS.length - 1) * gap - reserve - 6; rowH = room / Math.max(rows, 1); }
        rowH = Math.max(13, Math.min(34, rowH));
        const xIn = Math.round(W * .4), xOut = Math.round(W * .64);
        let y = pad;
        BANDS.forEach((band, b) => {
          const record = this.bands[b];
          const n = Math.max(band.ins.length, band.outs.length);
          const r = shown[b] ? rowH : rowH * SMALL;
          const h = title + n * r + 6;
          record.tx = 2; record.tw = W - 4; record.ty = y; record.th = h;
          const place = (ids, x) => ids.forEach((id, i) => {
            const node = this.nodes.get(id);
            node.tx = x; node.ty = y + title + (n - ids.length) * r / 2 + (i + .5) * r;
          });
          place(band.ins, xIn); place(band.outs, xOut);
          y += h + gap;
        });
        this.boxRect = [1, pad - 6, W - 2, y - gap - pad + 12];
        const oy = this.boxRect[1] + this.boxRect[3] + 40;
        const claude = this.nodes.get("claude"), priv = this.nodes.get("priv");
        claude.tx = Math.round(W * .26); claude.ty = oy;
        priv.tx = Math.round(W * .72); priv.ty = oy;
      } else {
        const pad = 8, reserve = outs.length ? 74 : 0, gap = 8;
        const slots = BANDS.map(band => Math.max(band.ins.length, band.outs.length));
        const total = slots.reduce((sum, n, b) => sum + (shown[b] ? n : .45), 0);
        const unit = Math.min(64, (W - pad * 2 - reserve - (BANDS.length - 1) * gap) / Math.max(total, 1));
        const yIn = Math.round(H * .44), yOut = Math.round(H * .74);
        let x = pad;
        BANDS.forEach((band, b) => {
          const record = this.bands[b];
          const w = (shown[b] ? slots[b] : .45) * unit;
          record.tx = x; record.tw = w; record.ty = 4; record.th = H - 8;
          const place = (ids, y) => ids.forEach((id, i) => {
            const node = this.nodes.get(id);
            node.tx = x + (slots[b] - ids.length) * unit / 2 + (i + .5) * unit - 4; node.ty = y;
          });
          place(band.ins, yIn); place(band.outs, yOut);
          x += w + gap;
        });
        this.boxRect = [2, 2, x - gap - 2 + 6, H - 4];
        const claude = this.nodes.get("claude"), priv = this.nodes.get("priv");
        claude.tx = W - 34; claude.ty = yIn;
        priv.tx = W - 34; priv.ty = yOut;
      }
      for (const node of this.nodes.values()) if (snap || node.a < .02) { node.x = node.tx; node.y = node.ty; }
      for (const band of this.bands) if (snap || band.a < .02 || band.h === 0) { band.x = band.tx; band.w = band.tw; band.h = band.th; band.y = band.ty; }
    }

    kick() {
      if (this.running) return;
      this.running = true;
      this.last = performance.now();
      const tick = now => {
        const dt = Math.min(64, now - this.last);
        this.last = now;
        const busy = this.step(now, dt);
        this.draw(now);
        if (busy) requestAnimationFrame(tick);
        else this.running = false;
      };
      requestAnimationFrame(tick);
    }

    step(now, dt) {
      const fast = 1 - Math.exp(-dt / 120), slow = 1 - Math.exp(-dt / 320);
      let busy = false;
      const near = (a, b) => Math.abs(a - b) < .003;
      for (const node of this.nodes.values()) {
        node.a += (node.ta - node.a) * fast;
        node.x += (node.tx - node.x) * fast;
        node.y += (node.ty - node.y) * fast;
        node.lit *= Math.exp(-dt / 700);
        if (!near(node.a, node.ta) || Math.abs(node.x - node.tx) > .2 || Math.abs(node.y - node.ty) > .2 || node.lit > .01) busy = true;
      }
      for (const band of this.bands) {
        band.a += (band.ta - band.a) * fast;
        band.o += (band.to - band.o) * fast;
        if (!near(band.o, band.to)) busy = true;
        for (const k of ["x", "y", "w", "h"]) band[k] += (band[`t${k}`] - band[k]) * fast;
        if (!near(band.a, band.ta) || Math.abs(band.y - band.ty) > .2 || Math.abs(band.h - band.th) > .2) busy = true;
      }
      this.box.a += (this.box.ta - this.box.a) * fast;
      if (!near(this.box.a, this.box.ta)) busy = true;
      for (const edge of this.edges.values()) {
        edge.a += (edge.ta - edge.a) * fast;
        if (edge.drawn < 1) {
          if (now >= (edge.delay ?? 0)) edge.drawn = Math.min(1, edge.drawn + dt / 700);
          busy = true;
        }
        if (edge.drawn > .05 || edge.ts < edge.s) edge.s += (edge.ts - edge.s) * slow;
        if (!near(edge.a, edge.ta) || !near(edge.s, edge.ts)) busy = true;
      }
      this.pulses = this.pulses.filter(pulse => {
        if (now < pulse.start + pulse.dur) return true;
        const target = this.nodes.get(pulse.edge.to);
        if (target) target.lit = 1;
        return false;
      });
      if (this.pulses.length) busy = true;
      return busy;
    }

    path(edge) {
      const a = this.nodes.get(edge.from), b = edge.to ? this.nodes.get(edge.to) : null;
      if (edge.blocked) {
        const [bx, by, bw, bh] = this.boxRect;
        if (this.wide) return [a.x - 6, a.y, a.x - 16, a.y, bx + bw + 14, a.y, bx + bw + 3, a.y];
        return [a.x, a.y - 6, a.x, a.y - 16, a.x, by + bh + 14, a.x, by + bh + 3];
      }
      if (this.wide) {
        const dy = (b.y - a.y) * .5;
        return [a.x, a.y + 5, a.x, a.y + 5 + dy, b.x, b.y - 5 - dy, b.x, b.y - 5];
      }
      const dx = (b.x - a.x) * .5;
      return [a.x + 5, a.y, a.x + 5 + dx, a.y, b.x - 5 - dx, b.y, b.x - 5, b.y];
    }

    stroke(points, upTo) {
      const { ctx } = this;
      ctx.beginPath();
      const n = 28;
      for (let i = 0; i <= n; i++) {
        const t = (i / n) * upTo;
        const [x, y] = bezier(points, t);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }

    fit(text, max) {
      const { ctx } = this;
      if (ctx.measureText(text).width <= max) return text;
      let cut = text;
      while (cut.length > 3 && ctx.measureText(`${cut}…`).width > max) cut = cut.slice(0, -1);
      return `${cut}…`;
    }

    draw(now = performance.now()) {
      const { ctx, W, H } = this;
      if (!W || !H) return;
      const P = palette;
      this.count();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Each kind of learning is a sheet of tracing vellum laid on the drawing,
      // square-cornered, with registration ticks; kinds not reached yet are
      // pencilled in faintly beneath.
      this.bands.forEach((band, b) => {
        if (band.a < .01) return;
        const x = band.x + (b % 2 ? 5 : 0) + .5, y = band.y + .5, w = band.w - 6, h = band.h - 1;
        ctx.globalAlpha = band.a * (.25 + .4 * band.o);
        ctx.fillStyle = P.surface;
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = band.a * (.45 + .55 * band.o);
        ctx.strokeStyle = band.o > .5 ? P.border : P.muted;
        ctx.lineWidth = 1;
        if (band.o < .5) ctx.setLineDash([3, 4]);
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
        ctx.strokeStyle = P.muted;
        ctx.beginPath();
        for (const [cx, cy] of [[x, y], [x + w, y + h]]) { ctx.moveTo(cx - 5, cy); ctx.lineTo(cx + 5, cy); ctx.moveTo(cx, cy - 5); ctx.lineTo(cx, cy + 5); }
        ctx.stroke();
        if (!this.wide) {
          ctx.globalAlpha = band.a * (.6 + .4 * band.o);
          ctx.fillStyle = band.o > .5 ? P.secondary : P.muted;
          ctx.font = `600 10.5px ${FONT}`;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(BANDS[b].title, x + 9, y + 12);
        }
      });

      // The line around this Mac: what's outside it can't reach in.
      if (this.box.a > .01 && this.boxRect) {
        const [x, y, w, h] = this.boxRect;
        ctx.globalAlpha = this.box.a;
        ctx.strokeStyle = P.fg;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.roundRect(x + .5, y + .5, w - 1, h - 1, 10);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = `650 10.5px ${FONT}`;
        const label = "This Mac";
        const tw = ctx.measureText(label).width;
        const lx = this.wide ? x + w - tw - 14 : x + w - tw - 16, ly = this.wide ? y + h : y + h;
        ctx.fillStyle = P.paper;
        ctx.fillRect(lx - 5, ly - 7, tw + 10, 14);
        ctx.fillStyle = P.fg;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(label, lx, ly);
      }

      const visible = edge => edge.a > .01 && this.nodes.get(edge.from).a > .01 && (!edge.to || this.nodes.get(edge.to).a > .01);

      // Ghost lines: associations that don't exist (yet), drawn on purpose.
      ctx.setLineDash([2, 4]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = P.muted;
      for (const edge of this.edges.values()) {
        if (edge.rule || edge.blocked || !visible(edge)) continue;
        const alpha = edge.a * .7 * Math.max(0, 1 - edge.s * 3);
        if (alpha < .01) continue;
        ctx.globalAlpha = alpha;
        this.stroke(this.path(edge), 1);
      }
      ctx.setLineDash([]);

      // Folder Rules: straight ink, above anything learned.
      for (const edge of this.edges.values()) {
        if (!edge.rule || !visible(edge)) continue;
        ctx.globalAlpha = edge.a;
        ctx.strokeStyle = P.fg;
        ctx.lineWidth = 1.6;
        const a = this.nodes.get(edge.from), b = this.nodes.get(edge.to);
        ctx.beginPath();
        if (this.wide) { ctx.moveTo(a.x, a.y + 5); ctx.lineTo(b.x, b.y - 5); } else { ctx.moveTo(a.x + 5, a.y); ctx.lineTo(b.x - 5, b.y); }
        ctx.stroke();
        ctx.fillStyle = P.fg;
        ctx.font = `600 9.5px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        const mx = a.x + (b.x - a.x) * .55, my = a.y + (b.y - a.y) * .55;
        ctx.fillStyle = P.fg;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText("rule", mx + 4, my + 9);
      }

      // Blocked: a connected app or a private window, stopped at the line.
      for (const edge of this.edges.values()) {
        if (!edge.blocked || !visible(edge) || !this.boxRect) continue;
        const p = this.path(edge);
        ctx.globalAlpha = edge.a * this.box.a;
        ctx.strokeStyle = P.muted;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        this.stroke(p, 1);
        ctx.setLineDash([]);
        ctx.strokeStyle = P.fg;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        if (this.wide) { ctx.moveTo(p[6] + 2, p[7] - 6); ctx.lineTo(p[6] + 2, p[7] + 6); } else { ctx.moveTo(p[6] - 6, p[7] + 2); ctx.lineTo(p[6] + 6, p[7] + 2); }
        ctx.stroke();
      }

      // What Lima learned: lime lines, as heavy as they are strong.
      ctx.strokeStyle = P.signal;
      for (const edge of this.edges.values()) {
        if (edge.rule || edge.blocked || !visible(edge) || edge.s < .004) continue;
        ctx.globalAlpha = edge.a * (.4 + .6 * Math.min(1, edge.s * 1.3));
        ctx.lineWidth = 1 + 5 * edge.s;
        this.stroke(this.path(edge), ease(edge.drawn));
      }

      // A pulse runs along each line as it's taught or used.
      for (const pulse of this.pulses) {
        const t = (now - pulse.start) / pulse.dur;
        if (t < 0 || t > 1) continue;
        const p = this.path(pulse.edge);
        const k = ease(t);
        ctx.globalAlpha = .45;
        ctx.strokeStyle = pulse.edge.rule ? P.fg : P.signal;
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let i = 0; i <= 8; i++) {
          const [x, y] = bezier(p, Math.max(0, k - .16 + (i / 8) * .16));
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.stroke();
        const [x, y] = bezier(p, k);
        ctx.globalAlpha = 1;
        ctx.fillStyle = pulse.edge.rule ? P.fg : P["signal-ink"];
        ctx.beginPath();
        ctx.arc(x, y, 3.4, 0, Math.PI * 2);
        ctx.fill();
      }

      // Still marks for the lines this chapter used or taught (Reduce Motion).
      for (const id of this.marked ?? []) {
        const edge = this.edges.get(id);
        if (!edge || !visible(edge)) continue;
        const p = this.path(edge);
        ctx.globalAlpha = edge.a;
        ctx.strokeStyle = edge.rule ? P.fg : P.signal;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(p[6] + (this.wide ? 0 : 5), p[7] + (this.wide ? 5 : 0), 8, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Nodes and their labels.
      const learnedFrom = new Set(), learnedTo = new Set();
      for (const edge of this.edges.values()) if (!edge.rule && !edge.blocked && edge.s > .05 && edge.drawn > .95) { learnedFrom.add(edge.from); learnedTo.add(edge.to); }
      const inputs = new Set(BANDS.flatMap(band => band.ins));
      for (const node of this.nodes.values()) {
        if (node.a < .01) continue;
        const outsider = node.id === "claude" || node.id === "priv";
        const isIn = inputs.has(node.id) || outsider;
        const on = learnedFrom.has(node.id) || learnedTo.has(node.id);
        ctx.globalAlpha = node.a;
        if (node.lit > .02) {
          ctx.strokeStyle = P.signal;
          ctx.globalAlpha = node.a * node.lit;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(node.x, node.y, 5 + 8 * (1 - node.lit), 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = node.a;
        }
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = outsider ? P.muted : on ? P["signal-ink"] : P.fg;
        ctx.fillStyle = on ? P.signal : P.paper;
        ctx.beginPath();
        if (isIn) ctx.arc(node.x, node.y, 3.8, 0, Math.PI * 2);
        else ctx.roundRect(node.x - 4.2, node.y - 4.2, 8.4, 8.4, 2);
        ctx.fill();
        ctx.stroke();

        const pencil = node.ta < 1 && !outsider;
        ctx.fillStyle = outsider || pencil ? P.muted : on ? P.fg : P.secondary;
        if (pencil) ctx.globalAlpha = Math.max(node.a, .85 * Math.min(1, node.a / FAINT));
        ctx.font = `${on && !isIn ? 650 : 550} ${this.wide || W < 250 ? 10 : 11}px ${FONT}`;
        ctx.textBaseline = "middle";
        if (outsider) {
          ctx.textAlign = "center";
          ctx.fillText(LABELS[node.id], node.x, node.y + (this.wide ? 16 : 15));
        } else if (!this.wide) {
          if (isIn) { ctx.textAlign = "right"; ctx.fillText(this.fit(LABELS[node.id], node.x - 14), node.x - 9, node.y); }
          else { ctx.textAlign = "left"; ctx.fillText(this.fit(LABELS[node.id], W - node.x - 14), node.x + 9, node.y); }
        } else {
          ctx.save();
          ctx.translate(node.x, node.y);
          ctx.rotate(isIn ? -.75 : .75);
          ctx.textAlign = "left";
          ctx.fillText(this.fit(LABELS[node.id], isIn ? node.y / .7 - 12 : (H - node.y) / .7 - 10), 8, 0);
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  /* ── The window ───────────────────────────────────────────────────── */
  const NS = "http://www.w3.org/2000/svg";
  const icon = (href, cls = "icon") => {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", cls);
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(NS, "use");
    use.setAttribute("href", href);
    svg.append(use);
    return svg;
  };
  const span = (cls, text) => {
    const node = document.createElement("span");
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  const rowsFor = sb => {
    const kept = [], temp = [];
    for (const [id, kids] of sb.kept) {
      kept.push({ key: `f:${id}`, type: "folder", id, count: kids.length, folded: sb.fold });
      if (!sb.fold) for (const kid of kids) kept.push({ key: `t:${kid}`, type: "tab", id: kid, in: true });
    }
    for (const item of sb.temp) {
      if (typeof item === "string") temp.push({ key: `t:${item}`, type: "tab", id: item });
      else {
        temp.push({ key: `g:${item[0]}`, type: "grp", label: item[0], count: item[1].length });
        for (const kid of item[1]) temp.push({ key: `t:${kid}`, type: "tab", id: kid, in: true });
      }
    }
    return { kept, temp };
  };

  const paint = (el, row, sb) => {
    el.replaceChildren();
    el.className = `row${row.in ? " in" : ""}${row.type === "folder" ? " folder" : ""}${row.type === "grp" ? " grp" : ""}${row.id && row.id === sb.current ? " current" : ""}`;
    el.dataset.key = row.key;
    for (const flag of ["unloaded", "lock", "drag", "target", "folded", "flash", "filed"]) el.removeAttribute(`data-${flag}`);
    if (row.type === "tab") {
      const [title, fav, mark] = TABS[row.id];
      const favicon = span(`fav ${fav}`);
      if (mark.startsWith("#")) favicon.append(icon(mark)); else favicon.textContent = mark;
      favicon.setAttribute("aria-hidden", "true");
      el.append(favicon, span("title", title));
      if (sb.lock?.includes(row.id)) { el.append(icon("#i-lock", "icon lock")); el.dataset.lock = ""; }
      if (sb.unloaded?.includes(row.id)) el.dataset.unloaded = "";
      if (sb.drag === row.id) el.dataset.drag = "";
    } else {
      const folder = row.type === "folder" ? FOLDERS[row.id] : null;
      el.append(icon("#i-chevron", "icon chev"), icon("#i-folder"), span("title", folder ? folder.label : row.label));
      if (folder?.rule) { const dot = span("rule-dot"); dot.title = "Has a Folder Rule"; el.append(dot); }
      if (row.count) el.append(span("count", String(row.count)));
      if (row.folded) el.dataset.folded = "";
    }
  };

  class Board {
    constructor(root, index) {
      this.root = root;
      this.index = index;
      this.win = $(".win", root);
      this.zones = { kept: $('[data-zone="kept"]', root), temp: $('[data-zone="temp"]', root) };
      this.toast = $(".toast", root);
      this.call = $("[data-call]", root);
      this.broom = $(".tool.broom", root);
      this.annot = $(".annot", root);
      this.scenes = $$("[data-scene]", root);
      this.net = new Net($(".net", root), $("[data-count]", root), $("[data-count-word]", root));
      this.spec = null;
      this.step = -1;
      root.addEventListener("click", event => {
        const button = event.target.closest("[data-act]");
        if (button && root.contains(button)) act(this, button.dataset.act, button);
      });
      this.drag();
      new ResizeObserver(() => this.leader()).observe(this.win);
    }

    show(spec, { animate = false, enter = true } = {}) {
      const motion = animate && !reduced;
      const head = $(".sb-head", this.win);
      const before = motion ? new Map($$(".row", this.win).map(el => [el.dataset.key, el.getBoundingClientRect()])) : null;
      const zoneOf = motion ? new Map($$(".row", this.win).map(el => [el.dataset.key, el.parentElement])) : null;
      const headWas = motion ? head.getBoundingClientRect() : null;
      const winRect = this.win.getBoundingClientRect();
      const want = rowsFor(spec.sb);
      const existing = new Map($$(".row", this.win).filter(el => !el.classList.contains("ghost-row")).map(el => [el.dataset.key, el]));
      const used = new Set();
      for (const zone of ["kept", "temp"]) {
        for (const row of want[zone]) {
          const el = existing.get(row.key) ?? document.createElement("li");
          paint(el, row, spec.sb);
          this.zones[zone].append(el);
          used.add(row.key);
        }
      }
      for (const [key, el] of existing) {
        if (used.has(key)) continue;
        const was = before?.get(key);
        if (was && motion) {
          const ghost = el.cloneNode(true);
          ghost.classList.add("ghost-row");
          Object.assign(ghost.style, { position: "absolute", left: `${was.left - winRect.left}px`, top: `${was.top - winRect.top}px`, width: `${was.width}px`, margin: "0", pointerEvents: "none", fontSize: "13px" });
          this.win.append(ghost);
          ghost.animate([{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: "0 -8px" }], { duration: 170, easing: "cubic-bezier(.5, 0, .75, .2)", fill: "forwards" }).finished.then(() => ghost.remove(), () => ghost.remove());
        }
        el.remove();
      }
      if (motion) {
        for (const el of $$(".row", this.win)) {
          if (el.classList.contains("ghost-row")) continue;
          const was = before.get(el.dataset.key);
          if (!was) {
            el.animate([{ opacity: 0, translate: "0 6px" }, { opacity: 1, translate: "0 0" }], { duration: 200, delay: 180, easing: "cubic-bezier(.2, .8, .25, 1)", fill: "backwards" });
            continue;
          }
          const now = el.getBoundingClientRect();
          const dx = was.left - now.left, dy = was.top - now.top;
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
          el.classList.add("moving");
          if (zoneOf.get(el.dataset.key) !== el.parentElement) el.classList.add("crossing");
          this.win.dataset.moving = "";
          clearTimeout(this.movingTimer);
          this.movingTimer = setTimeout(() => this.win.removeAttribute("data-moving"), 300);
          el.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { duration: 260, easing: "cubic-bezier(.2, .8, .25, 1)" })
            .finished.then(() => el.classList.remove("moving", "crossing"), () => el.classList.remove("moving", "crossing"));
        }
        const headNow = head.getBoundingClientRect();
        const hy = headWas.top - headNow.top;
        if (Math.abs(hy) >= 1) head.animate([{ translate: `0 ${hy}px` }, { translate: "0 0" }], { duration: 260, easing: "cubic-bezier(.2, .8, .25, 1)" });
      }
      if (enter) {
        for (const key of spec.sb.flash ?? []) {
          const el = $(`.row[data-key="t:${key}"]`, this.win);
          if (el) { el.removeAttribute("data-flash"); void el.offsetWidth; el.dataset.flash = ""; if (!motion) el.dataset.filed = ""; }
        }
        const kitchen = $('.row[data-key="f:kitchen"]', this.win);
        if (kitchen && spec.sb.ruleFired && motion) { kitchen.removeAttribute("data-rule-fired"); void kitchen.offsetWidth; kitchen.dataset.ruleFired = ""; }
        if (spec.working && motion) {
          this.broom.removeAttribute("data-working"); void this.broom.offsetWidth; this.broom.dataset.working = "";
          clearTimeout(this.workTimer);
          this.workTimer = setTimeout(() => this.broom.removeAttribute("data-working"), 900);
        }
      }

      // The page: one scene on, with the one it covers dimmed beneath.
      const on = spec.scene[spec.scene.length - 1];
      for (const scene of this.scenes) {
        const name = scene.dataset.scene;
        scene.toggleAttribute("data-on", name === on);
        scene.toggleAttribute("data-under", name !== on && spec.scene.includes(name));
        scene.inert = name !== on;
      }
      this.win.dataset.focus = spec.focus;
      this.win.toggleAttribute("data-call-broom", Boolean(spec.broomCall) && !reduced);
      this.call.hidden = !spec.call;

      // Lima's one toast.
      if (spec.toast) {
        $("strong", this.toast).textContent = spec.toast.title;
        $(".toast-text > span", this.toast).textContent = spec.toast.detail ?? "";
        $(".toast-undo", this.toast).hidden = spec.toast.undo == null;
        if (enter) { this.toast.hidden = true; void this.toast.offsetWidth; }
        this.toast.hidden = false;
      } else if (!this.toast.hidden && motion) {
        const toast = this.toast;
        toast.animate([{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: "0 6px" }], { duration: 160, easing: "cubic-bezier(.5, 0, .75, .2)", fill: "forwards" })
          .finished.then(anim => { if (!this.spec?.toast) toast.hidden = true; anim.cancel(); }, () => {});
      } else this.toast.hidden = true;

      if (enter) for (const li of $$("[data-forget] li", this.root)) li.removeAttribute("data-gone");
      this.spec = spec;
      this.leader();
      this.net.set(spec.net, motion);
    }

    /* A dashed leader from the tab to drag to its folder. */
    leader() {
      const from = this.spec?.sb.drag && $(`.row[data-key="t:${this.spec.sb.drag}"]`, this.win);
      const to = $('.row[data-key="f:cooking"]', this.win);
      const visible = Boolean(from && to && from.offsetParent);
      this.win.toggleAttribute("data-annot", Boolean(visible));
      if (!visible) return;
      const box = el => {
        let x = 0, y = 0, node = el;
        while (node && node !== this.win) { x += node.offsetLeft; y += node.offsetTop; node = node.offsetParent; }
        return { x, y, w: el.offsetWidth, h: el.offsetHeight };
      };
      const a = box(from), b = box(to);
      const x0 = a.x + a.w + 4, y0 = a.y + a.h / 2;
      const x1 = b.x + b.w + 4, y1 = b.y + b.h / 2;
      const out = 46;
      $(".annot-line", this.annot).setAttribute("d", `M${x0} ${y0} C${x0 + out} ${y0}, ${x1 + out} ${y1}, ${x1} ${y1} m7 -5 l-7 5 l7 5`);
      const text = $(".annot-text", this.annot);
      text.setAttribute("x", String(Math.max(x0, x1) + out * .75 + 6));
      text.setAttribute("y", String((y0 + y1) / 2 + 4));
    }

    /* Drag the dashed tab onto Cooking (or just click it). */
    drag() {
      let held = null;
      this.win.addEventListener("pointerdown", event => {
        const row = event.target.closest(".row[data-drag]");
        if (!row || event.button !== 0) return;
        held = { row, x: event.clientX, y: event.clientY, moved: false };
        row.setPointerCapture(event.pointerId);
      });
      this.win.addEventListener("pointermove", event => {
        if (!held) return;
        const dx = event.clientX - held.x, dy = event.clientY - held.y;
        if (!held.moved && Math.hypot(dx, dy) < 4) return;
        held.moved = true;
        held.row.classList.add("lifted");
        held.row.style.translate = `${dx}px ${dy}px`;
        const target = document.elementsFromPoint(event.clientX, event.clientY).find(el => el.matches?.('.row[data-key="f:cooking"]'));
        const folder = $('.row[data-key="f:cooking"]', this.win);
        folder?.toggleAttribute("data-target", Boolean(target));
      });
      const drop = event => {
        if (!held) return;
        const { row, moved } = held;
        held = null;
        const folder = $('.row[data-key="f:cooking"]', this.win);
        const over = !moved || folder?.hasAttribute("data-target");
        folder?.removeAttribute("data-target");
        row.classList.remove("lifted");
        if (over && event.type === "pointerup") { row.style.translate = ""; act(this, "move"); return; }
        const back = row.style.translate;
        row.style.translate = "";
        if (back && !reduced) row.animate([{ translate: back }, { translate: "0 0" }], { duration: 200, easing: "cubic-bezier(.2, .8, .25, 1)" });
      };
      this.win.addEventListener("pointerup", drop);
      this.win.addEventListener("pointercancel", drop);
    }
  }

  /* ── The story ────────────────────────────────────────────────────── */
  const steps = $$("[data-step]", story);
  const stage = new Board(stageEl, -1);
  let boards = null;
  let mode = "";
  let active = -1;
  let token = 0;

  const play = (board, from, to, animate) => {
    const mine = ++token;
    board.step = to;
    const spec = STEPS[to];
    if (animate && !reduced && to === from + 1 && spec.via) {
      board.show(spec.via, { animate: true });
      setTimeout(() => { if (board.step === to && (board !== stage || mine === token)) board.show(spec, { animate: true }); }, 1000);
    } else board.show(spec, { animate: animate && Math.abs(to - from) === 1 });
    // Readouts count up when their chapter plays in order; otherwise they
    // (and every chapter before) simply show their values.
    steps.slice(0, to).forEach(settleReadouts);
    if (animate && !reduced && to === from + 1 && spec.net.learn) countUp(steps[to]);
    else settleReadouts(steps[to]);
  };

  const zeroReadouts = () => {
    if (reduced) return;
    for (const cell of $$(".learned b", story)) { cell.dataset.value ??= cell.textContent; cell.textContent = "0.00"; }
  };
  const settleReadouts = step => {
    for (const cell of $$(".learned b", step)) if (cell.dataset.value != null && !cell.dataset.counting) cell.textContent = cell.dataset.value;
  };
  const countUp = step => {
    if (reduced || !step) return;
    $$(".learned b", step).forEach((cell, i) => {
      const target = Number(cell.dataset.value ?? (cell.dataset.value = cell.textContent));
      const start = performance.now() + i * 150;
      cell.dataset.counting = "";
      const tick = now => {
        const k = ease((now - start) / 700);
        cell.textContent = (target * k).toFixed(2);
        if (k < 1) requestAnimationFrame(tick); else delete cell.dataset.counting;
      };
      cell.textContent = "0.00";
      requestAnimationFrame(tick);
    });
  };

  const goTo = n => {
    const target = mode === "stage" ? $(".step-copy", steps[n]) : ($(".board", steps[n]) ?? steps[n]);
    const offset = mode === "stage" ? innerHeight * .4 - Math.min(target.offsetHeight, innerHeight * .5) / 2 : 84;
    scrollTo({ top: target.getBoundingClientRect().top + scrollY - offset, behavior: reduced ? "auto" : "smooth" });
  };

  // What the window's own controls do.
  function act(board, name, el) {
    const at = board.step;
    if (name === "cleanup") {
      if (at === 0 || at === 2) goTo(at + 1);
      else board.show({ ...board.spec, working: false, sb: { ...board.spec.sb, flash: [] }, toast: { title: "Already tidy" } }, { enter: true });
    } else if (name === "clear") {
      if (at < 4) goTo(4);
      else board.show({ ...board.spec, working: false, sb: { ...board.spec.sb, flash: [] }, toast: { title: "No temporary tabs to clear" } }, { enter: true });
    } else if (name === "move") {
      goTo(2);
    } else if (name === "undo") {
      const back = board.spec?.toast?.undo;
      if (back == null) return;
      board.show(typeof back === "number" ? { ...STEPS[back], toast: null } : EXTRA[back], { animate: true });
    } else if (name === "restore") {
      board.show(EXTRA.restored, { animate: true });
    } else if (name === "forget") {
      const li = el.closest("li");
      li.dataset.gone = "";
      board.net.forget(li.dataset.edge);
    } else if (name === "reset") {
      for (const li of $$("[data-forget] li", board.root)) li.dataset.gone = "";
      board.net.forget("*");
    }
  }

  for (const button of $$("[data-go]", story)) button.addEventListener("click", () => goTo(Number(button.dataset.go)));

  // Pinned: the chapter whose top has passed the middle of the screen is on.
  const pick = () => {
    if (mode !== "stage") return;
    const line = innerHeight * .62;
    let index = 0;
    steps.forEach((step, i) => {
      const copy = $(".step-copy", step).getBoundingClientRect();
      if (copy.top + Math.min(copy.height, innerHeight * .5) / 2 <= line) index = i;
    });
    if (index === active) return;
    for (const step of steps) step.toggleAttribute("data-active", Number(step.dataset.step) === index);
    const from = active;
    active = index;
    play(stage, from, index, from >= 0);
  };
  let queued = false;
  addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; pick(); }); } }, { passive: true });

  // Storyboard: every chapter gets its own window and drawing. With motion,
  // each plays from the chapter before when it scrolls into view.
  const buildBoards = () => {
    boards = steps.map((step, i) => {
      const slot = $("[data-board]", step);
      const copy = stageEl.cloneNode(true);
      copy.removeAttribute("data-stage");
      copy.setAttribute("aria-hidden", "true");
      for (const control of $$("button", copy)) control.tabIndex = -1;
      slot.append(copy);
      const board = new Board(copy, i);
      return board;
    });
    const seen = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const i = boards.findIndex(board => board.root.parentElement === entry.target);
        const board = boards[i];
        seen.unobserve(entry.target);
        if (!reduced && i > 0) play(board, i - 1, i, true);
      }
    }, { threshold: .45 });
    boards.forEach((board, i) => {
      board.step = reduced || i === 0 ? i : i - 1;
      board.show(STEPS[board.step], { animate: false });
      if (!reduced && i > 0) seen.observe(board.root.parentElement);
    });
  };

  const choose = () => {
    const next = wideQuery.matches && !reduced ? "stage" : "board";
    if (next === mode) return;
    mode = next;
    document.documentElement.dataset.mode = mode;
    if (mode === "board") {
      if (!boards) buildBoards();
      else boards.forEach((board, i) => board.show(STEPS[i], { animate: false }));
    } else {
      active = -1;
      requestAnimationFrame(pick);
    }
  };

  const finale = $("[data-finale]");
  if (finale) {
    const net = new Net($(".net", finale), $("[data-count]", finale), $("[data-count-word]", finale));
    const whole = STEPS[STEPS.length - 1].net;
    if (reduced) net.set({ ...whole }, false);
    else {
      net.set({ ...whole, w: {}, boundary: false, out: [] }, false);
      const seen = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        seen.disconnect();
        net.set({ ...whole, learn: Object.keys(whole.w) }, true);
      }, { threshold: .5 });
      seen.observe(finale);
    }
  }

  zeroReadouts();
  stage.step = 0;
  stage.show(STEPS[0], { animate: false });
  choose();
  wideQuery.addEventListener("change", choose);
  reducedQuery.addEventListener("change", () => { reduced = reducedQuery.matches; choose(); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { readPalette(); for (const net of nets) net.draw(); });
})();
