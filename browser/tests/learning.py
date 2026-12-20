#!/usr/bin/env python3
"""On-device learning in a packaged Lima: a correction teaches Cleanup.

Learning is off by default. Turned on, the broom groups two recipe tabs;
you drag one of them out of Cleanup's group into your folder "Cooking";
the next Cleanup files a similar tab (same words, another site) and a tab
from the same site into Cooking, leaves an unrelated tab alone, and lets a
Folder Rule win over what it learned. Undo teaches it the filing was wrong.
A Glance you read and close teaches where that site's links are read, and
the learned chip asks "Glance?" (nothing moves until you choose it, with
Undo); two Keeps in Mini Lima from one app open its next page Kept.
Private windows teach it nothing, turning it off stops it being used, and
Reset forgets everything."""
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima


LEARNING = r"""
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { LimaLearning } = ChromeUtils.importESModule("resource://lima/LimaLearning.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const snapshot = () => LimaBridge.request("learning.snapshot");
  const until = async (check, tries = 40) => { for (let i = 0; i < tries; i++) { const value = await check(); if (value) return value; await wait(100); } return null; };
  const space = gZenWorkspaces.activeWorkspace;
  // These pages never load here, so each keeps the title a loaded page would give it.
  const titles = [];
  const relabel = () => { for (const [row, title] of titles) if (row.isConnected) gBrowser._setTabLabel(row, title); };
  const tab = (url, title) => {
    const row = gBrowser.addTab(url, { createLazyBrowser: true, inBackground: true, lazyTabTitle: title,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    row.setAttribute("zen-workspace-id", space);
    titles.push([row, title]);
    return row;
  };
  const dropOn = (folder, tabs) => {
    const label = folder.querySelector(":scope > .tab-group-label-container");
    const bounds = label.getBoundingClientRect();
    const event = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: bounds.x + 10, clientY: bounds.y + bounds.height / 2 });
    Object.defineProperty(event, "dataTransfer", { value: { mozItemCount: tabs.length, mozGetDataAt: (_, index) => tabs[index] } });
    label.dispatchEvent(event);
  };

  const offByDefault = !Services.prefs.getBoolPref("lima.learning.enabled", false) && (await snapshot()).enabled === false;
  const cooking = gZenFolders.createFolder([], { label: "Cooking", workspaceId: space, collapsed: true });
  const pasta = tab("https://www.allrecipes.com/recipe/1/chicken-pasta-bake/", "Chicken Pasta Bake Recipe");
  const lasagna = tab("https://www.allrecipes.com/recipe/2/classic-lasagna/", "Lasagna Recipe");
  await wait(600);

  // Off: a drag into a folder teaches nothing.
  const kitchen = tab("https://example.org/kitchen-notes", "Kitchen notes");
  await wait(300);
  dropOn(cooking, [kitchen]);
  await wait(300);
  const offLearnsNothing = kitchen.group === cooking && (await snapshot()).totals.associations === 0;

  Services.prefs.setBoolPref("lima.learning.enabled", true);
  const turnedOn = !!await until(async () => (await snapshot()).enabled);

  // The broom gathers the two recipes into its own group.
  relabel();
  const first = await LimaTabCleanup.tidy(window);
  const group = pasta.group;
  const grouped = !!group && !group.isZenFolder && group.hasAttribute("lima-automatic-group");
  // You right-click one in Cleanup's group, Move to Folder ▸ Cooking: Lima
  // learns from it.
  relabel();
  TabContextMenu.contextTab = pasta;
  const moveList = document.getElementById("lima-tabctx-move-list");
  moveList.dispatchEvent(new Event("popupshowing"));
  const choice = [...moveList.querySelectorAll("menuitem")].find(item => item.getAttribute("label") === "Cooking");
  choice?.dispatchEvent(new Event("command", { bubbles: true }));
  await wait(300);
  const taught = await until(async () => {
    const now = await snapshot();
    return now.models.find(model => model.id === "placement").items.some(item => item.from === "allrecipes.com" && item.to === "Cooking") && now;
  });
  const movedByHand = pasta.group === cooking;

  // The next Cleanup files similar tabs into Cooking.
  const sameWords = tab("https://www.bbcgoodfood.com/recipes/easy-pasta-bake", "Easy pasta bake | BBC Good Food");
  const sameSite = tab("https://www.allrecipes.com/recipe/3/chocolate-cake/", "Chocolate Cake");
  const unrelated = tab("https://github.com/apple/swift/pulls", "Pull requests · apple/swift");
  const unrelatedToo = tab("https://github.com/apple/swift/issues", "Issues · apple/swift");
  // A Folder Rule wins over what Lima learned.
  const ruled = gZenFolders.createFolder([], { label: "Serious Eats", workspaceId: space, collapsed: true });
  const rules = JSON.parse(Services.prefs.getStringPref("lima.folders.rules", "[]"));
  rules.push([ruled.id, { domain: "seriouseats.com", address: "", title: "" }]);
  Services.prefs.setStringPref("lima.folders.rules", JSON.stringify(rules));
  const ruleTab = tab("https://www.seriouseats.com/pasta-bake-recipe", "Pasta Bake Recipe");
  await wait(600);
  relabel();
  const labelsBefore = [pasta, sameWords, sameSite].map(row => row.label);
  const second = await LimaTabCleanup.tidy(window);
  const learnedFiling = sameWords.group === cooking && sameSite.group === cooking && second.learned >= 2;
  const unrelatedStays = unrelated.group !== cooking && unrelatedToo.group !== cooking;
  const ruleWins = ruleTab.group === ruled && second.filed >= 1;
  const { cleanupWords } = ChromeUtils.importESModule("resource://lima/LimaSidebar.sys.mjs");
  const words = cleanupWords(second);
  const toast = `${words?.title} · ${words?.detail}`;

  // Undo puts them back and teaches Lima that filing was wrong.
  const before = (await snapshot()).totals.corrected;
  await LimaTabCleanup.undo(window, second.id);
  const undone = sameWords.group !== cooking && sameSite.group !== cooking;
  const correction = !!await until(async () => (await snapshot()).totals.corrected > before);

  // Private windows teach nothing.
  const taughtBefore = (await snapshot()).totals.taught;
  const privateWin = OpenBrowserWindow({ private: true });
  await new Promise(resolve => privateWin.addEventListener("load", resolve, { once: true }));
  LimaLearning.filed(privateWin, [sameSite], cooking);
  LimaLearning.moved(privateWin, [sameSite], new Map());
  const privatePlacements = await LimaLearning.placements(privateWin, [{ id: "x", url: "https://www.allrecipes.com/x", title: "Soup" }], [{ id: cooking.id, label: "Cooking" }]);
  await wait(400);
  const privateNothing = (await snapshot()).totals.taught === taughtBefore && Object.keys(privatePlacements).length === 0;
  privateWin.close();

  // Off: what it learned isn't used, and isn't lost.
  Services.prefs.setBoolPref("lima.learning.enabled", false);
  await until(async () => !(await snapshot()).enabled);
  const third = await LimaTabCleanup.tidy(window);
  const offNotUsed = !third.learned && sameSite.group !== cooking && (await snapshot()).totals.associations > 0;
  if (third.id) await LimaTabCleanup.undo(window, third.id).catch(() => {});

  // Hybrid search: notes found by meaning once Search has opened.
  await LimaBridge.request("notes.create", { title: "Car maintenance checklist", markdown: "Oil change, tyre pressure and engine repair." });
  await LimaBridge.request("notes.create", { title: "Chocolate cake", markdown: "Flour, cocoa and frosting." });
  await LimaBridge.request("search.prepare");
  const meaning = await until(async () => {
    const found = await LimaBridge.request("search.query", { query: "automobile repairs", source: "note" });
    return found.results.find(row => row.source === "note")?.title === "Car maintenance checklist";
  }, 50);
  // Results you choose rise, commands you choose rise, sites you come back to count, only while it's on.
  Services.prefs.setBoolPref("lima.learning.enabled", true);
  await until(async () => (await snapshot()).enabled);
  const notes = [await LimaBridge.request("notes.create", { title: "Quarterly budget A" }), await LimaBridge.request("notes.create", { title: "Quarterly budget B" })];
  const top = async () => (await LimaBridge.request("search.query", { query: "quarterly budget", source: "note" })).results[0]?.key;
  const pick = (await top()) === `note:${notes[0].id}` ? notes[1] : notes[0];
  for (let i = 0; i < 3; i++) await LimaBridge.request("search.select", { key: `note:${pick.id}`, query: "quarterly budget", title: "Quarterly budget" });
  const searchRises = (await top()) === `note:${pick.id}`;
  LimaLearning.choseCommand(window, "nn", { id: "new-note", title: "New Note" });
  const commandRises = !!await until(async () => (await LimaLearning.commandBoosts(window, "nn"))["new-note"] > 0);
  await LimaBridge.request("learning.record", { kind: "revisit", url: "https://mail.example.com/inbox" });
  const revisits = (await LimaLearning.revisitScores(window, ["https://mail.example.com/x"]))["https://mail.example.com/x"] > 0;

  // Where you read links: a Glance you read and closed teaches it; the
  // learned chip then asks "Glance?" on that site's tabs, and nothing
  // moves until you choose it (with Undo).
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  const { LimaContainerRules } = ChromeUtils.importESModule("resource://lima/LimaContainerRules.sys.mjs");
  const { LimaRouting } = ChromeUtils.importESModule("resource://lima/LimaRouting.sys.mjs");
  const routedTo = async (host, to) => (await snapshot()).models.find(model => model.id === "routing")?.items.some(item => item.from === host && item.to === to);
  const reader = gBrowser.addTab("https://news.example.net/front", { triggeringPrincipal: system });
  gBrowser.selectedTab = reader;
  await wait(400);
  gZenGlanceManager.openGlance({ url: "https://news.example.net/story/1", triggeringPrincipal: system });
  const glanced = await until(() => document.querySelector("tab[zen-glance-tab]"), 60);
  await wait(5_400);
  gZenGlanceManager.closeGlance();
  const glanceTaught = !!await until(() => routedTo("news.example.net", "Glance"), 50);
  const chipBefore = await LimaContainerRules.suggest(window);
  await LimaLearning.routed(window, "https://news.example.net/story/2", "glance");
  const story = gBrowser.addTab("https://news.example.net/story/3", { triggeringPrincipal: system });
  gBrowser.selectedTab = story;
  await wait(400);
  const offer = await LimaContainerRules.suggest(window);
  const chip = document.getElementById("lima-container-suggest");
  const chipAsks = !chipBefore && offer?.kind === "glance" && !chip.hidden && chip.querySelector("label").getAttribute("value") === "Glance?"
    && chip.getAttribute("lima-route") === "glance" && story.isConnected && !story.hasAttribute("zen-glance-tab");
  await LimaRouting.accept(window, chip.limaSuggestion, story);
  const reopened = !!await until(() => document.querySelector("tab[zen-glance-tab]"), 40);
  const toasts = [...document.querySelectorAll(".lima-toast")].map(node => node.textContent);
  const movedOnChoice = !story.isConnected && reopened && toasts.some(text => /Opened in Glance/.test(text) && /Undo/.test(text));
  gZenGlanceManager.closeGlance();
  await wait(600);
  LimaRouting.dismiss("news.example.net");
  const dismissedQuiet = !(await LimaContainerRules.suggest(window));
  Services.prefs.clearUserPref(LimaRouting.DISMISSED_PREF ?? "lima.routing.dismissed");
  gBrowser.removeTab(reader);

  // Mini Lima: two Keeps from an app teach it, and the next page from that
  // app opens Kept, saying why; a learned Quick never overrides Kept.
  const { LimaMini } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
  const chat = { name: "Chat", bundleId: "com.example.chat" };
  for (const path of ["a", "b"]) await LimaLearning.choseMiniMode(window, { app: chat, url: `https://docs.example.com/${path}`, mode: "kept" });
  const miniLearned = (await LimaLearning.miniMode("https://elsewhere.example.org/", { app: chat }))?.mode === "kept";
  const mini = await LimaMini.open("https://elsewhere.example.org/page", { source: chat });
  await until(() => mini.limaMiniControls, 40);
  mini.limaMiniControls.paint?.();
  const keepTitle = mini.document.querySelector(".lima-mini-mode-keep")?.title ?? "";
  const miniKept = mini.limaMiniState?.mode === "kept" && mini.limaMiniState?.keptBy === "learned";
  const miniSays = /usually keep pages from Chat/.test(keepTitle);
  mini.close();
  await wait(400);
  const network = await snapshot();
  const newModels = ["miniMode", "routing"].every(id => network.models.find(model => model.id === id)?.items.length > 0);

  // Reset forgets everything; the switch stays as you set it.
  const reset = await LimaBridge.request("learning.reset");
  const resetAll = reset.totals.associations === 0 && reset.recent.length === 0;
  const snapshotShape = ["version", "enabled", "models", "totals", "recent", "corrections"].every(key => key in reset);
  return { glanced: !!glanced, glanceTaught, chipAsks, movedOnChoice, dismissedQuiet, miniLearned, miniKept, miniSays, newModels, ...(!miniSays ? { keepTitle } : {}), ...(!movedOnChoice ? { storyGone: !story.isConnected, reopened, toasts } : {}),
    meaning: !!meaning, searchRises, commandRises, revisits, offByDefault, offLearnsNothing, turnedOn, grouped, movedByHand, taught: !!taught, learnedFiling, unrelatedStays, ruleWins,
    toast: /filed the way you do/.test(toast), undone, correction, privateNothing, offNotUsed, resetAll, snapshotShape,
    ...(!learnedFiling ? { second, labelsBefore, items: taught?.models?.find(model => model.id === "placement")?.items?.map(item => item.from), urls: [sameWords, sameSite].map(row => row.linkedBrowser?.currentURI?.spec) } : {}),
    ...(!grouped ? { first } : {}) };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

EXPECTED = {"meaning", "searchRises", "commandRises", "revisits", "offByDefault", "offLearnsNothing", "turnedOn", "grouped", "movedByHand", "taught", "learnedFiling", "unrelatedStays",
            "ruleWins", "toast", "undone", "correction", "privateNothing", "offNotUsed", "resetAll", "snapshotShape",
            "glanced", "glanceTaught", "chipAsks", "movedOnChoice", "dismissedQuiet", "miniLearned", "miniKept", "miniSays", "newModels"}


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-learning-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(LEARNING)
            if not EXPECTED <= result.keys() or not all(result[key] for key in EXPECTED):
                raise RuntimeError(result)
            print("On-device learning: off by default; a correction files similar tabs on the next Cleanup; rules win; Undo corrects; search by meaning, chosen results and commands rise; a Glance you read teaches where links open and the chip asks before moving anything; Mini Lima opens Kept for an app you keep pages from; private windows, off and Reset passed.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
