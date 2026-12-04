/* ⇧⌘V in a page: the clipboard as plain text, cleaned by Lima
 * (LimaPastePlain), into the focused <input>, <textarea> or editable region.
 *
 * Gecko's own ⇧⌘V pastes the raw text (Markdown and invisible characters
 * included), so Lima takes the key in the system event group: after every
 * page listener, so a page that handles ⇧⌘V itself keeps it, and before the
 * editor's own binding. */

const TEXT_INPUTS = new Set(["text", "search", "url", "email", "tel", "password", ""]);
// Inputs with no text to undo.
const NOT_TYPED = new Set(["button", "checkbox", "radio", "submit", "reset", "range", "color", "file", "image", "hidden"]);

const isPastePlain = event => event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey &&
  (event.code === "KeyV" || event.key === "V" || event.key === "v");

export class LimaPastePlainChild extends JSWindowActorChild {
  /** The focused field, if it takes text. */
  field() {
    const doc = this.document;
    const target = doc?.activeElement;
    if (!target) return null;
    const tag = target.localName;
    const input = tag === "input" && TEXT_INPUTS.has(target.type ?? "");
    const editable = input || tag === "textarea" || target.isContentEditable || doc.designMode === "on";
    if (!editable || target.readOnly || target.disabled) return null;
    return { target, input };
  }

  handleEvent(event) {
    if (event.type !== "keydown" || event.defaultPrevented || event.repeat || !isPastePlain(event) || !event.isTrusted) return;
    if (!this.field()) return;
    event.preventDefault();
    event.stopPropagation();
    this.sendQuery("read").then(text => { if (text) this.paste(text); }).catch(() => {});
  }

  receiveMessage({ name, data }) {
    if (name === "paste") return this.paste(data);
    // ⌘Z (LimaUndoHistory): is something you type in focused here? Then
    // ⌘Z is the page's own undo. A focused frame counts too.
    if (name === "editable") {
      const doc = this.document;
      const target = doc?.activeElement;
      if (!target) return false;
      if (doc.designMode === "on" || target.isContentEditable) return true;
      if (["iframe", "frame", "object", "embed"].includes(target.localName)) return true;
      if (target.localName === "textarea") return true;
      return target.localName === "input" && !NOT_TYPED.has(target.type ?? "");
    }
    return null;
  }

  /** `text` is { text, line }: the cleaned text, and the same on one line. */
  paste({ text, line }) {
    const found = this.field();
    if (!found) return { pasted: false, reason: "no field" };
    const { target, input } = found;
    const doc = this.document;
    const win = this.contentWindow;
    const value = input ? line : text;
    // Editors that paste from the clipboard event (Google Docs, ProseMirror,
    // Notion) get one carrying only plain text. It's made with the page's
    // own principal, or the page couldn't read the text in it.
    const sandbox = Cu.Sandbox(doc.nodePrincipal, { sandboxPrototype: win, wantXrays: false, sameZoneAs: win });
    sandbox.limaText = value;
    const taken = Cu.evalInSandbox(`(() => {
      const transfer = new DataTransfer();
      transfer.setData("text/plain", limaText);
      const event = new ClipboardEvent("paste", { clipboardData: transfer, dataType: "text/plain", data: limaText, bubbles: true, cancelable: true, composed: true });
      return !document.activeElement.dispatchEvent(event);
    })()`, sandbox);
    Cu.nukeSandbox(sandbox);
    if (taken) return { pasted: true, via: "event" };
    // Nobody took it: insert it as typed, so the page's Undo works.
    if (doc.execCommand("insertText", false, value)) return { pasted: true, via: "insert" };
    if (input || target.localName === "textarea") {
      target.setRangeText(value, target.selectionStart ?? target.value.length, target.selectionEnd ?? target.value.length, "end");
      target.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: value }));
      return { pasted: true, via: "value" };
    }
    return { pasted: false, reason: "refused" };
  }
}
