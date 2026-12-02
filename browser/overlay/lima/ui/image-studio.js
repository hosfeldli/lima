import { bridge, call, el, errorText, onEvent, setPage } from "./lib.js";
import { studioURL } from "./studio-production.js";

export function renderImageStudio(app, workspace, documentID) {
  setPage("Image Studio", "image");
  const local = workspace === "local";
  const request = (operation, data = {}) => call("image." + operation, { workspace_id: workspace, ...data });
  let current, original, comparing = false, busy = false, zoom = "fit";
  const path = el("input", { type: "text", placeholder: "assets/example.png", "aria-label": "Workspace image path", required: true });
  const notice = el("p", { class: "image-studio-status", role: "status" });
  const art = el("img", { alt: "Image preview", hidden: true, draggable: "false" });
  const canvas = el("div", { class: "image-studio-canvas", tabindex: "0", "aria-label": "Image canvas" }, art);
  const caption = el("p", { class: "muted image-studio-caption" });
  const settings = el("form", { class: "image-studio-settings", hidden: true });
  const toolbar = el("div", { class: "image-studio-toolbar", role: "toolbar", "aria-label": "Image editing" });
  const open = el("form", { class: "image-studio-open", onsubmit: event => {
    event.preventDefault();
    run(async () => {
      const doc = local ? await bridge.browser("studioImportImage", {}) : await request("open", { path: path.value, show_in_workspace: true });
      if (!doc) return;
      original = undefined;
      await load(doc.document_id);
    });
  } }, local ? null : path, el("button", { class: "primary", type: "submit" }, "Open image"));
  const buttons = [];
  const needsImage = new Set();
  const button = (label, action, requiresImage = true) => {
    const control = el("button", { type: "button", class: "ghost", onclick: action }, label);
    buttons.push(control);
    if (requiresImage) needsImage.add(control);
    toolbar.append(control);
    return control;
  };
  const dropdown = (items, label) => el("select", { "aria-label": label },
    items.map(([value, label]) => el("option", { value, text: label })));
  const zoomMenu = dropdown([["fit", "Fit"], ["100", "100%"], ["150", "150%"], ["200", "200%"]], "Zoom");
  zoomMenu.onchange = () => { zoom = zoomMenu.value; applyZoom(); };
  const backplate = dropdown([["checker", "Checkerboard"], ["white", "White"], ["black", "Black"]], "Preview background");
  backplate.onchange = () => { canvas.dataset.background = backplate.value; };
  toolbar.append(zoomMenu, backplate);
  button("Vector", () => bridge.openTab(studioURL(workspace, "vector")), false);
  button("Animation", () => bridge.openTab(studioURL(workspace, "animation")), false);

  function edit(operation, fields, label) {
    settings.hidden = false;
    settings.replaceChildren(...fields.map(([label, input]) => el("label", {}, label, input)),
      el("button", { class: "primary", type: "submit" }, label),
      el("button", { class: "ghost", type: "button", onclick: () => { settings.hidden = true; } }, "Cancel"));
    settings.onsubmit = event => {
      event.preventDefault();
      const values = Object.fromEntries(fields.map(([, field, name, convert]) => [name, convert(field)]));
      if (operation === "trace") {
        run(async () => {
          const result = await call("vector.trace", { workspace_id: workspace, ...revision(), parameters: values, show_in_workspace: true });
          settings.hidden = true;
          notice.replaceChildren(`${result.shape_count} editable paths. `, ...(result.warnings ?? []), " ",
            el("button", { onclick: () => bridge.openTab(result.studio_url) }, "Open Vector Studio"));
        });
      } else if (operation === "export") {
        const { filename, ...parameters } = values;
        run(async () => {
          const edit = { ...revision(), parameters };
          const saved = local ? await bridge.browser("studioSaveExport", { name: filename, revision: edit })
            : await request("export", { ...edit, output_name: filename });
          if (!saved) return;
          settings.hidden = true;
          notice.textContent = [`Saved ${saved.artifact_ids[0]}`, ...saved.warnings].join(" · ");
        });
      } else finish(operation, values);
    };
    fields[0][1].focus();
  }

  const number = (label, name, value, { min = 0, max = 8192, step = 1 } = {}) =>
    [label, el("input", { type: "number", value, min, max, step, required: true }), name, field => field.valueAsNumber];
  const color = el("input", { type: "color", value: "#ffffff", "aria-label": "Background color" });
  const connected = el("input", { type: "checkbox" });
  button("Crop", () => edit("crop", [
    number("Left", "x", 0), number("Top", "y", 0),
    number("Width", "width", current.dimensions.width, { min: 1 }),
    number("Height", "height", current.dimensions.height, { min: 1 }),
  ], "Apply crop"));
  button("Resize", () => edit("resize", [
    number("Width", "width", current.dimensions.width, { min: 1 }),
    number("Height", "height", current.dimensions.height, { min: 1 }),
    ["Fit mode", dropdown([["contain", "Contain"], ["cover", "Cover"], ["stretch", "Stretch"], ["pad", "Pad"]], "Fit mode"), "mode", field => field.value],
  ], "Apply resize"));
  button("Rotate", () => edit("rotate", [number("Clockwise degrees", "degrees", 90, { min: -360, max: 360, step: 0.1 })], "Apply rotation"));
  button("Trim", () => finish("trim"));
  button("Background", () => {
    connected.checked = true;
    edit("color_key", [
      ["Color to remove", color, "target_colors", field => [field.value]],
      number("Tolerance", "tolerance", 8, { max: 100, step: 1 }),
      number("Softness", "softness", 3, { max: 50, step: 1 }),
      ["Only connected edges", connected, "connected_only", field => field.checked],
    ], "Remove color");
  });
  if (!local) button("Mask", () => edit("mask", [
    ["Workspace mask path", el("input", { type: "text", placeholder: "assets/mask.png", required: true }), "path", field => field.value],
    ["Mask channel", dropdown([["luminance", "Luminance"], ["alpha", "Alpha"]], "Mask channel"), "channel", field => field.value],
  ], "Apply mask"));
  button("Trace SVG", () => edit("trace", [
    ["Trace style", dropdown([["flat_color", "Flat color"], ["monochrome", "Monochrome"], ["outline", "Outline"]], "Trace style"), "mode", field => field.value],
    number("Max colors", "colors", 6, { min: 1, max: 16 }),
    number("Tracing resolution", "max_edge", 256, { min: 32, max: 512 }),
    number("Minimum area", "minimum_area", 2, { min: 1, max: 1000 }),
  ], "Trace paths"));
  const undo = button("Undo", () => finish("undo"));
  const redo = button("Redo", () => finish("redo"));
  const compare = button("Compare", () => run(async () => {
    if (!original) {
      const history = await request("history", { document_id: current.document_id });
      original = await request("preview", { document_id: current.document_id, source_revision: history.revisions[0].id });
    }
    comparing = !comparing;
    paint();
  }));
  compare.setAttribute("aria-pressed", "false");
  button("Export", () => {
    const name = current.source_path.split("/").at(-1).replace(/\.[^.]+$/, "");
    const format = dropdown([["png", "PNG"], ["jpeg", "JPEG"], ["tiff", "TIFF"]], "Export format");
    const filename = el("input", { type: "text", value: name + "-edited.png", required: true });
    format.onchange = () => { filename.value = filename.value.replace(/\.[^.]+$/, "") + "." + format.value; };
    edit("export", [
      ["Filename", filename, "filename", field => field.value],
      ["Format", format, "format", field => field.value],
    ], "Export image");
  });

  function revision() {
    return { document_id: current.document_id, source_revision: current.revision_id, idempotency_key: crypto.randomUUID() };
  }
  function finish(operation, parameters = {}) {
    return run(async () => {
      const next = await request(operation, { ...revision(), parameters });
      settings.hidden = true;
      await load(next.document_id);
    });
  }
  async function load(id) {
    current = await request("preview", { document_id: id });
    comparing = false;
    setPage(current.source_path.split("/").at(-1) || "Image Studio", "image");
    paint();
  }
  function applyZoom() {
    const display = comparing ? original : current;
    if (!display) return;
    art.classList.toggle("image-fit", zoom === "fit");
    art.style.width = zoom === "fit" ? "" : (display.dimensions.width * Number(zoom) / 100) + "px";
  }
  function paint() {
    if (!current) return;
    const display = comparing ? original : current;
    art.hidden = false;
    art.src = "data:image/png;base64," + display.preview;
    caption.textContent = [
      display.source_path, `${display.dimensions.width} × ${display.dimensions.height}`,
      comparing ? "Original" : "Working revision", display.transparent ? "Transparency" : "",
    ].filter(Boolean).join(" · ");
    compare.setAttribute("aria-pressed", String(comparing));
    applyZoom();
  }
  function updateControls() {
    for (const control of [...buttons, ...open.querySelectorAll("button, input"), ...settings.querySelectorAll("button, input, select")]) {
      control.disabled = busy || (!current && needsImage.has(control));
    }
    undo.disabled ||= !current?.can_undo;
    redo.disabled ||= !current?.can_redo;
    canvas.setAttribute("aria-busy", String(busy));
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    notice.textContent = "Processing image…";
    updateControls();
    try {
      await operation();
      if (notice.textContent === "Processing image…") notice.textContent = "";
    } catch (error) {
      notice.textContent = errorText(error);
    } finally { busy = false; updateControls(); }
  }

  app.replaceChildren(el("div", { class: "image-studio" },
    el("header", { class: "image-studio-header" }, el("h1", { text: "Image Studio" }), open, toolbar, settings),
    canvas, el("footer", {}, caption, notice)));
  updateControls();
  run(async () => {
    if (documentID) { await load(documentID); return; }
    const last = await request("recent");
    if (last) await load(last);
  });
  const unsubscribe = onEvent(({ event, data }) => {
    if (event === "image.changed" && data.workspace_id === workspace && data.document_id === current?.document_id &&
        !busy && data.revision_id !== current.revision_id) run(() => load(data.document_id));
  });
  window.addEventListener("pagehide", unsubscribe, { once: true });
}
