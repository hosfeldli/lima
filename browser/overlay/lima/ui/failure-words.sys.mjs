/* What a failure toast says (LimaSidebar's failed()): its title names the
 * action ("Couldn't clear tabs"), and its detail is a sentence a person can
 * act on. Lima's own errors are already such sentences ("That folder is
 * gone."); anything else (a Gecko or JavaScript error) never reaches the
 * toast: it goes to the log and the operations journal Report Issue sends.
 * Pure, so `browser/tests` runs it in Node. */

/** Actions whose label isn't the phrase the title needs. */
const PHRASES = {
  "Clear All": "clear tabs",
  "Clean Up": "clean up tabs",
  "Close Temporary Tabs": "close temporary tabs",
  "Undo": "undo that",
  "Undo Cleanup": "undo the cleanup",
  "Restore Last Clear All": "bring back the cleared tabs",
  "Review Cleanup": "open Review Cleanup",
  "Read Later": "save it for later",
  "Scan Text": "read the text on screen",
  "Approve": "make that change",
  "Approve All": "make those changes",
  "Delete Selected": "delete the selected folders",
  "Retry": "try again",
};
/** Names that keep their capitals inside a sentence. */
const NAMES = new Set(["Lima", "Notebook", "Search", "Finder", "Glance", "Rewind", "Browsing", "Mac", "Zen", "Essentials", "Folder Rules", "Review", "Cleanup"]);

/** "Move to Folder…" → "move to folder"; known actions get their phrase. */
export function actionPhrase(label = "") {
  const clean = String(label).replace(/…$/, "").trim();
  if (PHRASES[clean]) return PHRASES[clean];
  if (!clean) return "do that";
  return clean.split(/\s+/).map(word => NAMES.has(word) ? word : word.toLowerCase()).join(" ");
}

/** Whether an error's message is one of Lima's own sentences, fit to show. */
export function isHumanMessage(error) {
  const message = String(error?.message ?? (typeof error === "string" ? error : "")).trim();
  if (!message || message.length > 160) return false;
  // Gecko's errors carry a result code; JavaScript's have their own names.
  if (error && typeof error === "object" && ("result" in error || (error.name && error.name !== "Error"))) return false;
  if (/NS_ERROR|undefined|null\b|is not (a function|defined|iterable)|Cannot read|\(\)|=>|\bat line\b|Component|xpc/i.test(message)) return false;
  return /^[A-Z“"'‘]/.test(message) && /[.!?”]$/.test(message);
}

/** The toast for a failed action: { title, detail }. */
export function failureWords(label, error, { retry = false } = {}) {
  const title = `Couldn't ${actionPhrase(label)}`;
  if (isHumanMessage(error)) return { title, detail: String(error?.message ?? error).trim() };
  return { title, detail: retry ? "Something went wrong. Try again." : "Something went wrong. Report Issue in the Help menu includes the details." };
}
