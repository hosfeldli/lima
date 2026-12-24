// Lima's ad blocking: reports the loads that failed in this frame, so the app can
// count the ones its content rules blocked (BlockedCounter.swift). Runs in its own
// content world; it reads failed loads and changes nothing on the page.
(() => {
  const handler = window.webkit?.messageHandlers?.limaBlocked;
  if (!handler) return;
  let queue = [];
  let timer = 0;
  const flush = () => {
    timer = 0;
    if (queue.length) handler.postMessage(queue.splice(0, queue.length));
  };
  const report = url => {
    if (!url || !/^https?:/.test(url)) return;
    queue.push(url);
    if (!timer) timer = setTimeout(flush, 400);
  };
  window.addEventListener("error", event => {
    const target = event.target;
    if (!target || target === window || !target.tagName) return;
    report(target.currentSrc || target.src || target.href || target.data);
  }, true);
})();
