// The home page tour. Each chapter is a few beats of text beside a Lima
// window that acts them out: the beat whose text crosses the middle of the
// screen is the one the window plays. A beat sets the whole state, so
// scrolling back up plays it backwards and nothing drifts. Motion follows
// Lima's design system (tour.css); with Reduce Motion states crossfade and
// sequences jump to their end. app.js still fills in the release details.
(() => {
  "use strict";
  document.documentElement.classList.add("js");
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
  let still = reducedQuery.matches;
  reducedQuery.addEventListener?.("change", event => { still = event.matches; });
  const sleep = ms => new Promise(resolve => setTimeout(resolve, still ? 0 : ms));
  const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const make = (tag, cls = "", html = "") => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html) node.innerHTML = html;
    return node;
  };
  const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));

  // A run of steps for one beat: a newer beat makes every older run stop.
  const runner = () => {
    let id = 0;
    return () => {
      const mine = ++id;
      const alive = () => mine === id;
      return { alive, wait: async ms => { await sleep(ms); return alive(); } };
    };
  };

  /* ── Parts every demo is made of ────────────────────────────────── */
  const win = ({ address = "", cls = "", side = true } = {}) => {
    const root = make("div", `win ${cls}${side ? "" : " solo"}`);
    root.innerHTML = `<div class="win-bar"><span class="lights"><i></i><i></i><i></i></span><span class="addr"><span class="a"></span></span></div>
      <div class="win-main">${side ? '<div class="side"></div>' : ""}<div class="pg"></div></div>`;
    $(".a", root).textContent = address;
    return { root, side: $(".side", root), pg: $(".pg", root), addr: $(".addr", root) };
  };

  const rowHTML = d => {
    let lead = "";
    if (d.icon) lead = icon(d.icon);
    else if (d.fav !== undefined) lead = `<i class="fav ${d.blank ? "blank" : `c${d.c || 4}`}">${d.fav}</i>`;
    return `${lead}${d.live ? '<i class="live"></i>' : ""}<span class="t"></span>${d.m ? '<span class="m"></span>' : ""}`;
  };

  class List {
    constructor(parent, defs, row = 28) {
      this.el = make("div", "list");
      parent.append(this.el);
      this.row = row;
      this.items = new Map();
      this.order = [];
      for (const d of defs) this.add(d);
    }
    add(d) {
      const node = make("div", `r out ${d.cls || ""}`, rowHTML(d));
      $(".t", node).textContent = d.t;
      if (d.m) $(".m", node).textContent = d.m;
      node.dataset.k = d.k;
      this.el.append(node);
      this.items.set(d.k, node);
      return node;
    }
    get(key) { return this.items.get(key); }
    set(order, { stagger = 0, late = [] } = {}) {
      const shown = new Set();
      order.forEach((entry, index) => {
        const inner = entry.startsWith(">");
        const key = inner ? entry.slice(1) : entry;
        const node = this.items.get(key);
        if (!node) return;
        shown.add(key);
        const y = `${index * this.row}px`;
        if (node.classList.contains("out")) {
          // A row that comes in appears where it belongs, then fades in.
          node.style.transition = "none";
          node.style.setProperty("--y", y);
          node.classList.toggle("in", inner);
          void node.offsetWidth;
          node.style.transition = "";
        }
        node.style.setProperty("--y", y);
        node.classList.toggle("in", inner);
        node.classList.remove("out", "swept", "doomed");
        const delay = late.includes(key) ? 160 : Math.min(index * stagger, 120);
        node.style.transitionDelay = !still && (stagger || late.length) ? `${delay}ms` : "";
      });
      for (const [key, node] of this.items) {
        if (shown.has(key)) continue;
        node.style.transitionDelay = "";
        node.classList.add("out");
      }
      this.order = order;
      this.el.style.height = `${order.length * this.row}px`;
    }
    sweep(keys) { for (const key of keys) this.get(key)?.classList.add("swept"); }
    flash(key) {
      const node = this.get(key);
      if (!node) return;
      node.classList.remove("flash");
      void node.offsetWidth;
      node.classList.add("flash");
    }
  }

  const sec = (label, tools = "") => make("div", "sec", `<span class="label"></span>${tools}`);
  const label = (node, text) => { $(".label", node).textContent = text; return node; };

  const toast = parent => {
    const node = make("div", "toast");
    parent.append(node);
    return {
      show(title, detail = "", undo = true) {
        node.innerHTML = `<b></b>${detail ? "<small></small>" : ""}${undo ? '<span class="undo">Undo</span>' : ""}`;
        $("b", node).textContent = title;
        if (detail) $("small", node).textContent = detail;
        node.classList.remove("show");
        void node.offsetWidth;
        node.classList.add("show");
      },
      hide() { node.classList.remove("show"); },
    };
  };

  const cursor = parent => {
    const node = make("div", "cursor");
    node.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18"><path d="M4.5 2.5v13.6l3.4-3.2 2.3 5 2.3-1-2.3-4.9h4.6Z"/></svg>';
    parent.append(node);
    return {
      to(x, y) { node.style.transform = `translate(${x}px, ${y}px)`; node.classList.add("on"); },
      jump(x, y) { node.style.transition = "none"; this.to(x, y); void node.offsetWidth; node.style.transition = ""; },
      hide() { node.classList.remove("on"); },
      async press() { node.classList.add("press"); await sleep(150); node.classList.remove("press"); },
    };
  };

  // Where an element sits inside another, in that element's pixels.
  const at = (node, root) => {
    const a = node.getBoundingClientRect();
    const b = root.getBoundingClientRect();
    const k = b.width / (root.offsetWidth || b.width) || 1;
    return { x: (a.left - b.left) / k, y: (a.top - b.top) / k, w: a.width / k, h: a.height / k };
  };

  const typer = () => {
    let id = 0;
    return async (node, text, alive) => {
      const mine = ++id;
      if (still) { node.textContent = text; return true; }
      node.textContent = "";
      for (let i = 1; i <= text.length; i++) {
        if (mine !== id || !alive()) return false;
        node.textContent = text.slice(0, i);
        await sleep(text[i - 1] === " " ? 30 : 46);
      }
      return mine === id && alive();
    };
  };

  const countUp = (node, to, ms = 700, format = n => String(n)) => {
    if (still) { node.textContent = format(to); return; }
    const start = performance.now();
    const tick = now => {
      const t = clamp((now - start) / ms);
      node.textContent = format(Math.round(to * (1 - Math.pow(1 - t, 3))));
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  const sketch = (site, title, lines = ["w9", "w8", "w9", "w6", "w8", "w5"], image = "") =>
    `<div class="sk"><p class="site"></p><h4></h4>${image ? `<div class="img ${image}"></div>` : ""}${lines.map(w => `<div class="bar ${w}"></div>`).join("")}</div>`
      .replace('<p class="site"></p>', `<p class="site">${site}</p>`).replace("<h4></h4>", `<h4>${title}</h4>`);

  /* ── The demos ───────────────────────────────────────────────────── */
  const DEMOS = {};

  DEMOS.hero = stage => {
    const w = win({ address: "lima.liamhosfeld.com" });
    stage.append(w.root);
    w.side.innerHTML = '<div class="ess"><i><b class="c2"></b></i><i><b class="c1"></b></i><i><b class="c5"></b></i><i><b class="c7"></b></i></div>';
    const pinned = new List(w.side, [{ k: "lima", t: "Lima", icon: "chip", cls: "cur" }, { k: "help", t: "Help", fav: "?", c: 4 }]);
    pinned.set(["lima", "help"]);
    const head = sec("", '<span class="count">0</span>');
    label(head, "Tabs ");
    w.side.append(head);
    const tabs = [
      ["fares", "Three fares to Lisbon", "T", 3], ["pr", "Fix sidebar scroll · #482", "G", 4], ["dal", "Weeknight dal", "D", 8],
      ["guide", "Lisbon in three days", "L", 1], ["call", "Design review", "M", 5], ["sale", "Kitchen sale: 30% off", "K", 7],
      ["flat", "Alfama flat, 3 nights", "A", 2], ["pasta", "Creamy tomato pasta", "W", 6], ["issue", "Sidebar jumps on scroll", "G", 4],
      ["blank", "New Tab", "", 0],
    ];
    const list = new List(w.side, tabs.map(([k, t, fav, c]) => ({ k, t, fav, c, blank: !fav, live: k === "call" })));
    w.pg.innerHTML = `${sketch("lima.liamhosfeld.com", "A calm Mac browser.", ["w8", "w9", "w6"], "c5")}`;
    const count = $(".count", head);
    (async () => {
      await sleep(350);
      for (let i = 1; i <= tabs.length; i++) {
        list.set(tabs.slice(0, i).map(([k]) => k));
        count.textContent = String(i);
        await sleep(140);
      }
    })();
    return { go() {} };
  };

  DEMOS.cleanup = stage => {
    const w = win({ address: "fares.example/lisbon" });
    stage.append(w.root);
    const head = sec("", `<span class="count">10</span><span class="tools"><span class="tool broom">${icon("broom")}<span class="lbl">Clean Up</span></span><span class="tool clear">${icon("x")}<span class="lbl">Clear All</span></span></span>`);
    label(head, "Tabs ");
    w.side.append(head);
    const list = new List(w.side, [
      { k: "fares", t: "Three fares to Lisbon", fav: "T", c: 3, cls: "cur" },
      { k: "pr", t: "Fix sidebar scroll · #482", fav: "G", c: 4 },
      { k: "guide", t: "Lisbon in three days", fav: "L", c: 1 },
      { k: "blank1", t: "New Tab", fav: "", blank: true },
      { k: "flat", t: "Alfama flat, 3 nights", fav: "A", c: 2 },
      { k: "issue", t: "Sidebar jumps on scroll · #479", fav: "G", c: 4 },
      { k: "guide2", t: "Lisbon in three days", fav: "L", c: 1 },
      { k: "call", t: "Design review", fav: "M", c: 5, live: true, m: "in a call" },
      { k: "blank2", t: "New Tab", fav: "", blank: true },
      { k: "flat2", t: "Alfama flat, 3 nights", fav: "A", c: 2 },
      { k: "g1", t: "Lisbon trip", icon: "group", cls: "grp" },
      { k: "g2", t: "Sidebar scroll", icon: "group", cls: "grp" },
    ]);
    w.pg.innerHTML = sketch("fares.example", "Three fares to Lisbon", ["w9", "w8", "w9", "w6", "w8", "w5", "w7"]);
    const t = toast(w.side);
    const broom = $(".broom", head), clear = $(".clear", head), count = $(".count", head);
    const S0 = ["fares", "pr", "guide", "blank1", "flat", "issue", "guide2", "call", "blank2", "flat2"];
    const S1 = ["fares", "pr", "guide", "flat", "issue", "call"];
    const S2 = ["g1", ">guide", ">flat", ">fares", "g2", ">pr", ">issue", "call"];
    const doomed = ["guide2", "blank1", "blank2", "flat2"];
    const run = runner();
    let at0 = 0;
    list.set(S0);
    return {
      async go(beat) {
        const r = run();
        const from = at0;
        at0 = beat;
        t.hide();
        broom.classList.remove("on");
        clear.classList.remove("on");
        if (beat === 0) { list.set(S0); count.textContent = "10"; return; }
        if (beat === 1) {
          list.set(S0);
          count.textContent = "10";
          if (from > 1) { list.set(S1); count.textContent = "6"; return; }
          broom.classList.add("on");
          if (!await r.wait(380)) return;
          for (const key of doomed) list.get(key).classList.add("doomed");
          if (!await r.wait(700)) return;
          list.set(S1);
          count.textContent = "6";
          return;
        }
        if (beat === 2) {
          if (from < 2) { list.set(S1); broom.classList.add("on"); if (!await r.wait(260)) return; }
          list.set(S2, { stagger: 24, late: ["g1", "g2"] });
          count.textContent = "6";
          if (!await r.wait(420)) return;
          t.show("Tidied", "4 closed · 2 groups");
          return;
        }
        list.set(S2);
        count.textContent = "6";
        if (from < 3) {
          clear.classList.add("on");
          if (!await r.wait(320)) return;
          list.sweep(S2.filter(k => k !== "call").map(k => k.replace(">", "")));
          if (!await r.wait(260)) return;
        }
        list.set(["call"]);
        count.textContent = "1";
        t.show("Cleared 7", "1 call kept");
      },
    };
  };

  DEMOS.learning = stage => {
    const w = win({ address: "weekdaybaker.example" });
    stage.append(w.root);
    const list = new List(w.side, [
      { k: "hf", t: "Folders", cls: "secrow" },
      { k: "cook", t: "Cooking", icon: "folder", cls: "fold" },
      { k: "dal", t: "Weeknight dal", fav: "D", c: 8 },
      { k: "travel", t: "Travel", icon: "folder", cls: "fold" },
      { k: "shop", t: "Shopping", icon: "folder", cls: "fold" },
      { k: "ht", t: "Tabs", cls: "secrow" },
      { k: "pasta", t: "Creamy tomato pasta", fav: "W", c: 6 },
      { k: "sheet", t: "Sheet-pan chicken thighs", fav: "W", c: 6 },
      { k: "sale", t: "Kitchen sale: 30% off", fav: "K", c: 7 },
      { k: "taberna", t: "Taberna da Rua, Lisbon", fav: "T", c: 3 },
    ]);
    w.pg.innerHTML = `<div class="panel">
      <div class="setting"><div><b>Learn from how I organize</b><small>On this Mac only</small></div><i class="sw"></i></div>
      <div class="chips"><span class="chip" data-chip="site">${icon("link")}weekdaybaker.example</span><span class="chip" data-chip="tomato">tomato</span><span class="chip" data-chip="pasta">pasta</span></div>
      <div class="meter"><div class="meter-top"><b></b><span></span></div><div class="track"><i></i></div><small></small></div>
      <div class="rulecard">${icon("rule")}<span>Folder Rule: <b>kitchenshop.example</b> goes to <b>Shopping</b></span></div>
    </div>`;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "threads");
    w.root.append(svg);
    const c = cursor(w.root);
    const sw = $(".sw", w.pg), chips = $$(".chip", w.pg), meter = $(".meter", w.pg), rule = $(".rulecard", w.pg);
    const track = $(".track", meter);
    const L0 = ["hf", "cook", ">dal", "travel", "shop", "ht", "pasta", "sale", "taberna"];
    const L1 = ["hf", "cook", ">dal", ">pasta", "travel", "shop", "ht", "sale", "taberna"];
    const L2a = ["hf", "cook", ">dal", ">pasta", "travel", "shop", "ht", "sheet", "sale", "taberna"];
    const L2 = ["hf", "cook", ">dal", ">pasta", ">sheet", "travel", "shop", "ht", "sale", "taberna"];
    const L3 = ["hf", "cook", ">dal", ">pasta", ">sheet", "travel", "shop", ">sale", "ht", "taberna"];
    let paths = [];
    const threads = (on, instant = false) => {
      svg.replaceChildren();
      paths = [];
      if (!on) return;
      svg.setAttribute("viewBox", `0 0 ${w.root.offsetWidth} ${w.root.offsetHeight}`);
      const to = at(list.get("cook"), w.root);
      const x2 = to.x + to.w - 8, y2 = to.y + to.h / 2;
      for (const chip of chips) {
        const from = at(chip, w.root);
        const x1 = from.x + from.w / 2, y1 = from.y + 1;
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", `M${x1},${y1} C${x1},${y1 - 46} ${x2 + 90},${y2} ${x2},${y2}`);
        svg.append(path);
        path.style.setProperty("--len", `${Math.ceil(path.getTotalLength())}`);
        path.dataset.chip = chip.dataset.chip;
        paths.push(path);
      }
      const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.setAttribute("cx", x2); dot.setAttribute("cy", y2); dot.setAttribute("r", 3);
      svg.append(dot);
      if (instant || still) for (const path of paths) { path.style.transition = "none"; path.classList.add("on"); }
      else frame().then(() => paths.forEach((path, i) => { path.style.transitionDelay = `${i * 90}ms`; path.classList.add("on"); }));
    };
    const showChips = on => chips.forEach((chip, i) => { chip.style.transitionDelay = on && !still ? `${i * 70}ms` : ""; chip.classList.toggle("on", on); chip.classList.remove("lit"); });
    const setMeter = (title, value, note, pass) => {
      $(".meter-top b", meter).textContent = title;
      $(".meter-top span", meter).textContent = `${value}%`;
      $("small", meter).textContent = note;
      meter.classList.add("on");
      track.classList.remove("pass");
      track.style.setProperty("--v", "0");
      frame().then(() => track.style.setProperty("--v", String(value)));
      if (pass) setTimeout(() => track.classList.add("pass"), still ? 0 : 800);
    };
    const run = runner();
    let was = 0;
    list.set(L0);
    let drawn = false;
    addEventListener("resize", () => { if (drawn) threads(true, true); });
    return {
      async go(beat) {
        const r = run();
        const from = was;
        was = beat;
        c.hide();
        rule.classList.remove("on");
        meter.classList.remove("on");
        if (beat === 0) {
          list.set(L0); showChips(false); threads(false); drawn = false;
          sw.classList.remove("on");
          if (await r.wait(600)) sw.classList.add("on");
          return;
        }
        sw.classList.add("on");
        if (beat === 1) {
          if (from === 0 && !still) {
            list.set(L0); showChips(false); threads(false); drawn = false;
            await frame();
            const pasta = at(list.get("pasta"), w.root), cook = at(list.get("cook"), w.root);
            c.jump(pasta.x + pasta.w * .55, pasta.y + 40);
            await frame();
            c.to(pasta.x + pasta.w * .5, pasta.y + pasta.h / 2);
            if (!await r.wait(720)) return;
            await c.press();
            c.to(cook.x + cook.w * .5, cook.y + cook.h / 2 + 6);
            list.get("pasta").classList.add("cur");
            if (!await r.wait(380)) return;
            list.set(L1);
            if (!await r.wait(420)) return;
            list.get("pasta").classList.remove("cur");
            c.hide();
          } else list.set(L1);
          showChips(true);
          if (!await r.wait(still ? 0 : 260)) return;
          threads(true, from > 1); drawn = true;
          return;
        }
        showChips(true);
        if (!drawn) { list.set(beat === 2 ? L1 : L2); await frame(); threads(true, true); drawn = true; }
        if (beat === 2) {
          if (from < 2) {
            list.set(L2a);
            if (!await r.wait(300)) return;
          }
          setMeter("Sheet-pan chicken thighs → Cooking", 76, "Same site as a recipe you filed. 76% is past the 60% line.", true);
          chips[0].classList.add("lit");
          paths.find(p => p.dataset.chip === "site")?.classList.add("used");
          if (from < 2 && !await r.wait(1250)) return;
          list.set(L2);
          if (from < 2) list.flash("sheet");
          return;
        }
        list.set(L2);
        setMeter("Kitchen sale: 30% off → Cooking", 41, "41% is below the line, so it stays where it is.", false);
        if (from < 3 && !await r.wait(1500)) return;
        rule.classList.add("on");
        if (from < 3 && !await r.wait(500)) return;
        list.set(L3);
        if (from < 3) list.flash("sale");
      },
    };
  };

  DEMOS.search = stage => {
    const box = make("div", "frame");
    stage.append(box);
    const w = win({ address: "lisbon.example" });
    box.append(w.root);
    const side = new List(w.side, [
      { k: "a", t: "Three fares to Lisbon", fav: "T", c: 3 }, { k: "b", t: "Alfama flat, 3 nights", fav: "A", c: 2, cls: "cur" },
      { k: "c", t: "Fix sidebar scroll · #482", fav: "G", c: 4 }, { k: "d", t: "Weeknight dal", fav: "D", c: 8 },
    ]);
    side.set(["a", "b", "c", "d"]);
    w.pg.innerHTML = sketch("flats.example", "Alfama flat, 3 nights", ["w9", "w8", "w6", "w9", "w7"], "c2");
    const desk = make("div", "desk", '<div class="app"></div>');
    const dim = make("div", "dim");
    const pal = make("div", "palette", `<div class="field">${icon("search")}<span class="typed"></span><i class="caret"></i><span class="hint">Lima Search</span></div><ul class="res"></ul>`);
    box.append(desk, dim, pal);
    const typed = $(".typed", pal), res = $(".res", pal);
    const type = typer();
    const BEATS = [
      ["lisbon", [
        ["window", "Three fares to Lisbon", "Open tab", "Switch to Tab"],
        ["note", "Lisbon fares", "Notebook › Inbox", "Note"],
        ["history", "Alfama on foot: a walking guide", "walks.example", "", "You read this 3 weeks ago"],
        ["search", "Search the web for “lisbon”", "", "↩"],
      ]],
      ["= 2 × 96 + 3 × 84", [["plus", "2 × 96 + 3 × 84", "", "", "", "444"], ["clip", "Copy 444", "", "⌘C"]]],
      ["clean", [["broom", "Clean Up", "", "Command"], ["x", "Clear All", "", "Command"], ["folder", "Clean Up One Folder", "", "Command"], ["check", "Review Cleanup", "", "Command"]]],
      ["teach", [["wand", "Teach Lima…", "Automations", "Command"], ["sun", "Today", "Your morning page", "Command"], ["text", "Scan Text on Screen", "", "⇧⌘2"]]],
    ];
    const fill = rows => {
      res.replaceChildren(...rows.map(([ic, title, sub, key, ago, answer]) => {
        const li = make("li", "", `${icon(ic)}<span class="t"></span>${sub ? '<span class="sub"></span>' : ""}${ago ? '<span class="ago"></span>' : ""}${answer ? '<span class="answer"></span>' : ""}${key ? '<span class="k"></span>' : ""}`);
        $(".t", li).textContent = title;
        if (sub) $(".sub", li).textContent = sub;
        if (ago) $(".ago", li).textContent = ago;
        if (answer) $(".answer", li).textContent = answer;
        if (key) $(".k", li).textContent = key;
        return li;
      }));
    };
    const run = runner();
    return {
      async go(beat) {
        const r = run();
        desk.classList.toggle("on", beat === 3);
        w.root.classList.toggle("crossfade", true);
        w.root.style.opacity = beat === 3 ? "0" : "1";
        dim.classList.toggle("on", beat !== 3);
        pal.classList.remove("on");
        void pal.offsetWidth;
        pal.classList.add("on");
        const [text, rows] = BEATS[beat];
        res.replaceChildren();
        if (!await type(typed, text, r.alive)) return;
        fill(rows);
        const items = $$("li", res);
        for (const [i, li] of items.entries()) {
          if (!still) li.style.transitionDelay = `${i * 55}ms`;
        }
        await frame();
        if (!r.alive()) return;
        items.forEach(li => li.classList.add("on"));
        items[0]?.classList.add("sel");
      },
    };
  };

  DEMOS.notebook = stage => {
    const w = win({ address: "fares.example/lisbon" });
    stage.append(w.root);
    const side = new List(w.side, [
      { k: "a", t: "Three fares to Lisbon", fav: "T", c: 3, cls: "cur" }, { k: "b", t: "Alfama flat, 3 nights", fav: "A", c: 2 }, { k: "c", t: "Lisbon in three days", fav: "L", c: 1 },
    ]);
    side.set(["a", "b", "c"]);
    w.pg.innerHTML = `<div class="article"><div class="sk"><p class="site">fares.example</p><h4>Three fares to Lisbon</h4></div>
      <div class="fare"><span>09:05 → 12:20</span><span>1 stop</span><span>€71</span></div>
      <div class="fare sel"><span>12:15 → 14:40</span><span>Direct</span><span>€96</span></div>
      <div class="fare"><span>18:30 → 21:00</span><span>Direct</span><span>€128</span></div>
      <div class="bar w9"></div><div class="bar w7"></div></div>
      <div class="keys"><i>⌥</i><i>⌘</i><i>S</i></div>
      <div class="note"><p class="path">${icon("note")}Notebook › Inbox</p><h5>Lisbon fares</h5><blockquote>12:15 → 14:40 · Direct · €96</blockquote>
        <p class="src">Saved from <u>Three fares to Lisbon</u></p>
        <table class="calc-t"><tr><td>Flights</td><td><code>2 × 96</code></td><td data-v="192">€192</td></tr><tr><td>Flat</td><td><code>3 × 84</code></td><td data-v="252">€252</td></tr><tr class="sum"><td>Total</td><td><code>= sum</code></td><td data-v="444">€444</td></tr></table></div>`;
    const sel = $(".fare.sel", w.pg), keys = $(".keys", w.pg), note = $(".note", w.pg), quote = $("blockquote", note), table = $(".calc-t", note);
    const room = on => w.pg.classList.toggle("noted", on);
    const run = runner();
    let was = 0;
    return {
      async go(beat) {
        const r = run();
        const from = was;
        was = beat;
        keys.classList.remove("on", "press");
        if (beat === 0) {
          note.classList.remove("on"); table.classList.remove("on"); room(false);
          sel.classList.remove("on");
          if (!await r.wait(250)) return;
          sel.classList.add("on");
          if (!await r.wait(650)) return;
          keys.classList.add("on");
          if (!await r.wait(300)) return;
          keys.classList.add("press");
          return;
        }
        sel.classList.add("on");
        if (beat === 1) {
          table.classList.remove("on");
          if (from === 0 && !still) {
            const a = at(sel, w.root);
            const fly = sel.cloneNode(true);
            fly.classList.add("fly");
            fly.classList.remove("sel");
            fly.style.left = `${a.x}px`; fly.style.top = `${a.y}px`; fly.style.width = `${a.w}px`;
            fly.style.background = "var(--bg)";
            w.root.append(fly);
            note.classList.add("on");
            room(true);
            await frame();
            const b = at(quote, w.root);
            fly.style.transform = `translate(${b.x - a.x}px, ${b.y - a.y}px) scale(${b.w / a.w})`;
            fly.style.transformOrigin = "0 0";
            fly.style.opacity = "0";
            setTimeout(() => fly.remove(), 700);
          } else { note.classList.add("on"); room(true); }
          return;
        }
        note.classList.add("on");
        room(true);
        table.classList.add("on");
        if (from < 2) for (const cell of $$("[data-v]", table)) countUp(cell, Number(cell.dataset.v), 800, n => `€${n}`);
      },
    };
  };

  DEMOS.rewind = stage => {
    const w = win({ address: "Browsing Rewind" });
    stage.append(w.root);
    const list = new List(w.side, [
      { k: "a", t: "Weeknight dal", fav: "D", c: 8, cls: "cur" },
      { k: "m1", t: "Quarterly plan · Docs", fav: "D", c: 2 }, { k: "m2", t: "Design review notes", fav: "N", c: 5 },
      { k: "m3", t: "Sidebar jumps on scroll", fav: "G", c: 4 }, { k: "m4", t: "Tram 28 timetable", fav: "C", c: 3 }, { k: "m5", t: "Pastéis de nata, ranked", fav: "P", c: 6 },
    ]);
    list.set(["a"]);
    const t = toast(w.side);
    const day = (title, when, colors) => `<div class="day"><h6>${title}<span>${when}</span></h6><div class="thumbs">${colors.map(c => `<i class="thumb c${c}"></i>`).join("")}</div></div>`;
    w.pg.innerHTML = `<div class="tl"><div class="scrub"><i></i><span>30 days ago</span><span>Now</span></div><div class="days">
      ${day("This morning", "9:10 – 11:40", [2, 5, 4, 3, 6])}${day("Yesterday", "14 pages", [1, 7, 8, 2, 4])}${day("Last week", "62 pages", [3, 6, 1, 5, 7])}</div></div>`;
    const scrub = $(".scrub", w.pg), morning = $(".day", w.pg), thumbs = $$(".thumb", morning);
    const run = runner();
    let was = 0;
    const back = () => thumbs.forEach(th => { th.classList.remove("gone"); th.style.transform = ""; });
    return {
      scrub(p) { scrub.style.setProperty("--p", String(clamp(1 - p * 1.4))); },
      async go(beat) {
        const r = run();
        const from = was;
        was = beat;
        t.hide();
        if (beat < 2) {
          back();
          list.set(["a"]);
          morning.classList.toggle("sel", beat === 1);
          return;
        }
        morning.classList.add("sel");
        if (from < 2 && !still) {
          const target = at(list.get("a"), w.root);
          thumbs.forEach((th, i) => {
            const a = at(th, w.root);
            th.style.transitionDelay = `${i * 40}ms`;
            th.style.transform = `translate(${target.x + 20 - a.x}px, ${target.y + 30 * (i + 1) - a.y}px) scale(.3)`;
            th.classList.add("gone");
          });
          if (!await r.wait(380)) return;
        } else thumbs.forEach(th => th.classList.add("gone"));
        list.set(["a", "m1", "m2", "m3", "m4", "m5"], { stagger: 30 });
        if (from < 2) ["m1", "m2", "m3", "m4", "m5"].forEach(k => list.flash(k));
        t.show("5 pages back", "This morning");
      },
    };
  };

  DEMOS.containers = stage => {
    const w = win({ address: "bank.example" });
    stage.append(w.root);
    const list = new List(w.side, [
      { k: "pers", t: "Personal", cls: "cont c2" }, { k: "news", t: "Morning news", fav: "N", c: 4 },
      { k: "bank", t: "Bank", cls: "cont c5" }, { k: "stmt", t: "Statement · December", fav: "B", c: 5 },
      { k: "work", t: "Work", cls: "cont c3" }, { k: "mail", t: "Inbox · Work", fav: "M", c: 3 },
    ]);
    w.pg.innerHTML = `${sketch("bank.example", "Your accounts", ["w9", "w6", "w8", "w5"], "c5")}
      <div class="mailpop"><p>From Mail · Your bank</p><p>Your December statement is ready.</p><a>bank.example/statement</a></div>
      <div class="always">${icon("box")}Always open bank.example in Bank</div>
      <div class="jars"><div class="jar c2"><h6 class="ctag"><i></i>Personal</h6><p>${icon("x")}No cookies from bank.example</p><p>${icon("x")}Not signed in</p></div>
        <div class="jar c5"><h6 class="ctag"><i></i>Bank</h6><p>${icon("check")}Signed in</p><p>${icon("lock")}Its own saved passwords</p><p>${icon("check")}Its own settings</p></div></div>`;
    const pop = $(".mailpop", w.pg), always = $(".always", w.pg), jars = $(".jars", w.pg);
    const A = ["pers", ">news", "work", ">mail"], B = ["pers", ">news", "bank", "work", ">mail"], C = ["pers", ">news", "bank", ">stmt", "work", ">mail"];
    const run = runner();
    let was = 0;
    list.set(A);
    return {
      async go(beat) {
        const r = run();
        const from = was;
        was = beat;
        pop.classList.remove("on");
        always.classList.remove("on");
        jars.classList.remove("on");
        if (beat === 0) {
          list.set(A);
          if (!await r.wait(450)) return;
          list.set(B);
          list.flash("bank");
          return;
        }
        if (beat === 1) {
          if (from < 1 && !still) {
            list.set(B);
            pop.classList.add("on");
            if (!await r.wait(1100)) return;
            pop.classList.remove("on");
            if (!await r.wait(200)) return;
            list.set(C);
            list.flash("stmt");
          } else list.set(C);
          always.classList.add("on");
          return;
        }
        list.set(C);
        jars.classList.add("on");
      },
    };
  };

  DEMOS.sync = stage => {
    const pair = make("div", "pair");
    stage.append(pair);
    const mac = name => {
      const fig = make("figure");
      const w = win({ address: "bank.example" });
      fig.append(w.root, make("figcaption"));
      $("figcaption", fig).textContent = name;
      pair.append(fig);
      const list = new List(w.side, [
        { k: "pin", t: "Lisbon guide", fav: "L", c: 1 }, { k: "bank", t: "Bank", cls: "cont c5" },
        { k: "s1", t: "Statement · December", fav: "B", c: 5 }, { k: "s2", t: "Card payments", fav: "B", c: 5 },
      ], 24);
      list.set(["bank", ">s1"]);
      w.pg.innerHTML = '<div class="editor"><h5>Money</h5><p><span class="typed"></span><i class="caret"></i></p></div>';
      return { w, list, typed: $(".typed", w.pg) };
    };
    const left = mac("MacBook Air"), right = mac("iMac");
    $(".caret", right.w.pg).remove();
    const code = make("div", "code", `${icon("lock")}Paired by code <b>LIMA-7Q4K</b> · end-to-end encrypted`);
    const timer = make("div", "timer", "0.33 s");
    const stays = make("div", "stays", `${icon("x")}Pinned tabs stay on each Mac`);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "threads");
    pair.append(code, timer, stays, svg);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.setAttribute("r", 4);
    dot.style.opacity = "0";
    svg.append(path, dot);
    const link = (on, instant) => {
      svg.setAttribute("viewBox", `0 0 ${pair.offsetWidth} ${pair.offsetHeight}`);
      const a = at(left.list.get("bank"), pair), b = at(right.list.get("bank"), pair);
      const x1 = a.x + a.w - 6, y1 = a.y + a.h / 2, x2 = b.x + 10, y2 = b.y + b.h / 2;
      path.setAttribute("d", `M${x1},${y1} C${x1 + 60},${y1 - 50} ${x2 - 60},${y2 - 50} ${x2},${y2}`);
      path.style.setProperty("--len", `${Math.ceil(path.getTotalLength())}`);
      if (instant || still) path.style.transition = "none";
      path.classList.toggle("on", on);
      if (instant) requestAnimationFrame(() => { path.style.transition = ""; });
    };
    const travel = ms => new Promise(resolve => {
      if (still) { resolve(); return; }
      const len = path.getTotalLength();
      const start = performance.now();
      dot.style.opacity = "1";
      const tick = now => {
        const t = clamp((now - start) / ms);
        const e = 1 - Math.pow(1 - t, 3);
        const pt = path.getPointAtLength(len * e);
        dot.setAttribute("cx", pt.x); dot.setAttribute("cy", pt.y);
        if (t < 1) requestAnimationFrame(tick); else { dot.style.opacity = "0"; resolve(); }
      };
      requestAnimationFrame(tick);
    });
    const type = typer();
    const run = runner();
    let was = 0;
    let linked = false;
    addEventListener("resize", () => { if (linked) link(true, true); });
    const TEXT = "Pay rent on the 1st, from savings";
    return {
      async go(beat) {
        const r = run();
        const from = was;
        was = beat;
        timer.classList.remove("on");
        stays.classList.remove("on");
        code.classList.toggle("on", beat === 0);
        const base = beat >= 1 ? ["bank", ">s1", ">s2"] : ["bank", ">s1"];
        left.list.set(beat === 3 ? ["pin", ...base] : base);
        right.list.set(base);
        await frame();
        if (!r.alive()) return;
        if (beat === 0) {
          left.typed.textContent = ""; right.typed.textContent = "";
          link(false, true);
          if (!await r.wait(400)) return;
          link(true); linked = true;
          return;
        }
        link(true, !linked || from > beat); linked = true;
        if (beat === 1) {
          left.typed.textContent = ""; right.typed.textContent = "";
          if (from < 1 && !still) {
            right.list.set(["bank", ">s1"]);
            left.list.flash("s2");
            await travel(330);
            if (!r.alive()) return;
            right.list.set(base);
            right.list.flash("s2");
          }
          const b = at(right.list.get("s2"), pair);
          timer.style.left = `${b.x + b.w / 2}px`; timer.style.top = `${b.y + b.h + 8}px`;
          timer.classList.add("on");
          return;
        }
        if (beat === 2) {
          if (still || from > 2) { left.typed.textContent = TEXT; right.typed.textContent = TEXT; return; }
          right.typed.textContent = "";
          const mirror = new MutationObserver(() => setTimeout(() => { right.typed.textContent = left.typed.textContent; }, 60));
          mirror.observe(left.typed, { childList: true, characterData: true, subtree: true });
          await type(left.typed, TEXT, r.alive);
          setTimeout(() => mirror.disconnect(), 120);
          return;
        }
        left.typed.textContent = TEXT; right.typed.textContent = TEXT;
        if (from < 3) left.list.flash("pin");
        const b = at(right.list.get("bank"), pair);
        stays.style.left = `${b.x + b.w / 2}px`; stays.style.top = `${b.y - 22}px`;
        if (await r.wait(300)) stays.classList.add("on");
      },
    };
  };

  DEMOS.calls = stage => {
    const w = win({ address: "meet.example/design-review" });
    stage.append(w.root);
    const list = new List(w.side, [
      { k: "call", t: "Design review", fav: "M", c: 5, live: true, cls: "cur" },
      { k: "a", t: "Spec · Sidebar v2", fav: "D", c: 2 }, { k: "b", t: "Morning news", fav: "N", c: 4 },
      { k: "c", t: "Kitchen sale: 30% off", fav: "K", c: 7 }, { k: "d", t: "Tram 28 timetable", fav: "C", c: 3 },
      { k: "e", t: "Fix sidebar scroll · #482", fav: "G", c: 4 },
    ]);
    const ALL = ["call", "a", "b", "c", "d", "e"];
    list.set(ALL);
    const t = toast(w.side);
    w.pg.style.padding = "0";
    w.pg.innerHTML = `<div class="call"><div class="tile c1"><b>AL</b></div><div class="tile c2 talk"><b>JK</b></div><div class="tile c5"><b>You</b></div><div class="tile c7"><b>MR</b></div>
      <div class="callbar"><i>${icon("mic")}</i><i>${icon("camera")}</i><i class="end">${icon("x")}</i></div></div>
      <div class="ask"><img src="/app-icon.png" alt="" width="34" height="34"><p><b>“Lima” would like to use the camera and microphone.</b></p>
        <div class="btns"><span>Don’t Allow</span><span class="ok">Allow</span></div><span class="done-line">${icon("check")}Allowed once. macOS remembers Lima.</span></div>`;
    const ask = $(".ask", w.pg), ok = $(".ok", ask), tiles = $$(".tile", w.pg);
    // Whoever is talking has the green ring; "You" stays quiet.
    const talkers = [1, 3, 0];
    let turn = 0;
    setInterval(() => {
      if (still || document.hidden) return;
      tiles[talkers[turn]].classList.remove("talk");
      turn = (turn + 1) % talkers.length;
      tiles[talkers[turn]].classList.add("talk");
    }, 2200);
    const run = runner();
    let was = 0;
    const rest = on => ALL.slice(1).forEach((k, i) => { const n = list.get(k); n.style.transitionDelay = on && !still ? `${i * 60}ms` : ""; n.classList.toggle("rest", on); });
    return {
      async go(beat) {
        const r = run();
        const from = was;
        was = beat;
        t.hide();
        if (beat === 0) {
          rest(false);
          list.set(ALL);
          ask.classList.remove("done");
          ask.classList.add("on");
          if (!await r.wait(1100)) return;
          ok.style.transform = "scale(.94)";
          if (!await r.wait(140)) return;
          ok.style.transform = "";
          ask.classList.add("done");
          return;
        }
        ask.classList.remove("on");
        if (from < 1 && !still) {
          list.set(ALL);
          rest(true);
          if (!await r.wait(1200)) return;
          list.sweep(ALL.slice(1));
          if (!await r.wait(260)) return;
        }
        rest(false);
        list.set(["call"]);
        t.show("Cleared 5", "1 call kept");
      },
    };
  };

  DEMOS.ads = stage => {
    const w = win({ address: "news.example/the-tram-that-climbs", side: false });
    stage.append(w.root);
    const shield = make("span", "shield", `${icon("shield")}<b>0</b>`);
    w.addr.append(shield);
    w.pg.innerHTML = `<div class="article"><div class="sk"><p class="site">news.example</p><h4>The tram that climbs the hill</h4></div>
      <div class="ad tall"><small>Ad</small>▶ Video you didn’t ask for</div><div class="bar w9"></div><div class="bar w8"></div><div class="bar w9"></div>
      <div class="ad"><small>Ad</small>Cast-iron skillets, 30% off</div><div class="bar w7"></div><div class="bar w9"></div><div class="bar w6"></div>
      <div class="ad"><small>Ad</small>Meal kits from $4.99</div><div class="bar w8"></div><div class="bar w5"></div></div>
      <div class="blocked"><b>0</b><span>ads and trackers blocked</span><span>on this page</span></div>`;
    const ads = $$(".ad", w.pg), card = $(".blocked", w.pg);
    const counts = [$("b", shield), $("b", card)];
    const run = runner();
    return {
      async go(beat) {
        const r = run();
        if (beat === 0) {
          ads.forEach(ad => { ad.style.transitionDelay = ""; ad.classList.remove("gone"); });
          card.classList.remove("on"); shield.classList.remove("on");
          counts.forEach(n => { n.textContent = "0"; });
          return;
        }
        if (!await r.wait(200)) return;
        ads.forEach((ad, i) => { ad.style.transitionDelay = still ? "" : `${i * 140}ms`; ad.classList.add("gone"); });
        shield.classList.add("on");
        card.classList.add("on");
        counts.forEach(n => countUp(n, 14, 900));
      },
    };
  };

  DEMOS.cookbook = stage => {
    const w = win({ address: "weekdaybaker.example/sheet-pan-chicken-thighs" });
    stage.append(w.root);
    const list = new List(w.side, [
      { k: "rec", t: "Sheet-pan chicken thighs", fav: "W", c: 6, cls: "cur" }, { k: "dal", t: "Weeknight dal", fav: "D", c: 8 }, { k: "cb", t: "Cookbook", icon: "pot" },
    ]);
    list.set(["rec", "dal", "cb"]);
    w.pg.innerHTML = `<div class="story">${sketch("weekdaybaker.example", "Sheet-pan chicken thighs", ["w9", "w9", "w8", "w9", "w7"], "c6")}
        <div class="bar w9"></div><div class="bar w8"></div><div class="bar w9"></div><div class="bar w6"></div><div class="img c3"></div><div class="bar w9"></div><div class="bar w9"></div><div class="bar w7"></div><div class="bar w8"></div></div>
      <div class="recipe"><h5>Sheet-pan chicken thighs<small>35 min · serves 4 · from Weekday Baker</small></h5>
        <ul><li>6 chicken thighs, skin on</li><li>500 g small potatoes</li><li>1 lemon, 4 garlic cloves</li><li>Thyme, olive oil, salt</li></ul>
        <ol><li>Heat the oven to 220 °C.</li><li>Halve the potatoes and toss everything in oil.</li><li>Roast skin up for 35 minutes.</li><li>Squeeze the lemon over and serve.</li></ol>
        <svg class="ring" viewBox="0 0 64 64"><circle class="bg" cx="32" cy="32" r="28"/><circle class="fg" cx="32" cy="32" r="28"/><text x="32" y="33">35:00</text></svg></div>`;
    const pg = w.pg, story = $(".story", pg), recipe = $(".recipe", pg), steps = $$(".recipe ol li", pg), ring = $(".ring", pg), clock = $("text", ring), fg = $(".fg", ring);
    let ticking = 0;
    const stopClock = () => { clearInterval(ticking); ticking = 0; };
    return {
      go(beat) {
        stopClock();
        story.classList.toggle("away", beat > 0);
        story.classList.toggle("scrolling", beat === 0);
        recipe.classList.toggle("on", beat > 0);
        pg.classList.toggle("cooking", beat === 2);
        steps.forEach((li, i) => { li.classList.toggle("done", i < 2); li.classList.toggle("now", i === 2); });
        if (beat !== 2) return;
        let left = 35 * 60;
        const show = () => {
          clock.textContent = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
          fg.style.setProperty("--off", String(176 * (1 - left / (35 * 60))));
        };
        show();
        ticking = setInterval(() => { left = Math.max(0, left - 1); show(); }, 1000);
      },
    };
  };

  /* ── Wiring: beats, progress, the rail ──────────────────────────── */
  const demos = new Map();
  for (const stage of $$("[data-demo]")) {
    const build = DEMOS[stage.dataset.demo];
    if (build) demos.set(stage.dataset.demo, build(stage));
  }

  const chapters = $$("[data-chap]").map(section => ({
    section, name: section.dataset.chap, beats: $$(".beats li", section), demo: demos.get(section.dataset.chap), beat: -1,
  }));
  const setBeat = (chapter, beat) => {
    if (chapter.beat === beat) return;
    chapter.beat = beat;
    chapter.beats.forEach((li, i) => li.classList.toggle("on", i === beat));
    chapter.demo?.go(beat);
  };
  const narrow = matchMedia("(max-width: 960px)");
  let beatObserver;
  const watchBeats = () => {
    beatObserver?.disconnect();
    // The line a beat must cross: mid-screen beside the window, lower when
    // the window sits above the text.
    const margin = narrow.matches ? "-70% 0px -28% 0px" : "-48% 0px -48% 0px";
    beatObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const chapter = chapters.find(c => c.beats.includes(entry.target));
        if (chapter) setBeat(chapter, chapter.beats.indexOf(entry.target));
      }
    }, { rootMargin: margin });
    for (const chapter of chapters) chapter.beats.forEach(li => beatObserver.observe(li));
  };
  watchBeats();
  narrow.addEventListener?.("change", watchBeats);
  // Each window starts on its first beat, so it's ready before its text arrives.
  for (const chapter of chapters) setBeat(chapter, 0);

  // Reveals: the cards and the ledger arrive in a short stagger.
  const reveal = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      [...entry.target.children].forEach((child, i) => child.style.setProperty("--d", `${Math.min(i * 45, 540)}ms`));
      entry.target.classList.add("in");
      reveal.unobserve(entry.target);
    }
  }, { rootMargin: "0px 0px -15% 0px" });
  for (const node of $$("[data-cards], [data-ledger]")) reveal.observe(node);

  // The rail marks the chapter on screen.
  const rail = $("[data-rail]");
  const railLinks = rail ? $$("a", rail) : [];
  const sections = railLinks.map(a => $(a.getAttribute("href")));
  const railObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const i = sections.indexOf(entry.target);
      railLinks.forEach((a, j) => (j === i ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
    }
  }, { rootMargin: "-50% 0px -50% 0px" });
  sections.forEach(section => section && railObserver.observe(section));

  // Scroll: the bar's hairline and progress, the hero's tilt, Rewind's scrubber.
  const bar = $("[data-bar]"), progress = $("[data-progress]"), tilt = $("[data-tilt]"), hero = $("[data-hero]");
  const rewind = chapters.find(c => c.name === "rewind");
  let queued = false;
  const onScroll = () => {
    queued = false;
    const y = scrollY, vh = innerHeight;
    bar?.toggleAttribute("data-scrolled", y > 8);
    const max = document.documentElement.scrollHeight - vh;
    progress?.style.setProperty("--read", String(max > 0 ? clamp(y / max) : 0));
    if (tilt && !still) tilt.style.setProperty("--tilt", String(clamp(1 - y / (vh * .7))));
    rail?.toggleAttribute("data-show", hero ? y > hero.offsetHeight * .6 : true);
    if (rewind?.demo?.scrub) {
      const box = rewind.section.getBoundingClientRect();
      rewind.demo.scrub(clamp((vh * .5 - box.top) / Math.max(1, box.height - vh * .5)));
    }
  };
  addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(onScroll); } }, { passive: true });
  addEventListener("resize", onScroll);
  onScroll();

  // On a phone each demo is drawn at desktop size and scaled to fit, so it
  // reads like the real window instead of a squeezed one.
  const fit = () => {
    for (const stage of document.querySelectorAll(".chap-stage > .stage")) {
      const holder = stage.parentElement;
      if (!narrow.matches) { stage.style.removeProperty("--k"); holder.style.removeProperty("height"); continue; }
      const k = Math.min(1, (holder.clientWidth - 24) / stage.offsetWidth);
      stage.style.setProperty("--k", String(k));
      holder.style.height = `${Math.ceil(stage.offsetHeight * k) + 20}px`;
    }
  };
  addEventListener("resize", fit);
  narrow.addEventListener("change", fit);
  fit();
})();
