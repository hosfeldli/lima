// lima.liamhosfeld.com: the live release details from the signed update
// feed, a "send to my Mac" fallback off the Mac, and the home page, which is
// a Lima window: a sidebar of sample tabs beside the page, driven by what
// the visitor does (or by scrolling past). The threads follow Lima's
// learning.snapshot: a tab you file by hand joins its site and title words
// to the folder; Cleanup filing for you uses those threads and adds none.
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
  // opens the next. What Lima learns is drawn as threads from the words it
  // noted to the folder, across the page's margin.
  const story = $("[data-story]");
  if (!story) return;

  const reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = reducedQuery.matches;
  reducedQuery.addEventListener?.("change", () => { reduced = reducedQuery.matches; });
  const wideQuery = matchMedia("(min-width: 960px)");
  const EASE = "cubic-bezier(.2, .8, .25, 1)";
  const wait = ms => new Promise(resolve => setTimeout(resolve, reduced ? Math.min(ms, 60) : ms));

  // Sample tabs. Every site is invented.
  const TABS = {
    guide: ["Four days in Lisbon", "c-guide", "L"],
    pasta: ["Chicken pasta bake", "c-baker", "W"],
    flat: ["Alfama flat with a view", "c-stay", "S"],
    flat2: ["Alfama flat with a view", "c-stay", "S"],
    blank1: ["New Tab", "c-blank", "+"],
    blank2: ["New Tab", "c-blank", "+"],
    pr: ["Fix sidebar scroll #214", "c-forge", "F"],
    issue: ["Sidebar jumps on scroll #198", "c-forge", "F"],
    sheet: ["Sheet-pan chicken thighs", "c-baker", "W"],
    creamy: ["Creamy chicken pasta", "c-bake", "B"],
    news: ["Markets close higher", "c-daily", "D"],
  };
  const LISBON = ["g:lisbon", "Lisbon", ["guide", "flat"]];
  const FORGE = ["g:forge", "Sidebar scroll", ["pr", "issue"]];
  const TAUGHT = ["wb", "chicken", "pasta", "bake"];
  // Sheet-pan chicken thighs uses the site and "chicken"; Creamy chicken
  // pasta uses "chicken" and "pasta". Each line runs once.
  const USED = [["wb", 0], ["chicken", 70], ["pasta", 140]];

  const S0 = { cooking: [], temp: ["guide", "pasta", "flat", "blank1", "pr", "flat2", "issue", "blank2"], taught: false };
  const S1 = { cooking: [], temp: [LISBON, FORGE, "pasta"], taught: false };
  const S2 = { cooking: ["pasta"], temp: [LISBON, FORGE], taught: true };
  const S3pre = { cooking: ["pasta"], temp: [LISBON, FORGE, "sheet", "news", "creamy"], taught: true };
  const S3 = { cooking: ["pasta", "sheet", "creamy"], temp: [LISBON, FORGE, "news"], taught: true };
  const S4 = { cooking: ["pasta", "sheet", "creamy"], temp: [], taught: true };
  const S5 = { cooking: ["pasta", "sheet", "creamy"], temp: [], taught: false };

  const el = {
    sb: $("[data-sb]"), kept: $('[data-zone="kept"]'), temp: $('[data-zone="temp"]'), head: $(".sb-head"),
    toast: $("[data-toast]"), toastText: $("[data-toast-text]"), hint: $("[data-hint]"),
    learned: $("[data-learned]"), empty: $("[data-l-empty]"), threads: $("[data-threads]"), ghost: $("[data-ghost]"),
    live: $("[data-live]"),
  };
  const tools = { cleanup: $('[data-act="cleanup"]'), clear: $('[data-act="clear"]'), reset: $('[data-act="reset"]') };
  const chips = Object.fromEntries($$("[data-chip]").map(node => [node.dataset.chip, node]));
  // On a phone the same words sit under Cooking in the sidebar itself.
  const minis = Object.fromEntries($$("[data-chip-mini]").map(node => [node.dataset.chipMini, node]));
  const sbLearned = $(".sb-learned");
  const chapters = $$("[data-ch]", story);
  const rowEl = key => $(`.rows > .row[data-key="${key}"]`, el.sb);

  const CH = [
    { act: "cleanup", from: S0, to: S1, motion: "gather", target: () => tools.cleanup, hint: "Tidy up", toast: ["3 tabs closed", "2 groups"] },
    { act: "file", from: S1, to: S2, motion: "gather", target: () => rowEl("f:cooking"), hint: "Drag Chicken pasta bake here", toast: ["Moved to Cooking"] },
    { act: "cleanup", from: S3pre, to: S3, motion: "gather", target: () => tools.cleanup, hint: "Once more", toast: ["2 filed the way you do"] },
    { act: "clear", from: S3, to: S4, motion: "sweep", target: () => tools.clear, hint: "Clear the rest", toast: ["5 tabs cleared"] },
    { act: "reset", from: S4, to: S5, motion: "none", target: () => tools.reset, hint: "Forget it", toast: null },
  ];
  const END = CH.length;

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
    const kept = [{ key: "f:cooking", kind: "folder", label: "Cooking", n: state.cooking.length }];
    for (const id of state.cooking) kept.push({ key: id, kind: "tab", child: true });
    const temp = [];
    for (const item of state.temp) {
      if (typeof item === "string") temp.push({ key: item, kind: "tab" });
      else {
        temp.push({ key: item[0], kind: "group", label: item[1], n: item[2].length });
        for (const id of item[2]) temp.push({ key: id, kind: "tab", child: true });
      }
    }
    return { kept, temp };
  };

  const paint = (node, row) => {
    node.className = `row ${row.kind}${row.child ? " child" : ""}`;
    node.dataset.key = row.key;
    const sig = `${row.kind}:${row.label || ""}:${row.n ?? ""}`;
    if (node.dataset.painted === sig) return;
    node.dataset.painted = sig;
    node.replaceChildren();
    if (row.kind === "tab") {
      const [title, color, letter] = TABS[row.key];
      node.append(span(`fav ${color}`, letter), span("title", title));
      node.setAttribute("aria-label", title);
    } else {
      node.append(icon(row.kind === "folder" ? "folder" : "group"), span("title", row.label), span("n", row.n ? String(row.n) : ""));
      node.setAttribute("aria-label", `${row.kind === "folder" ? "Folder" : "Group"} ${row.label}, ${row.n || "no"} tab${row.n === 1 ? "" : "s"}`);
    }
  };

  const allRows = () => $$(".rows > .row", el.sb);

  // Gather, sweep and return: every row that stays travels from where it
  // was to where it belongs (FLIP), so nothing jumps.
  let held = null;
  const renderSidebar = (state, motion = "gather") => {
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
      node.animate(out, { duration: reduced ? 110 : motion === "sweep" ? 240 : 160, easing: EASE, fill: "both" })
        .finished.then(() => node.remove(), () => node.remove());
    }

    if (!animate) return;
    // Only a row that passes another staying row (or the dropped tab)
    // travels on a raised layer; rows that shift together stay flat.
    const after = allRows().map(node => node.dataset.key);
    const staying = after.filter(key => first.has(key));
    const oldRank = new Map(firstOrder.filter(key => wanted.has(key)).map((key, i) => [key, i]));
    const newRank = new Map(staying.map((key, i) => [key, i]));
    const flips = (key, other) => other !== key
      && Math.sign(oldRank.get(other) - oldRank.get(key)) !== Math.sign(newRank.get(other) - newRank.get(key));
    const moves = [...allRows().filter(node => first.has(node.dataset.key)).map(node => [node, first.get(node.dataset.key)]), [el.head, headFirst]]
      .map(([node, from]) => { const to = node.getBoundingClientRect(); return [node, from.left - to.left, from.top - to.top]; })
      .filter(([, dx, dy]) => Math.abs(dx) >= .5 || Math.abs(dy) >= .5);
    const css = getComputedStyle(document.documentElement);
    const raised = { bg: css.getPropertyValue("--bg").trim(), soft: css.getPropertyValue("--shadow-soft").trim(), lifted: css.getPropertyValue("--shadow").trim() };
    // Of two rows that swap places, only the one that travels farther rises.
    const travel = new Map(moves.map(([node, , dy]) => [node.dataset.key, Math.abs(dy)]));
    const crosses = key => staying.some(other => flips(key, other) && (travel.get(other) || 0) < (travel.get(key) || 0));
    for (const [node, dx, dy] of moves) {
      // Reduce Motion: closing rows fade first, then moved rows appear in place.
      if (reduced) { node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: 100, easing: EASE, fill: "backwards" }); continue; }
      const lift = node === held?.node;
      const crossing = node !== el.head && (lift || crosses(node.dataset.key));
      const from = { transform: `translate(${dx}px, ${dy}px)${lift ? " scale(1.02)" : ""}`, easing: EASE };
      // The transform eases across the whole move; the raised layer runs on
      // linear time so it holds until the row has nearly landed.
      const frames = crossing
        ? [{ ...from, backgroundColor: lift ? raised.bg : "transparent", boxShadow: lift ? raised.lifted : "none" },
          { backgroundColor: raised.bg, boxShadow: raised.soft, offset: .1 },
          { backgroundColor: raised.bg, boxShadow: raised.soft, offset: .88 },
          { transform: "none", backgroundColor: "transparent", boxShadow: "none" }]
        : [from, { transform: "none" }];
      if (crossing) node.classList.add("moving");
      node.animate(frames, { duration: motion === "return" ? 200 : crossing ? 340 : 240, easing: "linear" })
        .finished.then(() => node.classList.remove("moving"), () => node.classList.remove("moving"));
    }
    entering.forEach((node, i) => {
      node.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
        { duration: reduced ? 160 : 240, delay: reduced || motion === "return" ? 0 : 60 + i * 70, easing: EASE, fill: "backwards" });
    });
  };

  /* ── Threads: what Lima learned, drawn across the margin ──────────── */
  const svgEl = (tag, attrs, parent) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    parent?.append(node);
    return node;
  };
  const edges = {}, comets = {};
  for (const [i, id] of TAUGHT.entries()) {
    edges[id] = svgEl("path", { class: "edge", pathLength: "1" }, el.threads);
    edges[id].style.transitionDelay = `${140 + i * 90}ms`;
    chips[id].style.transitionDelay = `${i * 90}ms`;
  }
  for (const id of TAUGHT) comets[id] = svgEl("path", { class: "comet", pathLength: "1" }, el.threads);

  const drawThreads = () => {
    const folder = rowEl("f:cooking");
    if (!folder || !wideQuery.matches || !TAUGHT.some(id => edges[id].classList.contains("on"))) return;
    const f = folder.getBoundingClientRect();
    const fx = el.sb.getBoundingClientRect().right + 1, fy = f.top + f.height / 2;
    for (const id of TAUGHT) {
      const c = chips[id].getBoundingClientRect();
      const cx = c.left - 4, cy = c.top + c.height / 2;
      const mid = fx + (cx - fx) * .55;
      const d = `M${cx.toFixed(1)} ${cy.toFixed(1)} C ${mid.toFixed(1)} ${cy.toFixed(1)}, ${mid.toFixed(1)} ${fy.toFixed(1)}, ${fx.toFixed(1)} ${fy.toFixed(1)}`;
      if (!edges[id].classList.contains("on") || edges[id].getAttribute("d") === d) continue;
      edges[id].setAttribute("d", d);
      comets[id].setAttribute("d", d);
    }
  };

  const renderLearned = taught => {
    for (const id of TAUGHT) {
      chips[id].classList.toggle("on", taught);
      minis[id]?.classList.toggle("on", taught);
      edges[id].classList.toggle("on", taught);
    }
    el.empty.classList.toggle("on", !taught);
    sbLearned?.classList.toggle("on", taught);
    el.learned.classList.toggle("taught", taught);
    drawThreads();
  };

  const clearLit = () => {
    $$(".lit").forEach(node => node.classList.remove("lit"));
    Object.values(comets).forEach(comet => comet.getAnimations().forEach(a => a.cancel()));
  };
  // A thread in use: the word lights, and a spark runs to the folder.
  const light = runs => {
    for (const [id, delay] of runs) {
      edges[id].classList.add("lit");
      chips[id].classList.add("lit");
      minis[id]?.classList.add("lit");
      if (reduced) continue;
      comets[id].animate(
        [{ strokeDashoffset: .22, opacity: 0 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .8 }, { strokeDashoffset: -1, opacity: 0 }],
        { duration: 560, delay, easing: "cubic-bezier(.45, 0, .25, 1)" });
    }
    rowEl("f:cooking")?.classList.add("lit");
  };

  /* ── The hint beside what to press, and the ghost cursor ──────────── */
  const placeHint = () => {
    const c = CH[stage];
    const show = c && !done && !busy;
    el.hint.classList.toggle("on", Boolean(show));
    if (!show) return;
    const t = c.target()?.getBoundingClientRect();
    if (!t) return;
    const s = el.sb.getBoundingClientRect();
    if (el.hint.textContent !== c.hint) el.hint.textContent = c.hint;
    // Beside the sidebar on a wide window; on a phone, in the sidebar's own
    // free space next to the target.
    const w = el.hint.offsetWidth;
    let x, y = t.top + t.height / 2, point = "left";
    if (wideQuery.matches) x = (c.act === "reset" ? t.right : s.right) + 12;
    else if (c.act === "file") { x = t.right - w - 10; point = "none"; }
    else if (c.act === "cleanup") { x = t.left - w - 10; point = "right"; }
    else if (c.act === "clear") { x = t.right - w; y = t.bottom + 20; point = "up"; }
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
    el.ghost.getAnimations().forEach(x => x.commitStyles?.());
    el.ghost.getAnimations().forEach(x => x.cancel());
    el.ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: a ? 200 : 0, fill: "forwards" });
  };
  // The ghost presses the button (or carries the tab) when you scroll past.
  const ghostDo = async c => {
    if (reduced || !wideQuery.matches) return;
    if (c.act === "file") {
      const row = rowEl("pasta");
      if (row) { await ghostMove(centre(row), 420); }
      return;
    }
    const target = c.target();
    if (!target) return;
    await ghostMove(centre(target), 460);
    await ghostMove(centre(target), 120, " scale(.85)");
  };

  // While step two waits, the ghost shows the drag, then gets out of the way.
  let demoTimer = 0;
  const demoDrag = async () => {
    clearTimeout(demoTimer);
    if (stage !== 1 || done || busy || held || reduced || !wideQuery.matches) return;
    const row = rowEl("pasta"), folder = rowEl("f:cooking");
    if (!row || !folder) return;
    ghostAt = null;
    await ghostMove(centre(row), 360);
    if (stage !== 1 || done || held) return ghostHide();
    await ghostMove(centre(folder), 900);
    ghostHide();
    demoTimer = setTimeout(demoDrag, 2600);
  };

  /* ── Chapters ─────────────────────────────────────────────────────── */
  const say = text => { el.live.textContent = ""; requestAnimationFrame(() => { el.live.textContent = text; }); };

  const showToast = parts => {
    el.sb.classList.toggle("toasting", Boolean(parts));
    if (!parts) { el.toast.hidden = true; return; }
    el.toastText.replaceChildren(span("", parts[0]), ...(parts[1] ? [span("toast-more", ` · ${parts[1]}`)] : []));
    el.toast.hidden = false;
    // On a phone the toast sits over the Tabs header, so it covers neither
    // tabs nor the text you're reading.
    el.toast.style.top = wideQuery.matches ? "" : `${el.head.offsetTop + 1}px`;
    if (!reduced) el.toast.animate([{ opacity: 0, transform: "translateY(8px) scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: EASE });
  };

  const setTargets = () => {
    $$(".is-target").forEach(node => node.classList.remove("is-target"));
    $$(".drop-hint").forEach(node => node.classList.remove("drop-hint"));
    $$(".row.draggable").forEach(node => node.classList.remove("draggable"));
    const c = CH[stage];
    for (const [name, tool] of Object.entries(tools)) tool.setAttribute("aria-disabled", String(!c || done || c.act !== name));
    if (!c || done) return;
    if (c.act === "file") {
      rowEl("pasta")?.classList.add("is-target", "draggable");
      rowEl("f:cooking")?.classList.add("drop-hint");
    } else c.target()?.classList.add("is-target");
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
    settle(500);
  };

  const enter = (index, motion = "gather") => {
    stage = index;
    done = false;
    clearLit();
    showToast(null);
    const c = CH[stage];
    if (c) {
      const showing = allRows().map(node => node.dataset.key).join();
      const { kept, temp } = rowsFor(c.from);
      if (showing !== [...kept, ...temp].map(row => row.key).join()) renderSidebar(c.from, motion);
      renderLearned(c.from.taught);
    }
    updatePage();
    if (stage === 1) { clearTimeout(demoTimer); demoTimer = setTimeout(demoDrag, 900); }
  };

  let lastAction = 0;
  // Restart bumps the epoch, so anything still playing from before stops.
  let epoch = 0;
  let viaKeyboard = false;
  const perform = async (auto = false) => {
    if (busy || done || stage >= END) return false;
    busy = true;
    const mine = epoch;
    const c = CH[stage];
    clearTimeout(demoTimer);
    placeHint();
    if (auto === "ghost") await ghostDo(c);
    if (mine !== epoch) { busy = false; return false; }
    if (c.act === "cleanup") {
      tools.cleanup.classList.add("working");
      if (c.to.taught) {
        light(USED);
        await wait(590);
      } else await wait(140);
      renderSidebar(c.to, c.motion);
      setTimeout(() => tools.cleanup.classList.remove("working"), reduced ? 200 : 700);
    } else if (c.act === "file") {
      if (auto && !reduced && wideQuery.matches) ghostMove(centre(rowEl("f:cooking")), 340);
      renderSidebar(c.to, "gather");
      await wait(260);
      renderLearned(true);
    } else if (c.act === "clear") {
      renderSidebar(c.to, "sweep");
    } else if (c.act === "reset") {
      renderLearned(false);
    }
    if (auto) ghostHide();
    if (mine !== epoch) { busy = false; return false; }
    done = true;
    busy = false;
    showToast(c.toast);
    lastToast = "step";
    renderLearned(c.to.taught);
    updatePage();
    settle(900);
    const payoff = $(`[data-payoff="${stage}"]`);
    if (!reduced) payoff.animate([{ opacity: .35, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: EASE });
    say(payoff.textContent.trim());
    if (!auto) {
      lastAction = performance.now();
      const at = lastAction;
      // From the keyboard, focus moves on to the next step's button.
      if (viaKeyboard) $(`[data-ch="${stage + 1}"] [data-do], [data-ch="${stage + 1}"] .button`)?.focus({ preventScroll: true });
      // Bring the next part of the page up, unless you've moved on yourself.
      setTimeout(() => {
        if (at !== lastAction || scrolledSince > at || mine !== epoch) return;
        const next = chapters[stage + 1];
        if (!next) return;
        const top = next.getBoundingClientRect().top;
        if (top > innerHeight * .62) scrollBy({ top: top - innerHeight * .3, behavior: reduced ? "auto" : "smooth" });
      }, reduced ? 300 : c.act === "file" ? 1800 : 1300);
    }
    return true;
  };

  let rewound = false;
  const learnedNow = () => (stage < 4 || (stage === 4 && !done)) && stage >= 2 || (stage === 1 && done);
  const rewind = async () => {
    if (busy || rewound) return;
    if (stage < 3 || (stage === 3 && !done)) {
      await catchUp(3);
      if (stage === 3 && !done) await perform("skip");
    }
    rewound = true;
    clearLit();
    renderSidebar({ cooking: S4.cooking, temp: [LISBON, FORGE, "news"], taught: learnedNow() }, "return");
    showToast(["5 tabs back from Rewind"]);
    lastToast = "rewind";
    $("[data-rewind-payoff]").classList.add("shown");
    $("[data-rewind]").setAttribute("aria-disabled", "true");
    settle(700);
    say($("[data-rewind-payoff]").textContent.trim());
  };
  let lastToast = "";
  const unrewind = () => {
    rewound = false;
    lastToast = "";
    showToast(null);
    renderSidebar({ cooking: S4.cooking, temp: [], taught: learnedNow() }, "sweep");
    $("[data-rewind-payoff]").classList.remove("shown");
    $("[data-rewind]").setAttribute("aria-disabled", "false");
    settle(500);
    say("Cleared again.");
  };

  const undo = () => {
    if (lastToast === "rewind") return unrewind();
    if (!done || busy || stage >= END) return;
    const c = CH[stage];
    done = false;
    clearLit();
    showToast(null);
    renderSidebar(c.from, "return");
    renderLearned(c.from.taught);
    updatePage();
    say("Undone.");
    if (stage === 1) { demoTimer = setTimeout(demoDrag, 900); }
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
    while (stage < goal && stage < END && mine === epoch) {
      if (!done) {
        if (busy) { await wait(120); continue; }
        if (!await perform(goal - stage === 1 ? "ghost" : "skip")) break;
      }
      if (mine !== epoch) break;
      enter(stage + 1);
      if (stage < goal) await wait(reduced ? 0 : 260);
    }
    catching = false;
  };

  let scrolledSince = 0;
  // While Put the tabs back scrolls to the top, passing chapters plays nothing.
  let restarting = 0;
  let ticking = false;
  const onScroll = () => {
    scrolledSince = performance.now();
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      // Read everything first, then write. On a phone the sidebar sticks
      // above the text, so a chapter counts as passed once it slides up
      // under the sidebar.
      const sbBox = el.sb.getBoundingClientRect();
      const stuck = sbBox.top <= parseFloat(getComputedStyle(el.sb).top) + 1;
      const line = wideQuery.matches ? innerHeight * .5 : stuck ? sbBox.bottom + 24 : -Infinity;
      let reached = 0;
      chapters.forEach((ch, i) => { if (ch.getBoundingClientRect().top < line) reached = i; });
      drawThreads();
      placeHint();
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
    say(`First: ${c.hint}.`);
  };

  /* ── Input ────────────────────────────────────────────────────────── */
  document.addEventListener("click", event => {
    const target = event.target.closest("[data-act], [data-do], [data-restart], [data-rewind]");
    if (!target) return;
    viaKeyboard = event.detail === 0;
    if (target.matches("[data-rewind]")) { if (!rewound) rewind(); return; }
    if (target.matches("[data-restart]")) {
      rewound = false;
      lastToast = "";
      $("[data-rewind-payoff]")?.classList.remove("shown");
      $("[data-rewind]")?.setAttribute("aria-disabled", "false");
      epoch += 1;
      goal = 0;
      busy = false;
      held = null;
      ghostHide();
      renderSidebar(S0, "return");
      enter(0, "none");
      restarting = performance.now() + 2500;
      scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
      return;
    }
    if (target.matches("[data-do]")) {
      const i = Number(target.dataset.do);
      if (i === stage && !done) perform();
      else if (i > stage) catchUp(i).then(() => { if (stage === i && !done) perform(); });
      return;
    }
    const act = target.dataset.act;
    if (act === "undo") return undo();
    if (CH[stage] && !done && CH[stage].act === act) perform();
    else nudge();
  });

  // Drag "Chicken pasta bake" onto Cooking. A tap does the same on touch.
  el.sb.addEventListener("pointerdown", event => {
    const node = event.target.closest(".row.draggable");
    if (!node || busy || done || event.button > 0) return;
    clearTimeout(demoTimer);
    ghostHide();
    held = { node, x: event.clientX, y: event.clientY, moved: false, id: event.pointerId };
    try { node.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
  });
  const overCooking = (x, y) => {
    const r = rowEl("f:cooking").getBoundingClientRect();
    return x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 10 && y <= r.bottom + 10;
  };
  el.sb.addEventListener("pointermove", event => {
    if (!held || event.pointerId !== held.id) return;
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (!held.moved && Math.hypot(dx, dy) < 4) return;
    if (!held.moved) { held.moved = true; held.node.classList.add("lifted"); el.hint.classList.remove("on"); }
    const over = overCooking(event.clientX, event.clientY);
    held.node.style.transform = `translate(${dx}px, ${dy}px) scale(${over ? .94 : 1.02})`;
    held.node.classList.toggle("over", over);
    rowEl("f:cooking").classList.toggle("drop-over", over);
  });
  const drop = event => {
    if (!held || event.pointerId !== held.id) return;
    const { node, moved } = held;
    const hit = !moved || (event.type === "pointerup" && overCooking(event.clientX, event.clientY));
    rowEl("f:cooking").classList.remove("drop-over");
    if (hit) {
      // The sidebar reads the lifted position before it lets go, so the tab
      // glides from under the pointer into Cooking.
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

  // ⌘Z undoes the last thing, like Lima's toast.
  addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && done && !/input|textarea/i.test(event.target.tagName)) { event.preventDefault(); undo(); }
  });

  renderSidebar(S0, "instant");
  enter(0, "instant");
  if (document.fonts?.ready) document.fonts.ready.then(() => { drawThreads(); placeHint(); });
  onScroll();
})();
