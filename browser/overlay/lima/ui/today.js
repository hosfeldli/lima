/* Today (about:lima?view=today): one calm column for the start of your day.
 * The date and a greeting, the weather where you are, today's meetings with
 * Join buttons, unread mail, the notes you've been working on, the tabs
 * you left open and what Lima learned (with a living network picture).
 * Every part works offline or empty and says how to fill it.
 * LimaToday gathers the data in the browser; nothing here reaches the web.
 *
 * Also the two Settings → Integrations cards it shares a bridge with:
 * Google Mail & Calendar, and Today. */
import { bridge, call, debounce, el, errorText, icon, onEvent, relativeTime, setPage } from "./lib.js";
import { dueLabel, dueState, isoDay } from "./note-tasks.sys.mjs";
import { agenda, glanceLine, greeting, meetingTime } from "./today.sys.mjs";
import { habitNetwork, learnedReview, sinceYesterday, taughtSince } from "./learning.sys.mjs";

const ask = (kind, payload = {}) => bridge.browser(kind, payload);
const open = url => bridge.openTab(url);
const SETTINGS = "about:lima?view=integrations&section=google";
const degrees = value => (value === null || value === undefined ? "–" : `${value}°`);

function section(title, ...children) {
  return el("section", { class: "today-section", "aria-label": title }, el("h2", { text: title }), ...children);
}

/** A row that opens something: icon, two lines, and a trailing control. */
function row({ glyph, title, detail, onclick, trailing = null, className = "" }) {
  const main = el("button", { type: "button", class: "today-row-main", onclick },
    glyph ? icon(glyph) : null,
    el("span", { class: "today-row-text" }, el("strong", { text: title }), detail ? el("span", { class: "muted", text: detail }) : null));
  return el("li", { class: `today-row ${className}`.trim() }, main, trailing);
}

/** Use My Location: says what's happening in `status`, and when macOS is what's
 * in the way, puts a button to its setting there. */
function locateButton(status, done) {
  const button = el("button", { type: "button", class: "today-locate", onclick: async () => {
    button.disabled = true;
    status.textContent = "Finding this Mac. If macOS asks, choose Allow.";
    try {
      const result = await ask("todayLocate");
      if (result.located) { status.textContent = ""; done(); return; }
      status.replaceChildren(result.message, ...(result.settings
        ? [" ", el("button", { type: "button", class: "ghost", onclick: () => ask("todayLocationSettings") }, "Open Location Settings")] : []));
    } catch (error) { status.textContent = errorText(error); } finally { button.disabled = false; }
  } }, icon("location"), "Use My Location");
  return button;
}

function weatherView(state, { onChanged }) {
  const place = state?.place;
  if (!place) {
    const status = el("p", { class: "muted", role: "status" });
    return el("div", { class: "today-weather today-weather-empty" },
      el("p", { text: "See the weather here." }),
      el("div", { class: "row" },
        locateButton(status, onChanged),
        el("button", { type: "button", class: "ghost", onclick: () => open(`${SETTINGS.replace("google", "today")}`) }, "Choose a City…")),
      status);
  }
  const forecast = state.forecast;
  if (!forecast) {
    return el("div", { class: "today-weather today-weather-empty" },
      el("p", { class: "muted", text: `${state.error ?? "The weather is on its way."} ${place.name}` }));
  }
  const extra = [forecast.high !== null && forecast.low !== null ? `H ${degrees(forecast.high)} L ${degrees(forecast.low)}` : null,
    Number.isFinite(forecast.rain) && forecast.rain >= 10 ? `${forecast.rain}% chance of rain` : null,
    forecast.feelsLike !== null && Math.abs(forecast.feelsLike - forecast.temperature) >= 3 ? `feels like ${degrees(forecast.feelsLike)}` : null].filter(Boolean);
  return el("div", { class: "today-weather" },
    el("span", { class: "today-weather-icon" }, icon(forecast.icon)),
    el("span", { class: "today-weather-temp", text: degrees(forecast.temperature) }),
    el("span", { class: "today-weather-words" },
      el("strong", { text: forecast.label }),
      el("span", { class: "muted", text: [extra.join(" · "), place.name].filter(Boolean).join(" · ") })),
    state.stale ? el("span", { class: "muted today-stale", title: state.error ?? "", text: state.at ? `As of ${relativeTime(state.at)}` : "Offline" }) : null);
}

function meetingsView(data) {
  const now = data.now ?? Date.now();
  const { today, tomorrow } = agenda(data.meetings ?? [], now);
  const connected = data.google.enabled || data.calendarApp.on;
  if (!connected) {
    return el("p", { class: "muted today-empty" }, "Show your meetings here: turn on Google Calendar or the Calendar app in ",
      el("a", { href: "#", onclick: event => { event.preventDefault(); open(SETTINGS); } }, "Settings"), ".");
  }
  const list = (meetings, label) => meetings.map(meeting => row({
    glyph: meeting.joinURL ? "video" : "calendar",
    title: meeting.title,
    detail: label ? `${label} · ${meetingTime(meeting, now)}` : meetingTime(meeting, now),
    onclick: () => (meeting.link || meeting.joinURL) && open(meeting.link || meeting.joinURL),
    trailing: meeting.joinURL ? el("button", { type: "button", class: "today-join", onclick: () => open(meeting.joinURL) }, "Join") : null,
    className: meeting.startsAt <= now && !meeting.allDay ? "now" : "",
  }));
  const rows = [...list(today), ...list(tomorrow, "Tomorrow")];
  const source = data.google.enabled && !data.google.calendar && !data.calendarApp.on
    ? el("p", { class: "muted today-source" }, "Open Google Calendar in a tab (a Shelf tile works best) and its meetings appear here. ",
      el("a", { href: "#", onclick: event => { event.preventDefault(); open("https://calendar.google.com/calendar/u/0/r"); } }, "Open Calendar"))
    : data.calendarApp.error ? el("p", { class: "muted today-source", text: data.calendarApp.error }) : null;
  return el("div", {},
    rows.length ? el("ul", { class: "today-list" }, rows) : el("p", { class: "muted today-empty", text: "Nothing on your calendar today." }),
    source);
}

function mailView(data) {
  const google = data.google;
  if (!google.enabled) {
    return el("p", { class: "muted today-empty" }, "See unread Gmail here: turn on Google Mail in ",
      el("a", { href: "#", onclick: event => { event.preventDefault(); open(SETTINGS); } }, "Settings"), ".");
  }
  const mail = google.mail;
  const inbox = `https://mail.google.com/mail/u/${mail?.account ?? 0}/#inbox`;
  if (!mail) {
    return el("p", { class: "muted today-empty" }, "Open Gmail in a tab (a Shelf tile works best) and your unread mail appears here. ",
      el("a", { href: "#", onclick: event => { event.preventDefault(); open(inbox); } }, "Open Gmail"));
  }
  const previews = (mail.previews ?? []).slice(0, 4);
  return el("div", {},
    el("p", { class: "today-count" }, el("strong", { text: mail.unread ? `${mail.unread} unread` : "Inbox zero" }),
      el("span", { class: "muted", text: ` · read from your Gmail tab ${relativeTime(mail.at)}` })),
    previews.length ? el("ul", { class: "today-list" }, previews.map(message => row({
      glyph: "inbox", title: message.subject, detail: [message.sender, message.snippet].filter(Boolean).join(" — "),
      onclick: () => open(message.link || inbox),
    }))) : null,
    el("button", { type: "button", class: "ghost", onclick: () => open(inbox) }, "Open Inbox"));
}

function notesView(data) {
  if (!data.notes.length) {
    return el("p", { class: "muted today-empty" }, "No notes yet. ",
      el("a", { href: "#", onclick: event => { event.preventDefault(); open("about:lima?view=notes"); } }, "Open the Notebook"));
  }
  return el("ul", { class: "today-list" }, data.notes.map(note => row({
    glyph: "note", title: note.title, detail: [relativeTime(note.modifiedAt), note.excerpt].filter(Boolean).join(" · "),
    onclick: () => open(`about:lima?note=${encodeURIComponent(note.id)}`),
  })));
}

/* To-dos with a due date in your notes: overdue and the next week. Done
 * ticks it in its note (one edit, undone from the note with ⌘Z). */
function dueView(tasks, { onChanged }) {
  if (!tasks.length) return el("p", { class: "muted today-empty", text: "Nothing due this week. Give a to-do a date with 📅 in a note, or / → Due date." });
  return el("ul", { class: "today-list today-due" }, tasks.slice(0, 12).map(task => row({
    glyph: "checkbox", title: task.text || "To-do", className: `due-${dueState(task.due)}`,
    detail: [dueLabel(task.due, task.time), task.noteTitle].filter(Boolean).join(" · "),
    onclick: () => open(`about:lima?note=${encodeURIComponent(task.noteId)}`),
    trailing: el("button", { type: "button", class: "ghost", "aria-label": `Mark “${task.text}” done`, onclick: async event => {
      event.currentTarget.disabled = true;
      try {
        const note = await call("notes.get", { id: task.noteId });
        const lines = note.markdown.split("\n");
        if (!/\[ \]/.test(lines[task.line] ?? "")) throw new Error("That to-do changed. Open the note.");
        lines[task.line] = lines[task.line].replace("[ ]", "[x]");
        await call("notes.apply", { id: note.id, edits: [{ setMarkdown: { _0: lines.join("\n") } }], baseRevision: note.revision, author: "user" });
        onChanged();
      } catch (error) { event.target.textContent = errorText(error); }
    } }, "Done"),
  })));
}

function tabsView(data) {
  if (!data.tabs.length) return el("p", { class: "muted today-empty", text: "No pages left open." });
  return el("ul", { class: "today-list" }, data.tabs.map(tab => row({
    glyph: "web", title: tab.title, detail: tab.host,
    onclick: () => ask("todayOpenTab", { id: tab.id }).catch(() => {}),
  })));
}

// MARK: What Lima learned

const SVG = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) node.setAttribute(key, String(value));
  for (const child of children.flat()) if (child) node.append(child);
  return node;
};
const clip = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The living network: nodes for the habits Lima learned (what it noticed,
 * the kind of habit, where it leads) and links that thicken as each habit is
 * confirmed. Drawn from the snapshot; it moves for a few seconds on open,
 * then rests. Habits learned since yesterday grow in with a lime pulse.
 * Reduce Motion shows the finished picture. */
function networkView(network, { animate }) {
  const W = 300, H = 200, X = [84, 150, 216], top = 14, span = H - 28;
  const at = node => ({ x: X[node.layer], y: top + node.y * span });
  const byId = new Map(network.nodes.map(node => [node.id, node]));
  const paths = network.links.map((link, index) => {
    const a = at(byId.get(link.from));
    const b = at(byId.get(link.to));
    const bend = (b.x - a.x) * 0.5;
    const d = `M${a.x.toFixed(1)} ${a.y.toFixed(1)} C${(a.x + bend).toFixed(1)} ${a.y.toFixed(1)} ${(b.x - bend).toFixed(1)} ${b.y.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    return svg("path", { d, class: `learned-link${link.isNew ? " is-new" : ""}`, "stroke-width": link.width, pathLength: 1,
      style: `--delay: ${(byId.get(link.from).layer * 260 + (index % 7) * 40)}ms`, "data-strength": link.strength.toFixed(2) });
  });
  const nodes = network.nodes.map((node, index) => {
    const { x, y } = at(node);
    const r = (node.layer === 1 ? 4.5 : 3) + node.strength * 2.5;
    const label = node.layer === 1 ? null : svg("text", {
      x: node.layer === 0 ? x - r - 5 : x + r + 5, y: y + 3.5, class: "learned-label", "text-anchor": node.layer === 0 ? "end" : "start",
    }, clip(String(node.label ?? ""), 14));
    return svg("g", { class: `learned-node layer-${node.layer}${node.isNew ? " is-new" : ""}`, style: `--delay: ${node.layer * 260 + 120 + index * 25}ms; --x: ${x}px; --y: ${y}px` },
      svg("title", {}, String(node.label ?? "")),
      node.isNew ? svg("circle", { class: "learned-pulse", cx: x, cy: y, r: r + 5 }) : null,
      svg("circle", { class: "learned-dot", cx: x, cy: y, r: r.toFixed(1) }), label);
  });
  // A few signals travel the strongest links for a moment, then all rests.
  const signals = animate ? network.links.slice().sort((a, b) => b.strength - a.strength).slice(0, 4).map((link, index) => {
    const path = paths[network.links.indexOf(link)];
    // Hidden except while it travels, so nothing rests at the corner.
    const begin = `${1.1 + index * 0.35}s`;
    return svg("circle", { class: "learned-signal", r: 2, visibility: "hidden" },
      svg("set", { attributeName: "visibility", to: "visible", begin, dur: "3.2s" }),
      svg("animateMotion", { dur: "1.6s", begin, repeatCount: 2, path: path.getAttribute("d"), fill: "remove" }));
  }) : [];
  return svg("svg", { class: `learned-network${animate ? " animate" : ""}`, viewBox: `0 0 ${W} ${H}`, role: "img",
    "aria-label": `A map of ${network.nodes.filter(node => node.layer === 0).length} things Lima noticed and where they lead` },
    svg("g", { class: "learned-links" }, paths), svg("g", { class: "learned-nodes" }, nodes), signals);
}

/** Today → What Lima learned: a short review with Forget and Undo on each
 * line, beside the living network. When learning is off, says so, with the
 * one switch. Everything comes from LimaLearning's real snapshot. */
function learnedSection() {
  const body = el("div", { class: "learned-card" }, el("p", { class: "muted", text: "Looking at what Lima learned…" }));
  const status = el("p", { class: "muted learned-status", role: "status" });
  const section = el("section", { class: "today-section today-learned", "aria-label": "What Lima learned" },
    el("h2", { text: "What Lima learned" }), body, status);
  let animated = false;
  const paint = state => {
    const forgetLesson = line => async event => {
      event.currentTarget.disabled = true;
      try { const next = await ask("todayLearning", { op: "forgetLesson", id: line.lesson }); status.textContent = `Forgot: ${line.habit}.`; paint(next); }
      catch (error) { status.textContent = errorText(error); event.currentTarget.disabled = false; }
    };
    if (!state?.enabled) {
      // What you taught Search since yesterday still works with learning off.
      const taught = taughtSince({ lessons: state?.lessons }, sinceYesterday(Date.now()));
      const box = el("input", { type: "checkbox", id: "today-learning-switch" });
      box.addEventListener("change", async () => {
        box.disabled = true;
        try { paint(await ask("todayLearning", { op: "enable" })); load(); }
        catch (error) { box.checked = false; box.disabled = false; status.textContent = errorText(error); }
      });
      body.replaceChildren(el("div", { class: "learned-review learned-off" },
        taught.length ? el("ul", { class: "learned-lines" }, taught.map(line => el("li", { class: "learned-line", "data-kind": "taught" },
          el("span", { class: "learned-mark", "aria-hidden": "true" }), el("span", { class: "learned-text", text: line.text }),
          el("span", { class: "learned-actions" }, el("button", { type: "button", class: "ghost", "aria-label": `Forget: ${line.habit}`,
            onclick: forgetLesson(line) }, "Forget"))))) : null,
        el("p", { text: "Lima isn't learning from how you organize." }),
        el("label", { class: "toggle" }, box, "Learn from how I organize"),
        el("p", { class: "muted", text: "On this Mac only. No generative AI or cloud. Folder Rules always win, and it never closes or deletes anything." })));
      return;
    }
    const now = Date.now();
    const review = learnedReview(state.snapshot, { now, filed: state.filed });
    const network = habitNetwork(state.snapshot, { now });
    const act = (op, payload, done) => async event => {
      const line = event.currentTarget.closest("li");
      for (const button of line.querySelectorAll("button")) button.disabled = true;
      try { const next = await ask("todayLearning", { op, ...payload }); status.textContent = done; paint(next); }
      catch (error) { status.textContent = errorText(error); for (const button of line.querySelectorAll("button")) button.disabled = false; }
    };
    const lines = review.lines.map(line => el("li", { class: "learned-line", "data-kind": line.kind },
      el("span", { class: "learned-mark", "aria-hidden": "true" }),
      el("span", { class: "learned-text", text: line.text }),
      el("span", { class: "learned-actions" },
        el("button", { type: "button", class: "ghost", "aria-label": `Forget: ${line.habit}`,
          onclick: line.kind === "taught" ? act("forgetLesson", { id: line.lesson }, `Forgot: ${line.habit}.`) : act("forget", line.ref, `Forgot: ${line.habit}.`) }, "Forget"),
        line.eventId != null ? el("button", { type: "button", class: "ghost", "aria-label": `Undo: ${line.habit}`,
          onclick: act("undo", { id: line.eventId }, "Undone. Lima no longer learns from that.") }, "Undo") : null)));
    const settings = el("a", { href: "#", onclick: event => { event.preventDefault(); open("about:lima?view=integrations&section=privacy"); } }, "See everything in Settings");
    const summary = review.habits
      ? `Lima knows ${review.habits} ${review.habits === 1 ? "habit" : "habits"} in all${review.more ? `, and ${review.more} more changed since yesterday` : ""}. `
      : "";
    const review_ = el("div", { class: "learned-review" },
      review.lead ? el("p", { class: "learned-lead", text: review.lead }) : null,
      lines.length ? el("ul", { class: "learned-lines" }, lines)
        : el("p", { class: "learned-quiet", text: review.habits ? "Nothing new since yesterday." : "Nothing learned yet. File a tab into a folder and Lima starts learning your way." }),
      el("p", { class: "muted learned-more" }, summary, settings, "."));
    const animate = !animated && !reduceMotion();
    animated = true;
    body.replaceChildren(review_, network.nodes.length ? el("figure", { class: "learned-figure" }, networkView(network, { animate })) : null);
  };
  const load = () => ask("todayLearning", { op: "read" }).then(paint).catch(error => {
    body.replaceChildren(el("p", { class: "muted", text: errorText(error) }));
  });
  load();
  section.limaReload = load;
  return section;
}

export async function renderToday(app) {
  setPage("Today", "sun");
  document.documentElement.dataset.view = "today";
  const status = el("p", { class: "muted", role: "status" });
  let drawing = false;
  let first = true;
  let learned = null;
  async function draw({ refresh = false } = {}) {
    if (drawing) return;
    drawing = true;
    try {
      const week = new Date();
      week.setDate(week.getDate() + 7);
      const [data, due] = await Promise.all([ask("todayData", { refresh }), call("notes.tasks", { to: isoDay(week) }).catch(() => [])]);
      const now = new Date(data.now ?? Date.now());
      const glance = glanceLine(data, now.getTime());
      learned ??= learnedSection();
      // The first look of the day: the horizon draws, the weather rises
      // over it and the greeting settles in. Later looks just appear.
      const sunrise = first && data.firstLook && !reduceMotion();
      app.replaceChildren(el("main", { class: ["today", first ? "enter" : "", sunrise ? "sunrise" : ""].filter(Boolean).join(" ") },
        el("header", { class: "today-head" },
          el("p", { class: "today-date", text: now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) }),
          el("h1", { text: greeting(now) }),
          glance ? el("p", { class: "today-glance", text: glance }) : null,
          el("span", { class: "today-horizon", "aria-hidden": "true" }),
          weatherView(data.weather, { onChanged: () => draw({ refresh: true }) })),
        section("Today's calendar", meetingsView(data)),
        section("Mail", mailView(data)),
        section("Due", dueView(due, { onChanged: () => draw() })),
        section("Notes you've been working on", notesView(data)),
        section("Pick up where you left off", tabsView(data)),
        learned,
        el("footer", { class: "today-foot muted" },
          data.enabled ? "Today opens with your first Lima window each day. " : "Show this page on your first Lima window each day in ",
          el("a", { href: "#", onclick: event => { event.preventDefault(); open("about:lima?view=integrations&section=today"); } },
            data.enabled ? "Change" : "Settings"), data.enabled ? "" : "."),
        status));
    } catch (error) {
      app.replaceChildren(el("main", { class: "today" }, el("h1", { text: greeting() }), el("p", { class: "error", text: errorText(error) })));
    } finally { drawing = false; first = false; }
  }
  await draw();
  const drawSoon = debounce(draw, 300);
  const off = onEvent(message => { if (["today.changed", "notes.changed"].includes(message.event)) drawSoon(); });
  // Fresh when you look at it, and every few minutes while it's open.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { draw(); learned?.limaReload?.(); } });
  const timer = setInterval(() => { if (!document.hidden) draw(); }, 5 * 60_000);
  window.addEventListener("pagehide", () => { off(); clearInterval(timer); }, { once: true });
}

// MARK: Settings → Integrations

/** Settings opened at this card (section=google or section=today) scrolls to it. */
function reveal(root, section) {
  if (new URLSearchParams(location.search).get("section") === section) root.closest(".card")?.scrollIntoView({ block: "start" });
}

function switchRow(label, note, checked, onChange) {
  const box = el("input", { type: "checkbox", checked });
  box.addEventListener("change", () => onChange(box.checked, box));
  return el("label", { class: "row appearance-checkbox setting-check" }, box, el("span", {}, el("strong", { text: label }), note ? el("small", { class: "muted", text: note }) : null));
}

/** Google Mail & Calendar: one switch, what it reads, and from which tab. */
export function googleSettings() {
  const root = el("div", { class: "google-settings" });
  const status = el("p", { class: "muted", role: "status" });
  /** Sign in with your own Google client, or keep reading tabs. */
  function accountRow(account) {
    const act = (kind, payload, busy) => async event => {
      const button = event.currentTarget;
      button.disabled = true;
      status.textContent = busy ?? "";
      try { await ask(kind, payload); status.textContent = ""; } catch (error) { status.textContent = errorText(error); }
      finally { button.disabled = false; paint().catch(() => {}); }
    };
    const id = el("input", { type: "text", value: account.clientId ?? "", placeholder: "1234-abc.apps.googleusercontent.com", "aria-label": "Google client ID", spellcheck: "false" });
    const secret = el("input", { type: "password", placeholder: account.hasSecret ? "Saved" : "Client secret (optional)", "aria-label": "Google client secret", autocomplete: "off" });
    // Advanced: your own Google client (OAuth) instead of Google's tool.
    const client = el("details", { class: "google-client google-advanced" },
      el("summary", { text: "Advanced" }),
      el("p", { class: "muted", text: "Sign in with your own Google client (OAuth) instead of Google's tool." }),
      el("p", { class: "muted", text: account.clientFromEnvironment
        ? "Lima is using the client from LIMA_GOOGLE_CLIENT_ID."
        : "Lima doesn't come with a Google client. Create a Desktop app client in Google Cloud (it's free), then paste its ID and secret here. Google treats a desktop client's secret as public." },
        " ", el("button", { type: "button", class: "link", onclick: () => bridge.openTab("https://lima.liamhosfeld.com/help/today-and-google#sign-in-with-your-own-google-client") }, "How to create one")),
      el("label", { class: "row column" }, el("span", { text: "Client ID" }), id),
      el("label", { class: "row column" }, el("span", { text: "Client secret" }), secret),
      el("div", { class: "row" },
        el("button", { type: "button", class: "ghost", onclick: act("googleClient", null) }, "Save"),
        account.clientId ? el("button", { type: "button", class: "ghost", onclick: act("googleClient", { id: "" }) }, "Remove") : null));
    // Save reads the fields when clicked.
    client.querySelector(".row button").onclick = event => act("googleClient", { id: id.value, secret: secret.value })(event);
    // Your own client lives under Advanced, with its own sign-in.
    if (account.configured && !account.signedIn) {
      client.append(el("div", { class: "row" }, el("button", { type: "button", class: "ghost",
        onclick: act("googleSignIn", null, "Finish signing in in the Google tab…") }, account.signingIn ? "Signing In…" : "Sign In with This Client…")));
    }
    const words = account.signedIn
      ? `Signed in${account.account ? ` as ${account.account}` : ""}. Lima asks Google for your unread count, newest messages' senders and subjects, and your next events, only while Lima is open, and only reads.`
      : "Sign in so the badges and Today work without Gmail or Calendar open. Until then, Lima reads your open tabs.";
    const button = account.signedIn
      ? el("button", { type: "button", class: "ghost", onclick: act("googleSignOut") }, "Sign Out")
      : el("button", { type: "button", class: "primary google-sign-in", onclick: () => signInSheet() }, "Sign in with Google");
    return el("div", { class: "google-account" },
      el("div", { class: "settings-link-row" }, el("span", {}, el("strong", { text: "Google account" }), el("small", { class: "muted", text: account.error ? `${account.error} ${words}` : words })), button),
      sheet, account.signedIn && account.via !== "oauth" ? null : client);
  }

  /** The small sheet that tracks signing in through gws: getting Google's
   * tool (with progress), "Waiting for Google…", then a check mark and the
   * account. Cancel and Try Again; nothing to copy or type. */
  const sheet = el("div", { class: "google-sheet", role: "dialog", "aria-label": "Sign in with Google", hidden: true });
  let sheetDone = null;
  function showSheet(state, { text = "", detail = "", progress = null } = {}) {
    sheet.hidden = false;
    sheet.dataset.state = state;
    const glyph = state === "done" ? icon("check") : state === "failed" ? null : el("span", { class: "google-sheet-spinner", "aria-hidden": "true" });
    const bar = progress === null ? null : el("progress", { max: "1", value: String(Math.max(0, Math.min(1, progress))), "aria-label": "Downloading" });
    const cancel = el("button", { type: "button", class: "ghost", onclick: async () => {
      sheet.hidden = true;
      await ask("googleCLI", { action: "cancel" }).catch(() => {});
      paint().catch(() => {});
    } }, "Cancel");
    const again = el("button", { type: "button", class: "primary", onclick: () => signInSheet() }, "Try Again");
    sheet.replaceChildren(
      el("div", { class: "google-sheet-line" }, glyph, el("span", {}, el("strong", { text }), detail ? el("small", { class: "muted", text: detail }) : null)),
      bar,
      state === "done" ? null : el("div", { class: "row" }, state === "failed" ? again : null, cancel));
  }
  async function signInSheet() {
    clearTimeout(sheetDone);
    status.textContent = "";
    try {
      const cli = await ask("googleCLI", { action: "status" });
      if (!cli?.installed) {
        showSheet("installing", { text: "Getting Google's sign-in tool…", detail: "Once, about 15 MB.", progress: 0 });
        await ask("googleCLI", { action: "install" });
      }
      showSheet("waiting", { text: "Waiting for Google…", detail: "Finish signing in in the Google tab Lima opened." });
      await ask("googleCLI", { action: "signIn" });
    } catch (error) {
      const text = errorText(error);
      showSheet("failed", { text: "Couldn't sign in", detail: /no sign-in client/i.test(text)
        ? `${text} Use your own Google client under Advanced, or keep reading your open tabs.` : text });
    }
  }

  async function paint() {
    const [state, account] = await Promise.all([ask("todayStatus"), ask("googleAccount")]);
    const line = (service, name, url) => {
      const latest = state.googleLatest?.[service];
      const tab = state.googleTabs?.[service];
      const words = !state.google ? "Off" : latest ? `${service === "mail" ? `${latest.unread ?? 0} unread` : `${latest.meetings ?? 0} upcoming`} · read ${relativeTime(latest.at)}`
        : tab ? "Reading from your open tab…" : `Open ${name} in a tab, or keep it on the Shelf`;
      return el("div", { class: "settings-link-row" }, el("span", {}, el("strong", { text: name }), el("small", { class: "muted", text: words })),
        state.google ? el("button", { type: "button", class: "ghost", onclick: () => open(url) }, "Open…") : null);
    };
    root.replaceChildren(
      switchRow("Gmail and Google Calendar", "Unread count and newest messages; meetings with Join buttons. Read from the tabs you have open, or from Google when you sign in.",
        state.google, async value => { try { await ask("todayPrefs", { key: "google", value }); paint(); } catch (error) { status.textContent = errorText(error); } }),
      state.google ? accountRow(account) : null,
      state.google ? line("mail", "Gmail", "https://mail.google.com/mail/u/0/#inbox") : null,
      state.google ? line("calendar", "Google Calendar", "https://calendar.google.com/calendar/u/0/r") : null,
      switchRow("Also use the Calendar app", "Today's events from the calendars on this Mac. macOS asks first; Lima only reads them.",
        state.calendarApp, async (value, box) => {
          status.textContent = value ? "Asking macOS…" : "";
          try { await ask("todayPrefs", { key: "calendarApp", value }); status.textContent = ""; } catch (error) { box.checked = false; status.textContent = errorText(error); }
        }),
      status);
  }
  paint().then(() => reveal(root, "google")).catch(error => { status.textContent = errorText(error); root.append(status); });
  const off = onEvent(message => {
    if (message.event === "today.changed") paint().catch(() => {});
    if (message.event === "google.cli.progress" && sheet.dataset.state === "installing") {
      const { received = 0, total = 0 } = message.data ?? {};
      sheet.querySelector("progress")?.setAttribute("value", String(total > 0 ? received / total : 0));
    }
    if (message.event === "google.cli.signedIn" && !sheet.hidden) {
      const result = message.data ?? {};
      if (result.signedIn) {
        showSheet("done", { text: result.account ? `Signed in as ${result.account}` : "Signed in", detail: "Lima reads Gmail and Calendar; it never sends or changes anything." });
        sheetDone = setTimeout(() => { sheet.hidden = true; }, 2500);
      } else {
        showSheet("failed", { text: "Couldn't sign in", detail: result.error ?? "Google didn't finish signing in." });
      }
      paint().catch(() => {});
    }
  });
  window.addEventListener("pagehide", off, { once: true });
  return root;
}

/** Today: show it each day, and where the weather is for. */
export function todaySettings() {
  const root = el("div", { class: "today-settings" });
  const status = el("p", { class: "muted", role: "status" });
  const results = el("ul", { class: "list today-places", hidden: true, "aria-label": "Places" });
  const query = el("input", { type: "search", placeholder: "Search for a city", "aria-label": "City" });
  let searchTimer;
  query.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      if (query.value.trim().length < 2) { results.hidden = true; return; }
      try {
        const places = await ask("todayPlaces", { query: query.value });
        results.replaceChildren(...places.map(place => el("li", { class: "clickable", tabindex: "0", role: "button",
          onclick: () => choose(place), onkeydown: event => { if (event.key === "Enter") choose(place); } },
          el("strong", { text: place.name }), el("span", { class: "muted", text: place.detail ? ` · ${place.detail}` : "" }))));
        if (!places.length) results.append(el("li", { class: "muted", text: "No places found." }));
        results.hidden = false;
        status.textContent = "";
      } catch (error) { status.textContent = errorText(error); }
    }, 350);
  });
  async function choose(place) {
    await ask("todayPrefs", { key: "place", value: place });
    query.value = "";
    results.hidden = true;
    paint();
  }
  async function paint() {
    const state = await ask("todayStatus");
    const place = state.place;
    root.replaceChildren(
      switchRow("Show Today on your first Lima window each day", "Weather, meetings, unread mail, recent notes and the tabs you left. It waits in a tab and never brings Lima forward.",
        state.enabled, async value => { await ask("todayPrefs", { key: "enabled", value }).catch(error => { status.textContent = errorText(error); }); }),
      el("div", { class: "settings-link-row" }, el("span", {}, el("strong", { text: "Weather" }),
        el("small", { class: "muted", text: place ? `For ${place.name}${place.detail ? `, ${place.detail}` : ""}. Lima asks Open-Meteo for the forecast with this place, rounded to about a kilometre.` : "Choose a city or use your location. The forecast comes from Open-Meteo." })),
        place ? el("button", { type: "button", class: "ghost", onclick: () => ask("todayPrefs", { key: "place", value: null }).then(paint) }, "Remove") : null),
      el("div", { class: "row" }, query,
        locateButton(status, paint)),
      results,
      el("div", { class: "row" }, el("button", { type: "button", onclick: () => ask("todayShow").catch(() => open("about:lima?view=today")) }, icon("sun"), "Open Today")),
      status);
  }
  paint().then(() => reveal(root, "today")).catch(error => { status.textContent = errorText(error); root.append(status); });
  return root;
}
