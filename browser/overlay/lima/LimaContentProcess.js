/* Loaded into every content process so about:lima resolves there too. */
try {
  ChromeUtils.importESModule("resource://lima/LimaAbout.sys.mjs").registerAboutLima();
} catch (error) {
  dump(`[lima] content-process about:lima registration failed: ${error}\n`);
}

/* resource://lima-ui (Lima's pages, icons and scripts) is content-accessible
 * only where about:lima runs: the privileged-about process. Websites live in
 * other processes, where the same address can't be loaded at all, so no site
 * can probe for Lima or its version. A substitution set here stays in this
 * process (only the parent's are sent to every process). A preallocated
 * process gets its type later, hence process-type-set. */
function limitLimaUI() {
  try {
    if (Services.appinfo.processType === Services.appinfo.PROCESS_TYPE_DEFAULT) return;
    const resource = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
    if (!resource.hasSubstitution("lima-ui")) return;
    const pages = Services.appinfo.remoteType === "privilegedabout";
    resource.setSubstitutionWithFlags("lima-ui", resource.getSubstitution("lima-ui"),
      pages ? Ci.nsISubstitutingProtocolHandler.ALLOW_CONTENT_ACCESS : 0);
  } catch (error) {
    dump(`[lima] lima-ui access: ${error}\n`);
  }
}
limitLimaUI();
try { Services.obs.addObserver(limitLimaUI, "process-type-set"); } catch {}
