/* Templates with variables. A template is a note (tagged `template`) or one
 * of Lima's own; its text can hold:
 *
 *   {date} {weekday} {time} {title}   filled in for you
 *   {date+7} {date-1}                 a date some days away
 *   {ask:Client}                      asked for when you use it
 *   {ask:Client=Acme}                 …with an answer filled in
 *   {ask:Priority|High|Medium|Low}    …picked from a list
 *
 * The same question twice is asked once. NoteTemplates.swift reads the same
 * syntax for apps over MCP (`notes_templates`, `notes_create` with
 * `template`). Pure: `browser/tests` runs it in Node. */

const VARIABLE = /\{(ask:[^{}\n]{1,80}|date[+-]\d{1,4}|date|weekday|time|title)\}/g;

/** The questions a template asks, in order: [{ name, default, choices }]. */
export function templateVariables(markdown) {
  const out = [];
  for (const match of String(markdown ?? "").matchAll(VARIABLE)) {
    if (!match[1].startsWith("ask:")) continue;
    const question = parseQuestion(match[1].slice(4));
    if (question.name && !out.some(entry => entry.name.toLowerCase() === question.name.toLowerCase())) out.push(question);
  }
  return out;
}

function parseQuestion(text) {
  const [head, ...choices] = text.split("|").map(part => part.trim());
  const equals = head.indexOf("=");
  const name = (equals >= 0 ? head.slice(0, equals) : head).trim();
  const fallback = equals >= 0 ? head.slice(equals + 1).trim() : choices[0] ?? "";
  return { name, default: fallback, choices: choices.filter(Boolean) };
}

const isoDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** The template's text with everything filled in. `values` answers the
 * questions by name (any case); unanswered ones take their default. */
export function fillTemplateVariables(markdown, { values = {}, now = new Date(), title = "", locale = undefined } = {}) {
  const answers = new Map(Object.entries(values ?? {}).map(([key, value]) => [key.trim().toLowerCase(), String(value ?? "")]));
  return String(markdown ?? "").replace(VARIABLE, (_, key) => {
    if (key.startsWith("ask:")) {
      const question = parseQuestion(key.slice(4));
      return answers.get(question.name.toLowerCase()) ?? question.default;
    }
    if (key === "title") return title;
    if (key === "weekday") return now.toLocaleDateString(locale, { weekday: "long" });
    if (key === "time") return now.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
    if (key === "date") return now.toLocaleDateString(locale, { month: "long", day: "numeric", year: "numeric" });
    // {date+7}: a date written the way tasks and tables read it.
    const days = Number(key.slice(4));
    return isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 12));
  });
}
