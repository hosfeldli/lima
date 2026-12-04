/* "Translate This Page", from Lima Search and the site panel, with
 * Firefox's own full-page translation. It runs on this Mac: the page's text
 * never leaves it. The first time you translate from a language, Firefox
 * downloads that language's small model from Mozilla, once. Firefox also
 * offers to translate pages in other languages on its own
 * (`browser.translations.automaticallyPopup`); Lima keeps that offer. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  TranslationsParent: "resource://gre/actors/TranslationsParent.sys.mjs",
});

const languageName = tag => {
  try { return new Intl.DisplayNames(undefined, { type: "language" }).of(tag) ?? tag; } catch { return tag; }
};
const base = tag => String(tag ?? "").toLowerCase().split("-")[0];

function actorFor(browser) {
  const parent = lazy.TranslationsParent;
  if (!Services.prefs.getBoolPref("browser.translations.enable", true)) throw new Error("Translation is turned off in Firefox's settings.");
  if (parent.getIsTranslationsEngineSupported?.() === false) throw new Error("This Mac can't run Firefox's translations.");
  if (!/^https?:/.test(browser?.currentURI?.spec ?? "") || parent.isFullPageTranslationsRestrictedForPage?.(browser)) throw new Error("This page can't be translated.");
  return parent.getTranslationsActor(browser);
}

export const LimaTranslate = {
  languageName,

  /** What the page is in and what it would become: { from, to, fromName,
   * toName, translated, foreign, supported }, or null for a page that
   * can't be translated. */
  async state(browser) {
    let actor;
    try { actor = actorFor(browser); } catch { return null; }
    const tags = await actor.getLangTags().catch(() => null);
    if (!tags?.docLangTag) return null;
    const preferred = (() => { try { return lazy.TranslationsParent.getPreferredLanguages?.() ?? []; } catch { return []; } })();
    const to = tags.userLangTag ?? preferred.find(tag => base(tag) !== base(tags.docLangTag)) ?? null;
    const translated = !!actor.languageState?.requestedLanguagePair;
    return { from: tags.docLangTag, to, fromName: languageName(tags.docLangTag), toName: to ? languageName(to) : null, translated,
      foreign: !!to && base(to) !== base(tags.docLangTag), supported: tags.isDocLangTagSupported !== false };
  },

  /** Translates the page in `win`'s current tab into your language. */
  async translate(win) {
    const browser = win.gBrowser.selectedBrowser;
    const actor = actorFor(browser);
    const state = await this.state(browser);
    if (!state) throw new Error("Lima couldn't tell what language this page is in.");
    if (state.translated) return { notice: `Already translated into ${state.toName ?? "your language"}`, undo: () => actor.restorePage() };
    if (!state.foreign) return { notice: `This page is already in ${state.fromName}` };
    if (!state.supported) throw new Error(`Translating from ${state.fromName} isn't available yet.`);
    await actor.translate({ sourceLanguage: state.from, targetLanguage: state.to }, false);
    return { notice: `Translating from ${state.fromName} into ${state.toName}, on this Mac`, undo: () => this.restore(win) };
  },

  /** The page as it was written (a reload). */
  restore(win) {
    const actor = actorFor(win.gBrowser.selectedBrowser);
    if (!actor.languageState?.requestedLanguagePair) return false;
    actor.restorePage();
    return true;
  },

  /** True when the page in `browser` is translated now. */
  translated(browser) {
    try { return !!actorFor(browser).languageState?.requestedLanguagePair; } catch { return false; }
  },
};

