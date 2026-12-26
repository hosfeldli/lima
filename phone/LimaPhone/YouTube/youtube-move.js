// To another part of YouTube inside the page, as YouTube's own tabs go there, so nothing
// loads again. If YouTube doesn't follow, an ordinary load. In both of Lima's YouTube
// pages: the one that plays and the one beside it (YouTubePlayer).
(() => {
  if (window.__limaGo) return;
  window.__limaGo = path => {
    const to = new URL(path, location.href);
    const shown = () => (document.querySelector(".page-container")?.innerText || "").slice(0, 600);
    const before = shown();
    if (to.pathname + to.search === location.pathname + location.search || !document.querySelector("ytm-app")) {
      location.assign(to.href);
      return "load";
    }
    history.pushState(null, "", to.href);
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    window.scrollTo(0, 0);
    setTimeout(() => {
      // Gone somewhere else meanwhile: leave it.
      if (shown() === before && location.pathname === to.pathname) location.replace(to.href);
    }, 3000);
    return "page";
  };
})();
