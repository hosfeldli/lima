/* The browser side of LimaGrammar: a field's text goes to the runtime, which
 * checks it with Harper on this Mac (Grammar.swift), and the issues come back. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { LimaBridge: "resource://lima/LimaBridge.sys.mjs" });

export class LimaGrammarParent extends JSWindowActorParent {
  async receiveMessage({ name, data }) {
    if (name !== "grammar:check") return null;
    const text = String(data?.text ?? "");
    if (!text.trim() || text.length > 20000) return { issues: [] };
    try { return await lazy.LimaBridge.request("grammar.check", { text }); }
    catch (error) { return { issues: [], error: error.message }; }
  }
}
