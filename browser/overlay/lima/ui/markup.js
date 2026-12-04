/* Screenshot markup: crop, arrows, boxes, highlights, text, numbered
 * callouts and redaction on a capture before you copy or save it. Not an
 * image editor: one colour, a few marks, Undo. Everything is drawn into
 * the exported PNG, so a redaction is permanent: the pixels under it are
 * gone from what you copy or save. Nothing is kept unless you save it. */
import { el, icon } from "./lib.js";

const INK = "#e5484d";
const HIGHLIGHT = "rgba(255, 214, 10, 0.38)";
const TOOLS = [
  ["crop", "crop", "Crop"], ["arrow", "arrow", "Arrow"], ["box", "box", "Rectangle"], ["highlight", "highlighter", "Highlight"],
  ["text", "type", "Text"], ["number", "callout", "Numbered callout"], ["redact", "redact", "Redact"],
];

/** Marks drawn on `ctx` at image scale `unit` (1 ≈ a 1000-pixel-wide picture). */
export function drawMarks(ctx, marks, unit) {
  for (const mark of marks) {
    const { x1, y1, x2, y2 } = mark;
    const [left, top, width, height] = [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
    ctx.save();
    ctx.lineJoin = ctx.lineCap = "round";
    switch (mark.tool) {
      case "redact":
        ctx.fillStyle = "#000";
        ctx.fillRect(left, top, width, height);
        break;
      case "highlight":
        ctx.fillStyle = HIGHLIGHT;
        ctx.fillRect(left, top, width, height);
        break;
      case "box":
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3 * unit;
        ctx.strokeRect(left, top, width, height);
        break;
      case "arrow": {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const head = 16 * unit;
        ctx.strokeStyle = ctx.fillStyle = INK;
        ctx.lineWidth = 3.5 * unit;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2 - Math.cos(angle) * head * 0.8, y2 - Math.sin(angle) * head * 0.8);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(angle - 0.45), y2 - head * Math.sin(angle - 0.45));
        ctx.lineTo(x2 - head * Math.cos(angle + 0.45), y2 - head * Math.sin(angle + 0.45));
        ctx.closePath();
        ctx.fill();
        break;
      }
      case "text": {
        const size = 22 * unit;
        ctx.font = `600 ${size}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.textBaseline = "top";
        // A white halo keeps the words readable on any background.
        ctx.lineWidth = 4 * unit;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
        ctx.strokeText(mark.text, x1, y1);
        ctx.fillStyle = INK;
        ctx.fillText(mark.text, x1, y1);
        break;
      }
      case "number": {
        const radius = 15 * unit;
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.arc(x1, y1, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 2 * unit;
        ctx.strokeStyle = "#fff";
        ctx.stroke();
        ctx.fillStyle = "#fff";
        ctx.font = `700 ${radius * 1.15}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(mark.n), x1, y1 + unit);
        break;
      }
    }
    ctx.restore();
  }
}

/** The crop as a rectangle inside the picture, or the whole picture. */
export function cropRect(crop, width, height) {
  if (!crop) return { x: 0, y: 0, width, height };
  const x = Math.max(0, Math.round(Math.min(crop.x1, crop.x2)));
  const y = Math.max(0, Math.round(Math.min(crop.y1, crop.y2)));
  const right = Math.min(width, Math.round(Math.max(crop.x1, crop.x2)));
  const bottom = Math.min(height, Math.round(Math.max(crop.y1, crop.y2)));
  return right - x < 4 || bottom - y < 4 ? { x: 0, y: 0, width, height } : { x, y, width: right - x, height: bottom - y };
}

/** An editor for one capture. `exportPNG()` resolves with base64 PNG. */
export function markupEditor(png, { onChange = () => {} } = {}) {
  const canvas = el("canvas", { class: "markup-canvas", role: "img", "aria-label": "Screenshot" });
  const ctx = canvas.getContext("2d");
  const image = new Image();
  const marks = [];
  let crop = null, draft = null, tool = null, edited = false;
  const unit = () => Math.max(1, image.naturalWidth / 1000);

  const buttons = TOOLS.map(([id, glyph, label]) => {
    const button = el("button", { type: "button", class: "ghost markup-tool", title: label, "aria-label": label, "aria-pressed": "false",
      onclick: () => choose(tool === id ? null : id) }, icon(glyph));
    button.dataset.tool = id;
    return button;
  });
  const undo = el("button", { type: "button", class: "ghost markup-tool", title: "Undo", "aria-label": "Undo", disabled: true,
    onclick: () => { if (marks.length) marks.pop(); else crop = null; changed(); } }, icon("undo"));
  const hint = el("span", { class: "muted markup-hint", role: "status" });
  const toolbar = el("div", { class: "markup-toolbar", role: "toolbar", "aria-label": "Mark up" }, buttons, el("span", { class: "markup-gap" }), undo, hint);
  const stage = el("div", { class: "markup-stage" }, canvas);
  const node = el("div", { class: "markup" }, toolbar, stage);
  // Tests read the editor from its node.
  node.limaMarkup = { exportPNG: () => exportPNG(), choose: id => choose(id) };

  const HINTS = { crop: "Drag to choose what to keep.", redact: "Drag over anything private. It's blacked out for good when you copy or save.",
    text: "Click where the words go.", number: "Click to add the next number." };
  function choose(next) {
    tool = next;
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    canvas.style.cursor = tool ? "crosshair" : "";
    hint.textContent = HINTS[tool] ?? "";
  }
  function changed() {
    edited = marks.length > 0 || !!crop;
    undo.disabled = !edited;
    render();
    onChange(edited);
  }
  function render() {
    if (!image.naturalWidth) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0);
    drawMarks(ctx, draft && draft.tool !== "crop" ? [...marks, draft] : marks, unit());
    const area = draft?.tool === "crop" ? draft : crop;
    if (area) {
      // Dim what the crop leaves out.
      const kept = cropRect(area, canvas.width, canvas.height);
      ctx.save();
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      ctx.beginPath();
      ctx.rect(0, 0, canvas.width, canvas.height);
      ctx.rect(kept.x, kept.y, kept.width, kept.height);
      ctx.fill("evenodd");
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = unit();
      ctx.setLineDash([6 * unit(), 4 * unit()]);
      ctx.strokeRect(kept.x, kept.y, kept.width, kept.height);
      ctx.restore();
    }
  }
  const point = event => {
    const box = canvas.getBoundingClientRect();
    return { x: (event.clientX - box.left) * canvas.width / box.width, y: (event.clientY - box.top) * canvas.height / box.height };
  };

  canvas.addEventListener("pointerdown", event => {
    if (!tool) return;
    const at = point(event);
    if (tool === "number") {
      marks.push({ tool, x1: at.x, y1: at.y, x2: at.x, y2: at.y, n: marks.filter(mark => mark.tool === "number").length + 1 });
      changed();
      return;
    }
    if (tool === "text") { askText(event, at); return; }
    try { canvas.setPointerCapture(event.pointerId); } catch {}
    draft = { tool, x1: at.x, y1: at.y, x2: at.x, y2: at.y };
  });
  canvas.addEventListener("pointermove", event => {
    if (!draft) return;
    const at = point(event);
    draft.x2 = at.x;
    draft.y2 = at.y;
    render();
  });
  canvas.addEventListener("pointerup", () => {
    if (!draft) return;
    const big = Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) > 4;
    if (big) { if (draft.tool === "crop") crop = draft; else marks.push(draft); }
    draft = null;
    changed();
  });

  function askText(event, at) {
    const box = stage.getBoundingClientRect();
    const input = el("input", { type: "text", class: "markup-text", "aria-label": "Text", placeholder: "Type, then Return",
      style: { left: `${event.clientX - box.left}px`, top: `${event.clientY - box.top}px` } });
    const finish = commit => {
      const text = input.value.trim();
      input.remove();
      if (commit && text) { marks.push({ tool: "text", x1: at.x, y1: at.y, x2: at.x, y2: at.y, text: text.slice(0, 200) }); changed(); }
    };
    input.addEventListener("keydown", key => {
      if (key.key === "Enter") { key.preventDefault(); finish(true); }
      if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true), { once: true });
    stage.append(input);
    input.focus();
  }

  const ready = new Promise(resolve => {
    image.onload = () => {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      render();
      resolve();
    };
    image.onerror = resolve;
  });
  image.src = `data:image/png;base64,${png}`;

  /** The capture with every mark drawn in and the crop applied. */
  async function exportPNG() {
    await ready;
    if (!edited) return png;
    const kept = cropRect(crop, image.naturalWidth, image.naturalHeight);
    const out = document.createElement("canvas");
    out.width = kept.width;
    out.height = kept.height;
    const outCtx = out.getContext("2d");
    outCtx.translate(-kept.x, -kept.y);
    outCtx.drawImage(image, 0, 0);
    drawMarks(outCtx, marks, unit());
    return out.toDataURL("image/png").split(",")[1];
  }

  return { node, exportPNG, ready, get edited() { return edited; }, get marks() { return marks; }, choose,
    setCrop(next) { crop = next; changed(); }, addMark(mark) { marks.push(mark); changed(); } };
}
