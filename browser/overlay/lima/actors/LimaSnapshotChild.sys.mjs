/* Instant restore's still picture of a page (LimaInstantRestore, roadmap G8).
 *
 * Asked by the parent just before a tab unloads: the page's HTML as it is
 * now, with no scripts, frames, plug-ins or event handlers; every style
 * sheet's rules inlined (Lima's privileged reader can read other sites'
 * sheets); images that are already decoded drawn in as data URIs at their
 * shown size; anything else the snapshot would fetch (fonts, background
 * images, other images) left out, so it never loads anything. Its scroll
 * position is kept by shifting the page. Within the byte cap given, images
 * go first; if the page alone is too large there's no snapshot. */

const SKIP = "script, noscript, iframe, frame, frameset, object, embed, applet, portal, template, base, link, style, meta[http-equiv]";
const URL_IN_CSS = /url\(\s*(['"]?)(?!data:)[^'")]*\1\s*\)/gi;

export class LimaSnapshotChild extends JSWindowActorChild {
  receiveMessage({ name, data }) {
    if (name !== "Capture") return null;
    try {
      return this.capture(data?.maxBytes ?? 2_000_000);
    } catch (error) {
      return { error: String(error) };
    }
  }

  capture(maxBytes) {
    const doc = this.document;
    const win = this.contentWindow;
    if (!doc?.documentElement || !/^https?:/.test(doc.documentURI)) return null;
    const started = Date.now();
    // Styles, in the page's order, without anything they'd fetch.
    const css = [];
    for (const sheet of doc.styleSheets) {
      try {
        if (sheet.disabled) continue;
        const media = sheet.media?.mediaText;
        const text = [...sheet.cssRules].map(rule => rule.cssText).join("\n").replace(URL_IN_CSS, "none");
        css.push(media && media !== "all" ? `@media ${media} {\n${text}\n}` : text);
      } catch {}
    }
    // Decoded images, as small data URIs keyed by element order.
    const images = new Map();
    let imageBytes = 0;
    const live = [...doc.images];
    for (const [index, img] of live.entries()) {
      if (!img.complete || !img.naturalWidth) continue;
      const rect = img.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      try {
        const canvas = doc.createElement("canvas");
        const scale = Math.min(1, 800 / Math.max(rect.width, rect.height));
        canvas.width = Math.max(1, Math.round(rect.width * scale));
        canvas.height = Math.max(1, Math.round(rect.height * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        const uri = canvas.toDataURL("image/jpeg", 0.72);
        imageBytes += uri.length;
        images.set(index, uri);
      } catch {} // another site's image the page may show but not read
    }
    const clone = doc.documentElement.cloneNode(true);
    const cloned = [...clone.querySelectorAll("img")];
    for (const [index, img] of cloned.entries()) {
      const uri = images.get(index);
      img.removeAttribute("srcset");
      img.removeAttribute("sizes");
      img.removeAttribute("loading");
      if (uri) img.setAttribute("src", uri);
      else img.removeAttribute("src");
    }
    for (const node of clone.querySelectorAll(SKIP)) node.remove();
    for (const node of clone.querySelectorAll("source, track, picture > source")) node.remove();
    for (const node of clone.querySelectorAll("video, audio")) { node.removeAttribute("src"); node.removeAttribute("autoplay"); }
    // No handlers, no links that go anywhere, nothing that fetches.
    for (const node of [clone, ...clone.querySelectorAll("*")]) {
      for (const attribute of [...node.attributes]) {
        const attr = attribute.name.toLowerCase();
        if (attr.startsWith("on") || attr === "href" || attr === "action" || attr === "formaction" || attr === "ping" || attr === "poster"
            || attr === "background" || (attr === "src" && node.localName !== "img") || attr === "srcdoc") node.removeAttribute(attribute.name);
        else if (attr === "style" && /url\(/i.test(attribute.value)) node.setAttribute("style", attribute.value.replace(URL_IN_CSS, "none"));
      }
    }
    // Form fields show what was typed, except passwords.
    const fields = [...doc.querySelectorAll("input, textarea")];
    const copies = [...clone.querySelectorAll("input, textarea")];
    for (const [index, field] of fields.entries()) {
      const copy = copies[index];
      if (!copy || field.type === "password" || field.type === "hidden") continue;
      if (field.localName === "textarea") copy.textContent = field.value;
      else if (field.type === "checkbox" || field.type === "radio") copy.toggleAttribute("checked", field.checked);
      else copy.setAttribute("value", field.value);
    }
    let head = clone.querySelector("head");
    if (!head) { head = doc.createElement("head"); clone.prepend(head); }
    const meta = doc.createElement("meta");
    meta.setAttribute("charset", "utf-8");
    head.prepend(meta);
    const csp = doc.createElement("meta");
    csp.setAttribute("http-equiv", "Content-Security-Policy");
    csp.setAttribute("content", "default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    head.prepend(csp);
    const style = doc.createElement("style");
    const y = Math.round(win.scrollY), x = Math.round(win.scrollX);
    style.textContent = `${css.join("\n")}\n:root { overflow: hidden !important; scroll-behavior: auto !important; }\n`
      + (y || x ? `:root > body { translate: ${-x}px ${-y}px !important; }\n` : "");
    head.append(style);
    const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : "";
    let html = doctype + clone.outerHTML;
    if (html.length > maxBytes) {
      // Over the cap: drop the pictures, then give up.
      for (const img of clone.querySelectorAll("img[src]")) img.removeAttribute("src");
      html = doctype + clone.outerHTML;
      if (html.length > maxBytes) return { tooLarge: true, bytes: html.length };
    }
    return { html, url: doc.documentURI, title: doc.title, bytes: html.length, images: images.size, imageBytes, ms: Date.now() - started,
      scrollY: y };
  }
}
