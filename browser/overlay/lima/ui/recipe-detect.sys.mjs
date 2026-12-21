/* Recipe detection: finds the recipe on a page and reads it into a clean
 * recipe (recipe.sys.mjs `recipeFrom`). In order of trust:
 *
 *   1. schema.org JSON-LD, including @graph, arrays, @id references,
 *      HowToSection and HowToStep, and the broken JSON many sites publish
 *      (raw line breaks, trailing commas, CDATA and comment wrappers);
 *   2. microdata (itemscope / itemprop) and RDFa (typeof / property);
 *   3. the page itself: an Ingredients heading or a recipe plugin's
 *      ingredient list, quantities and units, and numbered method steps.
 *
 * Whatever the structured data leaves out (steps, notes, equipment, storage,
 * swaps, difficulty) is filled in from the page's own sections. Pages that
 * only mention food (a news story, a product's ingredient label) aren't
 * recipes. Works on any DOM-shaped tree with childNodes, nodeType,
 * localName and getAttribute, so `browser/tests` runs it in Node. */

import { decodeEntities, looksLikeSectionLine, recipeFrom, sectionName, stepTimers } from "./recipe.sys.mjs";

const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "svg", "iframe", "button", "select", "textarea", "nav", "footer", "form", "aside", "canvas", "video", "audio", "object", "dialog"]);
// Site furniture and reader comments: never part of the recipe. A modifier
// ("post__body--masthead-layout") or state ("sidebar-on") only styles its block,
// so it doesn't count, and a page builder's "elementor-widget" is layout: only a "widget" of its own is.
const SKIP_CLASS = /(^|\s)widgets?([\s_-]|$)|(^|[\s_-])(comments?|comment-list|respond|replies|sidebar|related|newsletter|subscribe|share|sharing|social|breadcrumbs?|menu|nav|navigation|masthead|site-header|site-footer|footer|advert|advertisement|ads?|promo|cookie|modal|popup|jump-to|print-button|toc)([\s_-]|$)/i;
// The page's own containers carry the theme's state ("mob-menu-on-tab"), never furniture.
const CONTAINER_TAGS = new Set(["html", "body", "main", "article"]);
/** Classes less what only styles or places a block: modifiers ("--masthead-layout")
 * and states ("sidebar-on", "sidebar-right", "has-sidebar"). */
const layoutless = cls => cls.replace(/--[\w-]+/g, "").replace(/(^|\s)(has|no|with|is)-[\w-]+|(^|\s)[\w-]+-(on|off|left|right|top|bottom|enabled|disabled|active|open|closed)(?=\s|$)/gi, " ");
const BLOCK_TAGS = new Set(["p", "div", "section", "article", "main", "header", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "td", "th", "dl", "dt", "dd", "blockquote", "figure", "figcaption", "pre", "address", "details", "summary", "hr", "body", "html"]);
const HEADING = /^h([1-6])$/;

const MAX_NODES = 80000;

// Section headings, without a trailing colon.
const INGREDIENTS_HEAD = /^(the )?(ingredients?( list)?|what you('|’)?ll need|what you need|you('|’)?ll need|you will need|for the recipe|shopping list|ingrédients|zutaten|ingredienti|ingredientes)$/i;
const STEPS_HEAD = /^(the )?(instructions?|directions?|method|methods|preparation|prep(aration)? steps|steps|how to make( it| them| this)?|to make( it)?|procedure|cooking instructions|recipe instructions|zubereitung|préparation|preparazione|preparación)$/i;
const NOTES_HEAD = /^(recipe |cook('|’)?s |chef('|’)?s |baker('|’)?s )?(notes?|tips?( and tricks)?|tips & tricks|hints?|good to know|expert tips?)$/i;
const EQUIPMENT_HEAD = /^(special |recipe )?(equipment|tools|kit|utensils)( (needed|you('|’)?ll need))?$/i;
const STORAGE_HEAD = /(storage|storing|make[- ]ahead|to store|freez(e|ing)|leftovers|reheat(ing)?|keeps)/i;
const SWAPS_HEAD = /^(swaps?|substitutions?|variations?|swap it|ingredient swaps|ingredient substitutions|make it (vegan|vegetarian|gluten[- ]free|dairy[- ]free))$/i;
const SECTION_HEAD = /^for (the )?[\p{L} ,&'’-]{2,40}$/iu;

const COOKING_VERB = /\b(preheat|heat|bake|roast|stir|mix|whisk|beat|fold|combine|add|pour|cook|simmer|boil|bring|fry|sauté|saute|sear|brown|chop|slice|dice|mince|knead|rest|chill|refrigerate|marinate|season|serve|drain|toss|blend|grill|melt|spread|sprinkle|transfer|remove|place|cover|let|cool|soak|scoop|line|grease|divide|shape|roll|garnish|top|layer|reduce|taste)\b/i;
const UNIT_WORD = /\b(cups?|c\.|tbsps?|tablespoons?|tbs|tbl|tsps?|teaspoons?|t\.|g|grams?|kg|kilograms?|mg|ml|millilit(re|er)s?|l|lit(re|er)s?|dl|oz|ounces?|lbs?|pounds?|pints?|quarts?|qt|gallons?|pinch(es)?|dash(es)?|cloves?|cans?|tins?|sticks?|sprigs?|bunch(es)?|slices?|pieces?|heads?|handfuls?|packages?|packets?|jars?|bags?|knobs?|stalks?|sheets?|fillets?|breasts?|thighs?|eggs?|large|medium|small)\b/i;
const AMOUNT_START = /^(\d|[½⅓⅔¼¾⅕⅛⅜⅝⅞⅙]|a |an |one |two |three |four |five |six |half |a few |a pinch|a handful|pinch |handful )/i;

/* ---------- Text ---------- */

const tag = node => (node?.localName ?? node?.nodeName ?? "").toLowerCase();
const attr = (node, name) => node?.getAttribute?.(name) ?? null;
const isElement = node => node?.nodeType === 1;
const children = node => node?.childNodes ?? [];
const classOf = node => `${attr(node, "class") ?? ""} ${attr(node, "id") ?? ""}`.trim();
const tidy = text => decodeEntities(text).replace(/[ \t\f\v ​]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{2,}/g, "\n").replace(/ ([,.;:!?)])/g, "$1").replace(/\( /g, "(").trim();
const oneLine = text => tidy(text).replace(/\s*\n\s*/g, " ").trim();

/** An element's text with line breaks where blocks and <br>s are. */
export function blockText(node, depth = 0) {
  if (!node || depth > 60) return "";
  if (node.nodeType === 3) return node.nodeValue ?? node.data ?? "";
  if (!isElement(node)) return "";
  const name = tag(node);
  if (name === "br") return "\n";
  if (["script", "style", "noscript", "template", "svg", "button"].includes(name)) return "";
  let out = "";
  for (const child of children(node)) out += blockText(child, depth + 1);
  return BLOCK_TAGS.has(name) ? `\n${out}\n` : ` ${out} `;
}

/* ---------- JSON-LD ---------- */

/** JSON-LD as sites really publish it. */
export function parseJSONLD(raw) {
  let text = String(raw ?? "").trim()
    .replace(/^\s*(\/\/|\/\*)?\s*<!\[CDATA\[\s*(\*\/)?/gm, "").replace(/^\s*(\/\/|\/\*)?\s*\]\]>\s*(\*\/)?/gm, "")
    .replace(/^\s*(\/\/)?\s*<!--/gm, "").replace(/^\s*(\/\/)?\s*-->/gm, "").trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  text = repairJSON(text);
  try { return JSON.parse(text); } catch {}
  // Several objects one after another.
  try { return JSON.parse(`[${text.replace(/}\s*{/g, "},{")}]`); } catch {}
  return null;
}

/** Escapes raw control characters inside strings and drops trailing commas. */
function repairJSON(text) {
  let out = "", inString = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (escaped) { escaped = false; out += char; continue; }
      if (char === "\\") { escaped = true; out += char; continue; }
      if (char === "\"") { inString = false; out += char; continue; }
      if (char === "\n") out += "\\n";
      else if (char === "\r") out += "";
      else if (char === "\t") out += "\\t";
      else if (char < " ") out += " ";
      else out += char;
      continue;
    }
    if (char === "\"") { inString = true; out += char; continue; }
    if (char === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += char;
  }
  return out;
}

const isRecipeType = value => [].concat(value ?? []).some(type => /(^|[/:#])Recipe$/i.test(String(type).trim()));

/** Every schema.org Recipe in parsed JSON-LD, with @id references resolved. */
export function findRecipes(objects) {
  const index = new Map();
  const found = [];
  const seen = new Set();
  const collect = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 14 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { for (const item of node.slice(0, 400)) collect(item, depth + 1); return; }
    if (typeof node["@id"] === "string" && Object.keys(node).length > 1) index.set(node["@id"], node);
    if (isRecipeType(node["@type"])) found.push(node);
    for (const [key, value] of Object.entries(node)) if (key !== "@context" && value && typeof value === "object") collect(value, depth + 1);
  };
  collect(objects);
  const resolve = (value, depth = 0) => {
    if (depth > 4 || !value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(item => resolve(item, depth + 1));
    if (typeof value["@id"] === "string" && Object.keys(value).length <= 2 && index.has(value["@id"]) && index.get(value["@id"]) !== value) return resolve(index.get(value["@id"]), depth + 1);
    return value;
  };
  return found.map(recipe => {
    const out = {};
    for (const [key, value] of Object.entries(recipe)) out[key] = ["author", "image", "nutrition", "aggregateRating", "recipeInstructions", "tool", "video"].includes(key) ? resolve(value) : value;
    return out;
  });
}

/* ---------- Microdata and RDFa ---------- */

function absolute(value, base) {
  if (!value) return "";
  try { return new URL(value, base || undefined).href; } catch { return value; }
}

function itemValue(node, base) {
  const name = tag(node);
  const content = attr(node, "content");
  if (content != null) return content;
  if (["a", "link", "area"].includes(name)) return absolute(attr(node, "href"), base);
  if (["img", "audio", "video", "source", "embed", "iframe", "track"].includes(name)) return absolute(attr(node, "src") ?? attr(node, "data-src") ?? attr(node, "data-lazy-src"), base);
  if (name === "time") return attr(node, "datetime") ?? oneLine(blockText(node));
  if (["data", "meter"].includes(name)) return attr(node, "value") ?? oneLine(blockText(node));
  if (name === "object") return absolute(attr(node, "data"), base);
  return tidy(blockText(node));
}

const addValue = (item, key, value) => {
  if (value === "" || value == null) return;
  if (item[key] === undefined) item[key] = value;
  else item[key] = [].concat(item[key], value);
};

/** A microdata item (itemscope) or RDFa resource (typeof) as JSON-LD. */
function readItem(root, mode, base, depth = 0) {
  const typeAttr = mode === "microdata" ? attr(root, "itemtype") : attr(root, "typeof");
  const item = { "@type": (typeAttr ?? "").split(/\s+/).filter(Boolean).map(type => type.replace(/^.*[/:#]/, "")) };
  const scopes = node => mode === "microdata" ? attr(node, "itemscope") !== null : attr(node, "typeof") !== null;
  const props = node => {
    const value = mode === "microdata" ? attr(node, "itemprop") : attr(node, "property") ?? attr(node, "rel");
    return value ? value.split(/\s+/).filter(Boolean).map(name => name.replace(/^.*[/:#]/, "")) : [];
  };
  let budget = 6000;
  const visit = (node, level) => {
    for (const child of children(node)) {
      if (!isElement(child) || --budget < 0 || level > 40) continue;
      const names = props(child);
      const nested = scopes(child);
      if (names.length) {
        const value = nested && depth < 4 ? readItem(child, mode, base, depth + 1) : itemValue(child, base);
        for (const name of names) addValue(item, name, value);
      }
      if (!nested) visit(child, level + 1);
    }
  };
  visit(root, 0);
  // A step's own text ({ "@type": "HowToStep" } with no text property).
  if (!item.text && !item.name && item["@type"].some(type => /HowTo(Step|Direction|Tip)/i.test(type))) item.text = tidy(blockText(root));
  return item;
}

/** Whether furniture by its name ("fixed-ad-container") wraps the page's
 * content after all: the title, a recipe or its ingredients inside. Looks a
 * little way in. */
function holdsRecipe(node) {
  let budget = 4000;
  const look = current => {
    for (const child of children(current)) {
      if (!isElement(child) || --budget < 0) continue;
      if (tag(child) === "h1" || /ingredient/i.test(attr(child, "class") ?? "") || /Recipe\b/.test(`${attr(child, "itemtype") ?? ""} ${attr(child, "typeof") ?? ""}`)) return true;
      if (look(child)) return true;
    }
    return false;
  };
  return look(node);
}

/* ---------- The page in one pass ---------- */

/** Reads the document once: JSON-LD, structured items, meta tags and a flat
 * list of the visible blocks (headings, list items, paragraph lines). */
export function scanPage(doc, { url = "" } = {}) {
  const page = { url, title: "", scripts: [], micro: [], rdfa: [], meta: {}, blocks: [] };
  const root = doc?.documentElement ?? doc;
  let count = 0, listId = 0;
  const lists = new WeakMap();
  const blocks = page.blocks;
  const push = (type, text, extra) => {
    const clean = type === "heading" ? oneLine(text) : tidy(text);
    if (!clean) return;
    if (type === "heading") { blocks.push({ type, text: clean.replace(/:$/, "").trim(), ...extra }); return; }
    for (const line of clean.split("\n")) if (line.trim()) blocks.push({ type, text: line.trim(), ...extra });
  };
  const hasBlockChild = node => {
    for (const child of children(node)) if (isElement(child) && (BLOCK_TAGS.has(tag(child)) || hasBlockChild(child))) return true;
    return false;
  };
  const walk = (node, hints, skipped, depth) => {
    if (++count > MAX_NODES || depth > 120) return;
    const name = tag(node);
    if (name === "script") {
      if (/ld\+json/i.test(attr(node, "type") ?? "") && page.scripts.length < 24) page.scripts.push([...children(node)].map(child => child.nodeValue ?? child.data ?? "").join(""));
      return;
    }
    if (name === "title" && !page.title) { page.title = oneLine(blockText(node)); return; }
    if (name === "meta") {
      const key = (attr(node, "property") ?? attr(node, "name") ?? "").toLowerCase();
      if (key && attr(node, "content") && !(key in page.meta) && attr(node, "itemprop") === null) page.meta[key] = decodeEntities(attr(node, "content"));
    }
    if (name === "head") { for (const child of children(node)) if (isElement(child)) walk(child, hints, true, depth + 1); return; }
    // Structured items are read wherever they are.
    const itemtype = attr(node, "itemtype");
    if (attr(node, "itemscope") !== null && itemtype && /Recipe\b/i.test(itemtype) && !/HowTo/i.test(itemtype)) page.micro.push(readItem(node, "microdata", url));
    const typeOf = attr(node, "typeof");
    if (typeOf && /(^|\s|:|\/)Recipe(\s|$)/i.test(typeOf)) page.rdfa.push(readItem(node, "rdfa", url));
    const cls = classOf(node);
    // An <aside> that holds the recipe card ("recipe__ingredients") is the recipe,
    // not furniture; and React streams a page's later parts in a hidden
    // <div id="S:1"> until its script moves them in: they are the page.
    const skip = skipped || (SKIP_TAGS.has(name) && !(name === "aside" && /recipe|ingredient|instruction/i.test(cls))) || (cls && !CONTAINER_TAGS.has(name) && SKIP_CLASS.test(layoutless(cls)) && !/recipe/i.test(cls) && !holdsRecipe(node)) || (attr(node, "hidden") !== null && !/^S:\d+$/.test(attr(node, "id") ?? "")) || attr(node, "aria-hidden") === "true";
    const hint = cls ? `${hints} ${cls}`.slice(-300) : hints;
    if (!skip) {
      const heading = name.match(HEADING);
      if (heading) { push("heading", blockText(node), { level: Number(heading[1]), hint }); return; }
      if (name === "li" || name === "tr") {
        let parent = node.parentNode;
        // A table row is one line, its cells side by side ("115 | g | flour"); a row of header cells heads the rows under it.
        const cells = name === "tr" ? [...children(node)].filter(cell => ["td", "th"].includes(tag(cell))) : [];
        if (cells.length && cells.every(cell => tag(cell) === "th") && !YIELD_LINE.test(oneLine(blockText(node)))) { push("heading", cells.map(cell => blockText(cell)).join(" "), { level: 7, hint }); return; }
        // Rows in a table's head and body are one list.
        if (name === "tr" && ["thead", "tbody", "tfoot"].includes(tag(parent)) && parent.parentNode) parent = parent.parentNode;
        if (parent && !lists.has(parent)) lists.set(parent, ++listId);
        push("item", name === "tr" ? cells.map(cell => blockText(cell).replace(/\s+/g, " ").trim()).filter(Boolean).join(" ") : blockText(node).replace(/\n+/g, " "),
          { list: lists.get(parent) ?? ++listId, ordered: tag(parent) === "ol", hint });
        return;
      }
      if (name === "p" || name === "dd" || name === "dt" || name === "figcaption") {
        // A short line in bold alone ("Ingredients:") reads as a heading.
        const text = blockText(node);
        const strongOnly = [...children(node)].filter(child => isElement(child) || (child.nodeType === 3 && (child.nodeValue ?? "").trim())).length === 1 &&
          ["strong", "b"].includes(tag([...children(node)].find(isElement)));
        // So does a plain line that is only "Ingredients for the dough" or "Method".
        const line = oneLine(text).replace(/:$/, "");
        if ((strongOnly && line.length <= 40) || (line.length <= 50 && (isIngredientsHead(line) || STEPS_HEAD.test(line)))) push("heading", text, { level: 7, hint });
        else push("para", text, { hint, para: ++listId });
        return;
      }
      if (BLOCK_TAGS.has(name) && name !== "body" && name !== "html" && !hasBlockChild(node)) {
        push("para", blockText(node), { hint, para: ++listId });
        return;
      }
    }
    // Text set straight in a block beside other blocks ("<div><strong>Prepare:</strong> Heat the
    // oven…<p>Add the onion…</p></div>") is a paragraph of its own.
    let loose = [];
    const flush = () => {
      if (!skip && loose.length) {
        const text = loose.map(child => blockText(child)).join("");
        // A bold line on its own ("<strong>Before you start</strong>") heads what follows.
        const shown = loose.filter(child => (isElement(child) && tag(child) !== "br") || (!isElement(child) && (child.nodeValue ?? "").trim()));
        if (shown.length === 1 && ["strong", "b"].includes(tag(shown[0])) && oneLine(text).length <= 40 && oneLine(text).length >= 3) push("heading", text, { level: 7, hint });
        else if (text.trim().length > 20) push("para", text, { hint, para: ++listId });
      }
      loose = [];
    };
    for (const child of children(node)) {
      if (isElement(child) && (BLOCK_TAGS.has(tag(child)) || HEADING.test(tag(child)) || hasBlockChild(child))) { flush(); walk(child, hint, skip, depth + 1); }
      else if (isElement(child) && ["script", "head", "title", "meta", "style"].includes(tag(child))) walk(child, hint, skip, depth + 1);
      else if (child.nodeType === 3 || isElement(child)) loose.push(child);
    }
    flush();
  };
  if (root) walk(root, "", false, 0);
  return page;
}

/* ---------- The page's own sections ---------- */

// "Pain naturel time table", "Baking schedule", "Recipe summary".
const SUMMARY_HEAD = /^[^.]{0,40}\b(time ?table|schedule|summary|at a glance|overview)$/i;
const YIELD_LINE = /^(makes|serves|yields?|servings?|portions?)\b[^.]{0,30}\d|^\d+\s*(servings|portions|people)$/i;

const looksLikeIngredient = text => text.length <= 160 && (AMOUNT_START.test(text) || UNIT_WORD.test(text.split(/[,(]/)[0])) && !/[.!?]\s+\S+.*[.!?]$/.test(text);
const looksLikeStep = text => text.length >= 12 && COOKING_VERB.test(text);
const stepNumber = /^(step\s*)?\d{1,2}\s*[.):]\s+|^step\s*\d{1,2}\s*[:.–-]?\s*/i;

/** The blocks after `index` until the next heading at `level` or above. */
function sectionAfter(blocks, index, level) {
  const out = [];
  for (let i = index + 1; i < blocks.length && out.length < 120; i++) {
    const block = blocks[i];
    if (block.type === "heading" && block.level <= level) break;
    out.push({ ...block, index: i });
  }
  return out;
}

// "Cake ingredients", "Ingredients for the biscuits": an Ingredients heading for one part.
const NAMED_INGREDIENTS_HEAD = /^(ingredients?\s+(for|of)\s+(the\s+)?[\p{L} ,&'’-]{2,40}|[\p{L},&'’-][\p{L} ,&'’-]{1,30}\s+ingredients?)$/iu;
const isIngredientsHead = text => INGREDIENTS_HEAD.test(text) || NAMED_INGREDIENTS_HEAD.test(text);
// Headings that end a section: the recipe's other sections and the page's furniture.
const knownHead = text => isIngredientsHead(text) || STEPS_HEAD.test(text) || NOTES_HEAD.test(text) || EQUIPMENT_HEAD.test(text) || SWAPS_HEAD.test(text) ||
  (STORAGE_HEAD.test(text) && text.length <= 40) || /^(nutrition|video|reviews?|comments?|faqs?|frequently asked|related|more |you may also|serving suggestions?)/i.test(text);

/** The heading a section sits under ("For the crust" above its own
 * "Ingredients"), when it names a part rather than the page or the recipe. */
function parentHeading(blocks, index, title) {
  const level = blocks[index].level;
  for (let i = index - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.type !== "heading" || block.level >= level) continue;
    if (block.level <= 1 || knownHead(block.text)) return "";
    return sectionName(block.text, title);
  }
  return "";
}

/** The lines of one Ingredients or Method section, each with the part it's
 * in. Parts are named by deeper headings, bold lines, heading lines in the
 * list ("For the sauce:", "Biscuits:") and same-level headings followed by
 * what the section holds ("Dough" then a list of quantities). */
function readSection(blocks, headIndex, kind, title, part = "") {
  const head = blocks[headIndex];
  const fits = block => block && block.type === "item" && (kind === "ingredients" ? looksLikeIngredient(block.text) : looksLikeStep(block.text.replace(stepNumber, "")));
  const out = [];
  let name = "", open = null;
  for (let i = headIndex + 1; i < blocks.length && out.length < 120; i++) {
    const block = blocks[i];
    if (block.type === "heading") {
      // A "Step 2" heading opens a step; what follows it, until the next heading, is that step.
      if (kind === "steps" && /^step\s*\d+/i.test(block.text)) {
        const rest = block.text.replace(/^step\s*\d+\s*[:.–-]?\s*/i, "");
        open = { text: rest.length > 40 ? rest : "", section: name || part };
        out.push(open);
        continue;
      }
      open = null;
      if (knownHead(block.text)) break;
      if (block.level <= head.level && !(block.level === head.level && block.text.length <= 40 && fits(blocks[i + 1]))) break;
      name = sectionName(block.text, title);
      continue;
    }
    const text = (kind === "steps" ? block.text.replace(stepNumber, "") : block.text).replace(/^[•·*–-]\s+/, "").trim();
    if (!text) continue;
    // A heading line in the list ("For the meatballs", "Biscuits:").
    const next = blocks[i + 1];
    // A plain line above a list of ingredients ("Water bath" over its list) names them too.
    const groupLine = kind === "ingredients" && block.type === "para" && next?.type === "item" && text.length <= 40 && !/\d/.test(text) && !looksLikeIngredient(text);
    if ((groupLine || looksLikeSectionLine(text, { ingredient: kind === "ingredients" })) && !(kind === "ingredients" && AMOUNT_START.test(text) && /\d/.test(text)) &&
        next && next.type !== "heading") {
      name = sectionName(text, title);
      open = null;
      continue;
    }
    if (kind === "ingredients") {
      // An introduction ("You'll need a large pot.") isn't an ingredient.
      // "Serves 6-8", "makes 1 loaf": how much it makes, not what goes in.
      if (YIELD_LINE.test(text)) continue;
      // The method written straight after the list, with no heading of its own, ends it.
      if (block.type === "para" && !looksLikeIngredient(text) && text.length > 60) {
        if (out.length >= 2 && looksLikeStep(text)) {
          // Its bold first line ("Making the poolish") goes with it.
          if (blocks[i - 1]?.para != null && blocks[i - 1].para === block.para && out.at(-1)?.text === blocks[i - 1].text) out.pop();
          break;
        }
        continue;
      }
      out.push({ text, group: name || part });
    } else if (open) open.text = `${open.text} ${text}`.trim();
    else out.push({ text, section: name || part, ...(block.type === "para" ? { para: true } : {}) });
  }
  // A method in paragraphs runs on into the post ("Leave a comment below!"): its tail that isn't cooking goes.
  while (kind === "steps" && out.at(-1)?.para && !COOKING_PROSE.test(out.at(-1).text)) out.pop();
  return out.filter(line => line.text).map(({ para, ...line }) => line);
}

/** The method as paragraphs from `start`: each paragraph that reads as
 * cooking is a step (its lines joined), a bold first line ("Making the
 * dough") or a heading between them ("Day 2") names the part. Ends at a
 * known heading (Notes, Comments) or two paragraphs or lists that aren't
 * cooking. */
// Cooking in prose: "rolled", "chilling", "folds" as well as "roll", "chill", "fold".
const COOKING_PROSE = new RegExp(COOKING_VERB.source.replace(/\)\\b$/, ")(s|es|ed|d|ped|ted|ing|ping|ting)?\\b"), "i");

function paragraphSteps(blocks, start, title) {
  const out = [];
  let section = "", misses = 0;
  for (let i = start; i < blocks.length && out.length < 60; i++) {
    const block = blocks[i];
    if (block.type === "heading") {
      if (knownHead(block.text) || block.level <= 1 || (out.length && SUMMARY_HEAD.test(block.text))) break;
      // A new part ("Day 3") goes on with the method, whatever came between.
      section = sectionName(block.text, title);
      misses = 0;
      continue;
    }
    // A short list among the paragraphs ("Fold", "Refrigerate 30 minutes") is a recap, not more steps.
    if (block.type !== "para") {
      while (blocks[i + 1] && blocks[i + 1].type === block.type && blocks[i + 1].list === block.list) i++;
      if (out.length && ++misses >= 2) break;
      continue;
    }
    const lines = [block.text];
    while (blocks[i + 1]?.type === "para" && blocks[i + 1].para === block.para) lines.push(blocks[++i].text);
    // A time table or summary after the method repeats it.
    if (out.length && SUMMARY_HEAD.test(lines[0])) break;
    if (lines.length > 1 && lines[0].length <= 50 && !/[.!?]$/.test(lines[0]) && !looksLikeStep(lines[0])) section = sectionName(lines.shift(), title);
    const text = lines.join(" ").trim();
    // "Also see the complete time table at the bottom of the page": a pointer, the method goes on.
    if (out.length && text.length <= 120 && /^\W*(also )?(see|watch|check out|click|find)\b/i.test(text)) continue;
    if (text.length < 12 || !COOKING_PROSE.test(text)) {
      if (out.length && ++misses >= 2) break;
      continue;
    }
    misses = 0;
    out.push({ text, section });
  }
  return out.length >= 2 ? out : [];
}

/** Ingredients and steps read from headings, plugin classes or quantities,
 * each with the part of the recipe it belongs to. */
export function recipeFromBlocks(page) {
  const blocks = page.blocks;
  const title = blocks.find(block => block.type === "heading" && block.level === 1)?.text ?? "";
  let ingredients = [], steps = [], method = "";
  // Recipe plugins mark their lists (WP Recipe Maker, Tasty, Mediavine…);
  // their group headings (h4s, bold lines) name the parts.
  const plugin = (pattern, exclude, headExclude, items) => {
    const out = [];
    let name = "";
    blocks.forEach((block, index) => {
      const classes = block.hint ?? "";
      if (!pattern.test(classes)) return;
      // What the block is, from the innermost recipe class in: a wrapper's name
      // ("recipe__ingredients-nutrition" around both tabs) doesn't exclude it.
      const hint = classes.slice([...classes.matchAll(new RegExp(pattern.source, "gi"))].at(-1).index);
      // A heading, or a plain short line over a list ("<p>Water bath</p><ul>…"), names a group.
      const groupLine = items && block.type === "para" && block.text.length <= 40 && !/\d/.test(block.text) && blocks[index + 1]?.type === "item";
      if (block.type === "heading" || groupLine) { if (!headExclude.test(hint)) name = sectionName(block.text, title); return; }
      if (exclude.test(hint) || (items && block.type !== "item")) return;
      out.push({ ...block, part: name, index });
    });
    return out;
  };
  const pluginIngredients = plugin(/ingredient/i, /ingredient-group-name|ingredients?-header|equipment|nutrition|notes/i, /equipment|nutrition|notes/i, true);
  const pluginSteps = plugin(/instruction|direction|recipe-method|recipe-steps|preparation-steps/i, /instructions?-header|group-name|notes|equipment|nutrition/i, /notes|equipment|nutrition/i, false);
  if (pluginIngredients.length >= 2 && pluginSteps.length) {
    ingredients = pluginIngredients.map(block => ({ text: block.text, group: block.part }));
    // One step per list item; a step's paragraphs join up.
    const byItem = new Map();
    for (const block of pluginSteps) {
      const key = block.type === "item" ? `i${block.index}` : `p${block.para}`;
      const entry = byItem.get(key) ?? { lines: [], section: block.part };
      entry.lines.push(block.text);
      byItem.set(key, entry);
    }
    steps = [...byItem.values()].map(entry => ({ text: entry.lines.join(" "), section: entry.section }));
    method = "page";
  }
  // Ingredients and Method headings: one of each, or one per part ("For the
  // crust" with its own Ingredients and Method, "Cake ingredients" and
  // "Frosting ingredients").
  const heads = test => blocks.map((block, index) => block.type === "heading" && test(block.text) ? index : -1).filter(index => index >= 0);
  const fromHeads = (indexes, kind) => {
    if (!indexes.length) return [];
    const named = indexes.map(index => (kind === "ingredients" && NAMED_INGREDIENTS_HEAD.test(blocks[index].text) ? sectionName(blocks[index].text, title) : "") || parentHeading(blocks, index, title));
    // Several only when each names its part; else the first.
    const parts = named.filter(Boolean).length >= 2 ? indexes.filter((_, position) => named[position]) : [indexes[0]];
    const seen = new Set();
    return parts.flatMap(index => readSection(blocks, index, kind, title, parts.length > 1 ? named[indexes.indexOf(index)] : ""))
      .filter(line => !seen.has(line.text) && seen.add(line.text));
  };
  if (!ingredients.length) {
    ingredients = fromHeads(heads(isIngredientsHead), "ingredients");
    if (ingredients.length) method = "page";
  }
  if (!steps.length) {
    steps = fromHeads(heads(text => STEPS_HEAD.test(text)), "steps");
    if (steps.length) method = "page";
  }
  // No headings: a list that's mostly quantities, then the list or numbered
  // paragraphs of cooking after it.
  if (!ingredients.length) {
    const lists = new Map();
    // A list, or a paragraph with one ingredient per line.
    for (const block of blocks) if (block.type === "item" || block.type === "para") lists.set(`${block.type}${block.list ?? block.para}`, [...(lists.get(`${block.type}${block.list ?? block.para}`) ?? []), block]);
    for (const items of lists.values()) {
      const measured = items.filter(block => looksLikeIngredient(block.text) && AMOUNT_START.test(block.text) && UNIT_WORD.test(block.text)).length;
      if (items.length >= 3 && measured / items.length >= 0.6) { ingredients = items.map(block => ({ text: block.text })); break; }
    }
  }
  if (ingredients.length && !steps.length) {
    const after = blocks.findIndex(block => block.text === ingredients.at(-1).text);
    const later = blocks.slice(after + 1).filter(block => block.type !== "heading");
    const numbered = later.filter(block => stepNumber.test(block.text) && looksLikeStep(block.text));
    const ordered = later.filter(block => block.type === "item" && block.ordered);
    const firstList = ordered.length ? ordered.filter(block => block.list === ordered[0].list) : [];
    const chosen = numbered.length >= 2 ? numbered : firstList;
    if (chosen.filter(block => looksLikeStep(block.text)).length >= Math.max(1, chosen.length / 2)) steps = chosen.map(block => ({ text: block.text.replace(stepNumber, "").trim() }));
    // Else the paragraphs of cooking right after them, one step each (older
    // blogs); headings between them ("Day 2") name their parts.
    if (!steps.length) steps = paragraphSteps(blocks, after + 1, title);
  }
  // A recipe has measured ingredients and some cooking to do.
  const measured = ingredients.filter(item => looksLikeIngredient(item.text)).length;
  if (ingredients.length < 2 || measured < Math.max(2, ingredients.length * 0.4) || !steps.length || !steps.some(step => looksLikeStep(step.text))) return null;
  return {
    "@type": "Recipe",
    recipeIngredient: ingredients.map(item => item.text).slice(0, 80),
    ingredientGroups: ingredients.map(item => item.group ?? "").slice(0, 80),
    recipeInstructions: steps.slice(0, 60).map(step => ({ "@type": "HowToStep", text: step.text, section: step.section || undefined })),
    method: method || "page",
  };
}

/** Text compared loosely: case, spaces and punctuation aside. */
const loose = text => String(text ?? "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\d]/gu, "");

const wordsOf = text => new Set(String(text ?? "").toLowerCase().normalize("NFKD").split(/[^\p{L}]+/u).filter(word => word.length >= 3 && !UNIT_WORD.test(word)));
/** Whether two lines say the same with different abbreviations: most of their words. */
function sameWords(a, b) {
  const one = wordsOf(a), two = wordsOf(b);
  if (!one.size || !two.size) return false;
  const shared = [...one].filter(word => two.has(word)).length;
  return shared / Math.min(one.size, two.size) >= 0.75 && shared >= Math.min(2, one.size);
}

/** For each target line, the name of the page line it matches (in order),
 * and how many matched. Unmatched lines take the name before them. */
function alignNames(targets, sources) {
  const names = [];
  let at = 0, matched = 0, last = "";
  for (const target of targets) {
    const want = loose(target);
    let found = -1;
    for (let j = at; j < sources.length && want; j++) {
      const have = loose(sources[j].text);
      if (have && (have === want || (want.length >= 16 && have.length >= 16 && (have.startsWith(want.slice(0, 24)) || want.startsWith(have.slice(0, 24)))))) { found = j; break; }
    }
    // The same line written another way ("3/4 c. sugar" and "3/4 cup sugar"): its words, near where the last one matched.
    for (let j = at; found < 0 && j < Math.min(sources.length, at + 3) && want; j++) if (sameWords(target, sources[j].text)) found = j;
    if (found >= 0) { last = sources[found].name ?? ""; at = found + 1; matched += 1; }
    names.push(last);
  }
  return { names, matched };
}

/** Structured data often leaves out a recipe's parts that its page shows
 * (WP Recipe Maker's ingredient groups, Tasty's instruction headings): the
 * page's parts, matched line by line, fill them in. */
export function pageParts(recipe, fromPage) {
  if (!fromPage || !recipe) return recipe;
  const groups = (fromPage.recipeIngredient ?? []).map((text, index) => ({ text, name: fromPage.ingredientGroups?.[index] ?? "" }));
  const real = recipe.ingredients.filter(item => item.kind !== "group");
  if (groups.some(entry => entry.name) && !real.some(item => item.group)) {
    const { names, matched } = alignNames(real.map(item => item.text), groups);
    if (matched >= Math.max(2, real.length * 0.6)) real.forEach((item, index) => { if (names[index]) item.group = names[index]; });
  }
  const sections = (fromPage.recipeInstructions ?? []).map(step => ({ text: step.text, name: step.section ?? "" }));
  // A step the structured data cuts short (its first paragraph only) reads in full from the page.
  let from = 0;
  for (const step of recipe.steps) {
    const want = loose(step.text);
    const at = want.length >= 16 ? sections.findIndex((entry, index) => index >= from && loose(entry.text).startsWith(want)) : -1;
    if (at < 0) continue;
    from = at + 1;
    const fuller = sections[at].text.replace(/\s+/g, " ").trim();
    if (loose(fuller).length > want.length + 20 && fuller.length < 2000) {
      const timers = stepTimers(fuller);
      Object.assign(step, { text: fuller, timers, minutes: timers[0] ? Math.round(timers[0].minutes) || 1 : null });
    }
  }
  if (sections.some(entry => entry.name) && !recipe.steps.some(step => step.section)) {
    const { names, matched } = alignNames(recipe.steps.map(step => step.text), sections);
    if (matched >= Math.max(2, recipe.steps.length * 0.6)) recipe.steps.forEach((step, index) => { if (names[index]) step.section = names[index]; });
  }
  return recipe;
}

const DURATION_TEXT = String.raw`(\d+(?:[.,]\d+)?\s*(?:-|–|to)?\s*\d*\s*(?:hours?|hrs?|h|minutes?|mins?|m)\b(?:\s*(?:and\s*)?\d+\s*(?:minutes?|mins?|m)\b)?)`;

/** What the page says around the recipe: servings, times, difficulty,
 * author, course, cuisine, notes, equipment, storage and swaps. */
export function pageDetails(page) {
  const blocks = page.blocks;
  const details = { notes: [], equipment: [], storage: [], substitutions: [], times: {} };
  const lines = blocks.filter(block => block.type !== "heading").map(block => block.text);
  const small = lines.filter(text => text.length <= 200);
  const servings = blocks.find(block => /recipe-servings\b/i.test(block.hint ?? ""));
  if (servings) {
    const match = servings.text.match(/(\d+(?:\s*(?:-|–|to)\s*\d+)?)\s*([\p{L}-]+)?/u);
    if (match) details.yield = `${match[1]}${match[2] && !/servings?/i.test(match[2]) ? ` ${match[2]}` : ""}`;
  }
  for (const text of small) {
    if (!details.yield) {
      const match = text.match(/\b(serves|servings?|makes|yields?|portions?)\b\s*:?\s*(\d+(?:\s*(?:-|–|to)\s*\d+)?)(\s+[\p{L}-]+(?:\s+[\p{L}-]+)?)?/iu);
      if (match) details.yield = `${match[2]}${match[1].toLowerCase().startsWith("make") || match[1].toLowerCase().startsWith("yield") ? (match[3] ?? "") : ""}`.trim();
    }
    for (const [key, pattern] of [["prep", /\bprep(?:aration)?(?: time\s*:?|\s*:)\s*/i], ["cook", /\b(?:cook(?:ing)?|bake|baking)(?: time\s*:?|\s*:)\s*/i], ["total", /\b(?:total(?: time)?\s*:?|ready in)\s*/i]]) {
      if (details.times[key]) continue;
      const match = text.match(new RegExp(pattern.source + DURATION_TEXT, "i"));
      if (match) details.times[key] = match[1];
    }
    if (!details.difficulty) {
      const match = text.match(/^(?:difficulty|skill level|level)?\s*:?\s*(easy|very easy|medium|moderate|intermediate|hard|difficult|advanced|more effort|a challenge)$/i);
      if (match) details.difficulty = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
    }
  }
  // Plugin fields by class.
  const byClass = (pattern, exclude = /label|header|container-label/i) => blocks.find(block => pattern.test(block.hint ?? "") && !exclude.test(block.hint?.split(" ").at(-1) ?? ""))?.text;
  details.author ??= byClass(/recipe-author\b/i)?.replace(/^author:?\s*/i, "");
  details.course ??= byClass(/recipe-course\b/i)?.replace(/^course:?\s*/i, "");
  details.cuisine ??= byClass(/recipe-cuisine\b/i)?.replace(/^cuisine:?\s*/i, "");
  details.summary ??= byClass(/recipe-summary\b/i);
  const calories = blocks.find(block => /nutrition/i.test(block.hint ?? "") && /calories/i.test(block.text))?.text.match(/calories:?\s*([\d,.]+\s*(kcal|cal)?)/i)?.[1];
  if (calories) details.calories = calories;
  // Sections: notes, equipment, storage and swaps, sorted line by line.
  const sort = (text, fallback) => {
    if (/\b(store|storage|stored|keeps? (in|for|well|up)|will keep|airtight|make[- ]ahead|make it ahead|ahead of time|reheat\w*|leftovers?|days? ahead|in the fridge for|freezes well)\b|\bfreeze\b.*\b(months?|weeks?)\b/i.test(text)) return "storage";
    if (/\b(swap\w*|substitut\w*|instead of|replace|in place of|dairy[- ]free|gluten[- ]free|vegan version)\b|^no [\w\s-]{1,30}\?/i.test(text)) return "substitutions";
    return fallback;
  };
  const add = (key, text) => {
    const clean = text.replace(/^[•·*–-]\s*/, "").trim();
    if (clean.length < 3 || clean.length > 600 || details[key].includes(clean) || details[key].length >= 12) return;
    details[key].push(clean);
  };
  blocks.forEach((block, index) => {
    if (block.type !== "heading") return;
    const kind = EQUIPMENT_HEAD.test(block.text) ? "equipment" : SWAPS_HEAD.test(block.text) ? "substitutions" : STORAGE_HEAD.test(block.text) && block.text.length <= 40 ? "storage" : NOTES_HEAD.test(block.text) ? "notes" : "";
    if (!kind) return;
    for (const entry of sectionAfter(blocks, index, Math.min(block.level, 6))) {
      if (entry.type === "heading" || /nutrition|ingredient|instruction/i.test(entry.hint ?? "")) continue;
      add(kind === "equipment" ? "equipment" : sort(entry.text, kind), entry.text);
    }
  });
  // Plugin notes and equipment without a heading of their own.
  for (const block of blocks) {
    if (block.type === "heading") continue;
    if (/recipe-notes\b|recipes-notes|recipe__tips|recipe-tips/i.test(block.hint ?? "")) add(sort(block.text, "notes"), block.text);
    else if (/equipment/i.test(block.hint ?? "") && !/label|header/i.test(block.hint?.split(" ").at(-1) ?? "") && block.text.length <= 80) add("equipment", block.text);
  }
  return details;
}

/** A page-level title: its first heading, or what it tells sharing sites. */
function pageTitle(page) {
  const h1 = page.blocks.find(block => block.type === "heading" && block.level === 1)?.text;
  const site = page.meta["og:site_name"];
  const plain = (page.meta["og:title"] || page.title || "").split(/\s+[|–—]\s+|\s+-\s+(?=[^-]+$)/)[0];
  return h1 || plain || (site ? page.title.replace(site, "") : page.title);
}

/* ---------- Putting it together ---------- */

const score = recipe => [].concat(recipe.recipeIngredient ?? recipe.ingredients ?? []).length * 2 + (recipe.recipeInstructions ? 3 : 0) + (recipe.name ? 1 : 0);

/** The recipe on a scanned page, or null. */
export function recipeFromPage(page) {
  const candidates = [];
  for (const text of page.scripts) {
    const parsed = parseJSONLD(text);
    if (parsed) for (const recipe of findRecipes(parsed)) candidates.push({ recipe, method: "json-ld" });
  }
  for (const recipe of page.micro) candidates.push({ recipe, method: "microdata" });
  for (const recipe of page.rdfa) candidates.push({ recipe, method: "rdfa" });
  candidates.sort((a, b) => score(b.recipe) - score(a.recipe));
  const fromPage = recipeFromBlocks(page);
  let best = candidates[0];
  if (best && score(best.recipe) < 3 && !fromPage) best = null;
  let data;
  let method;
  if (best && (best.recipe.recipeIngredient || best.recipe.ingredients || !fromPage)) {
    data = { ...best.recipe };
    method = best.method;
    // Structured data that leaves out the steps or the ingredients: the page's own.
    const hasSteps = data.recipeInstructions && (typeof data.recipeInstructions === "string" ? data.recipeInstructions.trim() : [].concat(data.recipeInstructions).length);
    if (!hasSteps && fromPage) data.recipeInstructions = fromPage.recipeInstructions;
    if (![].concat(data.recipeIngredient ?? data.ingredients ?? []).length && fromPage) data.recipeIngredient = fromPage.recipeIngredient;
    // Its parts published as recipes of their own ("Orange Simple Syrup (recipe
    // follows)"): each joins it, as a part, when the recipe names it.
    const says = loose(JSON.stringify([data.recipeIngredient ?? data.ingredients ?? [], data.recipeInstructions ?? []]));
    const parts = candidates.filter(other => other !== best && other.method === best.method && other.recipe.recipeIngredient && typeof other.recipe.name === "string" &&
      loose(other.recipe.name).length >= 6 && loose(other.recipe.name) !== loose(data.name) && says.includes(loose(decodeEntities(other.recipe.name))));
    if (parts.length && Array.isArray(data.recipeIngredient)) {
      const own = data.recipeIngredient;
      data.recipeIngredient = [...own, ...parts.flatMap(part => [].concat(part.recipe.recipeIngredient))];
      data.ingredientGroups = [...own.map(() => ""), ...parts.flatMap(part => [].concat(part.recipe.recipeIngredient).map(() => decodeEntities(part.recipe.name)))];
      data.recipeInstructions = [...[].concat(data.recipeInstructions ?? []).map(step => typeof step === "string" ? { "@type": "HowToStep", text: step } : step),
        ...parts.map(part => ({ "@type": "HowToSection", name: decodeEntities(part.recipe.name), itemListElement: part.recipe.recipeInstructions }))];
    }
  } else if (fromPage) {
    data = { ...fromPage, name: best?.recipe?.name };
    method = "page";
  } else return null;
  return { data, method, fromPage };
}

/** The recipe on `doc`, ready for a note, or null when it has none. */
export function detectRecipe(doc, { url = "" } = {}) {
  const page = scanPage(doc, { url });
  const found = recipeFromPage(page);
  if (!found) return null;
  const details = pageDetails(page);
  const { data } = found;
  data.name ||= pageTitle(page);
  data.image ||= page.meta["og:image"] || page.meta["twitter:image"];
  data.author ||= details.author || page.meta.author || page.meta["article:author"];
  data.description ||= details.summary || page.meta["og:description"] || page.meta.description;
  data.recipeYield ||= details.yield;
  data.prepTime ||= details.times.prep;
  data.cookTime ||= details.times.cook;
  data.totalTime ||= details.times.total;
  data.recipeCategory ||= details.course;
  data.recipeCuisine ||= details.cuisine;
  if (!data.nutrition && details.calories) data.nutrition = { calories: details.calories };
  const recipe = pageParts(recipeFrom(data, url, { ...details, method: found.method, site: page.meta["og:site_name"] }), found.method === "page" ? null : found.fromPage);
  if (!recipe.ingredients.length || !recipe.steps.length) return null;
  return recipe;
}

/** A quick look for a recipe (structured data, a recipe card, or an
 * Ingredients heading with a method after it), cheap enough for every
 * page load. Uses querySelectorAll, so it runs only on real documents. */
export function recipeHint(doc) {
  if (!doc?.querySelectorAll) return false;
  for (const script of doc.querySelectorAll('script[type*="ld+json" i]')) {
    const text = script.textContent ?? "";
    if (text.length < 600_000 && /"@type"\s*:\s*(\[[^\]]*)?"(schema:|https?:\/\/schema\.org\/)?Recipe"/i.test(text) && /recipeIngredient|"ingredients"/i.test(text)) return true;
  }
  if (doc.querySelector('[itemtype*="schema.org/Recipe" i], [typeof~="Recipe"], [typeof~="schema:Recipe"], .wprm-recipe, .tasty-recipes, .mv-create-card, .wpzoom-recipe-card, .easyrecipe')) return true;
  let ingredients = false, steps = false;
  for (const heading of doc.querySelectorAll("h2, h3, h4, p > strong:only-child")) {
    const text = (heading.textContent ?? "").replace(/\s+/g, " ").trim().replace(/:$/, "");
    if (text.length > 40) continue;
    if (isIngredientsHead(text)) ingredients = true;
    else if (ingredients && STEPS_HEAD.test(text)) steps = true;
    if (ingredients && steps) return true;
  }
  return false;
}

