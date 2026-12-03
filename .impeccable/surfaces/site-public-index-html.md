---
version: 2
slug: "site-public-index-html"
primary_target: "site/public/index.html"
related_targets: ["site/public","site/help","site/legal","site/nginx.conf"]
---

# lima.liamhosfeld.com

Mode: Persuade for the landing and download pages; Read for /help and /legal. Static HTML and CSS, one small script, plus llms.txt, robots.txt, sitemap.xml and a 404.

Audience: Mac users choosing a browser, including Zen and Arc users. Job: understand in one viewport that Lima is a calm Mac browser built on Zen that keeps tabs in order, then download. Proof: HTML recreations of real Lima surfaces with sample data, labelled as such. No testimonials, no invented numbers. Lima 6 has no built-in AI: never show agents, workspaces, Studio, dictation or activity reports.

Constraints: strict CSP (self-only scripts, styles and images; no style attributes in markup; no remote fonts), system type, light and dark from the theme.css token names, Reduce Motion, phone width without horizontal scroll.

## Direction contract

THESIS: The page is quiet and the product is the picture. A left-aligned headline over a full-width recreation of Lima's window: the sidebar (Essentials, a pinned tab, a folder with a rule dot, the Tabs header with the broom and Clear All, temporary tabs) beside a page whose toolbar takes the page's colour.

OWN-WORLD: Lima's own chrome tokens: white page, #f2f3f5 sidebar, graphite ink, hairlines instead of cards, 8 px rows, 12 px sheets, 14 px panels. The muted lime (--signal) appears only while a Lima feature acts: the broom working, the folder-rule dot, the kept-tab lock and Undo.

STORY: Tabs (Clear All, Cleanup, Folder Rules), ⌘K, the Notebook, Browsing Rewind, the browser basics ledger, MCP on your terms, privacy, questions, download.

SIGNATURE INTERACTION: In the hero window, the broom gathers related tabs into a named group and Clear All sweeps temporary tabs, each reporting in Lima's one toast with Undo. Motion uses Lima's named moves (sweep 220 ms, return 200 ms); under Reduce Motion rows crossfade.

FINISH: screenshots in light and dark at desktop and narrow widths; `python3 site/check_links.py` passes.
