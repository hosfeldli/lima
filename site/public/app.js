// lima.liamhosfeld.com: the live release details from the signed update
// feed, a "send to my Mac" fallback off the Mac, and the home page, which is
// a Lima window: a sidebar of sample tabs beside the page, driven by what
// the visitor does (or by scrolling past). The threads follow Lima's
// learning.snapshot: a tab you file by hand joins its site and title words
// to the folder; Cleanup filing for you uses those threads and adds none,
// and a correction takes back what the wrong folder was given.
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

  /* ── The page is Lima ───────────────────────────────────────────────── */
  // The sidebar beside the page holds sample tabs. Each chapter of the page
  // asks for one thing; doing it (or scrolling past, which does it for you)
  // opens the next. What Lima learns is drawn as threads from the clues it
  // noted to a folder, across the page's margin, and every decision the
  // broom makes is scored in the open with Lima's own numbers
  // (LimaLearning: a site is worth 1, a title word 0.6; a folder needs 0.9
  // evidence and 60% of all of it, counted against 0.5 of doubt).
  const story = $("[data-story]");
  if (!story) return;

  const reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = reducedQuery.matches;
  reducedQuery.addEventListener?.("change", () => { reduced = reducedQuery.matches; });
  const wideQuery = matchMedia("(min-width: 960px)");
  const EASE = "cubic-bezier(.2, .8, .25, 1)";
  const OUT = "cubic-bezier(.16, 1, .3, 1)";
  // While scrolling past several chapters at once, steps play quickly.
  let quick = false;
  const wait = ms => new Promise(resolve => setTimeout(resolve, reduced || quick ? Math.min(ms, 60) : ms));
  const still = () => reduced || quick;

  // A damped spring, sampled at 60 fps: tabs settle into folders with a
  // little give, then rest.
  const spring = (stiffness = 330, damping = 31) => {
    let x = 0, v = 0;
    const out = [0];
    for (let i = 1; i < 240; i++) {
      for (let k = 0; k < 4; k++) { const a = -stiffness * (x - 1) - damping * v; v += a / 240; x += v / 240; }
      out.push(x);
      if (Math.abs(x - 1) < .002 && Math.abs(v) < .02) break;
    }
    out[out.length - 1] = 1;
    return out;
  };
  const SPRING = spring();
  const SPRING_MS = Math.round((SPRING.length - 1) * 1000 / 60);

  // Sample tabs. Every site is invented.
  const TABS = {
    guide: ["Four days in Lisbon", "c-guide", "L", "lisbonguide.example"],
    pasta: ["Chicken pasta bake", "c-baker", "W", "weekdaybaker.example"],
    flat: ["Alfama flat with a view", "c-stay", "S", "staylisbon.example"],
    flat2: ["Alfama flat with a view", "c-stay", "S", "staylisbon.example"],
    blank1: ["New Tab", "c-blank", "+", ""],
    blank2: ["New Tab", "c-blank", "+", ""],
    pr: ["Fix sidebar scroll #214", "c-forge", "F", "forge.example"],
    issue: ["Sidebar jumps on scroll #198", "c-forge", "F", "forge.example"],
    sheet: ["Sheet-pan chicken thighs", "c-baker", "W", "weekdaybaker.example"],
    creamy: ["Creamy chicken pasta", "c-bake", "P", "pantry.example"],
    dish: ["Pasta bake dish, 26 cm", "c-shop", "K", "kitchenshop.example"],
    sale: ["Bake sale on Saturday", "c-school", "N", "schoolnews.example"],
    taberna: ["Pasta bake at Taberna, Alfama", "c-bites", "T", "lisbonbites.example"],
  };
  const FOLDERS = [["cooking", "Cooking"], ["travel", "Travel"], ["shopping", "Shopping"]];
  const FOLDER_NAME = Object.fromEntries(FOLDERS);
  // The one Folder Rule: anything from the kitchen shop goes to Shopping.
  const RULES = { "kitchenshop.example": "shopping" };
  const LISBON = ["g:lisbon", "Lisbon", ["guide", "flat"]];
  const FORGE = ["g:forge", "Sidebar scroll", ["pr", "issue"]];
  const ARRIVALS = ["sheet", "creamy", "dish", "sale", "taberna"];

  // A tab's clues, as LimaLearning reads them: its site, then the words of
  // its title (three letters or more, not filler, not the site's own name).
  const STOP = new Set("the and for with how what why when where who your you this that from are was new best top about into day days week news guide".split(" "));
  const stem = word => (word.length > 4 && word.endsWith("ies") ? `${word.slice(0, -3)}y`
    : word.length > 3 && /s$/.test(word) && !/(ss|us|is)$/.test(word) ? word.slice(0, -1) : word);
  const clues = key => {
    const [title, , , host] = TABS[key];
    if (!host) return [];
    const site = new Set(host.split(".").flatMap(part => [part, stem(part)]));
    const words = [];
    for (const raw of title.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      const word = stem(raw);
      if (word.length >= 3 && !STOP.has(word) && /\p{L}/u.test(word) && !site.has(word) && !words.includes(word)) words.push(word);
    }
    return [{ ctx: `site:${host}`, w: 1 }, ...words.map(word => ({ ctx: `word:${word}`, w: .6 }))];
  };
  const label = ctx => ctx.slice(5);

  // What Lima learned: context → folder → weight. Filing by hand adds 1 to
  // each clue; a correction also takes 1 from the folder it was wrong about.
  let learning = new Map();
  let enabled = true;
  const copyLearning = from => new Map([...from].map(([ctx, folders]) => [ctx, new Map(folders)]));
  const teach = (key, folder, wrong) => {
    for (const { ctx } of clues(key)) {
      if (!learning.has(ctx)) learning.set(ctx, new Map());
      const row = learning.get(ctx);
      row.set(folder, (row.get(folder) || 0) + 1);
      if (wrong && row.has(wrong)) { const left = row.get(wrong) - 1; if (left < .02) row.delete(wrong); else row.set(wrong, left); }
      if (!row.size) learning.delete(ctx);
    }
  };
  const score = key => {
    const scores = Object.fromEntries(FOLDERS.map(([id]) => [id, 0]));
    const parts = [];
    if (enabled) {
      for (const { ctx, w } of clues(key)) {
        for (const [folder, weight] of learning.get(ctx) || []) { scores[folder] += w * weight; parts.push({ ctx, folder, part: w * weight }); }
      }
    }
    const total = Object.values(scores).reduce((a, b) => a + b, 0);
    const [best, evidence] = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
    const share = folder => scores[folder] / (total + .5);
    const confidence = evidence ? share(best) : 0;
    return { scores, parts, share, best: evidence ? best : null, evidence, confidence, sure: evidence >= .9 && confidence >= .6 };
  };
  const pct = x => `${Math.round(x * 100)}%`;

  // The sidebar at each step. Each folder lists its tabs.
  const S = (cooking, travel, shopping, temp) => ({ cooking, travel, shopping, temp });
  const S0 = S([], [], [], ["guide", "pasta", "flat", "blank1", "pr", "flat2", "issue", "blank2"]);
  const S1 = S([], [], [], [LISBON, FORGE, "pasta"]);
  const S2 = S(["pasta"], [], [], [LISBON, FORGE]);
  const S2in = S(["pasta"], [], [], [LISBON, FORGE, ...ARRIVALS]);
  const S3 = S(["pasta", "sheet", "creamy", "taberna"], [], ["dish"], [LISBON, FORGE, "sale"]);
  const S4 = S(["pasta", "sheet", "creamy"], ["taberna"], ["dish"], [LISBON, FORGE, "sale"]);
  const S5 = S(["pasta", "sheet", "creamy"], ["taberna"], ["dish"], []);
  const clone = state => ({ cooking: [...state.cooking], travel: [...state.travel], shopping: [...state.shopping], temp: [...state.temp] });
  let shown = clone(S0);

  const el = {
    sb: $("[data-sb]"), kept: $('[data-zone="kept"]'), temp: $('[data-zone="temp"]'), head: $(".sb-head"),
    toast: $("[data-toast]"), toastText: $("[data-toast-text]"), toastUndo: $(".toast-undo"), hint: $("[data-hint]"),
    learned: $("[data-learned]"), chips: $("[data-chips]"), empty: $("[data-l-empty]"), threads: $("[data-threads]"), ghost: $("[data-ghost]"),
    live: $("[data-live]"), count: $("[data-count]"), sweep: $("[data-sweep]"), mini: $("[data-mini]"), sw: $("[data-switch]"),
    meter: $("[data-meter]"), mTab: $("[data-m-tab]"), mRule: $("[data-m-rule]"), mVerdict: $("[data-m-verdict]"), mParts: $("[data-m-parts]"),
    mm: $("[data-meter-mini]"), mmTab: $("[data-mm-tab]"), mmFill: $("[data-mm-fill]"), mmVerdict: $("[data-mm-verdict]"),
    search: $("[data-search]"), sInput: $("[data-s-input]"), sList: $("[data-s-list]"), sMode: $("[data-s-mode]"),
    glance: $("[data-glance]"), gCard: $("[data-g-card]"), gCount: $("[data-g-count]"), gShield: $("[data-g-shield]"),
    ledger: $("[data-ledger]"), bar: document.createElement("i"),
  };
  const tools = { cleanup: $('[data-act="cleanup"]'), clear: $('[data-act="clear"]'), reset: $('[data-act="reset"]'), search: $('[data-act="search"]') };
  const chapters = $$("[data-ch]", story);
  const rowEl = key => $(`.rows > .row[data-key="${key}"]`, el.sb);
  const mRows = Object.fromEntries($$("[data-m-row]").map(node => [node.dataset.mRow, node]));
  // The page's load bar, under the toolbar, fills as the story does.
  el.bar.className = "loadbar";
  el.bar.setAttribute("aria-hidden", "true");
  $(".toolbar")?.append(el.bar);

  // Tallies for the end: what you did here, counted as you did it.
  const tally = { closed: 0, hand: 0, corrected: 0, learned: 0, rule: 0, unsure: 0, blocked: 0 };

  const CH = [
    { act: "cleanup", from: S0, to: S1, target: () => tools.cleanup, hint: "Tidy up" },
    { act: "file", from: S1, to: S2, drag: ["pasta", "cooking"], target: () => rowEl("f:cooking"), hint: "Drag Chicken pasta bake here" },
    { act: "cleanup", from: S2in, to: S3, target: () => tools.cleanup, hint: "Once more" },
    { act: "file", from: S3, to: S4, drag: ["taberna", "travel"], target: () => rowEl("f:travel"), hint: "Drag it into Travel" },
    { act: "clear", from: S4, to: S5, target: () => tools.clear, hint: "Clear the rest" },
    { act: "undo", from: S5, to: S4, target: () => (el.toast.hidden ? null : el.toastUndo), hint: "⌘Z" },
    { act: "search", from: S4, to: S4, target: () => tools.search, hint: null },
    { act: "glance", from: S4, to: S4, target: () => rowEl("sheet"), hint: "Open it" },
    { act: "forget", from: S4, to: S4, target: () => $('[data-chip="word:pasta"] .chip-x'), hint: "Forget it" },
  ];
  const END = CH.length;
  // What Lima has learned when each step starts (filled in as they play).
  const learnedAt = [];

  let stage = 0;
  let done = false;
  let busy = false;

  /* ── The sidebar ──────────────────────────────────────────────────── */
  const NS = "http://www.w3.org/2000/svg";
  const icon = name => {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(NS, "use");
    use.setAttribute("href", `#i-${name}`);
    svg.append(use);
    return svg;
  };
  const span = (cls, text) => {
    const node = document.createElement("span");
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  const rowsFor = state => {
    const kept = [];
    for (const [id, name] of FOLDERS) {
      kept.push({ key: `f:${id}`, kind: "folder", label: name, n: state[id].length, rule: id === "shopping" });
      for (const tab of state[id]) kept.push({ key: tab, kind: "tab", child: true });
    }
    const temp = [];
    for (const item of state.temp) {
      if (typeof item === "string") temp.push({ key: item, kind: "tab" });
      else {
        temp.push({ key: item[0], kind: "group", label: item[1], n: item[2].length });
        for (const id of item[2]) temp.push({ key: id, kind: "tab", child: true, grouped: true });
      }
    }
    return { kept, temp };
  };
  const looseCount = state => state.temp.reduce((n, item) => n + (typeof item === "string" ? 1 : item[2].length), 0);

  // A tab's title is set word by word, so its clues can light in place.
  const titleOf = key => {
    const node = span("title");
    for (const part of TABS[key][0].split(/(\s+|,)/)) {
      if (!part) continue;
      const word = stem(part.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
      if (/\p{L}/u.test(part)) { const w = span("w", part); w.dataset.w = word; node.append(w); }
      else node.append(document.createTextNode(part));
    }
    return node;
  };

  const paint = (node, row) => {
    node.className = `row ${row.kind}${row.child ? " child" : ""}${row.grouped ? " in-group" : ""}`;
    node.dataset.key = row.key;
    const sig = `${row.kind}:${row.label || ""}:${row.n ?? ""}`;
    if (node.dataset.painted === sig) return;
    node.dataset.painted = sig;
    node.replaceChildren();
    if (row.kind === "tab") {
      const [title, color, letter] = TABS[row.key];
      node.append(span(`fav ${color}`, letter), titleOf(row.key));
      node.setAttribute("aria-label", title);
    } else {
      node.append(icon(row.kind === "folder" ? "folder" : "group"), span("title", row.label));
      if (row.rule) node.append(span("rule-dot"));
      node.append(span("n", row.n ? String(row.n) : ""));
      node.setAttribute("aria-label", `${row.kind === "folder" ? "Folder" : "Group"} ${row.label}${row.rule ? " (Folder Rule: kitchenshop.example)" : ""}, ${row.n || "no"} tab${row.n === 1 ? "" : "s"}`);
    }
  };

  const allRows = () => $$(".rows > .row", el.sb);

  // The Tabs header's count rolls to its new number.
  let counted = 8;
  const setCount = n => {
    if (n === counted) return;
    const up = n > counted;
    counted = n;
    const old = el.count.firstElementChild;
    const next = span("", String(n));
    el.count.append(next);
    if (still() || !old) { old?.remove(); return; }
    old.classList.add("leaving");
    old.animate([{ transform: "none", opacity: 1 }, { transform: `translateY(${up ? 8 : -8}px)`, opacity: 0 }], { duration: 200, easing: EASE, fill: "forwards" })
      .finished.then(() => old.remove(), () => old.remove());
    next.animate([{ transform: `translateY(${up ? -8 : 8}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 260, easing: OUT });
  };

  // Gather, sweep and return: every row that stays travels from where it
  // was to where it belongs (FLIP), so nothing jumps. Tabs Lima files settle
  // into their folder on a spring, with a lime trail along the way.
  let held = null;
  const renderSidebar = (state, motion = "gather", opts = {}) => {
    shown = clone(state);
    setCount(looseCount(state));
    const before = allRows();
    const first = new Map(before.map(node => [node.dataset.key, node.getBoundingClientRect()]));
    const firstOrder = before.map(node => node.dataset.key);
    const headFirst = el.head.getBoundingClientRect();
    const sbRect = el.sb.getBoundingClientRect();
    const existing = new Map(before.map(node => [node.dataset.key, node]));
    for (const node of [...existing.values(), el.head]) node.getAnimations().forEach(a => a.cancel());
    for (const node of existing.values()) { node.style.transform = ""; node.classList.remove("lifted", "over"); }
    $$(".row.leaving", el.sb).forEach(node => node.remove());

    const { kept, temp } = rowsFor(state);
    const wanted = new Set([...kept, ...temp].map(row => row.key));
    const countWas = new Map(kept.filter(row => row.kind === "folder").map(row => [row.key, Number(existing.get(row.key)?.querySelector(".n")?.textContent || 0)]));
    const entering = [];
    for (const [zone, rows] of [[el.kept, kept], [el.temp, temp]]) {
      rows.forEach((row, i) => {
        let node = existing.get(row.key);
        if (!node) { node = document.createElement("li"); entering.push(node); }
        paint(node, row);
        if (zone.children[i] !== node) zone.insertBefore(node, zone.children[i] || null);
      });
    }

    const animate = motion !== "none" && motion !== "instant";
    let leaving = 0;
    for (const [key, node] of existing) {
      if (wanted.has(key)) continue;
      const rect = first.get(key);
      node.classList.add("leaving");
      node.style.top = `${rect.top - sbRect.top}px`;
      node.style.left = `${rect.left - sbRect.left}px`;
      node.style.width = `${rect.width}px`;
      el.sb.append(node);
      if (!animate) { node.remove(); continue; }
      const out = reduced ? [{ opacity: 1 }, { opacity: 0 }] : motion === "sweep" ? [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-18px)" }]
        : [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.94)" }];
      node.animate(out, { duration: reduced ? 110 : motion === "sweep" ? 240 : 160, delay: motion === "sweep" && !reduced ? leaving++ * 18 : 0, easing: EASE, fill: "both" })
        .finished.then(() => node.remove(), () => node.remove());
    }

    if (!animate) return;
    // A folder's count ticks up as a tab lands in it.
    for (const row of kept) {
      if (row.kind !== "folder" || !(row.n > (countWas.get(row.key) ?? row.n))) continue;
      const n = existing.get(row.key)?.querySelector(".n");
      if (n && !reduced) n.animate([{ transform: "translateY(6px)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 260, delay: opts.spring ? SPRING_MS * .45 : 120, easing: OUT, fill: "backwards" });
    }
    const after = allRows().map(node => node.dataset.key);
    const staying = after.filter(key => first.has(key));
    const oldRank = new Map(firstOrder.filter(key => wanted.has(key)).map((key, i) => [key, i]));
    const newRank = new Map(staying.map((key, i) => [key, i]));
    const flips = (key, other) => other !== key
      && Math.sign(oldRank.get(other) - oldRank.get(key)) !== Math.sign(newRank.get(other) - newRank.get(key));
    const moves = [...allRows().filter(node => first.has(node.dataset.key)).map(node => [node, first.get(node.dataset.key)]), [el.head, headFirst]]
      .map(([node, from]) => { const to = node.getBoundingClientRect(); return [node, from.left - to.left, from.top - to.top, to]; })
      .filter(([, dx, dy]) => Math.abs(dx) >= .5 || Math.abs(dy) >= .5);
    const css = getComputedStyle(document.documentElement);
    const raised = { bg: css.getPropertyValue("--bg").trim(), soft: css.getPropertyValue("--shadow-soft").trim(), lifted: css.getPropertyValue("--shadow").trim() };
    const travel = new Map(moves.map(([node, , dy]) => [node.dataset.key, Math.abs(dy)]));
    const crosses = key => staying.some(other => flips(key, other) && (travel.get(other) || 0) < (travel.get(key) || 0));
    for (const [node, dx, dy, to] of moves) {
      if (reduced) { node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: 100, easing: EASE, fill: "backwards" }); continue; }
      const lift = node === held?.node;
      const filed = opts.spring?.has(node.dataset.key);
      const crossing = node !== el.head && (lift || filed || crosses(node.dataset.key));
      if (crossing) node.classList.add("moving");
      const done = () => node.classList.remove("moving");
      if (filed) {
        // Settle on a spring, raised while it travels.
        const n = SPRING.length - 1;
        const frames = SPRING.map((p, i) => {
          const t = i / n;
          const up = t < .62;
          return { offset: t, transform: `translate(${(dx * (1 - p)).toFixed(2)}px, ${(dy * (1 - p)).toFixed(2)}px)${up ? " scale(1.015)" : ""}`,
            backgroundColor: up ? raised.bg : "transparent", boxShadow: up ? raised.soft : "none" };
        });
        node.animate(frames, { duration: SPRING_MS, easing: "linear" }).finished.then(done, done);
        if (opts.trail) trail(sbRect.left + 4, to.top + dy + to.height / 2, to.top + to.height / 2);
        continue;
      }
      const from = { transform: `translate(${dx}px, ${dy}px)${lift ? " scale(1.02)" : ""}`, easing: EASE };
      const frames = crossing
        ? [{ ...from, backgroundColor: lift ? raised.bg : "transparent", boxShadow: lift ? raised.lifted : "none" },
          { backgroundColor: raised.bg, boxShadow: raised.soft, offset: .1 },
          { backgroundColor: raised.bg, boxShadow: raised.soft, offset: .88 },
          { transform: "none", backgroundColor: "transparent", boxShadow: "none" }]
        : [from, { transform: "none" }];
      node.animate(frames, { duration: motion === "return" ? 200 : crossing ? 340 : 240, easing: "linear" }).finished.then(done, done);
    }
    entering.forEach((node, i) => {
      node.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
        { duration: reduced ? 160 : opts.arrive ? 320 : 240, delay: reduced || motion === "return" ? i * 30 : (opts.arrive ? 120 : 60) + i * (opts.arrive ? 90 : 70), easing: OUT, fill: "backwards" });
    });
  };

  /* ── Threads: what Lima learned, drawn across the margin ──────────── */
  const svgEl = (tag, attrs, parent) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    parent?.append(node);
    return node;
  };
  // A lime trail beside a tab Lima filed, from where it was to where it went.
  const trail = (x, y0, y1) => {
    if (still() || !wideQuery.matches) return;
    const path = svgEl("path", { class: "trail", pathLength: "1", d: `M${x} ${y0.toFixed(1)} L${x} ${y1.toFixed(1)}` }, el.threads);
    path.animate([{ strokeDashoffset: .3, opacity: 0 }, { opacity: 1, offset: .2 }, { opacity: .9, offset: .7 }, { strokeDashoffset: -1, opacity: 0 }],
      { duration: SPRING_MS + 120, easing: "cubic-bezier(.3, .1, .3, 1)", fill: "forwards" }).finished.then(() => path.remove(), () => path.remove());
  };

  const chips = new Map();   // ctx → li
  const edges = new Map();   // "ctx|folder" → { path, comet }
  const strength = w => 1 - Math.exp(-w / 2);

  const chipFor = ctx => {
    let node = chips.get(ctx);
    if (node) return node;
    node = document.createElement("li");
    node.dataset.chip = ctx;
    const forget = document.createElement("button");
    forget.type = "button";
    forget.className = "chip-x";
    forget.dataset.forget = ctx;
    forget.append(icon("x"));
    node.append(span("chip-label", label(ctx)), forget);
    chips.set(ctx, node);
    el.chips.append(node);
    return node;
  };
  const edgeFor = (ctx, folder) => {
    const id = `${ctx}|${folder}`;
    let edge = edges.get(id);
    if (edge) return edge;
    edge = { path: svgEl("path", { class: "edge", pathLength: "1" }, el.threads), comet: svgEl("path", { class: "comet", pathLength: "1" }, el.threads), ctx, folder };
    edges.set(id, edge);
    return edge;
  };

  // Reads first, then writes, so drawing never forces a layout mid-frame.
  const drawThreads = () => {
    if (!wideQuery.matches || !edges.size) return;
    const sb = el.sb.getBoundingClientRect();
    const fx = sb.right + 1;
    const folderY = {};
    for (const [id] of FOLDERS) { const r = rowEl(`f:${id}`)?.getBoundingClientRect(); if (r) folderY[id] = r.top + r.height / 2; }
    const chipAt = new Map([...chips].map(([ctx, node]) => { const r = node.getBoundingClientRect(); return [ctx, [r.left - 4, r.top + r.height / 2]]; }));
    const probeAt = [...probes].map(p => [p, rowEl(p.key)?.getBoundingClientRect()]);
    for (const edge of edges.values()) {
      const at = chipAt.get(edge.ctx), fy = folderY[edge.folder];
      if (!at || fy == null) continue;
      const [cx, cy] = at;
      const mid = fx + (cx - fx) * .55;
      const d = `M${cx.toFixed(1)} ${cy.toFixed(1)} C ${mid.toFixed(1)} ${cy.toFixed(1)}, ${mid.toFixed(1)} ${fy.toFixed(1)}, ${fx.toFixed(1)} ${fy.toFixed(1)}`;
      if (edge.d === d) continue;
      edge.d = d;
      edge.path.setAttribute("d", d);
      edge.comet.setAttribute("d", d);
    }
    for (const [p, r] of probeAt) {
      const at = chipAt.get(p.ctx);
      if (!at || !r) continue;
      const ry = r.top + r.height / 2, mid = fx + (at[0] - fx) * .45;
      p.path.setAttribute("d", `M${fx.toFixed(1)} ${ry.toFixed(1)} C ${mid.toFixed(1)} ${ry.toFixed(1)}, ${mid.toFixed(1)} ${at[1].toFixed(1)}, ${at[0].toFixed(1)} ${at[1].toFixed(1)}`);
    }
  };

  // Draws what Lima knows now: chips for every clue it keeps, a thread per
  // connection, thicker when stronger. New threads draw in; lost ones
  // unravel back to the word.
  const renderLearned = (opts = {}) => {
    const live = new Set();
    for (const [ctx, folders] of learning) {
      const chip = chipFor(ctx);
      if (!opts.hold?.has(ctx)) chip.classList.add("on");
      chip.querySelector(".chip-x").setAttribute("aria-label", `Forget ${label(ctx)} → ${[...folders.keys()].map(f => FOLDER_NAME[f]).join(", ")}`);
      for (const [folder, weight] of folders) {
        const edge = edgeFor(ctx, folder);
        live.add(edge);
        edge.path.style.strokeWidth = `${(1.4 + strength(weight) * 3.2).toFixed(2)}px`;
        if (!opts.hold?.has(ctx)) {
          edge.path.style.transitionDelay = opts.stagger ? `${opts.stagger(ctx)}ms` : "0ms";
          edge.path.classList.add("on");
        }
      }
    }
    for (const [id, edge] of edges) {
      if (live.has(edge)) continue;
      edges.delete(id);
      edge.path.style.transitionDelay = "0ms";
      edge.path.classList.remove("on", "lit");
      setTimeout(() => { edge.path.remove(); edge.comet.remove(); }, reduced ? 220 : 420);
    }
    for (const [ctx, node] of chips) {
      if (learning.has(ctx)) continue;
      chips.delete(ctx);
      node.classList.remove("on", "lit");
      node.classList.add("gone");
      setTimeout(() => {
        const keep = new Map([...chips].map(([c, n]) => [c, n.getBoundingClientRect().top]));
        node.remove();
        // The rest close up.
        for (const [c, n] of chips) {
          const dy = keep.get(c) - n.getBoundingClientRect().top;
          if (dy && !reduced) n.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 260, easing: OUT });
        }
        settle(400);
      }, reduced ? 200 : 380);
    }
    el.empty.classList.toggle("on", learning.size === 0);
    el.learned.classList.toggle("paused", !enabled);
    el.threads.classList.toggle("paused", !enabled);
    renderMini();
    drawThreads();
  };

  // On a phone the same clues sit under the folders in the sidebar.
  const renderMini = () => {
    const words = [...learning.keys()];
    const have = new Map($$("[data-mini-chip]", el.mini).map(node => [node.dataset.miniChip, node]));
    for (const [ctx, node] of have) if (!learning.has(ctx)) node.remove();
    for (const ctx of words) if (!have.has(ctx)) { const node = span("", label(ctx)); node.dataset.miniChip = ctx; el.mini.append(node); }
    el.mini.classList.toggle("on", words.length > 0);
    $$("[data-mini-chip]", el.mini).forEach(node => node.classList.add("on"));
  };

  const clearLit = () => {
    $$(".lit, .clue, .deciding").forEach(node => node.classList.remove("lit", "clue", "deciding"));
    for (const edge of edges.values()) edge.comet.getAnimations().forEach(a => a.cancel());
    clearProbes();
  };

  // A spark runs a thread in use, from the clue to the folder.
  const run = (edge, delay = 0, ms = 520) => {
    edge.path.classList.add("lit");
    chips.get(edge.ctx)?.classList.add("lit");
    $(`[data-mini-chip="${CSS.escape(edge.ctx)}"]`, el.mini)?.classList.add("lit");
    if (still()) return Promise.resolve();
    return edge.comet.animate(
      [{ strokeDashoffset: .22, opacity: 0 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .8 }, { strokeDashoffset: -1, opacity: 0 }],
      { duration: ms, delay, easing: "cubic-bezier(.45, 0, .25, 1)" }).finished.catch(() => {});
  };

  // Probes: a fine line from the tab being weighed to each clue it shares.
  const probes = new Set();
  const probe = (key, ctx, delay) => {
    const p = { key, ctx, path: svgEl("path", { class: "probe", pathLength: "1" }, el.threads) };
    probes.add(p);
    drawThreads();
    if (!still()) p.path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 320, delay, easing: OUT, fill: "backwards" });
    return p;
  };
  const clearProbes = () => {
    for (const p of probes) {
      const path = p.path;
      if (still()) path.remove();
      else path.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: "forwards" }).finished.then(() => path.remove(), () => path.remove());
    }
    probes.clear();
  };

  /* ── The meter: a decision, scored in the open ────────────────────── */
  const shares = Object.fromEntries(FOLDERS.map(([id]) => [id, 0]));
  const counters = new Map();
  const setBar = (folder, value, ms = 360) => {
    const node = mRows[folder];
    const fill = $(".m-fill", node), num = $(".m-pct", node);
    const from = shares[folder];
    shares[folder] = value;
    // commitStyles throws on an element that isn't rendered (the margin
    // meter on a phone), so it's only a best effort.
    fill.getAnimations().forEach(a => { try { a.commitStyles(); } catch {} a.cancel(); });
    const to = `scaleX(${Math.max(0, Math.min(1, value)).toFixed(3)})`;
    if (still() || ms === 0) { fill.style.transform = to; num.textContent = pct(value); return; }
    fill.animate([{ transform: `scaleX(${from.toFixed(3)})` }, { transform: to }], { duration: ms, easing: OUT, fill: "forwards" })
      .finished.then(() => { fill.style.transform = to; }, () => {});
    // The number counts with the bar.
    cancelAnimationFrame(counters.get(folder));
    const t0 = performance.now();
    const tick = now => {
      const t = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - t, 3);
      num.textContent = pct(from + (value - from) * e);
      if (t < 1) counters.set(folder, requestAnimationFrame(tick));
    };
    counters.set(folder, requestAnimationFrame(tick));
  };
  // The arithmetic, one line per clue as its part arrives.
  const addPart = (text, cls = "") => {
    const li = document.createElement("li");
    if (cls) li.className = cls;
    li.textContent = text;
    el.mParts.append(li);
    if (!still()) li.animate([{ opacity: 0, transform: "translateX(-6px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: OUT });
  };
  const num1 = x => (Math.round(x * 10) / 10).toFixed(1);
  const meter = ({ tab = "", rule = "", verdict = "", state = "" } = {}) => {
    el.mTab.textContent = tab;
    el.mRule.textContent = rule;
    el.mVerdict.textContent = verdict;
    el.meter.dataset.state = state;
    el.mmTab.textContent = tab;
    el.mmVerdict.textContent = verdict;
    el.mm.dataset.state = state;
  };
  // The meter sits in the chapter you're reading, under its paragraph.
  const meterOn = on => {
    if (on) {
      const ch = chapters[stage], before = ch && $("[data-payoff]", ch);
      if (before && el.meter.nextElementSibling !== before) before.before(el.meter);
      if (!el.meter.classList.contains("on") && !still()) el.meter.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: OUT });
    }
    el.meter.classList.toggle("on", on);
    if (!wideQuery.matches) {
      el.mm.hidden = !on;
      // Over the Tabs header, like the toast, so the folders stay in view.
      if (on) el.mm.style.top = `${el.head.offsetTop - 4}px`;
      el.sb.classList.toggle("metering", on);
    }
  };
  const resetBars = () => { for (const [id] of FOLDERS) { setBar(id, 0, 0); mRows[id].classList.remove("win", "short"); } el.mmFill.style.transform = "scaleX(0)"; el.mParts.replaceChildren(); };
  const miniBar = (value, ms = 360) => {
    const to = `scaleX(${Math.max(0, Math.min(1, value)).toFixed(3)})`;
    if (still()) { el.mmFill.style.transform = to; return; }
    el.mmFill.animate([{ transform: el.mmFill.style.transform || "scaleX(0)" }, { transform: to }], { duration: ms, easing: OUT });
    el.mmFill.style.transform = to;
  };

  // One tab, weighed: its clues light, a probe runs to each clue Lima
  // knows, sparks run on to the folders, the bars count up against the 60%
  // line, and it's filed only if one folder clears it.
  const decide = async (key, state, first) => {
    const [title, , , host] = TABS[key];
    clearLit();
    const row = rowEl(key);
    resetBars();
    meter({ tab: title, rule: "Folder Rules…" });
    meterOn(true);
    row?.classList.add("deciding");
    await wait(first ? 320 : 200);
    const rule = RULES[host];
    if (rule) {
      meter({ tab: title, rule: `Folder Rule: ${host} → ${FOLDER_NAME[rule]}`, verdict: `→ ${FOLDER_NAME[rule]}, by your rule. Rules go first, so learning isn't asked.`, state: "rule" });
      miniBar(0);
      const folderRow = rowEl(`f:${rule}`);
      folderRow?.classList.add("ruled");
      await wait(first ? 700 : 520);
      move(state, key, rule);
      renderSidebar(state, "gather", { spring: new Set([key]), trail: true });
      setTimeout(() => folderRow?.classList.remove("ruled"), 900);
      await wait(420);
      return { key, title, folder: rule, by: "rule" };
    }
    const s = score(key);
    meter({ tab: title, rule: "Folder Rules: none match" });
    // Its clues light where they sit in the title.
    const used = [...new Set(s.parts.map(p => p.ctx))];
    for (const { ctx } of clues(key)) {
      const mark = ctx.startsWith("site:") ? row?.querySelector(".fav") : row?.querySelector(`.w[data-w="${CSS.escape(label(ctx))}"]`);
      if (mark && used.includes(ctx)) mark.classList.add("clue");
    }
    used.forEach((ctx, i) => probe(key, ctx, i * 70));
    await wait(first ? 380 : 260);
    // Sparks carry each clue's part to its folder; the bars count up.
    const running = Object.fromEntries(FOLDERS.map(([id]) => [id, 0]));
    let total = 0;
    for (const part of s.parts) {
      const edge = edges.get(`${part.ctx}|${part.folder}`);
      if (edge) run(edge, 0, first ? 700 : 460);
      await wait(first ? 420 : 220);
      addPart(`+${num1(part.part)}  ${label(part.ctx)} → ${FOLDER_NAME[part.folder]}`);
      running[part.folder] += part.part;
      total += part.part;
      for (const [id] of FOLDERS) setBar(id, running[id] / (total + .5), 300);
      miniBar(Math.max(...Object.values(running)) / (total + .5));
    }
    await wait(first ? 360 : 240);
    if (s.sure) {
      mRows[s.best].classList.add("win");
      meter({ tab: title, rule: "Folder Rules: none match", verdict: `${num1(s.evidence)} ÷ (${num1(s.evidence)} + 0.5 doubt) = ${pct(s.confidence)} → ${FOLDER_NAME[s.best]}`, state: "win" });
      await wait(first ? 420 : 280);
      move(state, key, s.best);
      // Its clue lights go out as it leaves; the folder takes the light.
      clearLit();
      renderSidebar(state, "gather", { spring: new Set([key]), trail: true });
      rowEl(`f:${s.best}`)?.classList.add("lit");
      await wait(first ? 560 : 420);
      rowEl(`f:${s.best}`)?.classList.remove("lit");
      clearLit();
      return { key, title, folder: s.best, by: "learned", confidence: s.confidence };
    }
    if (s.best) mRows[s.best].classList.add("short");
    meter({ tab: title, rule: "Folder Rules: none match", state: "short",
      verdict: s.best ? `${num1(s.evidence)} ÷ (${num1(s.evidence)} + 0.5 doubt) = ${pct(s.confidence)}, and ${num1(s.evidence)} evidence, needs 0.9. Not sure, so it stays.` : "No clues it knows. It stays." });
    row?.animate(still() ? [{ opacity: 1 }] : [{ transform: "none" }, { transform: "translateX(3px)" }, { transform: "translateX(-2px)" }, { transform: "none" }], { duration: 300, easing: EASE });
    await wait(first ? 900 : 700);
    clearLit();
    return { key, title, folder: null, by: "unsure", confidence: s.confidence, evidence: s.evidence };
  };
  const move = (state, key, folder) => {
    state.temp = state.temp.filter(item => item !== key);
    for (const [id] of FOLDERS) state[id] = state[id].filter(item => item !== key);
    state[folder].push(key);
  };

  let decisions = [];
  const decisionRow = d => {
    const li = document.createElement("li");
    if (!d.folder) li.className = "stayed";
    li.append(span("", d.title), Object.assign(document.createElement("b"), { textContent: d.folder ? FOLDER_NAME[d.folder] : "Stayed" }),
      Object.assign(document.createElement("small"), { textContent: d.by === "rule" ? "Folder Rule" : d.by === "learned" ? `${pct(d.confidence)} sure` : d.confidence ? `${pct(d.confidence)}, not sure` : "no clues" }));
    return li;
  };
  // Each verdict drops into the written list as it lands.
  const landDecision = d => {
    const li = decisionRow(d);
    $("[data-decisions]").append(li);
    if (!still()) li.animate([{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }], { duration: 280, easing: OUT });
  };
  const showDecisions = list => {
    const ul = $("[data-decisions]");
    ul.replaceChildren(...list.map(d => {
      const li = document.createElement("li");
      if (!d.folder) li.className = "stayed";
      li.append(span("", d.title), Object.assign(document.createElement("b"), { textContent: d.folder ? FOLDER_NAME[d.folder] : "Stayed" }),
        Object.assign(document.createElement("small"), { textContent: d.by === "rule" ? "Folder Rule" : d.by === "learned" ? `${pct(d.confidence)} sure` : d.confidence ? `${pct(d.confidence)}, not sure` : "no clues" }));
      return li;
    }));
  };

  /* ── Flying clues: words leave the tab and become threads ─────────── */
  const fly = async (key, ctxs) => {
    const row = rowEl(key);
    if (!row || still() || !wideQuery.matches) return;
    const jobs = ctxs.map((ctx, i) => {
      const from = (ctx.startsWith("site:") ? row.querySelector(".fav") : row.querySelector(`.w[data-w="${CSS.escape(label(ctx))}"]`))?.getBoundingClientRect();
      const to = chips.get(ctx)?.getBoundingClientRect();
      if (!from || !to) return null;
      const word = span("fly", label(ctx));
      document.body.append(word);
      const w = word.getBoundingClientRect();
      const sx = from.left + from.width / 2 - w.width / 2, sy = from.top + from.height / 2 - w.height / 2;
      const ex = to.left, ey = to.top + (to.height - w.height) / 2;
      // An arc: up and over, landing in the chip's place.
      // The lowest word lands first, so each later one comes down onto an
      // empty slot above the ones already there, never across them.
      const lift = Math.min(60, Math.abs(ey - sy) * .3 + 24);
      return word.animate([
        { transform: `translate(${sx}px, ${sy}px) scale(.8)`, opacity: 0 },
        { transform: `translate(${sx + (ex - sx) * .3}px, ${sy + (ey - sy) * .3 - lift}px) scale(1)`, opacity: 1, offset: .35 },
        { transform: `translate(${ex}px, ${ey}px) scale(1)`, opacity: 1 },
      ], { duration: 620, delay: (ctxs.length - 1 - i) * 220, easing: "cubic-bezier(.3, .7, .3, 1)", fill: "both" }).finished
        .then(() => { chips.get(ctx)?.classList.add("on"); word.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" }).finished.then(() => word.remove()); },
          () => word.remove());
    });
    await Promise.all(jobs.filter(Boolean));
  };

  /* ── The hint beside what to press, and the ghost cursor ──────────── */
  const placeHint = () => {
    const c = CH[stage];
    const t = c && !done && !busy && !held && !openPanel ? c.target()?.getBoundingClientRect() : null;
    const show = Boolean(t && t.width && c.hint);
    el.hint.classList.toggle("on", show);
    if (!show) return;
    const s = el.sb.getBoundingClientRect();
    if (el.hint.textContent !== c.hint) el.hint.textContent = c.hint;
    const w = el.hint.offsetWidth;
    let x, y = t.top + t.height / 2, point = "left";
    const inMargin = t.left > s.right;
    // Once the margin holds what Lima learned, hints for the sidebar stay in
    // the sidebar, so they never cover a clue.
    const marginBusy = stage >= 1 && !inMargin && c.act !== "glance";
    if (wideQuery.matches && !marginBusy) x = (inMargin ? t.right : s.right) + 12;
    else if (wideQuery.matches && c.drag) { x = t.right - w - 10; point = "none"; }
    else if (wideQuery.matches) { x = Math.max(s.left + 8, Math.min(t.left + t.width / 2 - w / 2, s.right - w - 8)); y = t.top - 20; point = "down"; }
    else if (c.act === "file") { x = t.right - w - 10; point = "none"; }
    else if (c.act === "cleanup" || c.act === "glance") { x = t.left - w - 10; point = "right"; if (c.act === "glance") { x = t.right - w - 10; point = "none"; } }
    else if (c.act === "clear") { x = t.right - w; y = t.bottom + 20; point = "up"; }
    else if (c.act === "undo") { x = t.left - w - 10; point = "right"; }
    else x = t.right + 12;
    x = Math.max(8, Math.min(x, innerWidth - w - 8));
    el.hint.dataset.point = point;
    el.hint.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };

  let settling = 0;
  const settle = (ms = 700) => {
    const until = performance.now() + ms;
    const already = settling > performance.now();
    settling = Math.max(settling, until);
    if (already) return;
    const tick = () => { drawThreads(); placeHint(); if (performance.now() < settling) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };

  const centre = node => { const r = node.getBoundingClientRect(); return [r.left + Math.min(r.width / 2, 60), r.top + r.height / 2]; };
  let ghostAt = null;
  const ghostMove = (to, ms, extra = "") => {
    const from = ghostAt || [to[0] + 80, to[1] + 60];
    ghostAt = to;
    return el.ghost.animate([{ transform: `translate(${from[0]}px, ${from[1]}px)`, opacity: 1 }, { transform: `translate(${to[0]}px, ${to[1]}px)${extra}`, opacity: 1 }],
      { duration: ms, easing: EASE, fill: "forwards" }).finished.catch(() => {});
  };
  const ghostHide = () => {
    ghostAt = null;
    const a = el.ghost.getAnimations()[0];
    el.ghost.getAnimations().forEach(x => { try { x.commitStyles(); } catch {} });
    el.ghost.getAnimations().forEach(x => x.cancel());
    el.ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: a ? 200 : 0, fill: "forwards" });
  };
  // The ghost presses the button (or carries the tab) when you scroll past.
  const ghostDo = async c => {
    if (reduced || !wideQuery.matches) return;
    if (c.drag) {
      const row = rowEl(c.drag[0]);
      if (row) await ghostMove(centre(row), 420);
      return;
    }
    const target = c.target();
    if (!target) return;
    await ghostMove(centre(target), 460);
    await ghostMove(centre(target), 120, " scale(.85)");
  };

  // While a drag step waits, the ghost shows the drag, then gets out of the way.
  let demoTimer = 0;
  const demoDrag = async () => {
    clearTimeout(demoTimer);
    const c = CH[stage];
    if (!c?.drag || done || busy || held || reduced || !wideQuery.matches) return;
    const row = rowEl(c.drag[0]), folder = rowEl(`f:${c.drag[1]}`);
    if (!row || !folder) return;
    const mine = stage;
    ghostAt = null;
    await ghostMove(centre(row), 360);
    if (stage !== mine || done || held) return ghostHide();
    await ghostMove(centre(folder), 900);
    ghostHide();
    demoTimer = setTimeout(demoDrag, 2600);
  };

  /* ── Chapters ─────────────────────────────────────────────────────── */
  const say = text => { el.live.textContent = ""; requestAnimationFrame(() => { el.live.textContent = text; }); };

  let lastToast = null;
  const showToast = (parts, undoable = true) => {
    lastToast = parts ? stage : null;
    el.sb.classList.toggle("toasting", Boolean(parts));
    if (!parts) { el.toast.hidden = true; return; }
    el.toastText.replaceChildren(span("", parts[0]), ...(parts[1] ? [span("toast-more", ` · ${parts[1]}`)] : []));
    el.toastUndo.hidden = !undoable;
    el.toast.hidden = false;
    el.toast.style.top = wideQuery.matches ? "" : `${el.head.offsetTop + 1}px`;
    if (!reduced) el.toast.animate([{ opacity: 0, transform: "translateY(8px) scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: EASE });
  };

  const setTargets = () => {
    $$(".is-target").forEach(node => node.classList.remove("is-target"));
    $$(".drop-hint").forEach(node => node.classList.remove("drop-hint"));
    $$(".row.draggable").forEach(node => node.classList.remove("draggable"));
    const c = CH[stage];
    for (const [name, tool] of Object.entries(tools)) {
      const live = c && !done && (c.act === name || (name === "reset" && stage === 8));
      tool.setAttribute("aria-disabled", String(!live && !(name === "search" && stage > 6)));
    }
    el.sw.setAttribute("aria-disabled", String(stage < 8));
    el.learned.classList.toggle("editable", stage >= 8);
    if (!c || done) return;
    if (c.drag) {
      rowEl(c.drag[0])?.classList.add("is-target", "draggable");
      rowEl(`f:${c.drag[1]}`)?.classList.add("drop-hint");
    } else c.target()?.classList.add("is-target");
  };

  // The load bar under the toolbar fills as the story does, on a spring.
  let barAt = 0, barV = 0, barGoal = 0, barRaf = 0;
  const barTo = goal => {
    barGoal = goal;
    if (reduced) { barAt = goal; el.bar.style.transform = `scaleX(${goal})`; el.bar.classList.toggle("full", goal >= 1); return; }
    if (barRaf) return;
    let last = performance.now();
    const step = now => {
      const dt = Math.min(.032, (now - last) / 1000);
      last = now;
      barV += (-170 * (barAt - barGoal) - 24 * barV) * dt;
      barAt += barV * dt;
      el.bar.style.transform = `scaleX(${Math.max(0, Math.min(1, barAt)).toFixed(4)})`;
      if (Math.abs(barAt - barGoal) < .0005 && Math.abs(barV) < .001) { barRaf = 0; el.bar.classList.toggle("full", barGoal >= 1); return; }
      el.bar.classList.remove("full");
      barRaf = requestAnimationFrame(step);
    };
    barRaf = requestAnimationFrame(step);
  };

  const updatePage = () => {
    chapters.forEach((ch, i) => {
      ch.classList.toggle("later", i > stage + (done ? 1 : 0));
      ch.classList.toggle("now", i === stage);
    });
    $$("[data-payoff]").forEach(p => p.classList.toggle("shown", Number(p.dataset.payoff) < stage || (Number(p.dataset.payoff) === stage && done)));
    $$("[data-do]").forEach(b => b.setAttribute("aria-disabled", String(Number(b.dataset.do) < stage || (Number(b.dataset.do) === stage && done))));
    el.learned.classList.toggle("on", stage >= 1);
    setTargets();
    barTo(Math.min(1, (stage + (done ? 1 : 0)) / END));
    settle(500);
  };

  // Bring the next chapter up so its heading lines up with the top of what
  // Lima learned in the margin (on a phone, just under the sidebar).
  const bringUp = next => {
    const head = $("h1, h2", next) || next;
    const line = wideQuery.matches && el.learned.classList.contains("on")
      ? parseFloat(getComputedStyle(el.learned).top) || innerHeight * .3
      : innerHeight * .3;
    scrollBy({ top: head.getBoundingClientRect().top - line, behavior: reduced ? "auto" : "smooth" });
  };

  const enter = (index, motion = "gather") => {
    stage = index;
    done = false;
    clearLit();
    if (!(index === 5 && lastToast === 4)) showToast(null);
    const c = CH[stage];
    if (stage <= END) learnedAt[stage] ??= copyLearning(learning);
    if (c) {
      const want = rowsFor(c.from);
      const showing = allRows().map(node => node.dataset.key).join();
      if (showing !== [...want.kept, ...want.temp].map(row => row.key).join()) renderSidebar(c.from, motion, { arrive: stage === 2 });
    }
    if (stage !== 2 && stage !== 3) meterOn(false);
    el.learned.classList.toggle("metering", stage === 2 || stage === 3);
    updatePage();
    if (c?.drag) { clearTimeout(demoTimer); demoTimer = setTimeout(demoDrag, 900); }
    if (stage === END) finale();
  };

  let lastAction = 0;
  let epoch = 0;
  let viaKeyboard = false;
  const DONE_TEXT = i => $(`[data-payoff="${i}"]`).textContent.replace(/\s+/g, " ").trim();

  // A step that fails part-way never leaves the page stuck.
  const perform = auto => run_(auto).catch(() => { busy = false; quick = false; return false; });
  const run_ = async (auto = false) => {
    if (busy || done || stage >= END) return false;
    busy = true;
    const mine = epoch;
    const c = CH[stage];
    clearTimeout(demoTimer);
    placeHint();
    quick = auto === "skip";
    if (auto === "ghost") await ghostDo(c);
    if (mine !== epoch) { busy = false; quick = false; return false; }
    let toast = null, undoable = true, said = null;

    if (stage === 0) {
      tools.cleanup.classList.add("working");
      // The broom's pass runs down the list, marking each duplicate and
      // blank tab as it reaches it; then the rest gather into groups.
      const doomed = ["flat2", "blank1", "blank2"];
      if (!still()) {
        const list = el.temp.getBoundingClientRect();
        el.sweep.animate([{ transform: "translateY(-30px)", opacity: 0 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .8 }, { transform: `translateY(${Math.round(list.height)}px)`, opacity: 0 }],
          { duration: 720, easing: "cubic-bezier(.45, 0, .3, 1)" });
        for (const key of doomed) {
          const row = rowEl(key), r = row?.getBoundingClientRect();
          if (r) setTimeout(() => row.classList.add("doomed"), 60 + 720 * Math.min(1, (r.top - list.top + 20) / (list.height + 30)));
        }
        await wait(820);
      } else {
        doomed.forEach(key => rowEl(key)?.classList.add("doomed"));
        await wait(140);
      }
      renderSidebar(c.to, "gather");
      tally.closed = 3;
      setTimeout(() => tools.cleanup.classList.remove("working"), still() ? 200 : 700);
      toast = ["3 tabs closed", "2 groups"];
    } else if (stage === 1 || stage === 3) {
      const [key, folder] = c.drag;
      const wrong = stage === 3 ? "cooking" : null;
      if (auto && !still() && wideQuery.matches) ghostMove(centre(rowEl(`f:${folder}`)), 340);
      const before = score(key);
      const fresh = clues(key).map(f => f.ctx).filter(ctx => !learning.has(ctx));
      // A correction: the threads that sent it to the wrong folder go grey first.
      if (wrong && !still()) for (const { ctx } of clues(key)) edges.get(`${ctx}|${wrong}`)?.path.classList.add("losing");
      teach(key, folder, wrong);
      if (wrong) tally.corrected += 1; else tally.hand += 1;
      const state = clone(c.to);
      renderSidebar(state, "gather", { spring: new Set([key]) });
      await wait(SPRING_MS * .6);
      if (stage === 3) {
        const after = score(key);
        resetBars();
        for (const [id] of FOLDERS) setBar(id, before.share(id), 0);
        meterOn(true);
        meter({ tab: TABS[key][0], rule: "Moved by you, so Lima corrects itself:", verdict: "" });
        addPart(`−1  Cooking for each clue: pasta and bake drop to 0`, "minus");
        await wait(240);
        addPart(`+1  Travel for each clue: ${clues(key).map(f => label(f.ctx)).join(", ")}`);
        for (const [id] of FOLDERS) setBar(id, after.share(id), 700);
        miniBar(after.confidence, 700);
        mRows.cooking.classList.remove("win");
        mRows.travel.classList.add("win");
      }
      // The new clues fly out of the title into the margin; their threads draw.
      renderLearned({ hold: new Set(fresh), stagger: ctx => 120 + Math.max(0, fresh.indexOf(ctx)) * 90 });
      drawThreads();
      await fly(key, fresh);
      fresh.forEach(ctx => chips.get(ctx)?.classList.add("on"));
      renderLearned({ stagger: ctx => Math.max(0, fresh.indexOf(ctx)) * 90 });
      settle(1200);
      if (stage === 3) {
        const after = score(key);
        meter({ tab: TABS[key][0], rule: "Moved by you, so Lima corrects itself:", verdict: `Next time: ${num1(after.evidence)} ÷ (${num1(after.evidence)} + 0.5 doubt) = ${pct(after.confidence)} → Travel`, state: "win" });
      }
      await wait(still() ? 0 : 700);
      toast = stage === 1 ? ["Moved to Cooking"] : ["Corrected: Travel"];
    } else if (stage === 2) {
      tools.cleanup.classList.add("working");
      const state = clone(c.from);
      decisions = [];
      if (still()) {
        for (const key of ARRIVALS) {
          const rule = RULES[TABS[key][3]], s = score(key);
          const d = rule ? { key, title: TABS[key][0], folder: rule, by: "rule" }
            : s.sure ? { key, title: TABS[key][0], folder: s.best, by: "learned", confidence: s.confidence }
              : { key, title: TABS[key][0], folder: null, by: "unsure", confidence: s.confidence, evidence: s.evidence };
          if (d.folder) move(state, key, d.folder);
          decisions.push(d);
        }
        renderSidebar(state, "gather");
        // The written list of all five is the still frame.
      } else {
        const payoff = $('[data-payoff="2"]');
        $("[data-decisions]").replaceChildren();
        payoff.classList.add("building");
        for (const [i, key] of ARRIVALS.entries()) {
          if (mine !== epoch) break;
          const d = await decide(key, state, i === 0);
          decisions.push(d);
          landDecision(d);
        }
        payoff.classList.remove("building");
        meterOn(false);
      }
      if (mine !== epoch) { busy = false; quick = false; return false; }
      c.to = clone(state);
      tools.cleanup.classList.remove("working");
      const learned = decisions.filter(d => d.by === "learned").length, ruled = decisions.filter(d => d.by === "rule").length;
      tally.learned = learned; tally.rule = ruled; tally.unsure = decisions.filter(d => d.by === "unsure").length;
      showDecisions(decisions);
      toast = [`${learned + ruled} filed`, ruled ? `${ruled} by a Folder Rule` : ""];
      said = `${decisions.map(d => `${d.title}: ${d.folder ? `${FOLDER_NAME[d.folder]}${d.by === "rule" ? ", by a Folder Rule" : `, ${pct(d.confidence)} sure`}` : "stayed, not sure"}`).join(". ")}.`;
    } else if (stage === 4) {
      tools.clear.classList.add("working");
      renderSidebar(c.to, "sweep");
      setTimeout(() => tools.clear.classList.remove("working"), 400);
      toast = ["5 tabs cleared"];
    } else if (stage === 5) {
      renderSidebar(c.to, "return");
      toast = ["5 tabs back"];
      undoable = false;
    } else if (stage === 6) {
      const picked = await searchRun(auto !== false || !viaKey);
      if (!picked) { busy = false; quick = false; return false; }
    } else if (stage === 7) {
      const opened = await glanceRun(Boolean(auto));
      if (!opened) { busy = false; quick = false; return false; }
    } else if (stage === 8) {
      await forget("word:pasta");
      toast = ["Forgot pasta"];
    }

    if (auto === "ghost") ghostHide();
    quick = false;
    if (mine !== epoch) { busy = false; return false; }
    done = true;
    busy = false;
    // On a phone the live meter gives its place back to the toast.
    if (!wideQuery.matches) meterOn(false);
    if (toast) showToast(toast.filter(Boolean).length ? toast.filter(Boolean) : null, undoable);
    updatePage();
    settle(900);
    const payoff = $(`[data-payoff="${stage}"]`);
    if (!reduced) payoff.animate([{ opacity: .35, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: OUT });
    say(said ? `${said} ${DONE_TEXT(stage).replace(/^.*?(Rules first)/, "$1")}` : DONE_TEXT(stage));
    if (!auto && !(stage === 7 && openPanel === "glance")) {
      lastAction = performance.now();
      const at = lastAction;
      if (viaKeyboard) $(`[data-ch="${stage + 1}"] [data-do], [data-ch="${stage + 1}"] .button`)?.focus({ preventScroll: true });
      setTimeout(() => {
        if (at !== lastAction || scrolledSince > at || mine !== epoch) return;
        const next = chapters[stage + 1];
        if (!next) return;
        const top = next.getBoundingClientRect().top;
        if (top > innerHeight * .62) bringUp(next);
      }, reduced ? 300 : stage === 2 ? 2000 : c.drag ? 1300 : 1300);
    }
    // The Glance stays open until you close it; then the page moves on.
    if (stage === 7 && openPanel === "glance" && !auto) {
      glanceClosed = () => {
        if (stage !== 7) return;
        const next = chapters[8];
        const top = next?.getBoundingClientRect().top ?? 0;
        if (top > innerHeight * .62) bringUp(next);
      };
    }
    return true;
  };

  // Forget one clue: its threads unravel back into the word, and it goes.
  const forget = async ctx => {
    if (!learning.has(ctx)) ctx = [...learning.keys()].pop();
    if (!ctx) return;
    const chip = chips.get(ctx);
    chip?.classList.add("forgetting");
    await wait(160);
    learning.delete(ctx);
    renderLearned();
    tally.forgot = (tally.forgot || 0) + 1;
    await wait(still() ? 0 : 420);
  };

  /* ── Lima Search ──────────────────────────────────────────────────── */
  let openPanel = null;
  const COMMANDS = [["Clean Up", "broom"], ["Clear All", "x"], ["Save to Notebook", "note", "⌥⌘S"], ["Quick Note", "note", "⌥⌘N"], ["Settings", "chip"], ["Browsing Rewind", "history"]];
  let results = [], active = 0, viaKey = false;
  const searchResults = query => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return [...COMMANDS.slice(0, 4).map(([title, ico, keys]) => ({ kind: "command", title, ico, keys, group: "Commands" }))];
    }
    const tabs = [...shown.cooking, ...shown.travel, ...shown.shopping, ...shown.temp.flatMap(item => (typeof item === "string" ? [item] : item[2]))]
      .filter(key => TABS[key][0].toLowerCase().split(/[^a-z0-9]+/).some(word => word.startsWith(q)) || TABS[key][0].toLowerCase().startsWith(q))
      .map(key => ({ kind: "tab", key, title: TABS[key][0], sub: shown.cooking.includes(key) ? "Cooking" : shown.travel.includes(key) ? "Travel" : shown.shopping.includes(key) ? "Shopping" : "Tab", group: "Tabs" }));
    const commands = COMMANDS.filter(([title]) => title.toLowerCase().split(" ").some(word => word.startsWith(q)))
      .map(([title, ico, keys]) => ({ kind: "command", title, ico, keys, group: "Commands" }));
    return [{ kind: "web", title: query.trim(), sub: "Search with Google", group: "" }, ...tabs.slice(0, 4), ...commands.slice(0, 2)].slice(0, 8);
  };
  const paintResults = (stagger = false) => {
    results = searchResults(el.sInput.value);
    active = Math.min(active, results.length - 1);
    const items = [];
    let group = null;
    results.forEach((r, i) => {
      if (r.group && r.group !== group) {
        group = r.group;
        const h = document.createElement("li");
        h.className = "s-group";
        h.setAttribute("role", "presentation");
        h.textContent = group;
        items.push(h);
      }
      const li = document.createElement("li");
      li.id = `s-opt-${i}`;
      li.className = "s-opt";
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(i === active));
      li.dataset.i = i;
      const lead = r.kind === "tab" ? span(`fav ${TABS[r.key][1]}`, TABS[r.key][2]) : span("s-ico");
      if (r.kind !== "tab") lead.append(icon(r.kind === "web" ? "search" : r.ico));
      li.append(lead, span("s-title", r.title));
      if (r.sub) li.append(span("s-sub", r.sub));
      if (r.keys) li.append(Object.assign(document.createElement("kbd"), { textContent: r.keys }));
      items.push(li);
    });
    el.sList.replaceChildren(...items);
    el.sInput.setAttribute("aria-activedescendant", results.length ? `s-opt-${active}` : "");
    if (stagger && !still()) items.forEach((node, i) => node.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 220, delay: i * 35, easing: OUT, fill: "backwards" }));
  };
  const setActive = i => {
    active = (i + results.length) % results.length;
    $$(".s-opt", el.sList).forEach(node => node.setAttribute("aria-selected", String(Number(node.dataset.i) === active)));
    el.sInput.setAttribute("aria-activedescendant", `s-opt-${active}`);
  };
  let searchDone = null;
  const openSearch = (mode = "New tab") => {
    if (openPanel === "search") return;
    openPanel = "search";
    el.hint.classList.remove("on");
    el.search.hidden = false;
    el.sMode.textContent = mode;
    el.sInput.value = "";
    active = 0;
    paintResults();
    if (!reduced) el.search.animate([{ opacity: 0, transform: "translateY(-6px) scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: OUT });
    el.sInput.focus({ preventScroll: true });
  };
  const closeSearch = () => {
    if (openPanel !== "search") return;
    openPanel = null;
    const finish = () => { el.search.hidden = true; };
    if (reduced) finish();
    else el.search.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(-4px) scale(.985)" }], { duration: 140, easing: EASE }).finished.then(finish, finish);
    if (searchDone) { const cb = searchDone; searchDone = null; cb(null); }
  };
  const pick = i => {
    const r = results[i];
    if (!r) return;
    const cb = searchDone;
    searchDone = null;
    closeSearch();
    if (r.kind === "tab") {
      const row = rowEl(r.key);
      row?.classList.add("flash");
      setTimeout(() => row?.classList.remove("flash"), 1100);
    }
    cb?.(r);
  };
  // ⌘T, ⌘K and ⌘L each open the same panel; then it searches your tabs.
  const searchRun = async demo => {
    if (!demo) {
      openSearch();
      return new Promise(resolve => { searchDone = r => resolve(Boolean(r)); });
    }
    const keys = $$("[data-key]", chapters[6]);
    const modes = { t: "New tab", k: "New tab", l: "This tab" };
    for (const kbd of keys) {
      kbd.classList.add("pressed");
      if (!openPanel) openSearch(modes[kbd.dataset.key]);
      else {
        el.sMode.textContent = modes[kbd.dataset.key];
        if (!still()) el.search.animate([{ transform: "scale(.992)" }, { transform: "none" }], { duration: 180, easing: OUT });
      }
      await wait(380);
      kbd.classList.remove("pressed");
    }
    for (const ch of "chick") {
      if (openPanel !== "search") return false;
      el.sInput.value += ch;
      active = 0;
      paintResults(el.sInput.value.length === 1);
      await wait(90);
    }
    await wait(420);
    const first = results.findIndex(r => r.kind === "tab");
    if (first > 0) setActive(first);
    await wait(520);
    if (openPanel !== "search") return false;
    pick(active);
    await wait(300);
    return true;
  };
  el.sInput.addEventListener("input", () => { active = 0; paintResults(); });
  el.sInput.addEventListener("keydown", event => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(active + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(active - 1); }
    else if (event.key === "Enter") { event.preventDefault(); pick(active); }
    else if (event.key === "Escape") { event.preventDefault(); closeSearch(); tools.search.focus({ preventScroll: true }); }
  });
  el.sList.addEventListener("click", event => { const opt = event.target.closest(".s-opt"); if (opt) pick(Number(opt.dataset.i)); });

  /* ── Glance: the recipe opens over the page, without its ads ──────── */
  let glanceFrom = null;
  const glanceRun = async demo => {
    const row = rowEl("sheet");
    openPanel = "glance";
    el.hint.classList.remove("on");
    const ads = $$("[data-ad]", el.glance);
    ads.forEach(ad => { ad.hidden = false; ad.classList.remove("blocked"); ad.style.transform = ""; });
    $$(".g-page > *", el.glance).forEach(node => { node.style.transform = ""; });
    el.gCount.textContent = "0";
    el.gShield.classList.remove("on");
    el.glance.hidden = false;
    glanceFrom = row?.getBoundingClientRect() || null;
    const card = el.gCard.getBoundingClientRect();
    if (!reduced && glanceFrom) {
      // The card grows out of the tab you opened.
      const sx = glanceFrom.width / card.width, sy = glanceFrom.height / card.height;
      el.gCard.animate([{ transform: `translate(${glanceFrom.left - card.left}px, ${glanceFrom.top - card.top}px) scale(${sx}, ${sy})`, opacity: 1, borderRadius: "40px" },
        { transform: "none", opacity: 1, borderRadius: "14px" }], { duration: 420, easing: OUT });
      el.glance.animate([{ backgroundColor: "transparent" }, { backgroundColor: getComputedStyle(el.glance).backgroundColor }], { duration: 420, easing: OUT });
    }
    $(".g-close", el.glance).focus({ preventScroll: true });
    await wait(520);
    // The ads never load: each empty slot closes, and the page closes up.
    let count = 0;
    const bump = n => { count += n; el.gCount.textContent = String(count); el.gShield.classList.add("on"); if (!still()) el.gShield.animate([{ transform: "scale(1.15)" }, { transform: "none" }], { duration: 200, easing: OUT }); };
    // Each slot held one ad and the trackers that came with it.
    const AMOUNTS = [2, 3, 3];
    for (const [i, ad] of ads.entries()) {
      if (openPanel !== "glance") break;
      ad.classList.add("blocked");
      await wait(160);
      // One spark per blocked request: the ad, then its trackers.
      const landed = sparks(ad, AMOUNTS[i], () => bump(1));
      const below = [];
      for (let n = ad.nextElementSibling; n; n = n.nextElementSibling) below.push([n, n.getBoundingClientRect().top]);
      if (!still()) await ad.animate([{ transform: "none", opacity: 1 }, { transform: "scaleY(.2)", opacity: 0 }], { duration: 180, easing: EASE, fill: "forwards" }).finished.catch(() => {});
      ad.hidden = true;
      for (const [n, top] of below) {
        const dy = top - n.getBoundingClientRect().top;
        if (dy && !still()) n.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 300, easing: OUT });
      }
      if (!landed) bump(AMOUNTS[i]);
      await wait(220);
    }
    tally.blocked = Math.max(tally.blocked, AMOUNTS.reduce((a, b) => a + b, 0));
    // Closes on its own after a moment, so the result line can be read.
    await wait(demo ? 900 : 1500);
    closeGlance();
    return count > 0;
  };
  // Blocked requests: small lime sparks caught by the shield.
  const sparks = (from, n, onLand) => {
    if (still()) return false;
    const a = from.getBoundingClientRect(), b = el.gShield.getBoundingClientRect();
    for (let i = 0; i < n; i++) {
      const dot = span("spark");
      document.body.append(dot);
      const sx = a.left + a.width * (.25 + .5 * Math.random()), sy = a.top + a.height / 2;
      const ex = b.left + 10, ey = b.top + b.height / 2;
      const cx = (sx + ex) / 2 + (Math.random() - .5) * 80, cy = Math.min(sy, ey) - 40 - Math.random() * 40;
      const frames = [];
      for (let k = 0; k <= 10; k++) {
        const t = k / 10, u = 1 - t;
        frames.push({ transform: `translate(${(u * u * sx + 2 * u * t * cx + t * t * ex).toFixed(1)}px, ${(u * u * sy + 2 * u * t * cy + t * t * ey).toFixed(1)}px) scale(${(1 - t * .5).toFixed(2)})`, opacity: k === 10 ? 0 : 1 });
      }
      dot.animate(frames, { duration: 520 + i * 60, delay: i * 110, easing: "cubic-bezier(.4, 0, .6, 1)", fill: "both" }).finished.then(() => { dot.remove(); onLand?.(); }, () => dot.remove());
    }
    return true;
  };
  let glanceClosed = null;
  const closeGlance = () => {
    if (openPanel !== "glance") return;
    openPanel = null;
    if (el.glance.contains(document.activeElement)) $('[data-do="7"]')?.focus({ preventScroll: true });
    const then = glanceClosed;
    glanceClosed = null;
    if (then) setTimeout(then, 400);
    const finish = () => { el.glance.hidden = true; };
    const row = rowEl("sheet")?.getBoundingClientRect() || glanceFrom;
    if (reduced || !row) { finish(); return; }
    const card = el.gCard.getBoundingClientRect();
    el.gCard.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${row.left - card.left}px, ${row.top - card.top}px) scale(${row.width / card.width}, ${row.height / card.height})`, opacity: 0 }],
      { duration: 260, easing: EASE, fill: "forwards" }).finished.then(() => { el.gCard.getAnimations().forEach(a => a.cancel()); finish(); }, finish);
    el.glance.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: EASE }).finished.then(() => {}, () => {});
  };
  $("[data-g-close]").addEventListener("click", () => { closeGlance(); rowEl("sheet")?.focus?.(); });
  el.glance.addEventListener("click", event => { if (event.target === el.glance) closeGlance(); });

  /* ── Undo ─────────────────────────────────────────────────────────── */
  const undo = () => {
    if (busy) return;
    // After Clear All, Undo is the next step: it brings them back.
    if (stage === 4 && done) { enter(5); perform(); return; }
    if (stage === 5 && !done) { perform(); return; }
    if (!done || stage >= END || lastToast !== stage) return;
    const c = CH[stage];
    done = false;
    clearLit();
    showToast(null);
    if (stage === 2) {
      // Undoing a Cleanup that filed by what it learned is a correction:
      // each folder loses what those tabs' clues gave it.
      for (const d of decisions) if (d.by === "learned") for (const { ctx } of clues(d.key)) {
        const row = learning.get(ctx);
        if (row?.has(d.folder)) { const left = row.get(d.folder) - 1; if (left < .02) row.delete(d.folder); else row.set(d.folder, left); if (!row.size) learning.delete(ctx); }
      }
      renderSidebar(c.from, "return");
      renderLearned();
      meterOn(false);
      if (!learning.size) {
        say("Undone. Undoing a filing takes back what it was based on, so Lima has nothing left to go on. Show it again: drag Chicken pasta bake into Cooking.");
        setTimeout(() => { learning = new Map(); learnedAt.length = 1; tally.hand = 0; enter(1, "return"); }, reduced ? 200 : 900);
        return;
      }
    } else if (stage === 1 || stage === 3 || stage === 8) {
      if (stage === 1) tally.hand = Math.max(0, tally.hand - 1);
      if (stage === 3) tally.corrected = Math.max(0, tally.corrected - 1);
      learning = copyLearning(learnedAt[stage]);
      if (stage !== 8) renderSidebar(c.from, "return");
      renderLearned();
      if (stage === 3) meterOn(false);
    } else renderSidebar(c.from, "return");
    updatePage();
    say("Undone.");
    if (c.drag) demoTimer = setTimeout(demoDrag, 900);
  };

  /* ── The end: everything it learned, assembled ────────────────────── */
  let finaleId = 0;
  const finale = async () => {
    const mine = ++finaleId;
    clearLit();
    showToast(null);
    meterOn(false);
    // The tally: what you did here.
    const values = { ...tally, kept: [...learning.values()].reduce((n, folders) => n + folders.size, 0) };
    const cells = $$("[data-n]", el.ledger);
    cells.forEach(cell => { cell.textContent = still() ? String(values[cell.dataset.n] ?? 0) : "0"; });
    el.ledger.classList.add("on");
    if (still()) {
      for (const edge of edges.values()) edge.path.classList.add("lit");
      chips.forEach(chip => chip.classList.add("lit"));
      barTo(1);
      return;
    }
    // Each line of the ledger counts up while the sidebar shows what it
    // counts: the tabs you filed, the ones Lima filed, the rule's, the one
    // it left alone. Last, every connection it keeps fires into its folder
    // at once and the folders tick, then the network settles back to rest.
    const decided = by => decisions.filter(d => d.by === by).map(d => d.key);
    const EVIDENCE = {
      closed: () => [el.count],
      hand: () => ["pasta"],
      learned: () => decided("learned"),
      corrected: () => ["taberna"],
      rule: () => decided("rule"),
      unsure: () => decided("unsure"),
      blocked: () => ["sheet"],
    };
    const STEP = 340;
    let lit = [];
    cells.forEach((cell, i) => {
      const goal = values[cell.dataset.n] ?? 0;
      const key = cell.dataset.n;
      setTimeout(() => {
        if (mine !== finaleId) return;
        const line = cell.parentElement;
        $$(".ledger .now").forEach(n => n.classList.remove("now"));
        line.classList.add("now");
        const t0 = performance.now();
        const tick = now => {
          const t = Math.min(1, (now - t0) / 380);
          cell.textContent = String(Math.round(goal * (1 - Math.pow(1 - t, 3))));
          if (t < 1 && mine === finaleId) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        line.animate([{ opacity: .3, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: OUT });
        // One line's evidence at a time: the last line's lights go out first.
        lit.forEach(node => node.classList.remove("flash", "pulse", "ruled"));
        lit = [];
        for (const ref of EVIDENCE[key]?.() || []) {
          const node = typeof ref === "string" ? rowEl(ref) : ref;
          if (!node) continue;
          node.classList.add(key === "unsure" ? "pulse" : "flash");
          lit.push(node);
        }
        if (key === "rule") { const r = rowEl("f:shopping"); r?.classList.add("ruled"); if (r) lit.push(r); }
        if (key === "kept") {
          el.threads.classList.add("whole");
          for (const edge of edges.values()) run(edge, 0, 760);
          FOLDERS.forEach(([id]) => {
            const n = rowEl(`f:${id}`)?.querySelector(".n");
            n?.animate([{ transform: "scale(1)" }, { transform: "scale(1.45)", color: getComputedStyle(document.documentElement).getPropertyValue("--signal-ink") }, { transform: "scale(1)" }], { duration: 520, easing: OUT });
          });
          setTimeout(() => {
            if (mine !== finaleId) return;
            el.threads.classList.remove("whole");
            line.classList.remove("now");
            lit.forEach(node => node.classList.remove("flash", "pulse", "ruled"));
            $$(".lit").forEach(node => node.classList.remove("lit"));
          }, 1500);
        }
      }, 300 + i * STEP);
    });
    barTo(1);
    say(`That's Lima. On this page you closed ${values.closed} tabs, filed ${values.hand} by hand and corrected ${values.corrected}; Lima filed ${values.learned} the way you do, a Folder Rule filed ${values.rule}, ${values.unsure} stayed, ${values.blocked} ads and trackers were blocked, and Lima keeps ${values.kept} connections, on this Mac. Nothing was sent anywhere.`);
  };

  // Scrolling on does what you skipped: each chapter you pass is played
  // for you, so the sidebar always matches the page.
  let catching = false;
  let goal = 0;
  const catchUp = async to => {
    goal = Math.max(goal, to);
    if (catching) return;
    catching = true;
    const mine = epoch;
    while (stage < goal && stage <= END && mine === epoch) {
      if (stage < END && !done) {
        // Scrolling ahead while a step plays hurries it to its end.
        if (busy) { quick = true; await wait(120); continue; }
        if (!await perform(goal - stage === 1 ? "ghost" : "skip")) break;
      }
      if (mine !== epoch) break;
      if (stage >= END) break;
      enter(stage + 1);
      if (stage < goal) await wait(reduced ? 0 : 260);
    }
    catching = false;
  };

  let scrolledSince = 0;
  let glanceY = 0;
  let restarting = 0;
  let ticking = false;
  const onScroll = () => {
    scrolledSince = performance.now();
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const sbBox = el.sb.getBoundingClientRect();
      const stuck = sbBox.top <= parseFloat(getComputedStyle(el.sb).top) + 1;
      const line = wideQuery.matches ? innerHeight * .5 : stuck ? sbBox.bottom + 24 : -Infinity;
      let reached = 0;
      chapters.forEach((ch, i) => { if (ch.getBoundingClientRect().top < line) reached = i; });
      drawThreads();
      placeHint();
      if (openPanel === "glance" && !busy && Math.abs(scrollY - glanceY) > 160) closeGlance();
      if (restarting && (scrollY < 8 || performance.now() > restarting)) restarting = 0;
      if (reached > stage && !restarting) catchUp(reached);
    });
  };
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", () => { drawThreads(); placeHint(); }, { passive: true });

  const nudge = () => {
    const c = CH[stage];
    if (!c || done) return;
    el.hint.animate(reduced ? [{ opacity: 1 }, { opacity: .4 }, { opacity: 1 }]
      : [{ transform: el.hint.style.transform }, { transform: `${el.hint.style.transform} scale(1.08)` }, { transform: el.hint.style.transform }], { duration: 320, easing: EASE });
    say(`First: ${$(`[data-ch="${stage}"] h1, [data-ch="${stage}"] h2`).textContent} ${c.hint}.`);
  };

  /* ── Input ────────────────────────────────────────────────────────── */
  const restart = () => {
    epoch += 1;
    goal = 0;
    busy = false;
    held = null;
    quick = false;
    ghostHide();
    closeSearch();
    closeGlance();
    finaleId += 1;
    learning = new Map();
    enabled = true;
    el.sw.setAttribute("aria-checked", "true");
    learnedAt.length = 0;
    Object.keys(tally).forEach(k => { tally[k] = 0; });
    el.ledger.classList.remove("on");
    renderLearned();
    renderSidebar(S0, "return");
    enter(0, "none");
    restarting = performance.now() + 2500;
    scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  };

  document.addEventListener("click", event => {
    const target = event.target.closest("[data-act], [data-do], [data-restart], [data-forget], [data-switch]");
    if (!target) {
      // A tab row: the Glance step opens the recipe.
      const row = event.target.closest(".row.tab");
      if (row && row.dataset.key === "sheet" && stage === 7 && !done && !busy) { glanceY = scrollY; viaKeyboard = false; perform(); }
      return;
    }
    viaKeyboard = event.detail === 0;
    // The sidebar's search field opens the panel for you to type in.
    viaKey = target.matches('[data-act="search"]');
    if (target.matches("[data-restart]")) return restart();
    if (target.matches("[data-switch]")) {
      if (stage < 8) return nudge();
      enabled = !enabled;
      target.setAttribute("aria-checked", String(enabled));
      $("[data-l-where]").textContent = enabled ? "On this Mac" : "Off: kept, not used";
      renderLearned();
      say(enabled ? "Learning on." : "Learning off. What it learned is kept but not used, until you turn it back on or Reset.");
      return;
    }
    if (target.matches("[data-forget]")) {
      if (stage < 8 || busy) return nudge();
      if (stage === 8 && !done) { perform(); return; }
      const ctx = target.dataset.forget;
      learning.delete(ctx);
      renderLearned();
      say(`Forgot ${label(ctx)}.`);
      return;
    }
    if (target.matches("[data-do]")) {
      const i = Number(target.dataset.do);
      if (i === 7) glanceY = scrollY;
      if (i === stage && !done) perform();
      else if (i > stage) catchUp(i).then(() => { if (stage === i && !done) perform(); });
      return;
    }
    const act = target.dataset.act;
    if (act === "undo") return undo();
    if (act === "reset") {
      if (stage < 8) return nudge();
      learning = new Map();
      renderLearned();
      say("Reset. Lima has forgotten everything it learned.");
      if (stage === 8 && !done) { done = true; updatePage(); }
      return;
    }
    if (act === "search" && stage > 6) { openSearch(); return; }
    if (CH[stage] && !done && CH[stage].act === act) perform();
    else nudge();
  });

  // Drag a tab onto its folder. A tap does the same on touch.
  el.sb.addEventListener("pointerdown", event => {
    const node = event.target.closest(".row.draggable");
    if (!node || busy || done || event.button > 0) return;
    clearTimeout(demoTimer);
    ghostHide();
    held = { node, x: event.clientX, y: event.clientY, moved: false, id: event.pointerId };
    try { node.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
  });
  const dropRow = () => rowEl(`f:${CH[stage].drag[1]}`);
  const overFolder = (x, y) => {
    const r = dropRow().getBoundingClientRect();
    return x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 10 && y <= r.bottom + 10;
  };
  el.sb.addEventListener("pointermove", event => {
    if (!held || event.pointerId !== held.id) return;
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (!held.moved && Math.hypot(dx, dy) < 4) return;
    if (!held.moved) { held.moved = true; held.node.classList.add("lifted"); el.hint.classList.remove("on"); }
    const over = overFolder(event.clientX, event.clientY);
    held.node.style.transform = `translate(${dx}px, ${dy}px) scale(${over ? .94 : 1.02})`;
    held.node.classList.toggle("over", over);
    dropRow().classList.toggle("drop-over", over);
  });
  const drop = event => {
    if (!held || event.pointerId !== held.id) return;
    const { node, moved } = held;
    const hit = !moved || (event.type === "pointerup" && overFolder(event.clientX, event.clientY));
    dropRow().classList.remove("drop-over");
    if (hit) {
      perform().then(() => { held = null; });
      return;
    }
    const from = node.style.transform;
    node.style.transform = "";
    node.classList.remove("lifted", "over");
    if (!reduced) node.animate([{ transform: from }, { transform: "none" }], { duration: 220, easing: EASE });
    held = null;
    placeHint();
    demoTimer = setTimeout(demoDrag, 2400);
  };
  el.sb.addEventListener("pointerup", drop);
  el.sb.addEventListener("pointercancel", drop);

  // ⌘Z undoes the last thing, like Lima's toast; ⌘K opens Lima Search once
  // the page has shown it; Escape closes what's open.
  addEventListener("keydown", event => {
    const typing = /input|textarea/i.test(event.target.tagName);
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && key === "z" && !typing && (done || stage === 5)) { event.preventDefault(); undo(); }
    else if ((event.metaKey || event.ctrlKey) && key === "k" && stage >= 6 && !openPanel) {
      event.preventDefault();
      viaKey = true;
      if (stage === 6 && !done && !busy) perform();
      else openSearch();
    } else if (key === "escape" && openPanel === "glance") { closeGlance(); }
  });

  renderSidebar(S0, "instant");
  renderLearned();
  enter(0, "instant");
  if (document.fonts?.ready) document.fonts.ready.then(() => { drawThreads(); placeHint(); });
  onScroll();
})();
