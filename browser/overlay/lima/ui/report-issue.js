/* Settings → About Lima → Report Issue…: what happened, an optional email
 * for a reply, and what to include. Preview shows every line that will be
 * sent, after redaction, and you can delete any of them. Send uploads
 * exactly that to Lima's report service and shows a reference; if it can't,
 * Save Report and Email Instead do what they did before. Nothing is sent
 * until you press Send. */
import { bridge, call, el, errorText, icon, keepDraft } from "./lib.js";
import { asText, attachmentLines, EMAIL_PATTERN, keptCount, makePreview, payload, removeLine, removeSection, removedCount, restoreAll, sizeLabel, undoRemove, withPage, withPart } from "./report-issue.sys.mjs";

/** Every check, from the browser and the runtime (as Settings → Diagnostics runs them). */
async function diagnostics() {
  const lost = (id, name) => error => [{ id, name, state: "unknown", detail: errorText(error) }];
  const [browserRows, runtimeRows] = await Promise.all([
    bridge.browser("diagnostics").catch(lost("browser", "Browser checks")),
    call("support.diagnostics").catch(lost("runtime", "Lima's runtime")),
  ]);
  return [...runtimeRows, ...browserRows].map(({ name, state, detail }) => ({ name, state, detail }));
}

const check = (input, title, note) => el("label", { class: "report-check" }, input,
  el("span", {}, el("strong", { text: title }), note ? el("small", { class: "muted", text: note }) : null));

export function openReportIssue() {
  document.querySelector("dialog.report-sheet")?.remove();
  const description = el("textarea", { rows: "4", placeholder: "What happened, and what did you expect?", "aria-label": "What happened", class: "report-description" });
  const email = el("input", { type: "email", placeholder: "you@example.com", "aria-label": "Email for a reply (optional)", autocomplete: "email", class: "report-email" });
  const settled = keepDraft(description, email);
  const activity = el("input", { type: "checkbox", checked: true, name: "activity" });
  const logs = el("input", { type: "checkbox", checked: true, name: "logs" });
  const checks = el("input", { type: "checkbox", checked: true, name: "diagnostics" });
  const screenshot = el("input", { type: "checkbox", name: "screenshot" });
  // The page you reported from, when it was a website: how it answered, its
  // failed requests and the settings that differ from Chrome.
  const pageBox = el("input", { type: "checkbox", checked: true, name: "page" });
  const pageCheck = check(pageBox, "This page", "How it answered, its failed requests by site, and the protections on it.");
  pageCheck.hidden = true;
  let page = null;
  bridge.browser("reportPage").then(found => {
    if (!found?.lines?.length) return;
    page = found;
    pageCheck.querySelector("strong").textContent = `This page (${found.site})`;
    pageCheck.hidden = false;
  }).catch(() => {});
  // A slow launch or tab switch Lima traced (LimaTraces): only if there is
  // one, ticked, and shown line by line in the preview like everything else.
  const traceBox = el("input", { type: "checkbox", checked: true, name: "trace" });
  const traceCheck = check(traceBox, "Slow-down trace", "Which code Lima was running when it started or switched tabs slowly. Lima's own code by file and line; pages only as “page script”.");
  traceCheck.hidden = true;
  bridge.browser("reliability", { action: "trace" }).then(part => { traceCheck.hidden = !part?.lines?.length; }).catch(() => {});
  // Inspect Page's diagnostics bundle, when you chose Send to Lima there.
  const bundleBox = el("input", { type: "checkbox", checked: true, name: "bundle" });
  const bundleCheck = check(bundleBox, "Diagnostics bundle", "The zip from Inspect Page. Its parts are listed before sending.");
  bundleCheck.hidden = true;
  let bundle = null;
  bridge.browser("reportAttachment").then(found => {
    if (!found?.data) return;
    bundle = found;
    bundleCheck.querySelector("strong").textContent = `Diagnostics bundle (${found.site}, ${Math.max(1, Math.round(found.size / 1024))} KB)`;
    bundleCheck.hidden = false;
  }).catch(() => {});
  const status = el("p", { class: "muted report-status", role: "status" });

  let preview = null;
  let attachment = null;
  let picture = null;

  // Step 1: what happened and what to include.
  const compose = el("div", { class: "report-step", "data-step": "compose" },
    el("label", { class: "report-field" }, el("span", { text: "What happened?" }), description),
    el("label", { class: "report-field" }, el("span", { text: "Email for a reply (optional)" }), email),
    el("fieldset", { class: "report-includes" }, el("legend", { text: "Include" }),
      check(activity, "The last 30 minutes of Lima's activity", "Commands, Cleanup, tabs and errors. Sites by name only, never addresses, titles or what you typed."),
      check(logs, "Logs and crash notes", "Lima's recent logs, crash notes and freeze reports, with personal details removed."),
      check(checks, "Diagnostics", "Lima's signature and permission checks."),
      pageCheck,
      traceCheck,
      bundleCheck,
      check(screenshot, "A screenshot of this window", "It may show page content. You'll see it before sending.")));

  // Step 2: every line that will be sent.
  const lines = el("div", { class: "report-lines", tabindex: "0", "aria-label": "Everything this report sends" });
  const shot = el("figure", { class: "report-shot", hidden: true });
  const zip = el("figure", { class: "report-shot report-bundle", hidden: true });
  const counts = el("span", { class: "muted report-counts" });
  const restore = el("button", { type: "button", class: "link-button", hidden: true, onclick: () => { restoreAll(preview); paintPreview(); } }, "Restore deleted lines");
  const undo = el("button", { type: "button", class: "link-button report-undo", hidden: true, onclick: () => undoLast() }, "Undo");
  const review = el("div", { class: "report-step", "data-step": "preview", hidden: true },
    el("p", { class: "muted report-lead", text: "This is everything Lima will send. Delete any line you'd rather keep to yourself: select it and press Delete, or use its ×. ⌘Z brings it back." }),
    lines, shot, zip, el("div", { class: "row report-counts-row" }, counts, undo, restore));

  // Step 3: sent, or what to do instead.
  const done = el("div", { class: "report-step report-done", "data-step": "done", hidden: true });

  const cancel = el("button", { type: "button", class: "ghost", onclick: () => dialog.close() }, "Cancel");
  const back = el("button", { type: "button", class: "ghost", hidden: true, onclick: () => show("compose") }, "Back");
  const next = el("button", { type: "button", class: "primary report-next" }, "Preview");
  const send = el("button", { type: "button", class: "primary report-send", hidden: true }, icon("send"), "Send");
  const dialog = el("dialog", { class: "report-sheet", "aria-labelledby": "report-title" },
    el("header", { class: "report-head" },
      el("h2", { id: "report-title", text: "Report Issue" }),
      el("p", { class: "muted", text: "Lima sends nothing until you press Send, and you see every line first." })),
    el("div", { class: "report-body" }, compose, review, done),
    el("footer", { class: "report-foot" }, status, el("span", { class: "spacer" }), cancel, back, next, send));

  function show(step) {
    for (const node of [compose, review, done]) node.hidden = node.dataset.step !== step;
    back.hidden = step !== "preview";
    next.hidden = step !== "compose";
    send.hidden = step !== "preview";
    cancel.textContent = step === "done" ? "Close" : "Cancel";
    dialog.dataset.step = step;
    if (step !== "done") status.textContent = "";
  }

  function paintPreview() {
    // A part whose every line you deleted isn't sent at all, so it isn't shown.
    lines.replaceChildren(...preview.sections.map((section, s) => section.lines.every(line => line.removed) ? null
      : el("section", { class: "report-part", "data-part": section.id, "data-section": String(s) },
        el("div", { class: "report-part-head" }, el("h3", { text: section.title }),
          el("button", { type: "button", class: "link-button report-delete-part", "aria-label": `Delete every line in ${section.title}` }, "Delete All")),
        el("ol", {}, section.lines.map((line, i) => line.removed ? null : el("li", { "data-line": `${s}:${i}`, tabindex: "-1" },
          el("code", { text: line.text || " " }),
          el("button", { type: "button", class: "report-delete", title: "Delete this line", "aria-label": `Delete line: ${line.text.slice(0, 60)}` }, icon("close"))))))));
    paintCounts();
  }

  function paintCounts() {
    const total = keptCount(preview);
    const removed = removedCount(preview);
    counts.textContent = `${total} ${total === 1 ? "line" : "lines"} · ${sizeLabel(preview, picture, attachment)}${removed ? ` · ${removed} deleted` : ""}`;
    restore.hidden = !removed;
    undo.hidden = !preview.undo?.length;
    send.disabled = total === 0 && !picture && !attachment;
    zip.hidden = !attachment;
    if (attachment) {
      zip.replaceChildren(el("ol", {}, attachmentLines(attachment).map(text => el("li", {}, el("code", { text })))),
        el("figcaption", {}, el("span", { class: "muted", text: `${attachment.name}: the diagnostics bundle from Inspect Page.` }),
          el("button", { type: "button", class: "link-button", onclick: () => { attachment = null; bundleBox.checked = false; paintCounts(); } }, "Don't send it")));
    }
    shot.hidden = !picture;
    if (picture) {
      shot.replaceChildren(el("img", { src: `data:${picture.type};base64,${picture.data}`, alt: "Screenshot of this window" }),
        el("figcaption", {}, el("span", { class: "muted", text: "Screenshot of this window. It may show page content." }),
          el("button", { type: "button", class: "link-button", onclick: () => { picture = null; screenshot.checked = false; paintCounts(); } }, "Don't send it")));
    }
  }

  // Deleting one line: focus moves to the next line's Delete, so you can keep going.
  function deleteItem(item, { viaKeyboard = false } = {}) {
    const [s, i] = item.dataset.line.split(":").map(Number);
    const neighbour = item.nextElementSibling ?? item.previousElementSibling;
    const next = neighbour?.dataset.line ?? null;
    removeLine(preview, s, i);
    paintPreview();
    const target = next && lines.querySelector(`li[data-line="${next}"]`);
    (target ? (viaKeyboard ? target : target.querySelector(".report-delete")) : lines).focus();
  }

  function undoLast() {
    const restored = undoRemove(preview);
    paintPreview();
    const [s, i] = restored[0] ?? [];
    lines.querySelector(`li[data-line="${s}:${i}"]`)?.focus();
  }

  // One listener for every line's and part's Delete.
  lines.addEventListener("click", event => {
    const part = event.target.closest?.(".report-delete-part");
    if (part) {
      removeSection(preview, Number(part.closest(".report-part").dataset.section));
      paintPreview();
      lines.focus();
      return;
    }
    const button = event.target.closest?.(".report-delete");
    if (button) { deleteItem(button.closest("li")); return; }
    // Clicking a line selects it, for Delete.
    event.target.closest?.("li")?.focus();
  });
  lines.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key === "z" && preview?.undo?.length) {
      event.preventDefault();
      undoLast();
      return;
    }
    const item = event.target.closest?.("li");
    if (item && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      deleteItem(item, { viaKeyboard: event.target === item });
    } else if (item && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const all = [...lines.querySelectorAll("li")];
      all[Math.max(0, Math.min(all.length - 1, all.indexOf(item) + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
    }
  });

  const busy = (on, message = "") => {
    for (const button of [next, send, back]) button.disabled = on;
    dialog.toggleAttribute("aria-busy", on);
    if (message || !on) status.textContent = message;
  };

  next.addEventListener("click", async () => {
    const reply = email.value.trim();
    if (reply && !EMAIL_PATTERN.test(reply)) { status.textContent = "That email address doesn't look right."; email.focus(); return; }
    busy(true, "Preparing the preview…");
    try {
      // The window as you see it, without this sheet over it.
      let image = null;
      if (screenshot.checked) {
        dialog.classList.add("capturing");
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        try { image = await bridge.browser("reportScreenshot", {}); } finally { dialog.classList.remove("capturing"); }
      }
      const rows = checks.checked ? await diagnostics() : null;
      const { sections } = await call("support.compose", { description: description.value, replyTo: reply,
        includeOperations: activity.checked, includeLogs: logs.checked, ...(rows ? { diagnostics: rows } : {}) });
      // Read again now, so the preview has what happened since the sheet opened.
      const pageNow = pageBox.checked && page ? (await bridge.browser("reportPage").catch(() => null)) ?? page : null;
      const trace = traceBox.checked && !traceCheck.hidden ? await bridge.browser("reliability", { action: "trace" }).catch(() => null) : null;
      preview = makePreview(withPart(withPage(sections, pageNow), trace ? { id: "trace", ...trace } : null));
      picture = image?.data ? { type: image.type, data: image.data } : null;
      attachment = bundleBox.checked && bundle ? bundle : null;
      paintPreview();
      busy(false);
      show("preview");
      lines.scrollTop = 0;
      send.focus();
    } catch (error) {
      busy(false, errorText(error));
    }
  });

  send.addEventListener("click", async () => {
    busy(true, "Sending…");
    const report = payload(preview, { replyTo: email.value, screenshot: picture, attachment });
    try {
      const { reference } = await call("support.send", report);
      // A trace that went with this report isn't sent again.
      if (report.sections.some(section => section.id === "trace")) bridge.browser("reliability", { action: "trace", clear: true }).catch(() => {});
      settled();
      if (attachment) bridge.browser("reportAttachment", { drop: true }).catch(() => {});
      busy(false);
      const copy = el("button", { type: "button", class: "ghost", onclick: () => navigator.clipboard.writeText(reference)
        .then(() => { copy.textContent = "Copied"; }, error => { status.textContent = errorText(error); }) }, icon("copy"), "Copy");
      done.replaceChildren(
        el("p", { class: "report-sent" }, icon("check"), el("span", {}, "Sent. Reference ", el("strong", { class: "report-reference", text: reference }))),
        el("div", { class: "row" }, copy),
        el("p", { class: "muted", text: "Quote the reference if you write about it. Lima's report service keeps the report privately and deletes it after 90 days." }));
      show("done");
    } catch (error) {
      busy(false);
      const text = asText(preview);
      const save = mail => async () => {
        try {
          const saved = await call("support.report", { description: description.value, text, mail });
          status.textContent = mail ? `Saved ${saved.path.split("/").pop()} and opened an email draft. Attach the report (it's selected in Finder).`
            : `Saved ${saved.path.split("/").pop()}. It's selected in Finder.`;
          settled();
        } catch (failure) { status.textContent = errorText(failure); }
      };
      done.replaceChildren(
        el("p", { class: "report-failed" }, icon("warning"), el("span", { text: `It wasn't sent. ${errorText(error)}` })),
        el("div", { class: "row" },
          el("button", { type: "button", class: "primary", onclick: save(false) }, "Save Report"),
          el("button", { type: "button", class: "ghost", onclick: save(true) }, "Email Instead"),
          el("button", { type: "button", class: "ghost", onclick: () => show("preview") }, "Try Again")),
        el("p", { class: "muted", text: "Save Report keeps the same text on your Mac. Email Instead also opens a draft to lima.issues@gmail.com for you to send." }));
      show("done");
    }
  });

  for (const input of [activity, logs, checks, screenshot, pageBox, bundleBox]) input.addEventListener("change", () => { preview = null; });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  show("compose");
  dialog.showModal();
  description.focus();
  return dialog;
}

/** The About Lima card's button and one line about it. */
export function reportIssueButton() {
  return el("button", { type: "button", class: "ghost report-open", onclick: () => openReportIssue() }, icon("send"), "Report Issue…");
}
