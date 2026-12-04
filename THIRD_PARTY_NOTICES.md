# Third-party notices

Lima is open source under the [Mozilla Public License 2.0](LICENSE). It includes the components below, each under its own license. The published version of this list is at [lima.liamhosfeld.com/legal/licenses](https://lima.liamhosfeld.com/legal/licenses) (source: [`site/legal/licenses.md`](site/legal/licenses.md)); keep the two in step.

| Component | Version | Where | License |
| --- | --- | --- | --- |
| Zen Browser | Pinned in `browser/lima.lock.json` | The repacked browser | MPL-2.0 |
| Firefox / Gecko | As shipped by that Zen release | The web engine | MPL-2.0, plus the licenses Firefox lists in `about:license` |
| prosemirror-model | 1.25.13 | `browser/overlay/lima/ui/vendor/prosemirror.js` | MIT |
| prosemirror-state | 1.4.4 | same | MIT |
| prosemirror-view | 1.42.9 | same | MIT |
| prosemirror-transform | 1.12.6 | same | MIT |
| prosemirror-commands | 1.7.2 | same | MIT |
| prosemirror-keymap | 1.2.3 | same | MIT |
| prosemirror-history | 1.5.1 | same | MIT |
| prosemirror-inputrules | 1.6.0 | same | MIT |
| prosemirror-schema-list | 1.6.0 | same | MIT |
| prosemirror-tables | 1.8.5 | same | MIT |
| prosemirror-dropcursor | 1.8.4 | same | MIT |
| prosemirror-gapcursor | 1.4.1 | same | MIT |
| orderedmap | 2.1.1 | same | MIT |
| rope-sequence | 1.3.4 | same | MIT |
| w3c-keyname | 2.2.8 | same | MIT |
| yjs | 13.6.33 | same | MIT |
| y-prosemirror | 1.3.7 | same | MIT |
| y-protocols | 1.0.7 | same | MIT |
| lib0 | 0.2.120 | same | MIT |
| isomorphic.js | 0.2.5 | same | MIT |
| Unicode emoji data (`emoji-test.txt`) | 2025-08-04 | `native/Sources/LimaRuntime/Resources/` | [Unicode License v3](https://www.unicode.org/license.txt) |
| uBlock Origin ([source](https://github.com/gorhill/uBlock/tree/1.77.4)) | 1.77.4, pinned with its SHA-256 in `browser/lima.lock.json` | `Contents/Resources/lima-addons/ublock-origin.xpi`, the unmodified Mozilla-signed release | [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html); its bundled filter lists under their own licenses |

ProseMirror and its dependencies are © Marijn Haverbeke and others; Yjs, y-prosemirror, y-protocols, lib0 and isomorphic.js are © Kevin Jahns and others (the Notebook's CRDT). Their full MIT notices head the vendored bundle, which `browser/scripts/vendor_prosemirror.sh` builds from the lockfile in `browser/vendor/prosemirror/` (see [Notes editor](docs/architecture/notes-editor.md)). `browser/vendor-assets.json` pins its digest.

## Apache License 2.0

Google Workspace CLI (`gws`) 0.22.5, https://github.com/googleworkspace/cli, © Google LLC, is shipped unmodified in Lima.app (Contents/Resources/gws, with its LICENSE) under the Apache License, Version 2.0: https://www.apache.org/licenses/LICENSE-2.0

uBlock Origin is © Raymond Hill and contributors and ships unmodified as a separate add-on; Lima drives it only through its documented admin settings (`LimaAdBlock`). Its complete source for the shipped version is at the link above. Its filter lists (EasyList, EasyPrivacy, uBlock filters, Peter Lowe's list, the Online Malicious URL Blocklist) keep the licenses named in each list's header.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
