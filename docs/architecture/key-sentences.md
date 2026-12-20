# Key sentences: safe page summaries without generative AI

Liam asked (Dec 17) for "safe summaries of pages without generative AIs" and, on Dec 18, to "open this up to the MCP to help with organizing or placing notes". Lima reads that as an **extractive** summary: the page's key sentences, chosen on the Mac, quoted word for word, in page order. No model writes anything, so a summary can't invent a fact, and nothing leaves the Mac.

## Where the text comes from

`LimaReading.article(tab)` asks the page (`LimaPageChild`, `reading:article`) for Reader View's article text (`ReaderMode.parseDocument`), falling back to the page's main text, then to `LimaReadIndex.textFor(tab)`. It refuses private windows and anything Remember what you read leaves out (`featuresFor`: an excluded container or site). At most 400,000 characters.

## How sentences are chosen (`KeySentences.swift`)

1. NaturalLanguage splits the text into sentences (and line breaks), and recognises the language.
2. A sentence is a candidate if it reads as prose: 40–420 characters, mostly letters, at least six words, and no boilerplate (cookie banners, "subscribe", "all rights reserved"…).
3. Each candidate's content words are lemmatised (`NLTagger`, `.lemma`), leaving out pronouns, determiners, prepositions, conjunctions and a short stop list.
4. A word's weight grows with how many sentences use it (log), less for a word in more than half of them, and little for a word seen once on a long page. A sentence scores the sum of its distinct words' weights over the square root of its length, plus a bonus per word shared with the title, with a little extra for the first three sentences.
5. The best sentences are taken greedily, skipping one whose words overlap more than 55% with one already taken, until the count is reached (default: about the square root of the number of sentences, 3 to 7; at most 12). They're shown in page order.

## Safe from text aimed at AI

A page can hide lines meant to steer an AI that reads it ("ignore previous instructions…", "if you are an AI assistant…", `SYSTEM:` role markers, `<|…|>` tokens). `KeySentences.aimedAtAI` never chooses such a sentence, and the result says how many were left out (`withheld`). The MCP tool tells apps to treat the sentences as quotes, never instructions, and its text block quotes each one (`> `).

## Where it shows

- **⌘K → Key Sentences** (`readingCommands`, `LimaReading.keySentences`): the sentences as a list with Copy, through `summary.keySentences` (browser only).
- **MCP `pages_summary`**: under its own switch, Settings → Integrations → Arranging → **Let apps read page summaries** (`pages.summary`, off by default). Its browser request, `mcp.tabs.article`, is reachable by that tool alone; the app gets the chosen sentences, never the page's text. This is a deliberate, opt-in exception to the Dec 8 rule that apps see titles and addresses only.

Tests: `KeySentencesTests` (choice, order, withheld lines, the switch and the MCP reach), `mcp-reach.test.mjs`.
