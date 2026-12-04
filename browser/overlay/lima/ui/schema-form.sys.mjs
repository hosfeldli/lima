/* JSON Schema → a plain form. Shared by the command palette (chrome) and
 * Settings → Integrations (about:lima, bundled by bundle_ui.py), so it has
 * no imports and builds DOM through the document it is given.
 *
 * Nobody types JSON: strings become text fields (or text areas, dates,
 * emails, links and file pickers by format), enums dropdowns, booleans
 * switches, arrays repeatable rows, objects nested sections. Required fields
 * come first; the rest sit under "More options". Problems are sentences.
 *
 *   describeSchema(schema)          → { fields, more }   (pure)
 *   defaultValues(schema)           → values             (pure)
 *   validateValues(schema, values)  → { "path": "message" } (pure, empty when fine)
 *   buildSchemaForm(doc, schema, { values, pickFile, moreLabel, idPrefix })
 *                                   → { node, read, check, focus, setErrors } */

const HTML_NS = "http://www.w3.org/1999/xhtml";
const TEXTAREA_KEYS = /(^|_)(body|content|description|message|markdown|text|notes?|comment|json|code|query|sql|html|xml|css|yaml|prompt)$/i;
const FILE_KEYS = /(^|_)(path|file|filename|filepath|image|attachment)$/i;
const FILE_FORMATS = new Set(["file", "path", "file-path", "filepath", "binary"]);

/** "repo_name" → "Repo name", "dueDate" → "Due date". */
export function humanize(name) {
  const text = String(name ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").trim().toLowerCase();
  if (!text) return "Value";
  return text[0].toUpperCase() + text.slice(1)
    .replace(/\b(id|url|uri|api|json|html|css|sql|xml|uuid|pr)\b/g, word => word.toUpperCase());
}

/** The schema without `null` alternatives, and whether null was allowed. */
function resolve(schema) {
  let value = schema && typeof schema === "object" ? schema : {};
  let nullable = false;
  for (const key of ["anyOf", "oneOf"]) {
    const options = Array.isArray(value[key]) ? value[key] : null;
    if (!options) continue;
    const concrete = options.filter(option => option?.type !== "null");
    nullable ||= concrete.length < options.length;
    // A union of constants is a choice.
    if (concrete.length > 1 && concrete.every(option => "const" in option)) {
      value = { ...value, enum: concrete.map(option => option.const), enumTitles: concrete.map(option => option.title ?? String(option.const)) };
    } else if (concrete.length >= 1) {
      value = { ...concrete[0], ...Object.fromEntries(Object.entries(value).filter(([k]) => !["anyOf", "oneOf"].includes(k))) };
    }
  }
  if (Array.isArray(value.allOf) && value.allOf.length) value = Object.assign({}, ...value.allOf, { ...value, allOf: undefined });
  let type = value.type;
  if (Array.isArray(type)) {
    nullable ||= type.includes("null");
    type = type.find(item => item !== "null");
  }
  if (!type) type = value.enum ? typeof value.enum[0] === "number" ? "number" : typeof value.enum[0] === "boolean" ? "boolean" : "string"
    : value.properties ? "object" : value.items ? "array" : "const" in value ? typeof value.const : "string";
  return { ...value, type, nullable };
}

function kindOf(key, schema) {
  const { type, format } = schema;
  if (schema.enum?.length) return "select";
  if (type === "boolean") return "toggle";
  if (type === "integer") return "integer";
  if (type === "number") return "number";
  if (type === "object") return schema.properties && Object.keys(schema.properties).length ? "object" : "pairs";
  // A list chosen from a few fixed values: checkboxes (MCP's multi-select).
  if (type === "array" && resolve(schema.items ?? {}).enum?.length) return "choices";
  if (type === "array") return "array";
  if (format === "date") return "date";
  if (format === "date-time") return "datetime";
  if (format === "time") return "time";
  if (format === "email") return "email";
  if (format === "uri" || format === "url" || format === "iri") return "url";
  if (format === "color" || format === "colour") return "color";
  if (FILE_FORMATS.has(format) || schema.contentMediaType || schema.contentEncoding === "base64" || (FILE_KEYS.test(key) && !format)) return "file";
  if (format === "textarea" || (schema.maxLength ?? 0) > 200 || TEXTAREA_KEYS.test(key)) return "textarea";
  return "text";
}

function describeField(key, raw, required, path) {
  const schema = resolve(raw);
  const kind = kindOf(key, schema);
  const field = {
    key, path, kind, required, schema,
    label: schema.title || humanize(key),
    description: typeof schema.description === "string" ? schema.description.trim() : "",
    default: schema.default,
  };
  if (kind === "select") {
    field.options = schema.enum.map((value, index) => ({ value, label: schema.enumTitles?.[index] ?? schema["x-enumNames"]?.[index] ?? String(value) }));
  }
  if (kind === "choices") {
    const items = resolve(schema.items);
    field.options = items.enum.map((value, index) => ({ value, label: items.enumTitles?.[index] ?? items["x-enumNames"]?.[index] ?? String(value) }));
  }
  if (kind === "object") Object.assign(field, describeSchema(schema, path));
  if (kind === "array") field.item = describeField(key, schema.items ?? { type: "string" }, true, `${path}[]`);
  if (kind === "pairs") field.item = describeField("value", schema.additionalProperties && typeof schema.additionalProperties === "object" ? schema.additionalProperties : { type: "string" }, true, `${path}{}`);
  return field;
}

/** The fields of an object schema: required ones first (in schema order),
 * the rest separately for "More options". */
/** The schema with local `$ref`s (`#/$defs/…`, `#/definitions/…`) written
 * out, as generated schemas use them for nested types. A reference that
 * loops back on itself stops after a few levels. */
export function inlineRefs(schema, root = schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 8) return schema;
  if (Array.isArray(schema)) return schema.map(item => inlineRefs(item, root, depth + 1));
  let value = schema;
  if (typeof value.$ref === "string" && value.$ref.startsWith("#/")) {
    let target = root;
    for (const token of value.$ref.slice(2).split("/")) target = target?.[token.replace(/~1/g, "/").replace(/~0/g, "~")];
    const { $ref, ...rest } = value;
    value = target && typeof target === "object" ? { ...target, ...rest } : rest;
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "$defs" || key === "definitions") continue;
    out[key] = key === "properties" && child && typeof child === "object"
      ? Object.fromEntries(Object.entries(child).map(([name, property]) => [name, inlineRefs(property, root, depth + 1)]))
      : child && typeof child === "object" ? inlineRefs(child, root, depth + 1) : child;
  }
  return out;
}

export function describeSchema(schema, prefix = "") {
  const object = resolve(prefix ? schema : inlineRefs(schema));
  const required = new Set(Array.isArray(object.required) ? object.required : []);
  const fields = [], more = [];
  for (const [key, child] of Object.entries(object.properties ?? {})) {
    const field = describeField(key, child, required.has(key), prefix ? `${prefix}.${key}` : key);
    (field.required ? fields : more).push(field);
  }
  return { fields, more };
}

/** The schema's defaults, as values a form starts with. */
export function defaultValues(schema) {
  const { fields, more } = describeSchema(schema);
  const out = {};
  for (const field of [...fields, ...more]) {
    if (field.default !== undefined) out[field.key] = field.default;
    else if (field.kind === "object") {
      const nested = defaultValues(field.schema);
      if (Object.keys(nested).length) out[field.key] = nested;
    }
  }
  return out;
}

const empty = value => value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length) ||
  (typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length);

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** One field's problem in words, or "". */
function problem(field, value) {
  const s = field.schema;
  const name = field.label.toLowerCase();
  if (empty(value)) {
    if (!field.required || field.kind === "toggle") return "";
    if (field.kind === "select") return `Choose ${article(name)}.`;
    if (field.kind === "file") return "Choose a file.";
    if (field.kind === "array") return `Add at least one ${singular(name)}.`;
    return `Enter ${article(name)}.`;
  }
  switch (field.kind) {
    case "integer":
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return "Enter a number.";
      if (field.kind === "integer" && !Number.isInteger(value)) return "Use a whole number.";
      if (s.minimum !== undefined && value < s.minimum) return `Use ${s.minimum} or more.`;
      if (s.maximum !== undefined && value > s.maximum) return `Use ${s.maximum} or less.`;
      if (s.exclusiveMinimum !== undefined && value <= s.exclusiveMinimum) return `Use more than ${s.exclusiveMinimum}.`;
      if (s.exclusiveMaximum !== undefined && value >= s.exclusiveMaximum) return `Use less than ${s.exclusiveMaximum}.`;
      return "";
    }
    case "select":
      return field.options.some(option => option.value === value) ? "" : "Choose one of the options.";
    case "choices":
    case "array": {
      if (!Array.isArray(value)) return "";
      if (field.kind === "choices" && !value.every(item => field.options.some(option => option.value === item))) return "Choose from the options.";
      if (s.minItems !== undefined && value.length < s.minItems) return `Add at least ${plural(s.minItems, singular(name))}.`;
      if (s.maxItems !== undefined && value.length > s.maxItems) return `Use at most ${plural(s.maxItems, singular(name))}.`;
      if (s.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size !== value.length) return "Remove the repeated entries.";
      return "";
    }
    case "date": return /^\d{4}-\d{2}-\d{2}$/.test(value) ? "" : "Enter a date like 2026-12-31.";
    case "datetime": return Number.isNaN(Date.parse(value)) ? "Enter a date and time." : "";
    case "time": return /^\d{2}:\d{2}(:\d{2})?$/.test(value) ? "" : "Enter a time like 09:30.";
    case "email": return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? "" : "Enter an email address like name@example.com.";
    case "url": return /^[a-z][\w+.-]*:\/\/\S+$/i.test(value) ? "" : "Enter a full web address, starting with https://.";
    default: {
      if (typeof value !== "string") return "";
      if (s.minLength !== undefined && value.length < s.minLength) return `Use at least ${plural(s.minLength, "character")}.`;
      if (s.maxLength !== undefined && value.length > s.maxLength) return `Use at most ${plural(s.maxLength, "character")}.`;
      if (s.pattern) {
        try { if (!new RegExp(s.pattern, "u").test(value)) return `Check the ${name}: it isn't in the expected form.`; } catch {}
      }
      return "";
    }
  }
}

function article(name) { return /^[aeiou]/.test(name) ? `an ${name}` : `a ${name}`; }
function singular(name) { return name.endsWith("ies") ? `${name.slice(0, -3)}y` : name.endsWith("s") && !name.endsWith("ss") ? name.slice(0, -1) : name; }

/** Problems with `values`, keyed by field path. Empty when they're fine. */
export function validateValues(schema, values = {}) {
  const errors = {};
  const walk = (description, object) => {
    for (const field of [...description.fields, ...description.more]) {
      const value = object?.[field.key];
      const message = problem(field, value);
      if (message) { errors[field.path] = message; continue; }
      if (field.kind === "object" && value && typeof value === "object") walk(field, value);
      if (field.kind === "array" && Array.isArray(value) && field.item.kind === "object") {
        value.forEach((item, index) => {
          for (const [path, message] of Object.entries(validateValues(field.item.schema, item))) errors[`${field.path}[${index}].${path}`] = message;
        });
      }
    }
  };
  walk(describeSchema(schema), values);
  return errors;
}

/** A text value as the type its field wants; "" stays "" (empty). */
export function coerce(field, text) {
  if (text === undefined || text === null) return undefined;
  if (field.kind === "integer" || field.kind === "number") {
    const value = String(text).trim().replace(/,/g, "");
    if (!value) return "";
    return Number(value);
  }
  if (field.kind === "select") {
    const option = field.options.find(item => String(item.value) === String(text));
    return option ? option.value : text === "" ? "" : text;
  }
  if (field.kind === "datetime" && text && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) {
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? text : date.toISOString();
  }
  return text;
}

/** Drops empty optional values, so a tool receives only what was given. */
export function pruneValues(values) {
  if (Array.isArray(values)) return values.map(pruneValues).filter(value => !empty(value));
  if (!values || typeof values !== "object") return values;
  const out = {};
  for (const [key, value] of Object.entries(values)) {
    const pruned = pruneValues(value);
    if (!empty(pruned) || pruned === false || pruned === 0) out[key] = pruned;
  }
  return out;
}

// MARK: DOM

function make(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML_NS, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== "string") node[key] = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}

let serial = 0;

/** Builds the form. `values` prefill it (defaults otherwise); `pickFile()`
 * returns a chosen path, or null. */
export function buildSchemaForm(doc, schema, { values = {}, pickFile = null, moreLabel = "More options", idPrefix = "lima-form" } = {}) {
  const prefix = `${idPrefix}-${++serial}`;
  const start = { ...defaultValues(schema), ...values };
  const controllers = [];

  function control(field, value, path) {
    const id = `${prefix}-${path.replace(/[^\w-]/g, "_")}`;
    const message = make(doc, "span", { class: "lima-form-error", id: `${id}-error`, role: "alert", hidden: true });
    const help = field.description ? make(doc, "span", { class: "lima-form-help", id: `${id}-help`, text: field.description }) : null;
    const describedBy = [help && `${id}-help`, `${id}-error`].filter(Boolean).join(" ");
    const label = text => make(doc, "label", { class: "lima-form-label", for: id }, text);
    let read, input;
    let node;
    switch (field.kind) {
      case "toggle": {
        input = make(doc, "input", { type: "checkbox", id, role: "switch", class: "lima-form-switch", "aria-describedby": describedBy });
        input.checked = value === true;
        // Untouched, a switch without a default sends nothing.
        let touched = value !== undefined;
        input.addEventListener("change", () => { touched = true; });
        read = () => input.checked ? true : touched ? false : undefined;
        node = make(doc, "div", { class: "lima-form-field lima-form-toggle" }, make(doc, "label", { class: "lima-form-label", for: id }, field.label), input, help, message);
        break;
      }
      case "select": {
        input = make(doc, "select", { id, "aria-describedby": describedBy, "aria-required": field.required ? "true" : null },
          field.required && value !== undefined ? null : make(doc, "option", { value: "", text: field.required ? "Choose…" : "None" }),
          field.options.map(option => make(doc, "option", { value: String(option.value), text: option.label })));
        input.value = value === undefined ? "" : String(value);
        read = () => coerce(field, input.value);
        node = make(doc, "div", { class: "lima-form-field" }, label(field.label), input, help, message);
        break;
      }
      case "object": {
        const inner = section(field, value ?? {}, path);
        read = inner.read;
        node = make(doc, "fieldset", { class: "lima-form-group" }, make(doc, "legend", { text: field.label }), help, inner.node, message);
        input = inner.first;
        break;
      }
      case "choices": {
        const chosen = new Set(Array.isArray(value) ? value : []);
        const boxes = field.options.map((option, index) => {
          const box = make(doc, "input", { type: "checkbox", id: `${id}-${index}` });
          box.checked = chosen.has(option.value);
          return [box, option];
        });
        input = boxes[0]?.[0];
        read = () => { const picked = boxes.filter(([box]) => box.checked).map(([, option]) => option.value); return picked.length ? picked : undefined; };
        node = make(doc, "fieldset", { class: "lima-form-group lima-form-choices", "aria-describedby": describedBy },
          make(doc, "legend", { text: field.label }), help,
          boxes.map(([box, option]) => make(doc, "label", { class: "lima-form-choice", for: box.id }, box, option.label)), message);
        break;
      }
      case "array": return repeat(field, Array.isArray(value) ? value : [], path, { id, message, help });
      case "pairs": return pairs(field, value && typeof value === "object" ? value : {}, path, { id, message, help });
      default: {
        const type = { integer: "number", number: "number", date: "date", datetime: "datetime-local", time: "time", email: "email", url: "url", color: "color" }[field.kind] ?? "text";
        const s = field.schema;
        input = field.kind === "textarea"
          ? make(doc, "textarea", { id, rows: 4, spellcheck: "false", "aria-describedby": describedBy, maxlength: s.maxLength })
          : make(doc, "input", { id, type, "aria-describedby": describedBy, autocomplete: "off", spellcheck: "false",
            min: s.minimum, max: s.maximum, step: field.kind === "integer" ? 1 : field.kind === "number" ? "any" : null,
            maxlength: s.maxLength, placeholder: s.examples?.[0] !== undefined ? String(s.examples[0]) : field.kind === "file" ? "Choose a file…" : null });
        if (field.required) input.setAttribute("aria-required", "true");
        input.value = value === undefined || value === null ? "" : field.kind === "datetime" ? String(value).slice(0, 16) : String(value);
        read = () => coerce(field, input.value);
        const row = field.kind === "file" ? make(doc, "div", { class: "lima-form-file" }, input,
          pickFile ? make(doc, "button", { type: "button", class: "lima-form-button", text: "Choose…", onclick: async () => {
            const path = await pickFile(field).catch(() => null);
            if (path) { input.value = path; input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true })); }
          } }) : null) : input;
        node = make(doc, "div", { class: `lima-form-field${field.kind === "textarea" ? " lima-form-wide" : ""}` }, label(field.label), row, help, message);
      }
    }
    const controller = { path, field, read, focus: () => input?.focus(),
      show(text) {
        message.textContent = text ?? "";
        message.hidden = !text;
        input?.setAttribute?.("aria-invalid", text ? "true" : "false");
      } };
    controllers.push(controller);
    return { node, read, first: input };
  }

  function repeat(field, items, path, { message, help }) {
    const list = make(doc, "div", { class: "lima-form-rows" });
    const rows = [];
    const addRow = value => {
      const index = rows.length;
      const built = control(field.item, value, `${path}[${index}]`);
      const entry = { built };
      const remove = make(doc, "button", { type: "button", class: "lima-form-remove", "aria-label": `Remove ${singular(field.label.toLowerCase())}`, text: "×",
        onclick: () => { rows.splice(rows.indexOf(entry), 1); entry.node.remove(); } });
      entry.node = make(doc, "div", { class: "lima-form-row" }, built.node, remove);
      rows.push(entry);
      list.append(entry.node);
      return built;
    };
    for (const item of items) addRow(item);
    if (!items.length && field.required) addRow(undefined);
    const add = make(doc, "button", { type: "button", class: "lima-form-button lima-form-add", text: `Add ${singular(field.label.toLowerCase())}`,
      onclick: () => addRow(undefined).first?.focus() });
    const node = make(doc, "fieldset", { class: "lima-form-group" }, make(doc, "legend", { text: field.label }), help, list, add, message);
    const read = () => rows.map(entry => entry.built.read()).filter(value => !empty(value));
    const controller = { path, field, read, focus: () => (rows[0]?.built.first ?? add).focus(),
      show(text) { message.textContent = text ?? ""; message.hidden = !text; } };
    controllers.push(controller);
    return { node, read, first: rows[0]?.built.first ?? add };
  }

  function pairs(field, object, path, { message, help }) {
    const list = make(doc, "div", { class: "lima-form-rows" });
    const rows = [];
    const addRow = (key = "", value) => {
      const name = make(doc, "input", { type: "text", class: "lima-form-key", "aria-label": "Name", placeholder: "Name", value: key });
      const built = control(field.item, value, `${path}{${rows.length}}`);
      const entry = { name, built };
      const remove = make(doc, "button", { type: "button", class: "lima-form-remove", "aria-label": "Remove entry", text: "×",
        onclick: () => { rows.splice(rows.indexOf(entry), 1); entry.node.remove(); } });
      entry.node = make(doc, "div", { class: "lima-form-row" }, name, built.node, remove);
      rows.push(entry);
      list.append(entry.node);
      return name;
    };
    for (const [key, value] of Object.entries(object)) addRow(key, value);
    const add = make(doc, "button", { type: "button", class: "lima-form-button lima-form-add", text: "Add entry", onclick: () => addRow().focus() });
    const node = make(doc, "fieldset", { class: "lima-form-group" }, make(doc, "legend", { text: field.label }), help, list, add, message);
    const read = () => Object.fromEntries(rows.map(entry => [entry.name.value.trim(), entry.built.read()]).filter(([key]) => key));
    controllers.push({ path, field, read, focus: () => add.focus(), show(text) { message.textContent = text ?? ""; message.hidden = !text; } });
    return { node, read, first: rows[0]?.name ?? add };
  }

  function section(description, values, path) {
    const parts = [];
    const reads = [];
    let first = null;
    const build = list => list.map(field => {
      const built = control(field, values[field.key], path ? `${path}.${field.key}` : field.key);
      reads.push([field.key, built.read]);
      first ??= built.first;
      return built.node;
    });
    parts.push(...build(description.fields));
    if (description.more.length) {
      const extra = build(description.more);
      if (description.fields.length) {
        const opened = description.more.some(field => values[field.key] !== undefined && values[field.key] !== field.default);
        parts.push(make(doc, "details", { class: "lima-form-more", open: opened || null }, make(doc, "summary", { text: moreLabel }), extra));
      } else parts.push(...extra);
    }
    return { node: make(doc, "div", { class: "lima-form-fields" }, parts), first,
      read: () => Object.fromEntries(reads.map(([key, read]) => [key, read()])) };
  }

  const root = section(describeSchema(schema), start, "");
  const node = make(doc, "div", { class: "lima-form" }, root.node);
  const read = () => pruneValues(root.read());

  /** Shows each problem next to its field; returns true when the values are fine. */
  function setErrors(errors) {
    let first = null;
    for (const controller of controllers) {
      const text = errors[controller.path] ?? "";
      controller.show(text);
      if (text && !first) first = controller;
    }
    if (first) {
      const details = node.querySelector("details.lima-form-more");
      if (details && details.contains(doc.getElementById(`${prefix}-${first.path.replace(/[^\w-]/g, "_")}`))) details.open = true;
      first.focus();
    }
    return !first;
  }
  return {
    node, read, setErrors,
    check: () => setErrors(validateValues(schema, read())),
    focus: () => (root.first ?? node.querySelector("summary"))?.focus(),
  };
}
