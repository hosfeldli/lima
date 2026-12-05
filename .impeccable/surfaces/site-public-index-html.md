---
version: 1
slug: "site-public-index-html"
primary_target: "site/public/index.html"
related_targets: ["site/public","site/help","site/legal","site/nginx.conf"]
---

# lima.liamhosfeld.com

Mode: Persuade for the landing and download pages; Read for /help and /legal. Static HTML and CSS, one small script, plus llms.txt, robots.txt, sitemap.xml and a 404.

Audience: Mac users choosing a browser, including Zen and Arc users, most of whom have never heard of Lima. Job: know within one viewport what Lima is and what to do next (try the demo, or download), then come away having used it. Proof: a working recreation of Lima's sidebar with sample tabs, labelled as sample, and an honest drawing of learned connections (site and title words joined to a folder, thicker when taught, lit when used), never a model-architecture claim. No testimonials, no invented numbers. Lima 6 has no generative AI: never show agents, chat, workspaces, Studio, dictation or activity reports.

Honesty: learning is optional and off by default, runs only on this Mac, learns only from what you do on purpose (filing by hand), never closes or deletes anything, Folder Rules always win, and Forget, Undo and Reset are there. Cleanup filing for you uses connections; it doesn't add them.

Constraints: strict CSP (self-only scripts, styles and images; no style attributes in markup; no remote fonts), system type, light and dark from Lima's token names, Reduce Motion (every step works, state changes without travel), keyboard and screen reader (live region per step), phone width without horizontal scroll, no libraries.

Why it was replaced: the scroll story put a busy 14-tab window, a dense seven-band drawing and twelve chapters on screen at once and never told the visitor what to do. A five-step demo card followed; the user found it read as a slideshow beside the site and looked AI-made. The page itself is now Lima.

## Direction contract

THESIS: The site is a Lima window. Its sidebar holds the visitor's sample tabs, its page is the site, and each chapter of the page asks for one thing in the sidebar beside it; doing it, or scrolling past (which plays it), unfolds the next. It refuses the demo widget with step dots and Next, and the centred-hero-over-feature-grid page.

OWN-WORLD: Lima's own chrome at true size: a fixed #f2f3f5 sidebar with traffic lights, pinned tabs (Lima, Help, Privacy are real links), the Cooking folder, the Tabs header with the broom and Clear All; a white page under a browser toolbar whose address reads lima.liamhosfeld.com. System type set like an app, not a poster (h1 about 50px, weight 700, -0.02em). Hairlines, no cards. Lime only where Lima acts: the broom at work, Undo, the threads it learned, a thread in use.

STORY: This is Lima, those are your tabs → Clean Up (the broom's pass marks duplicates and blanks, the rest gather; the count rolls 8 → 5) → drag Chicken pasta bake into Cooking (its site and title words lift out of the row into the margin and become threads) → five more tabs: Clean Up decides in the open, one tab at a time: Folder Rules first (kitchenshop.example → Shopping, learning not asked), then clues light in the title, probes run to the clues Lima knows, sparks carry each clue's part to its folder, bars count against the 60% line, and a tab is filed (spring, lime trail) only when one folder clears it (the bake sale stays at 55%) → one is wrong: drag Pasta bake at Taberna into Travel (Cooking loses what it gave, bars swap, new threads draw) → Clear All → ⌘Z brings them back → ⌘T, ⌘K and ⌘L open one Lima Search → open the recipe in Glance; the ad slots close and sparks fly into the shield → Forget a line (the switch and Reset sit beside it) → That's Lima: folder by folder the network lights, the visitor's own ledger counts up, Download. The numbers are LimaLearning's (site 1, title word 0.6; 0.9 evidence and 60% of all of it against 0.5 of doubt; a correction takes 1 from the wrong folder). Then a short "What else is in there", questions, and a close, all on the page's text column.

FIRST VIEWPORT: Left, the full-height Lima sidebar with eight messy tabs and a dark hint "Tidy up" beside the broom, which beckons. Right, under the toolbar, the headline "This is Lima. Those are your tabs." set in the text column with an empty margin to its left, one paragraph with an inline Clean Up button, and Download for Mac. On phones the toolbar is fixed, the hero comes first, then the sidebar sticks under the toolbar while the chapters scroll beneath it.

FORM: seed: none (pinned) — the user: "The interaction must be the site, not a widget on it … The page itself should be Lima", "Prompts are short inline hints placed where the action happens", "Progress is the page itself". Signature interaction: dragging Chicken pasta bake onto Cooking makes four threads draw from the words in the margin into the folder; scrolling past an untouched step makes a ghost cursor do it. Motion grammar: Lima's gather (FLIP rows, 240 ms; crossing rows 340 ms on a raised layer held on linear time), tabs Lima files settle on a damped spring (about 0.6 s) with a lime trail, sweep (Clear All rises as one block), return (Undo, 200 ms), threads draw by stroke-dashoffset, a lime comet runs a thread in use, numbers count with their bars, the toolbar's load bar fills with the story on a spring. Reduce Motion crossfades with no travel and no ghost; every decision lands as its final frame (the meter's last decision and the written list of all five).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
