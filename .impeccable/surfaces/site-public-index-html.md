---
version: 1
slug: "site-public-index-html"
primary_target: "site/public/index.html"
related_targets: ["site/public","site/help","site/legal","site/nginx.conf"]
---

# lima.liamhosfeld.com

Mode: Persuade for the landing and download pages; Read for /help and /legal. Static HTML and CSS, one small script, plus llms.txt, robots.txt, sitemap.xml and a 404.

Audience: Mac users choosing a browser, including Zen and Arc users. Job: understand in one viewport that Lima is a calm Mac browser built on Zen that keeps tabs in order, then download. Proof: HTML recreations of real Lima surfaces with sample data, labelled as such. No testimonials, no invented numbers. Lima 6 has no built-in AI: never show agents, workspaces, Studio, dictation or activity reports.

Constraints: strict CSP (self-only scripts, styles and images; no style attributes in markup; no remote fonts), system type, light and dark from the theme.css token names, Reduce Motion, phone width without horizontal scroll.

## Direction contract

THESIS: The hero is a messy Lima window you clean up yourself. It refuses the headline-over-screenshot template: the window is the page's first working control, full width, and pressing Clean Up is the moment the visitor understands Lima.

OWN-WORLD: Lima's chrome tokens at page scale: white page, #f2f3f5 sidebar, graphite ink, hairlines instead of cards, 8 px rows, 12 px sheets, 14 px window. The muted lime appears only while Lima acts: the broom working, gathered folder names flashing, Undo, the rule dot. Display type is the system face set heavy and tight.

STORY: Forty tabs → one broom (the demo) → Clear All keeps what you're on → folders and Folder Rules → ⌘K → the Notebook → Browsing Rewind with pictures → calls that work → no built-in AI, MCP on your terms → privacy → download.

FIRST VIEWPORT: "Forty tabs. One broom." left at display scale; right of it one line ("Press Clean Up in the window below. That's Lima.") and Download for Mac. Below, a full-width Lima window (sidebar with ~17 messy temporary tabs including duplicates, blank New Tabs and related sites; the Tabs header with the broom highlighted and Clear All) with a page on the right whose toolbar takes the page colour.

FORM: structure 3 of 7 (interactive chaos to calm), seed:bffddcc30ee7807a. Signature interaction: the broom gathers related tabs into named groups (Lisbon trip, YouTube, GitHub, Cooking: the sample tabs the hero draws), closes duplicates and blanks with Lima's sweep/gather motion (220 ms), reports in the app's own toast wording ("17 tabs in 4 groups · 6 tabs closed", Undo); Clear All sweeps temporary tabs; Undo returns them. Reduce Motion crossfades.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
