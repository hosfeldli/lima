// The feature catalog's search field (/features). Without JavaScript the
// field stays hidden and the whole list shows. Filtering is instant, so it
// has no motion to reduce.
(() => {
  const start = () => {
    const box = document.querySelector("[data-catalog-search]");
    const input = document.getElementById("catalog-filter");
    if (!box || !input) return;
    const status = box.querySelector("[data-status]");
    const empty = document.querySelector("[data-empty]");
    const contents = document.querySelector(".catalog-contents");
    const groups = [...document.querySelectorAll(".catalog-group")].map((section) => ({
      section,
      count: section.querySelector("[data-count]"),
      items: [...section.querySelectorAll("li[data-search]")].map((li) => ({ li, text: li.dataset.search })),
    }));
    const total = groups.reduce((sum, group) => sum + group.items.length, 0);

    const apply = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      let shown = 0;
      for (const group of groups) {
        let inGroup = 0;
        for (const item of group.items) {
          const match = words.every((word) => item.text.includes(word));
          item.li.hidden = !match;
          if (match) inGroup++;
        }
        group.section.hidden = inGroup === 0;
        group.count.textContent = words.length ? `${inGroup} of ${group.items.length}` : String(group.items.length);
        shown += inGroup;
      }
      if (contents) contents.hidden = words.length > 0;
      empty.hidden = shown > 0;
      status.textContent = words.length ? `${shown} of ${total} features` : "";
      const url = new URL(location.href);
      if (words.length) url.searchParams.set("q", input.value.trim());
      else url.searchParams.delete("q");
      history.replaceState(null, "", url);
    };

    input.value = new URLSearchParams(location.search).get("q") || "";
    input.addEventListener("input", apply);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && input.value) {
        input.value = "";
        apply();
      }
    });
    box.hidden = false;
    if (input.value) apply();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
