# On-device learning (LimaLearning)

Settings → Privacy & Security → **On-device learning** → **Learn from how I organize**. Off until you turn it on. Lima has no generative AI, cloud models or agents; this is optional on-device learning.

## What it is

`native/Sources/LimaLearning` holds small, readable, non-generative models: tables of associations (context → label → weight). They're trained on this Mac from explicit actions only, kept in the encrypted store (`learning/model`, sealed like every other record) and never leave the Mac. Nothing in them is a neural network that writes text; every association can be shown in words, forgotten on its own, or rolled back.

| Model | Learns from | Context → label | Half-life | Used for |
|---|---|---|---|---|
| `placement` | Filing a tab into a folder by hand (drag, Move to Folder, ⌘K); moving a tab Cleanup filed elsewhere (correction); undoing a Cleanup that filed by it (correction) | `site:host`, `word:stem` (title), `path:stem` (address) → folder id | 120 days | The broom files loose tabs into your folders |
| `search` | Choosing a result in Search | query words → result key | 90 days | Results you pick rise (`log(1+w) × 6`, the same scale as before) |
| `command` | Running a command from ⌘K | typed text → command id | 60 days | Commands you choose rise (at most +30 points) |
| `revisit` | Coming back to a tab you'd left for 10 minutes or more | `site:host` → `revisit` | 21 days | Adaptive unloading: which loose tab unloads first |
| `noteFolder` | Moving a note into a Notebook folder | note words → folder path | 180 days | "Move to Finance?" under a note |
| `noteTag` | Adding a tag to a note | note words → tag | 180 days | "+ #money" beside the tag field |
| `session` | Bringing pages back from Browsing Rewind | `site:host` → `restored` | 45 days | "Sites you often bring back" on Rewind sessions |
| `miniMode` | Choosing Keep, or Quick on a Kept page, in Mini Lima (1.0); putting a Quick page away with Esc (0.25); Quick on a page Lima kept is a correction. Keeping by itself (typing, media, a download) teaches nothing | `app:bundleId`, `site:host` → `kept` or `quick` | 60 days | Mini Lima opens a page Kept, saying why ("you usually keep pages from Slack"), when it's sure: 1.8 evidence and 70% |
| `routing` | A Glance you opened yourself (not a page's pop-up), read 5 seconds or more and closed → `glance`; a Glance opened as a full tab, or Mini Lima's Open in Lima → `tab` (a correction from where it was); Keep or a Save in Mini Lima → `mini` | `site:host` → `glance`, `mini` or `tab` | 90 days | The learned chip in the address field asks "Glance?" or "Mini Lima?" on that site's tabs (1.8 evidence and 65%) |

Every weight halves over its model's half-life unless you act on it again, and is forgotten below 0.02. At most 4,000 contexts per model; the weakest go first.

## Rules it keeps

- **Opt-in.** While off, the runtime refuses to learn (`learning.record` returns `{ learned: false }`) and every prediction is empty. Turning it off keeps what was learned (unused); Reset deletes it.
- **Explicit rules win.** Cleanup applies Folder Rules first; learned placements are tried only for tabs no rule took (`learnedFilings` in `ui/learning.sys.mjs`).
- **Never destructive.** Learning only ranks and places. It never closes, deletes, archives or creates anything; it never files into a live folder or makes a new folder; adaptive unloading only ever makes a tab wait *longer* than your setting (up to twice), and only for loose tabs.
- **Confidence fallback.** A placement needs at least 0.9 evidence (one filing of the same site, or two shared title words) and 60% of all evidence (`confidence = best / (total + 0.5)`). Below either, Cleanup uses its rules alone. Note folders need 1.2 and 55%; tags 1.2 and 30% each.
- **Private windows never contribute.** `LimaLearning.sys.mjs` drops every record and query from a private window, and `LimaParent` refuses `learning.*` from Lima pages in private windows.
- **Only Lima's own windows.** `SecurityPolicy` keeps every `learning.*` method away from apps connected over MCP and from Shortcuts. Forget and Undo come from Settings and from Today's "What Lima learned" card (through the browser, never a page's own bridge call); Reset only from Settings.
- **Event-driven.** No timers, no daemon. Each record is one of your actions; each prediction is asked for by Cleanup, the unload check you set, ⌘K, a note or Rewind opening. Inference is a table lookup (microseconds). Nothing runs while Lima is closed.
- **Suggestions, not moves.** Where links open (`LimaRouting.sys.mjs`) only ever asks: the container chip in the address field shows "Glance?", "Mini Lima?" or a folder ("Cooking?", from `placement`, for a loose tab with no container to suggest). Choosing it moves the page, with Undo in the toast; **Not for This Site** stops it asking (`lima.routing.dismissed`). Containers keep their own suggestion, which comes first. Mini Lima's `miniMode` only ever opens a page *Kept* (it never opens one Quick against a Kept setting, because Quick can put a page away), and the Keep button says it was learned.
- **Rollback.** The last 300 actions are journalled with the exact change each made; `learning.rollback` takes back the newest (or one by id), as far as decay hasn't already.

## Hybrid search

Notes are searched three ways and merged by reciprocal rank fusion (`SearchIndex.query`, k = 60):

1. **BM25** over SQLite FTS5 (`porter unicode61`, prefixes 2 and 3), in memory, title 6× body.
2. **Trigrams** (FTS5 `trigram`) for words inside words and one-slip typos, when BM25 finds fewer than the limit.
3. **Meaning**: `SentenceEncoder` joins a centred average of NaturalLanguage word embeddings (title and the start of the note; weight 0.65) with the centred sentence embedding of the title (0.35), and compares by cosine (floor 0.25 for Search, `SearchIndex.Fusion.standard`; it was 0.3 until the evaluation harness showed 0.25 finds twice as many notes by meaning with nothing unrelated added).

A word match keeps its BM25 relevance (×1.15 when meaning agrees); documents only the fallbacks or meaning find rank below every word match. History uses the word model the same way from the browser: `search.related` returns words near yours in meaning, and pages whose titles have them join below every direct match, labelled "Similar meaning".

The models load only when Search opens (`search.prepare`), make vectors for notes in the background a few milliseconds at a time (up to two seconds, about 800 notes), and are released with every vector 45 seconds after their last use. Measured: loading both models adds about 4 MB of footprint (the model files are mapped, not copied); a query over 1,000 notes with vectors made takes well under 50 ms (`hybridSearchStaysUnderFiftyMilliseconds`). Until the models are ready, Search is exactly as before.

While the models are loaded, a note's **Related** list also suggests up to three notes alike in meaning (cosine ≥ 0.45, "similar in meaning"), as suggestions you accept or dismiss like the others. Cleanup's grouping by meaning (TabSimilarity) uses the same NaturalLanguage models.

## The snapshot (for Settings and the website)

`learning.snapshot` (browser only) returns a small, honest, read-only picture. The website's "Lima learning" story should visualise this shape, not invent one:

```json
{
  "version": 1,
  "enabled": true,
  "models": [
    {
      "id": "placement",
      "title": "Where you file tabs",
      "associations": 5,
      "labels": 1,
      "actions": 5,
      "halfLifeDays": 120,
      "items": [
        { "model": "placement", "context": "site:allrecipes.com", "label": "<folder id>",
          "from": "allrecipes.com", "to": "Cooking", "strength": 0.39, "actions": 1 }
      ]
    }
  ],
  "totals": { "associations": 5, "taught": 1, "corrected": 0, "journal": 1 },
  "recent": [ { "id": 1, "at": 1796000000000, "kind": "taught", "model": "placement", "summary": "Filed “Chicken Pasta Bake” in Cooking" } ],
  "corrections": [ { "id": 3, "at": 1796000100000, "kind": "corrected", "model": "placement", "summary": "Moved “Trip itinerary” to Travel instead of Work" } ]
}
```

- `models` always lists all nine, in the order above; `items` holds the 12 strongest associations of each.
- `strength` is `1 − e^(−weight/2)`, 0–1. `actions` counts your actions behind an item. `learnedAt` and `confirmedAt` (ms) say when your actions first and last taught it, from the journal (null once those actions are older than the journal keeps); Today marks what's new since yesterday by them.
- `recent` and `corrections` list at most 10, newest first. `kind` is `taught` or `corrected`. Each event's `associations` lists (up to twelve) the `{ model, context, label }` it taught, so Today can offer Forget beside it.
- Nothing in it is a page's content: titles appear only in `summary`, as you'd see them in Settings.

## Methods

All browser only (`SecurityPolicy`), never from private windows. Lima pages reach `learning.snapshot`, `learning.forget`, `learning.rollback`, `learning.reset` only from Settings, and `learning.record` only for `noteFiled`, `noteTagged` and `restored`.

| Method | Params | Result |
|---|---|---|
| `learning.snapshot` | — | the snapshot above |
| `learning.setEnabled` | `enabled` | snapshot (chrome only; Settings changes the `lima.learning.enabled` pref, which LimaLearning.sys.mjs syncs) |
| `learning.record` | `kind`: `filed` (`tabs`, `folder`, `folderName`, `wrong?`), `unfiled` (`tabs`, `folder`), `command` (`query`, `id`, `title?`), `revisit` (`url`), `restored` (`urls`), `noteFiled` (`noteId`, `folder`), `noteTagged` (`noteId`, `tag`), `miniMode` (`url`, `mode` `kept`\|`quick`, `app?`, `appName?`, `amount?`, `corrected?`), `routed` (`url`, `to` `glance`\|`mini`\|`tab`, `from?`) | `{ learned, event?, summary? }` |
| `learning.placements` | `tabs` [{ id, url, title }], `folders` [{ id, label }] | `{ tabId: { folder, confidence, evidence, because } }` for confident tabs only |
| `learning.commandBoosts` | `query` | `{ commandId: points }` |
| `learning.miniMode` | `url`, `app?` (bundle id) | `{ mode, confidence, evidence, because: "app"\|"site" }` or null |
| `learning.route` | `url` | `{ to, confidence, evidence }` or null |
| `learning.revisitScores` | `urls` | `{ url: 0–1 }` |
| `learning.sessionRelevance` | `sessions` [{ key, hosts }] | `{ key: 0–1 }` |
| `learning.noteSuggestions` | `noteId`, `folder?` | `{ folder: { name, confidence } \| null, tags: [{ name, confidence }] }` |
| `learning.forget` | `model`, `context`, `label?` (or `model`, `label`) | snapshot |
| `learning.rollback` | `id` or `count` | snapshot |
| `learning.reset` | — | snapshot |
| `search.prepare` | — | `{ ready }`; loads the language models in the background |
| `search.related` | `query` | words near the typed ones in meaning (empty until ready) |

Earlier versions' search selection counts (`settings/search.selections`) move into the `search` model once, without a journal entry, and count only while learning is on.

## Tests

- Swift: `LimaLearningTests` (learning, corrections, decay, rollback, forget and reset, confidence fallback, every use, snapshot shape, saving) `LearningRuntimeTests` (opt-in, kept across restarts, MCP and Shortcuts refused, related notes by meaning) and `HybridSearchTests` (meaning finds what words miss, never outranks a word match, under 50 ms; search learns only while on).
- Node: `browser/tests/learning.test.mjs` (rules win, unloading only waits longer, ⌘K boosts, the readable view, Rewind marks).
- Packaged: `browser/tests/learning.py` — off by default; turned on, the broom groups two recipes, you move one into Cooking with Move to Folder, and the next Cleanup files a similar tab (same words, other site) and a same-site tab into Cooking, leaves unrelated tabs and lets a Folder Rule win; Undo is a correction; search by meaning; chosen results and commands rise; private windows teach nothing; off stops it; Reset forgets.

## Evaluation harness

Learning and search are scored on synthetic sessions, and CI fails when a score drops. Everything is in `browser/tests/eval/` (invented pages on real-looking sites; nothing was recorded from anyone's browsing):

| Corpus | What it holds | Scored by | Measure |
|---|---|---|---|
| `cleanup-sessions.json` | 6 sessions, 93 tabs, each with the group a careful person would make (or none) | `node browser/tests/learning-eval.mjs` | Pairwise precision, recall and F1 of Cleanup's groups: rules alone, with shared words, and with the Mac's model |
| `cleanup-model-scores.json` | TabSimilarity's scores for those tabs, recorded on a Mac | `TabSimilarityTests.cleanupSessionsKeepTheirModelAUC` | ROC AUC: how often a pair that belongs together outscores one that doesn't |
| `search-queries.json` | 42 Search candidates (tabs, bookmarks, history, notes) and 28 graded queries | `learning-eval.mjs` | nDCG@8 (the panel's eight rows) and best answer first |
| `search-notes.json` | 20 notes and 27 graded queries: words, inside words, typos, meaning only, and 5 about nothing in the Notebook | `SearchEvaluation.hybridSearchKeepsItsRelevanceScores` | nDCG@8 by kind, and results for the unrelated queries |
| `placement-sessions.json` | Two filing histories replayed day by day, and 18 new tabs with the folder a person wants, or none | `learnedPlacementsKeepTheirAccuracy` | Precision, coverage, and how often a tab that belongs nowhere is filed |

`baseline.json` holds the floors (`floors` for Node, `native` for Swift) and a tolerance of 0.01. The Node half runs in CI's `lint` job on every change; the Swift half runs in the `native` job, which now also runs when `browser/tests/eval/` changes. The model-dependent native checks skip on a Mac without the English models, and their floors sit a little under this Mac's scores so a runner's older macOS model doesn't fail them.

### Scores (December 4, 2026, this Mac)

| | Before tuning | After |
|---|---|---|
| Cleanup F1, rules alone | 46.8% | 46.8% |
| Cleanup F1, shared words (no model) | 58.9% | **79.3%** |
| Cleanup F1, with the model | 78.8% | 78.8% |
| Model AUC over 675 pairs | 0.850 | 0.850 |
| Search nDCG@8 (panel) | 0.891 | 0.891 |
| Notes nDCG@8, words / inside / typos | 0.943 / 1.000 / 0.945 | same |
| Notes nDCG@8, meaning only | 0.315 | **0.532** |
| Notes nDCG@8, all | 0.691 | **0.780** |
| Unrelated queries: results | 0 | 0 |
| Placements: precision / coverage / filed wrongly | 0.929 / 1.000 / 0.20 | same |

### What was tuned, and what wasn't

- **Meaning floor 0.3 → 0.25** (`SearchIndex.Fusion.standard`). Meaning-only nDCG 0.315 → 0.532 with no results for unrelated queries. 0.2 scored higher still (0.842) but returned results for nonsense queries, so it wasn't taken.
- **Cleanup without the model** (`WORDS_ONLY_THRESHOLDS` in `tab-semantic.sys.mjs`: join 0.25, late join 0.14, words weight 0.9). F1 58.9% → 79.3%. The same values cost 4.5 points with the model, so they apply only when the model's scores are missing; with the model the thresholds stay as they were (the best sweep gained 1.9 points, inside the noise of 6 sessions).
- **Not changed:** fusion k (10–100) and the agreement boost (1.0–1.3) made no difference on this corpus; placement evidence and confidence (0.6–1.2, 0.45–0.7) changed nothing but one probe, which isn't a clear improvement.
- Known weak spots the scores show: "lisbon flights" (the page's title says LIS, not Lisbon) and "ndcg" (no page title has the word) need meaning for history, which the panel only adds as "Similar meaning" rows.

### Running it

```
node browser/tests/learning-eval.mjs                # scores; exits 1 below a floor
node browser/tests/learning-eval.mjs --tune         # sweeps the meaning pass's thresholds
LIMA_EVAL_TUNE=1 swift test --package-path native --filter "hybridSearchKeepsItsRelevanceScores|learnedPlacementsKeepTheirAccuracy"
# After changing similarityText or the sessions, record the model's scores again (on a Mac):
node browser/tests/learning-eval.mjs --write-texts
LIMA_EVAL_RECORD=1 swift test --package-path native --filter cleanupSessionsKeepTheirModelAUC
node browser/tests/learning-eval.mjs --write-baseline   # only for a change that clearly improves a score
```
