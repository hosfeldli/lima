/* Where your workspaces live (about:lima?view=layout): what Lima would move
 * from Browse to Workspaces, shown before anything moves. Settings → Sidebar
 * opens it too, and anything else can link to it. */
import { bar, bridge, el, errorText, setPage } from "./lib.js";
import { clearIds } from "./layout-review.sys.mjs";
import { skeleton } from "./components.js";

const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;

export async function renderLayoutReview(app) {
  setPage("Move your workspaces", "workspace");
  const body = el("main", { class: "page layout-page" }, skeleton(4));
  app.replaceChildren(bar("Move your workspaces"), body);
  const settings = text => el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?view=integrations&section=sidebar") }, text);
  /** A short result in place of the review, read out and focused. */
  const finish = (title, text, ...buttons) => {
    const heading = el("h2", { text: title, tabindex: "-1" });
    body.replaceChildren(heading, el("p", { class: "muted", role: "status", text }), el("div", { class: "row layout-buttons" }, ...buttons));
    heading.focus();
  };
  let choosing = false;

  async function draw(note = "") {
    let plan;
    try { plan = await bridge.browser("layoutPlan", {}); } catch (error) {
      body.replaceChildren(el("p", { class: "error", text: errorText(error) }));
      return;
    }
    if (!plan.length) {
      finish("Nothing to move", "New workspaces already start in Workspaces. Settings lists anything Lima has moved, and can put it back.", settings("Sidebar settings"));
      return;
    }
    const chosen = new Set(clearIds(plan));
    const status = el("p", { class: "layout-status", role: "status", text: note });
    const move = el("button", { class: "primary", onclick: run });
    const choose = el("button", { onclick: () => {
      choosing = true;
      body.dataset.choosing = "";
      choose.hidden = true;
      body.querySelector("input")?.focus();
    } }, "Choose");
    const later = el("button", { class: "ghost", onclick: async () => {
      try {
        await bridge.browser("layoutLater", {});
        finish("Nothing moved", "Your workspaces stay in Browse and work as before. New ones start in Workspaces. Lima won’t ask again, and you can come back to this in Settings → Sidebar.",
          el("button", { onclick: () => draw() }, "Review again"), settings("Sidebar settings"));
      } catch (error) { status.textContent = errorText(error); }
    } }, "Not now");
    const tally = () => {
      move.disabled = !chosen.size;
      move.textContent = chosen.size ? `Move ${chosen.size}` : "Move";
    };
    const row = item => {
      const box = el("input", { type: "checkbox", checked: chosen.has(item.id), onchange: () => {
        if (box.checked) chosen.add(item.id); else chosen.delete(item.id);
        tally();
      } });
      const place = item.parentLabel !== null ? `Browse › ${item.parentLabel}` : item.mainSpace ? "Browse" : item.spaceName ?? "Browse";
      return el("li", {}, el("label", {}, box, el("span", { class: "layout-copy" }, el("strong", { text: item.label }),
        item.folder ? el("span", { class: "muted", text: `A folder with ${item.workspaces.join(", ")}` }) : null,
        item.reason ? el("span", { class: "muted", text: item.reason }) : null),
      el("span", { class: "muted layout-where", text: item.reason ? place : `${place} → Workspaces` })));
    };
    const group = (id, title, text, items) => items.length ? el("section", { "aria-labelledby": id, "data-kind": id },
      el("h2", { id, text: title }), el("p", { class: "muted", text }), el("ul", {}, items.map(row))) : null;
    async function run() {
      for (const button of [move, choose, later]) button.disabled = true;
      status.textContent = "Moving…";
      try {
        const ids = [...chosen];
        const moved = await bridge.browser("layoutMove", { ids });
        if (!moved) { await draw("Those have already moved. Here’s what’s left."); return; }
        const left = (await bridge.browser("layoutPlan", {})).length;
        finish(`Moved ${moved}`, `They’re in Workspaces now, with their chats, pages and folders.${left ? ` ${count(left, "other")} stayed in Browse.` : ""}`,
          el("button", { onclick: async event => {
            event.target.disabled = true;
            try {
              const back = await bridge.browser("layoutRestore", { ids });
              finish("Put back", `${count(back, "thing")} went back beside what ${back === 1 ? "it was" : "they were"} next to. Lima won’t move ${back === 1 ? "it" : "them"} again.`, settings("Sidebar settings"));
            } catch (error) { event.target.disabled = false; body.querySelector("[role=status]").textContent = errorText(error); }
          } }, "Put them back"), left ? el("button", { onclick: () => draw() }, "Review the rest") : settings("Sidebar settings"));
      } catch (error) { await draw(errorText(error)); }
    }
    if (choosing) body.dataset.choosing = "";
    choose.hidden = choosing;
    body.replaceChildren(
      el("p", { class: "layout-intro", text: "Browse is for your tabs and folders, and Workspaces is where AI workspaces live. Nothing has moved. Here’s what Lima would move." }),
      ...[group("layout-clear", "Ready to move", "Each keeps its chats, pages, files and color. A folder of workspaces moves as it is.", plan.filter(item => !item.reason)),
        group("layout-ask", "Up to you", "Lima can’t tell where these belong, so they stay unless you choose them.", plan.filter(item => item.reason))].filter(Boolean),
      el("p", { class: "muted", text: "Lima saves where everything is first. You can put things back in Settings → Sidebar." }),
      status, el("div", { class: "row layout-buttons" }, move, choose, later));
    tally();
  }
  await draw();
}
