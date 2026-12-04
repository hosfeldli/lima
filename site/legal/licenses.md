---
title: Third-Party License Notices
summary: The open-source components inside Lima and the licenses they come under.
---
Lima includes the open-source components below. Each is used under its own license. Firefox's and Zen's notices ship inside Lima.app (open about:license in Lima), the MIT notices of ProseMirror and Yjs head their bundled file, and every notice is in the source repository at github.com/hosfeldli/lima (THIRD_PARTY_NOTICES.md).

| Component | Use in Lima | License |
| --- | --- | --- |
| Lima | The browser and its runtime | MPL-2.0 |
| Zen Browser | The browser Lima is built on | MPL-2.0 |
| Firefox / Gecko | The web engine inside Zen, and the components Firefox bundles | MPL-2.0, with the licenses listed in about:license |
| ProseMirror (prosemirror-model 1.25.13, prosemirror-state 1.4.4, prosemirror-view 1.42.9, prosemirror-transform 1.12.6, prosemirror-commands 1.7.2, prosemirror-keymap 1.2.3, prosemirror-history 1.5.1, prosemirror-inputrules 1.6.0, prosemirror-schema-list 1.6.0, prosemirror-tables 1.8.5, prosemirror-dropcursor 1.8.4, prosemirror-gapcursor 1.4.1) | The Notebook's editor | MIT, © Marijn Haverbeke and others |
| orderedmap 2.1.1, rope-sequence 1.3.4, w3c-keyname 2.2.8 | Used by ProseMirror | MIT, © Marijn Haverbeke and others |
| Yjs 13.6.33, y-prosemirror 1.3.7, y-protocols 1.0.7, lib0 0.2.120, isomorphic.js 0.2.5 | The Notebook's edit history, merging and sync | MIT, © Kevin Jahns and others |
| Unicode emoji data (emoji-test.txt, 2025) | Emoji names in search and Emoji & Symbols | Unicode License v3 |
| Google Workspace CLI, `gws` 0.22.5 (github.com/googleworkspace/cli) | Sign in with Google: reading Gmail and Calendar | Apache-2.0, © Google LLC; its LICENSE ships beside it in Lima.app (Contents/Resources/gws) |
| uBlock Origin 1.77.4, © Raymond Hill and contributors ([source](https://github.com/gorhill/uBlock/tree/1.77.4)) | Built-in ad blocking, shipped unmodified as the Mozilla-signed add-on, with the filter lists it bundles (EasyList and EasyPrivacy, uBlock filters, Peter Lowe's list, the Online Malicious URL Blocklist) under their own licenses | GPL-3.0 |

## GNU General Public License v3 (uBlock Origin)
Lima ships uBlock Origin exactly as its authors release it, as a separate add-on inside Lima.app, and doesn't change it. It is free software under the GNU General Public License, version 3; you can get its complete source for the version Lima ships at github.com/gorhill/uBlock (tag 1.77.4), and the license text at gnu.org/licenses/gpl-3.0. Its filter lists keep their own licenses, listed in each list's header: EasyList and EasyPrivacy under GPL-3.0 or CC BY-SA 3.0, uBlock filters under GPL-3.0, the Online Malicious URL Blocklist under CC0 and MIT, and Peter Lowe's list under its own terms. Lima's own code stays under MPL-2.0.

## Mozilla Public License 2.0
Lima itself is open source under the MPL-2.0, published at github.com/hosfeldli/lima with the pinned Zen version it builds on. Files Lima changes from Zen or Firefox stay under MPL-2.0. The license text is in the repository's LICENSE file and at mozilla.org/MPL/2.0.

## MIT License (ProseMirror, Yjs)
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Apache License 2.0 (gws)
`gws` is used unmodified under the Apache License, Version 2.0 (apache.org/licenses/LICENSE-2.0). Its full license text is in Lima.app at Contents/Resources/gws/LICENSE. It is provided "as is", without warranties or conditions of any kind. It is not an officially supported Google product.

## Trademarks
Firefox, Mozilla, Zen, Apple, iCloud, Google, Claude and Cursor are trademarks of their owners. Lima isn't affiliated with or endorsed by them.

## Change history
- **December 4, 2026 (Lima 6.1).** Added Google's `gws` tool (Apache-2.0) for Sign in with Google.
- **December 4, 2026 (Lima 6.1).** Added Yjs, y-prosemirror and their dependencies for the Notebook's edit history and sync.
- **December 2, 2026 (Lima 6).** Added ProseMirror and its dependencies for the Notebook's new editor. Removed names of integrations Lima no longer has.
- **November 26, 2026.** The previous version, for Lima 5.
