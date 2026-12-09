// A shared note never waits for ever. note-view.js (a module) shows the
// note and marks the page ready; if it hasn't within 5 seconds (its script
// didn't load, or the browser can't run it), say so instead of "Opening the
// note…". A plain script, so it runs even when the module can't.
(function () {
  "use strict";
  var LIMIT_MS = 5000;
  window.setTimeout(function () {
    if (document.documentElement.getAttribute("data-note-ready") === "true") return;
    var target = document.getElementById("note");
    if (!target) return;
    var message = document.createElement("p");
    message.className = "shared-empty";
    message.setAttribute("data-note-failed", "true");
    message.textContent = "This page couldn't open the note. Reload it, or ask for the note as a PDF.";
    target.replaceChildren(message);
  }, LIMIT_MS);
})();
