/* Send To ▸ QR Code: a QR code for a page or some text, to open on a
 * phone. Drawn on this Mac (the runtime's tools.qr); nothing is sent. */
import { bridge, call, el, errorText, setPage } from "./lib.js";

export async function renderQR(app) {
  const text = new URLSearchParams(location.search).get("text") ?? "";
  setPage("QR Code", "qr");
  const status = el("p", { class: "muted", role: "status" });
  const image = el("img", { class: "qr-image", alt: `QR code for ${text}`, width: 280, height: 280 });
  const copyText = el("button", { type: "button", class: "ghost", onclick: () => { bridge.copy(text); status.textContent = "Copied."; } }, "Copy Text");
  const save = el("a", { class: "button ghost", download: "QR code.png" }, "Save Image");
  app.replaceChildren(el("main", { class: "page narrow qr-page" },
    el("h1", { text: "QR Code" }), image,
    el("p", { class: "qr-text", text: text.length > 300 ? `${text.slice(0, 300)}…` : text }),
    el("div", { class: "row" }, save, copyText), status,
    el("p", { class: "muted", text: "Point your phone's camera at it. Lima made it on this Mac." })));
  try {
    const { png } = await call("tools.qr", { text });
    image.src = `data:image/png;base64,${png}`;
    save.href = image.src;
  } catch (error) { status.textContent = errorText(error); }
}
