import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSchemaForm, coerce, defaultValues, describeSchema, humanize, pruneValues, validateValues,
} from "../overlay/lima/ui/schema-form.sys.mjs";

const ISSUE = {
  type: "object",
  required: ["owner", "repo", "title"],
  properties: {
    labels: { type: "array", items: { type: "string" }, description: "Labels to apply" },
    owner: { type: "string" },
    repo: { type: "string", title: "Repository" },
    title: { type: "string", minLength: 3 },
    body: { type: "string" },
    draft: { type: "boolean", default: false },
    state: { enum: ["open", "closed"], default: "open" },
    due_date: { type: "string", format: "date" },
    attachment_path: { type: "string" },
    milestone: { anyOf: [{ type: "integer", minimum: 1 }, { type: "null" }] },
    assignee: { type: "object", required: ["login"], properties: { login: { type: "string" }, notify: { type: "boolean" } } },
  },
};

test("required fields come first; the rest wait under More options", () => {
  const { fields, more } = describeSchema(ISSUE);
  assert.deepEqual(fields.map(field => field.key), ["owner", "repo", "title"]);
  assert.deepEqual(more.map(field => field.key), ["labels", "body", "draft", "state", "due_date", "attachment_path", "milestone", "assignee"]);
  assert.equal(fields[1].label, "Repository");
  assert.equal(more.find(field => field.key === "due_date").label, "Due date");
});

test("each schema type becomes a familiar control", () => {
  const { more } = describeSchema(ISSUE);
  const kind = key => more.find(field => field.key === key).kind;
  assert.equal(kind("labels"), "array");
  assert.equal(kind("body"), "textarea");
  assert.equal(kind("draft"), "toggle");
  assert.equal(kind("state"), "select");
  assert.equal(kind("due_date"), "date");
  assert.equal(kind("attachment_path"), "file");
  assert.equal(kind("milestone"), "integer");
  assert.equal(kind("assignee"), "object");
  const assignee = more.find(field => field.key === "assignee");
  assert.deepEqual(assignee.fields.map(field => field.path), ["assignee.login"]);
  assert.deepEqual(assignee.more.map(field => field.path), ["assignee.notify"]);
  const objects = describeSchema({ type: "object", properties: { headers: { type: "object", additionalProperties: { type: "string" } },
    when: { type: "string", format: "date-time" }, site: { type: "string", format: "uri" }, tint: { type: "string", format: "color" },
    picture: { type: "string", contentEncoding: "base64" }, mode: { oneOf: [{ const: "fast", title: "Fast" }, { const: "safe", title: "Safe" }] } } }).more;
  assert.deepEqual(objects.map(field => field.kind), ["pairs", "datetime", "url", "color", "file", "select"]);
  assert.deepEqual(objects.at(-1).options, [{ value: "fast", label: "Fast" }, { value: "safe", label: "Safe" }]);
});

test("labels read as words", () => {
  assert.equal(humanize("repo_name"), "Repo name");
  assert.equal(humanize("dueDate"), "Due date");
  assert.equal(humanize("issue_url"), "Issue URL");
  assert.equal(humanize(""), "Value");
});

test("defaults fill the form", () => {
  assert.deepEqual(defaultValues(ISSUE), { draft: false, state: "open" });
  assert.deepEqual(defaultValues({ type: "object", properties: { size: { type: "object", properties: { width: { type: "integer", default: 800 } } } } }),
    { size: { width: 800 } });
});

test("problems are sentences, keyed by field", () => {
  assert.deepEqual(validateValues(ISSUE, {}), {
    owner: "Enter an owner.", repo: "Enter a repository.", title: "Enter a title.",
  });
  const errors = validateValues(ISSUE, { owner: "a", repo: "b", title: "hi", state: "merged", due_date: "next week", milestone: 0,
    assignee: {}, labels: [] });
  assert.equal(errors.title, "Use at least 3 characters.");
  assert.equal(errors.state, "Choose one of the options.");
  assert.equal(errors.due_date, "Enter a date like 2026-12-31.");
  assert.equal(errors.milestone, "Use 1 or more.");
  assert.equal(errors["assignee.login"], "Enter a login.");
  const range = validateValues({ type: "object", properties: { count: { type: "integer", minimum: 1, maximum: 10 }, ratio: { type: "number" },
    email: { type: "string", format: "email" }, link: { type: "string", format: "uri" }, tags: { type: "array", items: { type: "string" }, maxItems: 1 } } },
  { count: 2.5, ratio: Number.NaN, email: "nope", link: "example.com", tags: ["a", "b"] });
  assert.deepEqual(range, { count: "Use a whole number.", ratio: "Enter a number.", email: "Enter an email address like name@example.com.",
    link: "Enter a full web address, starting with https://.", tags: "Use at most 1 tag." });
  assert.equal(validateValues({ type: "object", properties: { n: { type: "integer", maximum: 5 } } }, { n: 9 }).n, "Use 5 or less.");
  const nested = validateValues({ type: "object", properties: { people: { type: "array", items: { type: "object", required: ["name"], properties: { name: { type: "string" } } } } } },
    { people: [{ name: "Ada" }, {}] });
  assert.deepEqual(nested, { "people[1].name": "Enter a name." });
});

test("typed values come back typed, and empty optional values are dropped", () => {
  const [count] = describeSchema({ type: "object", required: ["count"], properties: { count: { type: "integer" } } }).fields;
  assert.equal(coerce(count, "1,200"), 1200);
  assert.equal(coerce(count, ""), "");
  assert.deepEqual(pruneValues({ a: "", b: 0, c: false, d: [], e: { f: "" }, g: ["x", ""], h: "y" }), { b: 0, c: false, g: ["x"], h: "y" });
});

// A small DOM, enough for the form builder.
class Node {
  constructor(doc, tag) {
    Object.assign(this, { ownerDocument: doc, localName: tag, children: [], attributes: {}, listeners: {}, parent: null, hidden: false, textContent: "" });
    if (tag === "input" || tag === "textarea" || tag === "select") this.value = "";
    if (tag === "input") this.checked = false;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === "id") this.id = String(value); if (name === "hidden") this.hidden = true; if (name === "value") this.value = String(value); if (name === "open") this.open = true; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...nodes) { for (const node of nodes) { if (typeof node === "object") { node.parent = this; this.children.push(node); } else this.children.push({ text: String(node) }); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  dispatchEvent(event) { for (const fn of this.listeners[event.type] ?? []) fn(event); }
  click() { this.dispatchEvent({ type: "click" }); }
  focus() { this.ownerDocument.activeElement = this; }
  contains(node) { for (let at = node; at; at = at.parent) if (at === this) return true; return false; }
  *walk() { for (const child of this.children) if (child instanceof Node) { yield child; yield* child.walk(); } }
  querySelector(selector) {
    const [tag, cls] = selector.split(".");
    for (const node of this.walk()) if ((!tag || node.localName === tag) && (!cls || (node.className ?? "").split(" ").includes(cls))) return node;
    return null;
  }
  all(test) { return [...this.walk()].filter(test); }
  get open() { return this._open ?? false; }
  set open(value) { this._open = value; }
  get rows() { return this._rows; }
  set rows(value) { this._rows = value; }
}
const fakeDoc = () => {
  const doc = { activeElement: null, defaultView: { Event: class { constructor(type) { this.type = type; } } } };
  doc.createElementNS = (_ns, tag) => new Node(doc, tag);
  doc.getElementById = id => doc.root?.all(node => node.id === id)[0] ?? null;
  return doc;
};
const byLabel = (form, text) => {
  const label = form.node.all(node => node.localName === "label" && node.children[0]?.text === text)[0];
  return form.node.all(node => node.id === label?.attributes.for)[0];
};

test("the built form reads typed values and shows problems beside their fields", () => {
  const doc = fakeDoc();
  const form = buildSchemaForm(doc, ISSUE, { values: { owner: "lima" } });
  doc.root = form.node;
  assert.ok(form.node.querySelector("details.lima-form-more"), "optional fields are folded away");
  assert.equal(form.node.querySelector("summary").textContent, "More options");
  byLabel(form, "Repository").value = "browser";
  assert.equal(form.check(), false);
  const error = form.node.all(node => node.className === "lima-form-error" && !node.hidden);
  assert.deepEqual(error.map(node => node.textContent), ["Enter a title."]);
  assert.equal(doc.activeElement, byLabel(form, "Title"), "focus moves to the first problem");
  byLabel(form, "Title").value = "Ship Lima 6";
  byLabel(form, "Milestone").value = "3";
  byLabel(form, "Draft").checked = true;
  assert.equal(form.check(), true);
  assert.deepEqual(form.read(), { owner: "lima", repo: "browser", title: "Ship Lima 6", draft: true, state: "open", milestone: 3 });
});

test("arrays become repeatable rows", () => {
  const doc = fakeDoc();
  const schema = { type: "object", required: ["tags"], properties: { tags: { type: "array", items: { type: "string" } } } };
  const form = buildSchemaForm(doc, schema);
  doc.root = form.node;
  const inputs = () => form.node.all(node => node.localName === "input");
  assert.equal(inputs().length, 1, "a required list starts with one row");
  inputs()[0].value = "bug";
  form.node.all(node => node.localName === "button" && node.textContent === "Add tag")[0].click();
  inputs()[1].value = "ui";
  assert.deepEqual(form.read(), { tags: ["bug", "ui"] });
  form.node.all(node => node.className === "lima-form-remove")[0].click();
  assert.deepEqual(form.read(), { tags: ["ui"] });
});

test("generated schemas with $defs and multi-select lists become forms", () => {
  const schema = {
    type: "object", required: ["trip"],
    $defs: {
      Stop: { type: "object", required: ["city"], properties: { city: { type: "string" }, nights: { type: "integer", minimum: 1 } } },
      Trip: { type: "object", required: ["stops"], properties: { stops: { type: "array", items: { $ref: "#/$defs/Stop" } } } },
    },
    properties: {
      trip: { $ref: "#/$defs/Trip", description: "Where you're going" },
      seats: { type: "array", items: { enum: ["aisle", "window", "exit"], "x-enumNames": ["Aisle", "Window", "Exit row"] } },
      loop: { $ref: "#" },
    },
  };
  const { fields, more } = describeSchema(schema);
  assert.equal(fields[0].kind, "object");
  assert.equal(fields[0].description, "Where you're going");
  const stops = fields[0].fields[0];
  assert.equal(stops.kind, "array");
  assert.equal(stops.item.kind, "object");
  assert.deepEqual(stops.item.fields.map(field => field.key), ["city"]);
  const seats = more.find(field => field.key === "seats");
  assert.equal(seats.kind, "choices");
  assert.deepEqual(seats.options.map(option => option.label), ["Aisle", "Window", "Exit row"]);
  assert.equal(validateValues(schema, { trip: { stops: [{ city: "Oslo" }] }, seats: ["middle"] }).seats, "Choose from the options.");

  const doc = fakeDoc();
  const form = buildSchemaForm(doc, { type: "object", required: ["seats"], properties: { seats: schema.properties.seats } });
  doc.root = form.node;
  const boxes = form.node.all(node => node.localName === "input" && node.attributes.type === "checkbox");
  assert.equal(boxes.length, 3);
  boxes[1].checked = true;
  boxes[2].checked = true;
  assert.deepEqual(form.read(), { seats: ["window", "exit"] });
});
