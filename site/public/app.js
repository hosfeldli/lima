// lima.liamhosfeld.com: the live release details from the signed update
// feed, a "send to my Mac" fallback off the Mac, and Try Lima: a small Lima
// sidebar with sample tabs and a drawing of what Lima learned, driven one
// prompt at a time. The drawing follows Lima's learning.snapshot: a tab you
// file by hand joins its site and title words to the folder; Cleanup filing
// for you uses those connections and adds none.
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

  /* ── Try Lima: five prompts, one action each ───────────────────────── */
  const demo = $("[data-demo]");
  if (!demo) return;

  const reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = reducedQuery.matches;
  reducedQuery.addEventListener?.("change", () => { reduced = reducedQuery.matches; });
  const EASE = "cubic-bezier(.2, .8, .25, 1)";
  const wait = ms => new Promise(resolve => setTimeout(resolve, reduced ? Math.min(ms, 60) : ms));

  // Sample tabs. Every site is invented and ends in .example.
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

  // Each state is what the sidebar and the drawing show.
  const S0 = { cooking: [], temp: ["guide", "pasta", "flat", "blank1", "pr", "flat2", "issue", "blank2"], taught: false };
  const S1 = { cooking: [], temp: [LISBON, FORGE, "pasta"], taught: false };
  const S2 = { cooking: ["pasta"], temp: [LISBON, FORGE], taught: true };
  const S3pre = { cooking: ["pasta"], temp: [LISBON, FORGE, "sheet", "news", "creamy"], taught: true };
  const S3 = { cooking: ["pasta", "sheet", "creamy"], temp: [LISBON, FORGE, "news"], taught: true };
  const S4 = { cooking: ["pasta", "sheet", "creamy"], temp: ["guide"], taught: true };
  const S5 = { cooking: ["pasta", "sheet", "creamy"], temp: ["guide"], taught: false };

  // Sheet-pan chicken thighs uses the site and "chicken"; Creamy chicken
  // pasta uses "chicken" and "pasta". Each line runs once.
  const USED = [["wb", 0], ["chicken", 120], ["pasta", 380]];
  const STEPS = [
    { act: "cleanup", from: S0, to: S1, motion: "gather",
      text: "Press Clean Up to tidy these tabs.",
      sub: "It's the broom at the top of your tabs.",
      toast: ["3 tabs closed", "2 groups"],
      payoff: "Duplicates and blank tabs closed, related tabs grouped. Tidying up teaches Lima nothing." },
    { act: "file", from: S1, to: S2, motion: "gather", alt: "Move it for me",
      text: "Drag “Chicken pasta bake” into Cooking.",
      sub: "Filing a tab by hand is how Lima learns.",
      toast: ["Moved to Cooking"],
      payoff: "Lima joined the tab's site and title words to Cooking, on the right. That's all it learned." },
    { act: "cleanup", from: S3pre, to: S3, motion: "gather",
      text: "Two more recipes opened. Press Clean Up again.",
      sub: "One is from the same site. One shares its words.",
      toast: ["2 filed the way you do"],
      payoff: "Both went into Cooking along the lit lines, the way you filed the first. The news tab stayed: Lima files only what it's sure of." },
    { act: "clear", from: S3, to: S4, motion: "sweep",
      text: "Done for the day? Press Clear All.",
      sub: "It closes loose tabs and keeps the one you're on.",
      toast: ["4 tabs cleared"],
      payoff: "Your folder stays. Undo brings the tabs back, and Browsing Rewind keeps them for 30 days." },
    { act: "reset", from: S4, to: S5, motion: "none",
      text: "It's yours to forget. Press Reset.",
      sub: "What Lima learns stays on your Mac.",
      toast: null,
      payoff: "All forgotten. It never left this Mac, and it never closed or deleted a thing." },
  ];

  const el = {
    count: $("[data-count]", demo), dots: $$("[data-dots] i", demo),
    prompt: $("[data-prompt]", demo), text: $("[data-prompt-text]", demo), sub: $("[data-prompt-sub]", demo),
    payoff: $("[data-payoff]", demo), payoffText: $("[data-payoff-text]", demo), alt: $("[data-alt]", demo),
    stage: $("[data-stage]", demo), finale: $("[data-finale]", demo),
    kept: $('[data-zone="kept"]', demo), temp: $('[data-zone="temp"]', demo), head: $(".sb-head", demo), sb: $(".sb", demo),
    toast: $("[data-toast]", demo), toastText: $("[data-toast-text]", demo),
    svg: $("[data-net-svg]", demo), empty: $("[data-net-empty]", demo),
    next: $("[data-next]", demo), nextLabel: $("[data-next-label]", demo), back: $("[data-back]", demo),
    skip: $("[data-skip]", demo), restartFoot: $(".demo-foot [data-restart]", demo), foot: $("[data-foot]", demo),
    live: $("[data-live]", demo),
  };
  const tools = { cleanup: $('[data-act="cleanup"]', demo), clear: $('[data-act="clear"]', demo), reset: $('[data-act="reset"]', demo) };

  let step = 0;
  let done = false;
  let busy = false;
  let shown = null;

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

  // A flat list of rows per zone: a folder or group header, then its tabs.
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
    node.className = `row ${row.kind}${row.child ? " child" : ""}${row.key === "guide" ? " current" : ""}`;
    node.dataset.key = row.key;
    if (node.dataset.painted === `${row.kind}:${row.label || ""}:${row.n ?? ""}`) return;
    node.dataset.painted = `${row.kind}:${row.label || ""}:${row.n ?? ""}`;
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

  const allRows = () => $$(".row", el.sb).filter(node => !node.classList.contains("leaving"));

  // Gather, sweep and return: every row that stays travels from where it
  // was to where it belongs (FLIP), so nothing jumps.
  const renderSidebar = (state, motion = "gather") => {
    const first = new Map(allRows().map(node => [node.dataset.key, node.getBoundingClientRect()]));
    const headFirst = el.head.getBoundingClientRect();
    const sbRect = el.sb.getBoundingClientRect();
    const existing = new Map(allRows().map(node => [node.dataset.key, node]));
    for (const node of [...existing.values(), el.head]) node.getAnimations().forEach(a => a.cancel());
    for (const node of existing.values()) { node.style.transform = ""; node.classList.remove("lifted"); }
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
      if (!animate || reduced) { node.remove(); continue; }
      const out = motion === "sweep" ? [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-18px)" }]
        : [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.94)" }];
      node.animate(out, { duration: motion === "sweep" ? 240 : 160, easing: EASE, fill: "both" })
        .finished.then(() => node.remove(), () => node.remove());
    }

    if (!animate) return;
    const moves = [...allRows().filter(node => first.has(node.dataset.key)).map(node => [node, first.get(node.dataset.key)]), [el.head, headFirst]]
      .map(([node, from]) => { const to = node.getBoundingClientRect(); return [node, from.left - to.left, from.top - to.top]; })
      .filter(([, dx, dy]) => Math.abs(dx) >= .5 || Math.abs(dy) >= .5);
    const css = getComputedStyle(demo);
    const raised = { bg: css.getPropertyValue("--bg").trim(), soft: css.getPropertyValue("--shadow-soft").trim(), lifted: css.getPropertyValue("--shadow").trim() };
    for (const [node, dx, dy] of moves) {
      if (reduced) { node.animate([{ opacity: .4 }, { opacity: 1 }], { duration: 180, easing: EASE }); continue; }
      const lift = node === held?.node;
      // A tab that crosses other rows travels above them on a raised layer
      // that fades in and out with the move; a dropped tab stays lifted
      // until it lands.
      const crossing = node !== el.head && (lift || Math.abs(dy) > 40);
      const from = { transform: `translate(${dx}px, ${dy}px)${lift ? " scale(1.02)" : ""}` };
      const frames = crossing && !node.classList.contains("current")
        ? [{ ...from, backgroundColor: lift ? raised.bg : "transparent", boxShadow: lift ? raised.lifted : "none" },
          { backgroundColor: raised.bg, boxShadow: raised.soft, offset: .18 },
          { backgroundColor: raised.bg, boxShadow: raised.soft, offset: .78 },
          { transform: "none", backgroundColor: "transparent", boxShadow: "none" }]
        : [from, { transform: "none" }];
      if (crossing) node.classList.add("moving");
      node.animate(frames, { duration: motion === "return" ? 200 : crossing ? 340 : 240, easing: EASE })
        .finished.then(() => node.classList.remove("moving"), () => node.classList.remove("moving"));
    }
    entering.forEach((node, i) => {
      node.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
        { duration: reduced ? 160 : 240, delay: reduced || motion === "return" ? 0 : 60 + i * 70, easing: EASE, fill: "backwards" });
    });
  };

  /* ── The drawing of what Lima learned ─────────────────────────────── */
  // Left: the site and the words of the tab you filed. Right: the folder.
  // A line's width is its strength: one filing gives 1 − e^(−1/2) ≈ 0.39.
  const NODES = [["wb", "weekdaybaker.example", 44], ["chicken", "chicken", 92], ["pasta", "pasta", 140], ["bake", "bake", 188]];
  const DOT = 150, FOLDER_X = 248;
  const FOLDER_Y = 116;
  const svgEl = (tag, attrs, parent) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    parent?.append(node);
    return node;
  };
  const net = { edges: {}, comets: {}, dots: {}, labels: {} };
  {
    const g = svgEl("g", { class: "edges" }, el.svg);
    const c = svgEl("g", { class: "comets" }, el.svg);
    const n = svgEl("g", { class: "nodes" }, el.svg);
    NODES.forEach(([id, label, y], i) => {
      const d = `M${DOT + 6} ${y} C ${DOT + 56} ${y}, ${FOLDER_X - 46} ${FOLDER_Y}, ${FOLDER_X} ${FOLDER_Y}`;
      net.edges[id] = svgEl("path", { d, class: "edge", pathLength: "1" }, g);
      net.edges[id].style.transitionDelay = `${140 + i * 90}ms`;
      net.comets[id] = svgEl("path", { d, class: "comet", pathLength: "1" }, c);
      const dot = svgEl("g", { class: "node in" }, n);
      dot.style.transitionDelay = `${140 + i * 90}ms`;
      svgEl("circle", { cx: DOT, cy: y, r: 5.5 }, dot);
      svgEl("text", { x: DOT - 13, y: y + 4.5, "text-anchor": "end" }, dot).textContent = label;
      net.dots[id] = dot;
    });
    const folder = svgEl("g", { class: "node out" }, n);
    svgEl("rect", { x: FOLDER_X, y: FOLDER_Y - 13, width: 26, height: 26, rx: 7 }, folder);
    svgEl("path", { d: `M${FOLDER_X + 7} ${FOLDER_Y - 3.5}h4l1.6 1.8h6.4v7.2h-12z`, class: "glyph" }, folder);
    svgEl("text", { x: FOLDER_X + 34, y: FOLDER_Y + 5 }, folder).textContent = "Cooking";
    net.folder = folder;
  }

  const renderNet = taught => {
    for (const id of TAUGHT) {
      net.edges[id].classList.toggle("on", taught);
      net.dots[id].classList.toggle("on", taught);
    }
    net.folder.classList.toggle("on", taught);
    el.svg.setAttribute("aria-label", taught
      ? "What Lima learned: weekdaybaker.example, chicken, pasta and bake each connected to Cooking."
      : "Nothing learned yet.");
    el.empty.classList.toggle("on", !taught);
  };

  const clearLit = () => {
    $$(".lit", el.svg).forEach(node => node.classList.remove("lit"));
    Object.values(net.comets).forEach(comet => comet.getAnimations().forEach(a => a.cancel()));
  };
  // A line in use: a lime spark runs from the word to the folder.
  const light = runs => {
    for (const [id, delay] of runs) {
      net.edges[id].classList.add("lit");
      net.dots[id].classList.add("lit");
      net.folder.classList.add("lit");
      if (reduced) continue;
      net.comets[id].animate(
        [{ strokeDashoffset: .22, opacity: 0 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .8 }, { strokeDashoffset: -1, opacity: 0 }],
        { duration: 720, delay, easing: "cubic-bezier(.45, 0, .25, 1)" });
    }
  };

  /* ── Steps ────────────────────────────────────────────────────────── */
  // On a phone the drawing sits below the sidebar: bring it into view when
  // the step's payoff happens there.
  const narrowQuery = matchMedia("(max-width: 760px)");
  const netPanel = $("[data-net]", demo);
  const reveal = async () => {
    if (!narrowQuery.matches) return;
    const r = netPanel.getBoundingClientRect();
    if (r.top >= 120 && r.bottom <= innerHeight - 60) return;
    netPanel.scrollIntoView({ block: "end", behavior: reduced ? "auto" : "smooth" });
    await wait(420);
  };
  const say = text => { el.live.textContent = ""; requestAnimationFrame(() => { el.live.textContent = text; }); };

  const showToast = parts => {
    if (!parts) { el.toast.hidden = true; return; }
    el.toastText.replaceChildren(span("", parts[0]), ...(parts[1] ? [span("toast-more", ` · ${parts[1]}`)] : []));
    el.toast.hidden = false;
    if (!reduced) el.toast.animate([{ opacity: 0, transform: "translateY(8px) scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: EASE });
  };

  const setTargets = () => {
    $$(".is-target", demo).forEach(node => node.classList.remove("is-target"));
    $$(".drop-hint", demo).forEach(node => node.classList.remove("drop-hint"));
    $$(".row.draggable", demo).forEach(node => node.classList.remove("draggable"));
    if (shown === "end" || done) return;
    const s = STEPS[step];
    if (s.act === "file") {
      $('.row[data-key="pasta"]', demo)?.classList.add("is-target", "draggable");
      $('.row[data-key="f:cooking"]', demo)?.classList.add("drop-hint");
    } else tools[s.act]?.classList.add("is-target");
  };

  const updateChrome = () => {
    const s = STEPS[step];
    el.count.textContent = `Step ${step + 1} of ${STEPS.length}`;
    el.dots.forEach((dot, i) => { dot.classList.toggle("done", i < step || (i === step && done)); dot.classList.toggle("now", i === step); });
    el.back.hidden = step === 0;
    el.restartFoot.hidden = step === 0 && !done;
    el.nextLabel.textContent = step === STEPS.length - 1 ? "Finish" : "Next";
    el.next.classList.toggle("primary", done);
    el.next.classList.toggle("ghost", !done);
    el.next.classList.toggle("waiting", !done);
    el.next.setAttribute("aria-disabled", String(!done));
    el.alt.hidden = done;
    el.alt.textContent = s.alt || "Do it for me";
    el.sub.hidden = done;
    el.payoff.hidden = !done;
    if (done) el.payoffText.textContent = s.payoff;
    for (const [name, tool] of Object.entries(tools)) tool.setAttribute("aria-disabled", String(done || s.act !== name));
    setTargets();
  };

  const enter = (index, { motion = "gather", announce = true } = {}) => {
    step = index;
    done = false;
    const s = STEPS[step];
    shown = step;
    el.text.textContent = s.text;
    el.sub.textContent = s.sub;
    clearLit();
    showToast(null);
    renderSidebar(s.from, motion);
    renderNet(s.from.taught);
    updateChrome();
    if (!reduced && announce) el.prompt.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: EASE });
    if (announce) say(`Step ${step + 1} of ${STEPS.length}. ${s.text} ${s.sub}${s.alt ? ` Or press ${s.alt}.` : ""}`);
    if (announce && s.act === "reset") reveal();
  };

  const perform = async () => {
    if (busy || done || shown === "end") return;
    busy = true;
    const s = STEPS[step];
    const keepFocus = document.activeElement === el.alt;
    if (s.act === "cleanup") {
      tools.cleanup.classList.add("working");
      if (s.to.taught && narrowQuery.matches) {
        // A phone shows the filing first, then the lines that did it.
        renderSidebar(s.to, s.motion);
        await wait(520);
        await reveal();
        light(USED);
      } else if (s.to.taught) {
        light(USED);
        await wait(520);
        renderSidebar(s.to, s.motion);
      } else {
        await wait(160);
        renderSidebar(s.to, s.motion);
      }
      setTimeout(() => tools.cleanup.classList.remove("working"), reduced ? 200 : 700);
    } else if (s.act === "file") {
      renderSidebar(s.to, "gather");
      await wait(260);
      await reveal();
      renderNet(true);
    } else if (s.act === "clear") {
      renderSidebar(s.to, "sweep");
    } else if (s.act === "reset") {
      renderNet(false);
    }
    done = true;
    showToast(s.toast);
    renderNet(s.to.taught);
    updateChrome();
    if (!reduced) el.payoff.animate([{ opacity: .35, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: EASE });
    say(s.payoff);
    if (keepFocus || !document.activeElement || document.activeElement === document.body || document.activeElement.getAttribute("aria-disabled") === "true") el.next.focus();
    busy = false;
  };

  const undo = () => {
    if (!done || busy) return;
    const s = STEPS[step];
    done = false;
    clearLit();
    showToast(null);
    renderSidebar(s.from, "return");
    renderNet(s.from.taught);
    updateChrome();
    say(`Undone. ${s.text}`);
    (s.alt ? el.alt : tools[s.act])?.focus();
  };

  const finish = () => {
    shown = "end";
    done = true;
    demo.classList.add("ended");
    el.finale.hidden = false;
    el.count.textContent = "All done";
    el.dots.forEach(dot => { dot.classList.add("done"); dot.classList.remove("now"); });
    el.foot.hidden = true;
    setTargets();
    if (!reduced) el.finale.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: EASE });
    el.finale.focus({ preventScroll: true });
    if (demo.getBoundingClientRect().top < 0) demo.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    say("That's Lima. Download it for your Mac, or try the demo again.");
  };

  const restart = () => {
    demo.classList.remove("ended");
    el.finale.hidden = true;
    el.foot.hidden = false;
    renderSidebar(S0, "instant");
    enter(0, { motion: "instant" });
    el.prompt.focus({ preventScroll: true });
  };

  const next = () => {
    if (busy) return;
    // Before the step's action, Next points back at the prompt: the step's
    // control or Do it for me. Nothing grows from an action nobody saw.
    if (!done) { nudge(); return; }
    if (step === STEPS.length - 1) { finish(); return; }
    enter(step + 1);
  };
  const back = () => { if (!busy && step > 0) enter(step - 1, { motion: "return" }); };

  /* ── Input ────────────────────────────────────────────────────────── */
  // Pressing a sidebar control that isn't this step's nudges the prompt.
  const nudge = () => {
    if (shown === "end") return;
    el.text.animate(reduced ? [{ opacity: 1 }, { opacity: .45 }, { opacity: 1 }]
      : [{ transform: "none" }, { transform: "translateX(-3px)" }, { transform: "translateX(3px)" }, { transform: "none" }], { duration: 260, easing: "ease-in-out" });
    say(done ? "Done. Press Next." : `First, ${STEPS[step].text.charAt(0).toLowerCase()}${STEPS[step].text.slice(1)} Or press ${STEPS[step].alt || "Do it for me"}.`);
    if (!done) el.alt.animate(reduced ? [{ opacity: 1 }, { opacity: .5 }, { opacity: 1 }] : [{ transform: "none" }, { transform: "scale(1.06)" }, { transform: "none" }], { duration: 320, easing: EASE });
  };
  demo.addEventListener("click", event => {
    const target = event.target.closest("[data-act], [data-next], [data-back], [data-skip], [data-restart], [data-alt]");
    if (!target) return;
    if (target.matches("[data-next]")) next();
    else if (target.matches("[data-back]")) back();
    else if (target.matches("[data-skip]")) finish();
    else if (target.matches("[data-restart]")) restart();
    else if (target.matches("[data-alt]")) perform();
    else if (target.dataset.act === "undo") undo();
    else if (shown !== "end" && !done && STEPS[step].act === target.dataset.act) perform();
    else nudge();
  });

  // Drag "Chicken pasta bake" onto Cooking. A tap does the same on touch.
  let held = null;
  el.sb.addEventListener("pointerdown", event => {
    const node = event.target.closest(".row.draggable");
    if (!node || busy || done || event.button > 0) return;
    held = { node, x: event.clientX, y: event.clientY, moved: false, id: event.pointerId };
    try { node.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
  });
  const overCooking = (x, y) => {
    const r = $('.row[data-key="f:cooking"]', demo).getBoundingClientRect();
    return x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 10 && y <= r.bottom + 10;
  };
  el.sb.addEventListener("pointermove", event => {
    if (!held || event.pointerId !== held.id) return;
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (!held.moved && Math.hypot(dx, dy) < 4) return;
    if (!held.moved) { held.moved = true; held.node.classList.add("lifted"); }
    const over = overCooking(event.clientX, event.clientY);
    held.node.style.transform = `translate(${dx}px, ${dy}px) scale(${over ? .94 : 1.02})`;
    held.node.classList.toggle("over", over);
    $('.row[data-key="f:cooking"]', demo).classList.toggle("drop-over", over);
  });
  const drop = event => {
    if (!held || event.pointerId !== held.id) return;
    const { node, moved } = held;
    const hit = !moved || (event.type === "pointerup" && overCooking(event.clientX, event.clientY));
    $('.row[data-key="f:cooking"]', demo).classList.remove("drop-over");
    if (hit) {
      // The sidebar reads the lifted position before it lets go, so the tab
      // glides from under the pointer into Cooking.
      perform().then(() => { held = null; });
      return;
    }
    const from = node.style.transform;
    node.style.transform = "";
    node.classList.remove("lifted");
    if (!reduced) node.animate([{ transform: from }, { transform: "none" }], { duration: 220, easing: EASE });
    held = null;
  };
  el.sb.addEventListener("pointerup", drop);
  el.sb.addEventListener("pointercancel", drop);

  // Undo with ⌘Z / Ctrl+Z while the demo has focus, like Lima's toast.
  demo.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && done && shown !== "end") { event.preventDefault(); undo(); }
  });

  renderSidebar(S0, "instant");
  enter(0, { motion: "instant", announce: false });
})();
