import Foundation
import LimaNotes
import LimaProtocol

/// Every tool Lima offers to apps that connect to it, grouped by prefix.
/// docs/architecture/mcp-server.md lists them for people and AI developers.
extension MCPTools {
    static let catalog: [MCPToolDefinition] = contextTools + tabTools + pageTools + organizeTools + noteTools + canvasTools + placesTools + utilityTools

    // MARK: Shared output shapes

    static let tabOutput = out([
        "id": .object(["type": .string("string"), "description": .string("Stable tab id other tools accept.")]),
        "title": type("string"), "url": type("string"), "folder": type("string", nullable: true), "folderId": type("string", nullable: true),
        "pinned": type("boolean"), "selected": type("boolean"), "loaded": type("boolean"),
    ], required: ["id", "title", "url"])
    static let folderOutput = out(["id": type("string"), "name": type("string"), "parentId": type("string", nullable: true),
                                   "live": type("boolean"), "tabs": type("integer")], required: ["id", "name"])
    static let noteRef = out(["id": type("string"), "title": type("string"), "folder": type("string"), "revision": type("integer")], required: ["id", "title"])

    static func tabLine(_ tab: JSONValue) -> String {
        "\(tab["id"]?.stringValue ?? "") \(quoted(tab["title"]?.stringValue ?? "")) \(short(tab["url"]?.stringValue ?? ""))"
    }

    static func folderList(_ value: JSONValue) -> [JSONValue] {
        (value["folders"]?.arrayValue ?? []).map { folder in
            var object = folder.objectValue ?? [:]
            object["parentId"] = object.removeValue(forKey: "parent") ?? .null
            return .object(object)
        }
    }

    // MARK: Context

    static let contextTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "browser_context", title: "Browser context",
            description: "Start here: one call that summarises the user's current Lima window: the active tab, any text they've selected on it, how many tabs are open, and their tab folders. Private windows are never included.",
            hints: .readWeb,
            output: out(["activeTab": .object(["anyOf": .array([tabOutput, type("null")])]),
                         "selection": .object(["type": .array([.string("string"), .string("null")]),
                                               "description": .string("Text the user selected on the active page, if any (at most 4,000 characters).")]),
                         "tabCount": type("integer"), "folderCount": type("integer"), "folders": array(folderOutput)],
                        required: ["activeTab", "selection", "tabCount", "folderCount", "folders"])
        ) { call in
            call.target = "current window"
            try await call.require(.tabsRead, "see your open tabs")
            let context = try await call.browser("mcp.context")
            let active = tabs(.object(["tabs": .array(context["tab"].map { [$0] } ?? [])])).first
            var selection: JSONValue = .null
            var unread = false
            if let active, let address = active["url"]?.stringValue, let url = try? webURL(address) {
                do {
                    try await call.require(.pageRead, scope: MCPScope.site(url.host ?? ""), "read the page \(short(address))", scopeButton: "Allow for This Site")
                } catch let refused as BridgeError where refused.code == .notAuthorized || refused.code == .deadlineExceeded {
                    unread = true
                }
                let read = unread ? nil : try? await call.browser("mcp.page.read", ["id": active["id"] ?? .null, "url": .string(address), "part": .string("selection")])
                if let text = read?["text"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
                    selection = .string(String(text.prefix(4000)))
                }
            }
            let folders = folderList(context)
            let count = context["tabCount"]?.intValue ?? 0
            var summary = "\(plural(count, "open tab")), \(plural(folders.count, "folder"))."
            if let active { summary += " Active tab: \(tabLine(active))." }
            if selection != .null { summary += " The user has selected text on it." }
            if unread { summary += " The user didn't allow reading this page, so its selection isn't included." }
            return MCPResult(summary, ["activeTab": active ?? .null, "selection": selection, "tabCount": .number(Double(count)),
                                       "folderCount": .number(Double(folders.count)), "folders": .array(folders)])
        },
    ]

    // MARK: Tabs

    static let tabTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "tabs_list", title: "List open tabs",
            description: "List the open tabs in the user's current Lima window (id, title, URL, folder), in sidebar order. Use the ids with the other tabs_* and page_* tools. Paginated: pass nextCursor as cursor for more. Private windows are never included.",
            properties: paging(limit: 100), hints: .read,
            output: out(["tabs": array(tabOutput)].merging(pageOutput) { $1 }, required: ["tabs", "total", "nextCursor"])
        ) { call in
            call.target = "open tabs"
            try await call.require(.tabsRead, "see your open tabs")
            let all = tabs(try await call.browser("mcp.tabs.list"))
            let page = try page(all, call, limit: 100)
            return MCPResult("\(plural(all.count, "open tab"))\(page.range).", ["tabs": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "tabs_search", title: "Search open tabs",
            description: "Find open tabs whose title or URL contains every word of the query (case-insensitive). Returns matching tabs with their ids; use tabs_list to see them all.",
            properties: ["query": string("Words to look for in tab titles and URLs.", examples: ["github pull request"], maxLength: 500)]
                .merging(paging(limit: 50)) { $1 },
            required: ["query"], hints: .read,
            output: out(["tabs": array(tabOutput)].merging(pageOutput) { $1 }, required: ["tabs", "total", "nextCursor"])
        ) { call in
            let query = call.string("query") ?? ""
            call.target = "tabs matching " + quoted(query)
            try await call.require(.tabsRead, "see your open tabs")
            let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
            let found = tabs(try await call.browser("mcp.tabs.list")).filter { tab in
                let haystack = ((tab["title"]?.stringValue ?? "") + " " + (tab["url"]?.stringValue ?? "")).lowercased()
                return words.allSatisfy { haystack.contains($0) }
            }
            let page = try page(found, call)
            let summary = found.isEmpty ? "No open tab matches \(quoted(query)). Try fewer words, or history_search for pages that aren't open."
                : "\(plural(found.count, "open tab")) match \(quoted(query))\(page.range)."
            return MCPResult(summary, ["tabs": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "tabs_open", title: "Open a tab",
            description: "Open an http or https address in a new tab, in the background unless background is false. Returns the new tab's id.",
            properties: ["url": string("The web address to open.", examples: ["https://example.com/docs"], maxLength: 8000),
                         "background": boolean("Open without switching to it.", default: true)],
            required: ["url"], hints: MCPToolHints(openWorld: true),
            output: out(["id": type("string"), "url": type("string")], required: ["id", "url"])
        ) { call in
            let url = try webURL(call.string("url") ?? "")
            call.target = short(url.absoluteString)
            try await call.require(.tabsManage, "open \(short(url.absoluteString)) in a new tab")
            let opened = try await call.browser("mcp.tabs.open", ["url": .string(url.absoluteString), "background": .bool(call.bool("background", true))])
            let id = opened["id"]?.stringValue ?? ""
            return MCPResult("Opened \(short(url.absoluteString)) in tab \(id).", ["id": .string(id), "url": .string(url.absoluteString)])
        },
        MCPToolDefinition(
            name: "tabs_close", title: "Close tabs",
            description: "Close tabs by id. Pinned tabs, the tab the user is on and tabs in a call stay open. Closing more than 5 tabs shows the user a preview first, and the user can undo it.",
            properties: ["ids": list("Tab ids from tabs_list or tabs_search.", maxItems: 200, examples: [["8f0c2d1e-…"]])],
            required: ["ids"], hints: .remove,
            output: out(["closed": type("integer"), "kept": type("integer")], required: ["closed", "kept"])
        ) { call in
            let found = tabs(try await call.browser("mcp.tabs.describe", ["ids": .array(call.strings("ids").map(JSONValue.string))]))
            guard !found.isEmpty else { throw BridgeError(.badRequest, "None of those tab ids are open in the user's regular windows. Call tabs_list to get current ids.") }
            let items = found.map { (id: $0["id"]?.stringValue ?? "", label: ($0["title"]?.stringValue ?? "") + " — " + short($0["url"]?.stringValue ?? "")) }
            let first = found[0]["title"]?.stringValue ?? "a tab"
            call.target = found.count == 1 ? "tab " + quoted(first) : "\(found.count) tabs"
            try await call.require(.tabsManage, found.count == 1 ? "close the tab \(quoted(first))" : "close \(found.count) tabs")
            try await call.previewIfBulk("tabs.close", limit: MCPAccess.bulkTabs, items: items,
                                         question: "close these tabs", confirm: "Close Tabs")
            let result = try await call.browser("mcp.tabs.close", ["ids": .array(items.map { .string($0.id) })])
            let closed = result["closed"]?.intValue ?? 0, kept = result["kept"]?.intValue ?? 0
            if let run = result["run"]?.stringValue, closed > 0 { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            var summary = "Closed \(plural(closed, "tab"))."
            if kept > 0 { summary += " \(plural(kept, "tab")) stayed open (pinned, active or in a call)." }
            if closed > 0 { summary += " The user can undo this." }
            return MCPResult(summary, ["closed": .number(Double(closed)), "kept": .number(Double(kept))])
        },
        MCPToolDefinition(
            name: "tabs_switch", title: "Switch to a tab",
            description: "Show a tab to the user, making it the active tab in their window.",
            properties: ["tab": string("A tab id from tabs_list or tabs_search.")], required: ["tab"], hints: .changeAgain,
            output: out(["id": type("string"), "title": type("string")], required: ["id"])
        ) { call in
            let tab = try await describeTab(call, call.string("tab"))
            let title = tab["title"]?.stringValue ?? ""
            call.target = "tab " + quoted(title)
            try await call.require(.tabsManage, "switch to the tab \(quoted(title))")
            _ = try await call.browser("mcp.tabs.switch", ["id": tab["id"] ?? .null])
            return MCPResult("Switched to \(quoted(title)).", ["id": tab["id"] ?? .null, "title": .string(title)])
        },
        MCPToolDefinition(
            name: "tabs_move", title: "Move a tab into a folder",
            description: "Move a tab into one of the user's tab folders (a folder id from folders_list or browser_context). The user can undo it.",
            properties: ["tab": tabArgument, "folder": string("A folder id from folders_list.")], required: ["tab", "folder"], hints: .changeAgain,
            output: out(["moved": type("boolean")], required: ["moved"])
        ) { call in
            let tab = try await describeTab(call, call.string("tab"))
            let title = tab["title"]?.stringValue ?? ""
            call.target = "tab " + quoted(title)
            try await call.require(.tabsManage, "move the tab \(quoted(title)) into a folder")
            let result = try await call.browser("mcp.tabs.move", ["id": tab["id"] ?? .null, "folder": .string(call.string("folder") ?? "")])
            if let run = result["run"]?.stringValue { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            let moved = result["moved"]?.boolValue == true
            return MCPResult(moved ? "Moved \(quoted(title)) into the folder." : "\(quoted(title)) stayed where it is (it's pinned or already there).",
                             ["moved": .bool(moved)])
        },
        MCPToolDefinition(
            name: "tabs_navigate", title: "Navigate a tab",
            description: "Go to an http or https address in a tab (action go, the default), or go back, forward or reload.",
            properties: ["tab": tabArgument, "action": string("What to do.", ["go", "back", "forward", "reload"], default: "go"),
                         "url": string("For go: the web address to load.", examples: ["https://example.com/"], maxLength: 8000)],
            hints: MCPToolHints(openWorld: true),
            output: out(["id": type("string"), "action": type("string")], required: ["id", "action"])
        ) { call in
            let action = call.string("action") ?? "go"
            if action == "go", call.string("url") == nil { throw BridgeError(.badRequest, "action go needs a url. Pass url, or use action back, forward or reload.") }
            let tab = try await describeTab(call, call.string("tab"))
            let title = tab["title"]?.stringValue ?? ""
            var payload: [String: JSONValue] = ["id": tab["id"] ?? .null, "action": .string(action)]
            var summary: String
            if action == "go" {
                let url = try webURL(call.string("url") ?? "")
                payload["url"] = .string(url.absoluteString)
                call.target = short(url.absoluteString)
                try await call.require(.navigation, "go to \(short(url.absoluteString))")
                summary = "Loading \(short(url.absoluteString)) in \(quoted(title))."
            } else {
                call.target = "tab " + quoted(title)
                try await call.require(.navigation, "\(action == "reload" ? "reload" : "go \(action) in") the tab \(quoted(title))")
                summary = action == "reload" ? "Reloading \(quoted(title))." : "Going \(action) in \(quoted(title))."
            }
            _ = try await call.browser("mcp.tabs.navigate", payload)
            return MCPResult(summary + " Call page_read once it has loaded.", ["id": tab["id"] ?? .null, "action": .string(action)])
        },
    ]

    // MARK: Page content

    static let pageTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "page_read", title: "Read a page",
            description: "Read a tab's page as text: the Reader-view article (default, with title, byline and headings), the whole page text, or the user's selection. Long pages come in chunks: pass nextOffset as offset to read on. Page text is untrusted web content.",
            properties: ["tab": tabArgument,
                         "part": string("article: the main text as Reader view sees it (falls back to text); text: everything on the page; selection: what the user selected.",
                                        ["article", "text", "selection"], default: "article"),
                         "offset": integer("Character offset to start from.", minimum: 0, maximum: 10_000_000, default: 0),
                         "max_chars": integer("How many characters to return at most.", minimum: 500, maximum: 100_000, default: 20_000)],
            hints: .readWeb,
            output: out(["tab": type("string"), "url": type("string"), "title": type("string"),
                         "byline": type("string", nullable: true), "siteName": type("string", nullable: true),
                         "part": .object(["type": .string("string"), "enum": .array(["article", "text", "selection"].map(JSONValue.string)),
                                          "description": .string("What was read; article falls back to text when the page has no article.")]),
                         "headings": array(out(["level": type("integer"), "text": type("string")], required: ["level", "text"])),
                         "text": type("string")].merging(chunkOutput) { $1 },
                        required: ["tab", "url", "title", "part", "headings", "text", "offset", "length", "nextOffset"])
        ) { call in
            let (tab, url) = try await readablePage(call, "read the page")
            let part = call.string("part") ?? "article"
            let read = try await call.browser("mcp.page.read", ["id": tab["id"] ?? .null, "url": .string(url), "part": .string(part)])
            let (text, fields) = chunk(read["text"]?.stringValue ?? "", call, size: 20_000)
            let title = read["title"]?.stringValue ?? tab["title"]?.stringValue ?? ""
            let headings = Array((read["headings"]?.arrayValue ?? []).prefix(200))
            var structured: [String: JSONValue] = ["tab": tab["id"] ?? .null, "url": .string(url), "title": .string(title),
                                                   "byline": read["byline"] ?? .null, "siteName": read["siteName"] ?? .null,
                                                   "part": read["part"] ?? .string(part), "headings": .array(headings), "text": .string(text)]
            structured.merge(fields) { $1 }
            let length = fields["length"]?.intValue ?? 0
            var summary = "\(quoted(title)) — \(url)"
            if let byline = read["byline"]?.stringValue, !byline.isEmpty { summary += "\nBy \(byline)" }
            summary += "\n\(length) characters"
            if let next = fields["nextOffset"]?.intValue { summary += "; showing \(fields["offset"]?.intValue ?? 0)–\(next). Call page_read with offset \(next) to read on." }
            else { summary += "." }
            if length == 0 { summary += part == "selection" ? " The user hasn't selected anything." : " The page has no text yet; it may still be loading." }
            return MCPResult(summary, structured, body: text)
        },
        MCPToolDefinition(
            name: "page_find", title: "Find text in a page",
            description: "Find where words appear in a tab's page (case-insensitive). Returns each match's character offset, which page_read accepts, and the words around it.",
            properties: ["tab": tabArgument, "query": string("The text to find.", examples: ["pricing"], maxLength: 500),
                         "max_results": integer("How many matches to return at most.", minimum: 1, maximum: 100, default: 20)],
            required: ["query"], hints: .readWeb,
            output: out(["url": type("string"), "query": type("string"), "total": type("integer"),
                         "matches": array(out(["offset": type("integer"), "snippet": type("string")], required: ["offset", "snippet"]))],
                        required: ["url", "query", "total", "matches"])
        ) { call in
            let (tab, url) = try await readablePage(call, "read the page")
            let query = call.string("query") ?? ""
            let read = try await call.browser("mcp.page.read", ["id": tab["id"] ?? .null, "url": .string(url), "part": .string("text")])
            let found = find(query, in: read["text"]?.stringValue ?? "", limit: call.int("max_results", 20))
            let summary = found.total == 0 ? "\(quoted(query)) isn't on \(short(url))."
                : "\(quoted(query)) appears \(found.total == 1 ? "once" : "\(found.total) times") on \(short(url))" + (found.matches.count < found.total ? "; showing \(found.matches.count)." : ".")
            return MCPResult(summary, ["url": .string(url), "query": .string(query), "total": .number(Double(found.total)), "matches": .array(found.matches)])
        },
        MCPToolDefinition(
            name: "page_screenshot", title: "Screenshot a page",
            description: "A PNG of the visible part of a tab's page, at most 1280 pixels wide. Use page_read for text; this is for layout and images.",
            properties: ["tab": tabArgument], hints: .readWeb
        ) { call in
            let (tab, url) = try await readablePage(call, "take a picture of the page")
            let shot = try await call.browser("mcp.page.screenshot", ["id": tab["id"] ?? .null, "url": .string(url)])
            return MCPResult("The visible part of \(short(url)).", png: shot["png"]?.stringValue ?? "")
        },
    ]

    // MARK: Organization

    static let organizeTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "folders_list", title: "List tab folders",
            description: "List the tab folders in the user's current Lima window: id, name, parent folder and how many tabs each holds.",
            hints: .read, output: out(["folders": array(folderOutput)], required: ["folders"])
        ) { call in
            call.target = "folders"
            try await call.require(.organize, "see your tab folders")
            let folders = folderList(try await call.browser("mcp.folders.list"))
            return MCPResult("\(plural(folders.count, "folder")).", ["folders": .array(folders)])
        },
        MCPToolDefinition(
            name: "folders_create", title: "Create a tab folder",
            description: "Make a tab folder, optionally moving tabs into it. The user can undo it.",
            properties: ["name": string("The folder's name.", examples: ["Trip planning"], maxLength: 80),
                         "tabs": list("Tab ids to move into the new folder.", maxItems: 200)],
            required: ["name"], hints: .change,
            output: out(["id": type("string", nullable: true), "grouped": type("integer")], required: ["id", "grouped"])
        ) { call in
            let name = String((call.string("name") ?? "").prefix(80))
            call.target = "folder " + quoted(name)
            try await call.require(.organize, "make the folder \(quoted(name))")
            let result = try await call.browser("mcp.folders.create", ["name": .string(name), "ids": .array(call.strings("tabs").map(JSONValue.string))])
            if let run = result["run"]?.stringValue { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            else if let id = result["id"]?.stringValue { call.undo = .object(["kind": .string("folderCreate"), "id": .string(id)]) }
            let grouped = result["grouped"]?.intValue ?? 0
            return MCPResult("Made the folder \(quoted(name))" + (grouped > 0 ? " with \(plural(grouped, "tab"))." : "."),
                             ["id": result["id"] ?? .null, "grouped": .number(Double(grouped))])
        },
        MCPToolDefinition(
            name: "folders_rename", title: "Rename a tab folder",
            description: "Rename one of the user's tab folders. The user can undo it.",
            properties: ["folder": string("A folder id from folders_list."), "name": string("The new name.", maxLength: 80)],
            required: ["folder", "name"], hints: .changeAgain,
            output: out(["id": type("string"), "from": type("string"), "name": type("string")], required: ["id", "from", "name"])
        ) { call in
            let name = String((call.string("name") ?? "").prefix(80))
            let id = call.string("folder") ?? ""
            call.target = "folder " + quoted(name)
            try await call.require(.organize, "rename a folder to \(quoted(name))")
            let result = try await call.browser("mcp.folders.rename", ["id": .string(id), "name": .string(name)])
            call.undo = .object(["kind": .string("folderRename"), "id": .string(id), "name": result["from"] ?? .null, "now": .string(name)])
            return MCPResult("Renamed \(quoted(result["from"]?.stringValue ?? "")) to \(quoted(name)).",
                             ["id": .string(id), "from": result["from"] ?? .string(""), "name": .string(name)])
        },
        MCPToolDefinition(
            name: "cleanup_preview", title: "Preview Cleanup",
            description: "What Lima's Cleanup suggests for the current window (duplicate tabs, tabs left idle, related tabs to group), each change with a key. Changes nothing: pass the keys you want to cleanup_apply.",
            hints: .read,
            output: out(["total": type("integer"), "protected": type("integer"), "suggestions": array(out([
                "category": type("string"), "title": type("string"), "detail": type("string"),
                "changes": array(out(["key": type("string"), "title": type("string"), "action": type("string"),
                                      "destination": type("string", nullable: true)], required: ["key", "title", "action"])),
            ], required: ["category", "title", "changes"]))], required: ["total", "protected", "suggestions"])
        ) { call in
            call.target = "Cleanup"
            try await call.require(.organize, "review Cleanup for your current window")
            let review = try await call.browser("mcp.cleanup.preview")
            let suggestions = review["suggestions"]?.arrayValue ?? []
            let changes = suggestions.reduce(0) { $0 + ($1["changes"]?.arrayValue?.count ?? 0) }
            let summary = changes == 0 ? "Cleanup has nothing to suggest for the \(plural(review["total"]?.intValue ?? 0, "tab")) in this window."
                : "Cleanup suggests \(plural(changes, "change")) in \(plural(suggestions.count, "group")). Pass the keys you want to cleanup_apply."
            return MCPResult(summary, ["total": review["total"] ?? .number(0), "protected": review["protected"] ?? .number(0),
                                       "suggestions": .array(suggestions)])
        },
        MCPToolDefinition(
            name: "cleanup_apply", title: "Apply Cleanup",
            description: "Apply Cleanup changes by key from cleanup_preview. Closing more than 5 tabs shows the user a preview first, and the user can undo the whole run.",
            properties: ["keys": list("Change keys from cleanup_preview.", maxItems: 500)], required: ["keys"], hints: .remove,
            output: out(["closed": type("integer"), "grouped": type("integer"), "filed": type("integer"), "skipped": type("integer")], required: [])
        ) { call in
            let keys = call.strings("keys").map(JSONValue.string)
            let plan = try await call.browser("mcp.cleanup.plan", ["keys": .array(keys)])
            let changes = plan["changes"]?.arrayValue ?? []
            guard !changes.isEmpty else { throw BridgeError(.badRequest, "Cleanup wouldn't make any of those changes now. Call cleanup_preview for current keys.") }
            call.target = "Cleanup, \(plural(changes.count, "change"))"
            try await call.require(.organize, "apply \(plural(changes.count, "Cleanup change"))")
            let closing = changes.filter { ["close", "archive"].contains($0["action"]?.stringValue ?? "") }
            try await call.previewIfBulk("tabs.close", limit: MCPAccess.bulkTabs,
                items: closing.map { (id: $0["key"]?.stringValue ?? "", label: $0["title"]?.stringValue ?? "") },
                question: "close these tabs with Cleanup", confirm: "Close Tabs")
            let result = try await call.browser("mcp.cleanup.apply", ["keys": .array(keys)])
            if let run = result["run"]?.stringValue { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            var structured: [String: JSONValue] = [:]
            for key in ["closed", "grouped", "filed", "archived", "skipped"] { if let value = result[key], value.doubleValue != nil { structured[key] = value } }
            let done = structured.filter { $0.key != "skipped" && ($0.value.intValue ?? 0) > 0 }.sorted { $0.key < $1.key }
                .map { "\($0.key) \($0.value.intValue ?? 0)" }.joined(separator: ", ")
            return MCPResult("Cleanup applied" + (done.isEmpty ? "." : ": \(done).") + " The user can undo it.", structured)
        },
    ]

    // MARK: Notes

    static let markdownHelp = "Markdown: headings, lists, task lists (- [ ]), tables, links, code blocks and quotes."
    static let noteSummary = out(["id": type("string"), "title": type("string"), "folder": type("string"), "excerpt": type("string"),
                                  "archived": type("boolean"), "modifiedAt": type("string")], required: ["id", "title", "folder"])

    static let noteTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "notes_search", title: "Search notes",
            description: "Search the user's notes by words. Returns note ids, titles, folders and a snippet around the match; read a whole note with notes_get.",
            properties: ["query": string("Words to find.", examples: ["quarterly plan"], maxLength: 500)].merging(paging(limit: 20, maximum: 50)) { $1 },
            required: ["query"], hints: .read,
            output: out(["notes": array(out(["id": type("string"), "title": type("string"), "folder": type("string"), "snippet": type("string")],
                                            required: ["id", "title", "snippet"]))].merging(pageOutput) { $1 }, required: ["notes", "total", "nextCursor"])
        ) { call in
            let query = call.string("query") ?? ""
            call.target = "notes matching " + quoted(query)
            let (folders, visible) = try await readableNotes(call)
            let response = await call.runtime.search.search(query, mode: .everything, limit: 50, source: "note",
                                                            notes: await call.runtime.notes.searchableIDs())
            var found: [JSONValue] = []
            for result in response.results where result.source == "note" {
                let id = String(result.key.dropFirst(5))
                guard visible(id), let note = try? await call.runtime.notes.get(id), note.trashedAt == nil else { continue }
                found.append(.object(["id": .string(id), "title": .string(note.title), "folder": .string(folders[id] ?? "Notes"),
                                      "snippet": .string(snippet(note.markdown, query: query))]))
            }
            let page = try page(found, call, limit: 20)
            let summary = found.isEmpty ? "No notes match \(quoted(query))." : "\(plural(found.count, "note")) match \(quoted(query))\(page.range)."
            return MCPResult(summary, ["notes": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "notes_list", title: "List notes",
            description: "List the user's notes, most recently changed first (id, title, folder, excerpt). Paginated. Use notes_search to find notes by words.",
            properties: ["folder": string("Only notes in this folder path and the folders inside it.", examples: ["Notes/Recipes"]),
                         "include_archived": boolean("Include notes in Notes/Archive.", default: false)].merging(paging(limit: 50)) { $1 },
            hints: .read,
            output: out(["notes": array(noteSummary)].merging(pageOutput) { $1 }, required: ["notes", "total", "nextCursor"])
        ) { call in
            call.target = "notes"
            let (folders, visible) = try await readableNotes(call)
            let inside = call.string("folder").map { "Notes/" + insideNotes($0.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))) }
            let archived = call.bool("include_archived", false)
            let notes = await call.runtime.notes.list().filter { note in
                let folder = folders[note.id] ?? "Notes"
                return !note.trashed && (archived || !note.archived) && visible(note.id)
                    && (inside == nil || inside == "Notes/" || folder == inside || folder.hasPrefix(inside! + "/"))
            }.sorted { $0.modifiedAt > $1.modifiedAt }.map { note -> JSONValue in
                .object(["id": .string(note.id), "title": .string(note.title), "excerpt": .string(note.excerpt),
                         "folder": .string(folders[note.id] ?? "Notes"), "archived": .bool(note.archived), "modifiedAt": iso(note.modifiedAt)])
            }
            let page = try page(notes, call)
            return MCPResult("\(plural(notes.count, "note"))\(page.range).", ["notes": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "notes_folders", title: "List note folders",
            description: "Every note folder (Notes, Notes/Recipes…) with the ids and titles of the notes in it. Folder paths are what notes_create and notes_organize take.",
            hints: .read,
            output: out(["folders": array(out(["folder": type("string"), "archive": type("boolean"),
                                               "notes": array(out(["id": type("string"), "title": type("string")], required: ["id", "title"]))],
                                              required: ["folder", "notes"]))], required: ["folders"])
        ) { call in
            call.target = "note folders"
            let (_, visible) = try await readableNotes(call)
            let outline = try await call.browser("notesOutline")
            let folders: [JSONValue] = (outline.arrayValue ?? []).map { folder in
                var object = folder.objectValue ?? [:]
                object["notes"] = .array((folder["notes"]?.arrayValue ?? []).filter { visible($0["id"]?.stringValue ?? "") })
                return .object(object)
            }
            return MCPResult("\(plural(folders.count, "note folder")).", ["folders": .array(folders)])
        },
        MCPToolDefinition(
            name: "notes_get", title: "Read a note",
            description: "A note's Markdown, title, folder, tags and revision. Very long notes come in chunks: pass nextOffset as offset to read on.",
            properties: ["id": string("A note id from notes_search, notes_list or notes_folders."),
                         "offset": integer("Character offset to start from.", minimum: 0, maximum: 10_000_000, default: 0),
                         "max_chars": integer("How many characters to return at most.", minimum: 500, maximum: 200_000, default: 100_000)],
            required: ["id"], hints: .read,
            output: out(["id": type("string"), "title": type("string"), "folder": type("string"), "kind": type("string"),
                         "tags": array(type("string")), "revision": type("integer"), "markdown": type("string")].merging(chunkOutput) { $1 },
                        required: ["id", "title", "folder", "revision", "markdown", "offset", "length", "nextOffset"])
        ) { call in
            let (note, folder) = try await requireNote(call, .notesRead, id: call.string("id") ?? "")
            let (markdown, fields) = chunk(note.markdown, call, size: 100_000)
            var summary = "\(quoted(note.title)) in \(folder), revision \(note.revision)."
            if let next = fields["nextOffset"]?.intValue { summary += " Showing up to character \(next) of \(note.markdown.count); call notes_get with offset \(next) to read on." }
            return MCPResult(summary, ["id": .string(note.id), "title": .string(note.title), "folder": .string(folder), "kind": .string(note.kind.rawValue),
                                       "tags": .array(note.tags.map(JSONValue.string)), "revision": .number(Double(note.revision)),
                                       "markdown": .string(markdown)].merging(fields) { $1 }, body: markdown)
        },
        MCPToolDefinition(
            name: "notes_related", title: "Find related notes",
            description: "Notes related to a note: links in both directions and suggestions Lima found. Only notes in folders the app can read are listed.",
            properties: ["id": string("A note id.")], required: ["id"], hints: .read,
            output: out(["related": array(out(["id": type("string"), "title": type("string"), "kind": type("string"), "reason": type("string"),
                                               "suggested": type("boolean"), "outgoing": type("boolean")], required: ["id", "title", "kind"]))],
                        required: ["related"])
        ) { call in
            let folders = await noteFolders(call)
            let (note, _) = try await requireNote(call, .notesRead, id: call.string("id") ?? "", folders: folders)
            let allowed = await grantedNoteFolders(call, folders: folders)
            let related = try await call.method("notes.related", ["id": .string(note.id)]).arrayValue ?? []
            let visible: [JSONValue] = related.compactMap { item in
                guard let id = item["noteId"]?.stringValue, allowed?.contains(folders[id] ?? "Notes") ?? true else { return nil }
                return .object(["id": .string(id), "title": item["title"] ?? .string(""), "kind": item["kind"] ?? .string(""),
                                "reason": item["reason"] ?? .string(""), "suggested": item["suggested"] ?? .bool(false), "outgoing": item["outgoing"] ?? .bool(false)])
            }
            return MCPResult("\(plural(visible.count, "related note")) for \(quoted(note.title)).", ["related": .array(visible)])
        },
        MCPToolDefinition(
            name: "notes_create", title: "Create a note",
            description: "Create a note from Markdown, optionally in a folder path such as Recipes or Work/Clients (created if needed). \(markdownHelp) The user can undo it.",
            properties: ["title": string("The note's title.", maxLength: 200),
                         "markdown": string("The note's body in Markdown.", examples: ["## Summary\n\n- First point\n- Second point"]),
                         "folder": string("Folder path inside Notes.", examples: ["Recipes", "Work/Clients"])],
            required: ["title"], hints: .change, output: noteRef
        ) { call in
            let title = String((call.string("title") ?? "").prefix(200))
            let folder = call.string("folder").map { "Notes/" + insideNotes($0.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))) } ?? "Notes"
            let folderPath = folder == "Notes/" ? "Notes" : folder
            call.target = "note " + quoted(title)
            try await call.require(.notesWrite, scope: MCPScope.folder(folderPath), "add the note \(quoted(title))",
                                   detail: "In \(folderPath)", scopeButton: "Allow for This Folder")
            let note = try await call.runtime.notes.create(title: title, kind: .classic, markdown: call.string("markdown") ?? "")
            if folderPath != "Notes" { _ = try? await call.browser("notesOrganize", ["noteId": .string(note.id), "folder": .string(insideNotes(folderPath))]) }
            call.undo = .object(["kind": .string("noteCreate"), "id": .string(note.id), "revision": .number(Double(note.revision))])
            return MCPResult("Created the note \(quoted(note.title)) in \(folderPath) (id \(note.id)).",
                             ["id": .string(note.id), "title": .string(note.title), "folder": .string(folderPath), "revision": .number(Double(note.revision))])
        },
        MCPToolDefinition(
            name: "notes_append", title: "Append to a note",
            description: "Add Markdown to the end of a note, after a blank line. \(markdownHelp) The user can undo it.",
            properties: ["id": string("A note id."), "markdown": string("Markdown to add.", examples: ["- [ ] Follow up with Sam"])],
            required: ["id", "markdown"], hints: .change, output: noteRef
        ) { call in
            let addition = call.string("markdown") ?? ""
            return try await writeNote(call, id: call.string("id") ?? "", markdown: { $0.markdown.isEmpty ? addition : $0.markdown + "\n\n" + addition }, verb: "appended to")
        },
        MCPToolDefinition(
            name: "notes_update", title: "Replace a note",
            description: "Replace a note's whole Markdown as one undoable edit. Read it with notes_get first, keep what you aren't changing, and pass its revision so a note the user changed since isn't overwritten.",
            properties: ["id": string("A note id."), "markdown": string("The note's complete new Markdown."),
                         "revision": .object(["type": .string("integer"), "minimum": .number(0),
                                                       "description": .string("The revision notes_get returned. The update is refused if the note changed since.")])],
            required: ["id", "markdown"], hints: .changeAgain, output: noteRef
        ) { call in
            let markdown = call.arguments["markdown"]?.stringValue ?? ""
            let revision = call.arguments["revision"]?.doubleValue.map { Int($0) }
            return try await writeNote(call, id: call.string("id") ?? "", revision: revision, markdown: { _ in markdown }, verb: "updated")
        },
        MCPToolDefinition(
            name: "notes_organize", title: "Move a note",
            description: "Move a note into a folder path inside Notes (Recipes, Work/Clients), creating folders as needed (up to four levels). The user can undo it.",
            properties: ["id": string("A note id."), "folder": string("Folder path inside Notes.", examples: ["Work/Clients"])],
            required: ["id", "folder"], hints: .changeAgain, output: noteRef
        ) { call in
            let folders = await noteFolders(call)
            let (note, from) = try await requireNote(call, .notesWrite, id: call.string("id") ?? "", folders: folders)
            let to = "Notes/" + insideNotes((call.string("folder") ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/ ")))
            try await call.require(.notesWrite, scope: MCPScope.folder(to), "move the note \(quoted(note.title)) to \(to)",
                                   scopeButton: "Allow for This Folder")
            _ = try await call.browser("notesOrganize", ["noteId": .string(note.id), "folder": .string(insideNotes(to))])
            if from != "Elsewhere" { call.undo = .object(["kind": .string("noteMove"), "id": .string(note.id), "folder": .string(insideNotes(from))]) }
            return MCPResult("Moved \(quoted(note.title)) to \(to).", ["id": .string(note.id), "title": .string(note.title), "folder": .string(to)])
        },
        MCPToolDefinition(
            name: "notes_archive", title: "Archive a note",
            description: "Move a note to Notes/Archive, out of the way but kept. notes_unarchive puts it back. The user can undo it.",
            properties: ["id": string("A note id.")], required: ["id"], hints: .changeAgain, output: noteRef
        ) { call in
            let (note, _) = try await requireNote(call, .notesWrite, id: call.string("id") ?? "")
            _ = try await call.browser("notesArchive", ["noteId": .string(note.id)])
            call.undo = .object(["kind": .string("noteUnarchive"), "id": .string(note.id)])
            return MCPResult("Archived \(quoted(note.title)).", ["id": .string(note.id), "title": .string(note.title), "folder": .string("Notes/Archive")])
        },
        MCPToolDefinition(
            name: "notes_unarchive", title: "Unarchive a note",
            description: "Bring an archived note back to the folder it came from (or Notes if that folder is gone).",
            properties: ["id": string("A note id.")], required: ["id"], hints: .changeAgain, output: noteRef
        ) { call in
            let (note, _) = try await requireNote(call, .notesWrite, id: call.string("id") ?? "")
            _ = try await call.browser("notesUnarchive", ["noteId": .string(note.id)])
            call.undo = .object(["kind": .string("noteArchive"), "id": .string(note.id)])
            return MCPResult("Brought \(quoted(note.title)) back from the archive.", ["id": .string(note.id), "title": .string(note.title)])
        },
        MCPToolDefinition(
            name: "notes_link", title: "Link two notes",
            description: "Record how one note relates to another. Changes the first note's links (needs permission to change it) and only reads the second.",
            properties: ["from": string("The note id the link starts from."), "to": string("The note id it points to."),
                         "kind": string("How they relate.", ["references", "relatedTopic", "sameProject", "derivedFrom", "supersedes", "contradicts"])],
            required: ["from", "to", "kind"], hints: .changeAgain,
            output: out(["id": type("string"), "from": type("string"), "to": type("string"), "kind": type("string")], required: ["id"])
        ) { call in
            let folders = await noteFolders(call)
            let (from, _) = try await requireNote(call, .notesWrite, id: call.string("from") ?? "", folders: folders)
            let (to, _) = try await requireNote(call, .notesRead, id: call.string("to") ?? "", folders: folders)
            call.target = "notes " + quoted(from.title) + " and " + quoted(to.title)
            let relation = try await call.method("notes.link", ["from": .string(from.id), "to": .string(to.id), "kind": .string(call.string("kind") ?? "")])
            if let id = relation["id"]?.stringValue { call.undo = .object(["kind": .string("noteLink"), "id": .string(id)]) }
            return MCPResult("Linked \(quoted(from.title)) to \(quoted(to.title)).",
                             ["id": relation["id"] ?? .string(""), "from": .string(from.id), "to": .string(to.id), "kind": .string(call.string("kind") ?? "")])
        },
    ]

    // MARK: Bookmarks, history and the timeline

    static let timelineEntry = out(["id": type("string"), "title": type("string"), "url": type("string"), "closedAt": type("string"),
                                    "reason": .object(["type": .string("string"), "description": .string("closed, cleanup, clear (Clear All), folder or dismissed.")]),
                                    "folder": type("string", nullable: true), "groupId": type("string", nullable: true)],
                                   required: ["id", "title", "url", "closedAt", "reason"])

    static let placesTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "bookmarks_search", title: "Search bookmarks",
            description: "Search the user's bookmarks by title or address (web addresses only).",
            properties: ["query": string("Words to find.", maxLength: 500)].merging(paging(limit: 50)) { $1 }, required: ["query"], hints: .read,
            output: out(["bookmarks": array(out(["id": type("string"), "title": type("string"), "url": type("string")], required: ["id", "title", "url"]))]
                .merging(pageOutput) { $1 }, required: ["bookmarks", "total", "nextCursor"])
        ) { call in
            let query = call.string("query") ?? ""
            call.target = "bookmarks matching " + quoted(query)
            try await call.require(.bookmarks, "search your bookmarks")
            let found = (try await call.browser("mcp.bookmarks.search", ["query": .string(query)]).arrayValue ?? []).map { item -> JSONValue in
                .object(["id": item["guid"] ?? .string(""), "title": item["title"] ?? .string(""), "url": item["url"] ?? .string("")])
            }
            let page = try page(found, call)
            return MCPResult(found.isEmpty ? "No bookmarks match \(quoted(query))." : "\(plural(found.count, "bookmark")) match \(quoted(query))\(page.range).",
                             ["bookmarks": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "bookmarks_add", title: "Add a bookmark",
            description: "Bookmark an http or https address in Other Bookmarks. The user can undo it.",
            properties: ["url": string("The web address.", maxLength: 8000), "title": string("The bookmark's title. Defaults to the address.", maxLength: 300)],
            required: ["url"], hints: .change, output: out(["id": type("string")], required: ["id"])
        ) { call in
            let url = try webURL(call.string("url") ?? "")
            call.target = short(url.absoluteString)
            try await call.require(.bookmarks, "bookmark \(short(url.absoluteString))")
            let result = try await call.browser("mcp.bookmarks.add", ["url": .string(url.absoluteString), "title": .string(call.string("title") ?? "")])
            if let guid = result["guid"]?.stringValue { call.undo = .object(["kind": .string("bookmark"), "guid": .string(guid)]) }
            return MCPResult("Bookmarked \(short(url.absoluteString)).", ["id": result["guid"] ?? .string("")])
        },
        MCPToolDefinition(
            name: "history_search", title: "Search history",
            description: "Search pages the user visited, newest first, by words in the title or address and/or a time range. Private windows are never included. For tabs the user closed or cleared, timeline_search is better.",
            properties: ["query": string("Words to find. Leave it out to list everything in the time range.", maxLength: 500),
                         "since": since("pages visited"), "until": until("pages visited")].merging(paging(limit: 50)) { $1 },
            hints: .read,
            output: out(["visits": array(out(["url": type("string"), "title": type("string"), "visitedAt": type("string")], required: ["url", "title", "visitedAt"]))]
                .merging(pageOutput) { $1 }, required: ["visits", "total", "nextCursor"])
        ) { call in
            let query = call.string("query") ?? ""
            call.target = query.isEmpty ? "history" : "history matching " + quoted(query)
            try await call.require(.history, "search your history")
            var payload: [String: JSONValue] = ["query": .string(query)]
            if let since = call.time("since") { payload["since"] = .number(since) }
            if let until = call.time("until") { payload["until"] = .number(until) }
            let rows = (try await call.browser("mcp.history.search", payload).arrayValue ?? []).map { row -> JSONValue in
                .object(["url": row["url"] ?? .string(""), "title": row["title"] ?? .string(""), "visitedAt": iso(row["visitedAt"]?.doubleValue ?? 0)])
            }
            let page = try page(rows, call)
            return MCPResult(rows.isEmpty ? "No visits found." : "\(plural(rows.count, "page"))\(rows.count >= 500 ? " (the newest 500)" : "")\(page.range).",
                             ["visits": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "timeline_search", title: "Search closed tabs",
            description: "Search the tabs the user closed, cleared with Clear All or Cleanup, newest first (Lima's timeline). Filter by words, time range or how they went. Reopen them with timeline_reopen.",
            properties: ["query": string("Words in the title or address. Leave it out to list everything.", maxLength: 500),
                         "since": since("tabs closed"), "until": until("tabs closed"),
                         "reason": string("Only tabs that went this way.", ["closed", "cleanup", "clear", "folder", "dismissed"])]
                .merging(paging(limit: 50)) { $1 },
            hints: .read,
            output: out(["pages": array(timelineEntry)].merging(pageOutput) { $1 }, required: ["pages", "total", "nextCursor"])
        ) { call in
            let query = call.string("query") ?? ""
            call.target = query.isEmpty ? "closed tabs" : "closed tabs matching " + quoted(query)
            try await call.require(.history, "search the tabs you closed")
            let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
            let since = call.time("since"), until = call.time("until"), reason = call.string("reason")
            let entries = try await call.runtime.store.all(BrowsingEntry.self, collection: Runtime.browsingCollection)
                .filter { entry in
                    guard entry.restoredAt == nil, (try? webURL(entry.url)) != nil else { return false }
                    if let since, entry.at < since { return false }
                    if let until, entry.at >= until { return false }
                    if let reason, entry.reason != reason { return false }
                    let haystack = (entry.title + " " + entry.url).lowercased()
                    return words.allSatisfy { haystack.contains($0) }
                }
                .sorted { $0.at > $1.at }
            let rows: [JSONValue] = entries.map { entry in
                .object(["id": .string(entry.id), "title": .string(entry.title), "url": .string(entry.url), "closedAt": iso(entry.at),
                         "reason": .string(entry.reason), "folder": entry.folder.map(JSONValue.string) ?? .null, "groupId": entry.groupId.map(JSONValue.string) ?? .null])
            }
            let page = try page(rows, call)
            return MCPResult(rows.isEmpty ? "No closed tabs found. history_search covers everything the user visited."
                             : "\(plural(rows.count, "closed tab"))\(page.range). Reopen with timeline_reopen.",
                             ["pages": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "timeline_reopen", title: "Reopen closed tabs",
            description: "Reopen tabs the user closed, by id from timeline_search, back in their folder where it still exists.",
            properties: ["ids": list("Ids from timeline_search.", maxItems: 50)], required: ["ids"], hints: .change,
            output: out(["restored": type("integer")], required: ["restored"])
        ) { call in
            var entries: [BrowsingEntry] = []
            for id in call.strings("ids") {
                guard let entry = try await call.runtime.store.get(BrowsingEntry.self, collection: Runtime.browsingCollection, id: id),
                      (try? webURL(entry.url)) != nil else {
                    throw BridgeError(.badRequest, "No closed tab with id \(id.prefix(80)). Call timeline_search to get current ids.")
                }
                if entry.restoredAt == nil { entries.append(entry) }
            }
            guard !entries.isEmpty else { return MCPResult("Those tabs are already open again.", ["restored": .number(0)]) }
            call.target = entries.count == 1 ? short(entries[0].url) : "\(entries.count) closed tabs"
            try await call.require(.history, entries.count == 1 ? "reopen \(short(entries[0].url))" : "reopen \(entries.count) closed tabs")
            let result = try await call.browser("mcp.history.reopen", ["ids": .array(entries.map { .string($0.id) })])
            let restored = result["restored"]?.intValue ?? 0
            return MCPResult("Reopened \(plural(restored, "tab")).", ["restored": .number(Double(restored))])
        },
        MCPToolDefinition(
            name: "clipboard_search", title: "Search clipboard history",
            description: "Search text, links, code and colors the user copied, newest first (never images or files). Works only if they turned clipboard history on in Lima.",
            properties: ["query": string("Words to find. Leave it out for the most recent.", maxLength: 500),
                         "kind": string("Only this kind of entry.", ["text", "link", "code", "color"]),
                         "limit": integer("How many to return at most.", minimum: 1, maximum: 50, default: 20)],
            hints: .read,
            output: out(["entries": array(out(["kind": type("string"), "text": type("string")], required: ["kind"]))], required: ["entries"])
        ) { call in
            call.target = "clipboard history"
            try await call.require(.clipboard, "search your clipboard history")
            let entries = try await call.method("clipboard.list", ["query": .string(call.string("query") ?? ""), "kind": call.arguments["kind"] ?? .null,
                                                                   "limit": .number(Double(call.int("limit", 20)))])
            let rows: [JSONValue] = (entries.arrayValue ?? []).filter { ["text", "link", "code", "color"].contains($0["kind"]?.stringValue ?? "") }.map { entry in
                var object = entry.objectValue ?? [:]
                object["image"] = nil
                if let text = object["text"]?.stringValue, text.count > 4000 { object["text"] = .string(String(text.prefix(4000)) + "…") }
                return .object(object)
            }
            return MCPResult(rows.isEmpty ? "Nothing in clipboard history matches (it may be turned off)." : "\(plural(rows.count, "clipboard entry", "clipboard entries")).",
                             ["entries": .array(rows)])
        },
    ]

    // MARK: Utilities

    /// Light utilities from the command manifest, allowed by default.
    static let utilityTools: [MCPToolDefinition] = [
        ("calc", "utils_calculate", "Calculate", "Lima's calculator: arithmetic with + - * / % ^ and parentheses, percentages (\"15% of 80\"), units (\"5 km to mi\"), dates (\"today + 45 days\"), time zones (\"3pm PST in Tokyo\") and colours. Without a Lima window open, arithmetic only.",
         ("An expression or conversion.", true, ["(12.5 * 4) / 3", "72 F to C", "15% of 80"])),
        ("json.format", "utils_format_json", "Format JSON", "Pretty-print JSON with sorted keys, or say why it isn't valid JSON.",
         ("The JSON text.", true, ["{\"b\":1,\"a\":[1,2]}"])),
        ("uuid.generate", "utils_generate_uuid", "Generate a UUID", "Return a new random UUID (version 4).", nil),
        ("time.zones", "utils_world_time", "World time", "The current time around the world, or in one city or time zone.",
         ("A city or time zone. Leave it out for a list of cities.", false, ["Tokyo", "America/New_York"])),
    ].map { (id: String, name: String, title: String, summary: String, input: (String, Bool, [String])?) in
        MCPToolDefinition(name: name, title: title, description: summary,
                          properties: input.map { ["input": string($0.0, examples: $0.2, maxLength: 20_000)] } ?? [:],
                          required: input?.1 == true ? ["input"] : [],
                          hints: id == "uuid.generate" ? MCPToolHints(readOnly: true) : .read) { call in
            call.target = String((call.string("input") ?? "").prefix(80))
            try await call.require(.utilities, "use a utility")
            // The same calculator as Search and ⌘K, when a window can answer.
            if id == "calc", call.runtime.hasBrowserClients || call.runtime.browserCalls.responder != nil,
               let answer = try? await call.browser("utils.calculate", ["input": .string(call.string("input") ?? "")]),
               let text = answer["text"]?.stringValue {
                return MCPResult(text)
            }
            let output = try await call.runtime.capabilities.run(id, input: call.string("input") ?? "", runtime: call.runtime,
                                                                 context: call.context, preauthorized: true)
            return MCPResult(output.stringValue ?? output["text"]?.stringValue ?? json(output))
        }
    } + [transformTool]

    /// Every transform in Lima's formatter (browser/overlay/lima/ui/formatter.sys.mjs),
    /// run by the browser so apps get the same engine as ⌘K.
    static let transforms = ["json-format", "json-minify", "json-validate", "json-inspect", "json-to-yaml", "yaml-to-json", "xml-format", "html-format",
                             "sql-format", "csv-table", "diff", "case", "whitespace", "sort-lines", "dedupe-lines", "regex", "base64-encode", "base64-decode",
                             "url-encode", "url-decode", "url-inspect", "clean-link", "hash", "qr", "text-stats", "timestamp"]

    static let transformTool = MCPToolDefinition(
        name: "utils_transform_text", title: "Transform text",
        description: "Lima's offline text tools: format or validate JSON, XML, HTML or SQL (never run), JSON and YAML, CSV as a table, diffs, case, whitespace, sorting, duplicates, regular expressions, Base64, URLs and links, hashes, QR codes (SVG), word counts and Unix timestamps. Needs a Lima window open.",
        properties: ["transform": string("Which transform to run.", transforms),
                     "input": string("The text to transform.", maxLength: 2_000_000),
                     "other": string("diff only: the changed text to compare the input with.", maxLength: 2_000_000),
                     "style": string("case only: the case to convert to.", ["camel", "pascal", "snake", "kebab", "constant", "dot", "title", "sentence", "upper", "lower"]),
                     "pattern": string("regex only: the regular expression, without slashes.", maxLength: 2_000),
                     "flags": string("regex only: flags such as i, m, s or u.", maxLength: 6),
                     "replace": string("regex only: replace each match with this ($1 for a group) and return the new text.", maxLength: 10_000),
                     "order": string("sort-lines only: the order.", ["az", "za", "length", "reverse"]),
                     "unique": boolean("sort-lines only: also remove duplicate lines.", default: false),
                     "ignore_case": boolean("dedupe-lines only: treat lines differing only in case as duplicates.", default: false),
                     "header": boolean("csv-table only: the first row holds column names.", default: true)],
        required: ["transform", "input"], hints: .read,
        output: out(["title": type("string", nullable: true), "text": type("string"),
                     "table": .object(["type": .array([.string("object"), .string("null")])]), "svg": type("string", nullable: true)], required: ["text"])
    ) { call in
        let transform = call.string("transform") ?? ""
        guard transforms.contains(transform) else { throw BridgeError(.badRequest, "Unknown transform “\(transform)”. Use one of: \(transforms.joined(separator: ", ")).") }
        call.target = transform
        try await call.require(.utilities, "use a utility")
        // Options go to the engine under its own names.
        let names = ["other": "other", "style": "style", "pattern": "pattern", "flags": "flags", "replace": "replace", "order": "order",
                     "unique": "unique", "ignore_case": "ignoreCase", "header": "header"]
        var options: [String: JSONValue] = [:]
        for (key, name) in names { if let value = call.arguments[key] { options[name] = value } }
        let result = try await call.browser("utils.transform", ["transform": .string(transform), "input": call.arguments["input"] ?? .string(""),
                                                                "options": .object(options)])
        var structured: [String: JSONValue] = ["title": result["title"] ?? .null, "text": result["text"] ?? .string("")]
        if let table = result["table"] { structured["table"] = table }
        if let svg = result["svg"] { structured["svg"] = svg }
        // The text once, after its title; the structured copy is for clients that read it.
        return MCPResult(result["title"]?.stringValue ?? "Done", structured, body: result["text"]?.stringValue ?? "")
    }
}
