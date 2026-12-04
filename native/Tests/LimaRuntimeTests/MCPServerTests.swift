import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

private func runtimeWithBrowser() async throws -> (Runtime, FakeBrowser, URL) {
    let (runtime, dir) = try await openRuntime()
    let browser = FakeBrowser()
    browser.install(on: runtime)
    return (runtime, browser, dir)
}

private func structured(_ response: BridgeResponse) -> JSONValue { response.result?["structuredContent"] ?? .null }

@Test func everyToolIsDescribedForModels() throws {
    let prefixes = ["browser", "tabs", "page", "folders", "cleanup", "notes", "canvas", "bookmarks", "history", "timeline", "clipboard", "utils"]
    let names = MCPTools.catalog.map(\.name)
    #expect(Set(names).count == names.count, "tool names are unique")
    for tool in MCPTools.catalog {
        // verb_noun names grouped by prefix.
        #expect(tool.name.range(of: "^[a-z]+(_[a-z]+)+$", options: .regularExpression) != nil, "\(tool.name)")
        #expect(prefixes.contains(String(tool.name.split(separator: "_")[0])), "\(tool.name)")
        // A title, and one to three sentences saying when to use it and what it returns.
        #expect(!tool.title.isEmpty && tool.title.count <= 40, "\(tool.name) title")
        let sentences = tool.description.split(separator: ".").filter { $0.trimmingCharacters(in: .whitespaces).count > 3 }
        #expect((30...420).contains(tool.description.count) && (1...4).contains(sentences.count), "\(tool.name): \(tool.description)")
        // Strict input schemas: every property typed and described, defaults valid.
        let schema = tool.schema
        #expect(schema["inputSchema"]?["additionalProperties"] == .bool(false), "\(tool.name)")
        #expect(Set(tool.required).isSubset(of: Set(tool.properties.keys)), "\(tool.name)")
        for (key, property) in tool.properties {
            #expect(property["description"]?.stringValue?.isEmpty == false, "\(tool.name).\(key) has a description")
            let type = try #require(property["type"]?.stringValue, "\(tool.name).\(key) has a type")
            #expect(["string", "integer", "boolean", "array"].contains(type))
            #expect(key.range(of: "^[a-z]+(_[a-z]+)*$", options: .regularExpression) != nil, "\(tool.name).\(key)")
            if let fallback = property["default"] {
                #expect(MCPTools.validate(.object([key: fallback]), properties: tool.properties, required: []) == nil, "\(tool.name).\(key) default")
                #expect(!tool.required.contains(key), "\(tool.name).\(key) is required and has a default")
            }
            if type == "array" { #expect(["string", "object"].contains(property["items"]?["type"]?.stringValue ?? ""), "\(tool.name).\(key) items") }
        }
        // Annotations say what the tool does.
        let annotations = try #require(schema["annotations"])
        for hint in ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] {
            #expect(annotations[hint]?.boolValue != nil, "\(tool.name) \(hint)")
        }
        #expect(annotations["title"]?.stringValue == tool.title)
        if tool.hints.readOnly { #expect(!tool.hints.destructive, "\(tool.name) can't be read-only and destructive") }
        // Structured output for everything but pictures and utilities.
        if let output = tool.output {
            #expect(output["type"] == .string("object"))
            let properties = output["properties"]?.objectValue ?? [:]
            for key in output["required"]?.arrayValue?.compactMap(\.stringValue) ?? [] { #expect(properties[key] != nil, "\(tool.name) output \(key)") }
        } else {
            #expect(tool.name == "page_screenshot" || tool.name.hasPrefix("utils_"), "\(tool.name) has an output schema")
        }
    }
    // What changes nothing says so; what closes says it's destructive.
    let readOnly = Set(MCPTools.catalog.filter(\.hints.readOnly).map(\.name))
    #expect(readOnly.isSuperset(of: ["browser_context", "tabs_list", "tabs_search", "page_read", "page_find", "folders_list", "cleanup_preview",
                                     "notes_search", "notes_get", "history_search", "timeline_search", "bookmarks_search"]))
    #expect(readOnly.isDisjoint(with: ["notes_create", "notes_update", "canvas_add"]))
    #expect(Set(MCPTools.catalog.filter(\.hints.destructive).map(\.name)) == ["canvas_delete"])
    #expect(MCPTools.tool("page_read")?.hints.openWorld == true && MCPTools.tool("notes_get")?.hints.openWorld == false)
    #expect(Set(names).isSuperset(of: ["browser_context", "tabs_search", "page_find", "timeline_search", "cleanup_preview"]))
}

@Test func datesAndEnumsAreChecked() throws {
    let history = try #require(MCPTools.tool("history_search"))
    let check = { (arguments: [String: JSONValue]) in MCPTools.validate(.object(arguments), properties: history.properties, required: history.required) }
    #expect(check(["since": .string("2026-12-01")]) == nil)
    #expect(check(["since": .string("2026-12-01T09:30:00Z"), "until": .string("2026-12-02T10:00:00.250-05:00")]) == nil)
    #expect(check(["since": .string("last tuesday")])?.contains("ISO 8601") == true)
    #expect(check(["limit": .number(500)]) != nil)
    #expect(check(["query": .string("x"), "bogus": .bool(true)])?.contains("expected") == true)
    let timeline = try #require(MCPTools.tool("timeline_search"))
    #expect(MCPTools.validate(.object(["reason": .string("stolen")]), properties: timeline.properties, required: []) != nil)
    #expect(MCPTools.time("2026-12-01T00:00:00Z") == 1_796_083_200_000)
}

@Test(.timeLimit(.minutes(1))) func resultsCarryStructuredContentAndASummary() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime)
    for capability in [MCPCapability.tabsRead, .pageRead] {
        try await runtime.mcpAccess.grant("test-client", session: app.session, capability, scope: MCPScope.all, duration: .session)
    }
    let (listed, _) = try await app.quiet("tabs_list")
    let tabs = try #require(structured(listed)["tabs"]?.arrayValue)
    #expect(tabs.count == 4 && tabs.allSatisfy { $0["private"] == nil && $0["id"]?.stringValue != "p1" })
    #expect(structured(listed)["total"]?.intValue == 4 && structured(listed)["nextCursor"] == .null)
    #expect(TestApp.text(listed).hasPrefix("4 open tabs."))
    // Pages: a cursor, and a stale one says what to do.
    let (first, _) = try await app.quiet("tabs_list", ["limit": .number(3)])
    #expect(structured(first)["tabs"]?.arrayValue?.count == 3 && structured(first)["nextCursor"] == .string("3"))
    let (rest, _) = try await app.quiet("tabs_list", ["limit": .number(3), "cursor": .string("3")])
    #expect(structured(rest)["tabs"]?.arrayValue?.map { $0["id"] } == [.string("t4")] && structured(rest)["nextCursor"] == .null)
    let (stale, _) = try await app.quiet("tabs_list", ["cursor": .string("99")])
    #expect(stale.error?.code == .badRequest && stale.error?.message.contains("without a cursor") == true)
    // Searching tabs by words in the title or address.
    let (found, _) = try await app.quiet("tabs_search", ["query": .string("github lima")])
    #expect(structured(found)["tabs"]?.arrayValue?.map { $0["id"] } == [.string("t1")])
    // A missing tab says how to get current ids.
    let (missing, _) = try await app.quiet("page_read", ["tab": .string("gone_1")])
    #expect(missing.error?.message == "No tab with id gone_1 in the user's regular Lima windows. Call tabs_list to get current ids.")
    // Page text comes in chunks with the total length.
    browser.pageText = String(repeating: "abcdefghij", count: 3000) + " needle " + String(repeating: "z", count: 100)
    let (chunk, _) = try await app.quiet("page_read", ["tab": .string("t1"), "max_chars": .number(1000)])
    let page = structured(chunk)
    #expect(page["text"]?.stringValue?.count == 1000 && page["length"]?.intValue == 30_108 && page["nextOffset"]?.intValue == 1000)
    #expect(page["url"]?.stringValue == "https://github.com/lima/lima" && page["headings"]?.arrayValue?.count == 1 && page["tab"] == .string("t1"))
    #expect(TestApp.text(chunk).contains("Call page_read with offset 1000"))
    let (end, _) = try await app.quiet("page_read", ["tab": .string("t1"), "offset": .number(30_000), "max_chars": .number(1000)])
    #expect(structured(end)["text"]?.stringValue?.count == 108 && structured(end)["nextOffset"] == .null)
    // Finding text gives offsets page_read accepts.
    let (search, _) = try await app.quiet("page_find", ["tab": .string("t1"), "query": .string("NEEDLE")])
    let match = try #require(structured(search)["matches"]?.arrayValue?.first)
    #expect(structured(search)["total"]?.intValue == 1 && match["offset"]?.intValue == 30_001 && match["snippet"]?.stringValue?.contains("needle") == true)
    // browser_context: one call, the active tab, its selection and folders.
    browser.pageText = "the chosen words"
    let (context, _) = try await app.quiet("browser_context")
    #expect(structured(context)["activeTab"]?["id"] == .string("t1") && structured(context)["selection"] == .string("the chosen words"))
    #expect(structured(context)["tabCount"]?.intValue == 4 && structured(context)["folders"]?.arrayValue?.first?["parentId"] == .null)
    // Utilities stay plain text.
    #expect(TestApp.text(try await app.quiet("utils_calculate", ["input": .string("6*7")]).0) == "42")
}

@Test(.timeLimit(.minutes(1))) func browserContextNeedsTabsAndPageGrants() async throws {
    let (runtime, _, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime, name: "Claude")
    // Not signed off: refused, and the refusal says what and that the user can allow it.
    let (refused, sheet) = try await answering(runtime, "deny") { await app.tool("browser_context") }
    #expect(sheet?["question"]?.stringValue == "Claude wants to use Lima")
    let message = refused.error?.message ?? ""
    #expect(refused.error?.code == .notAuthorized)
    #expect(message == "The user didn't allow you to use Lima. If they want you to, they can connect you in Lima's Settings → Integrations, or allow it when Lima asks again: tell them what you need and try again.", "\(message)")
    // Tabs allowed but the page refused: the context comes back without the selection.
    try await runtime.mcpAccess.grant("claude", session: app.session, .tabsRead, scope: MCPScope.all, duration: .session)
    let (partial, pageSheet) = try await answering(runtime, "deny") { await app.tool("browser_context") }
    #expect(pageSheet?["question"]?.stringValue == "Claude wants to use Lima")
    #expect(partial.ok && structured(partial)["selection"] == .null && TestApp.text(partial).contains("didn't allow reading this page"))
    // The MCP server turns refusals into readable tool errors.
    let text = MCPServer.errorText(BridgeError(.notAuthorized, message))
    #expect(text.hasPrefix("Not allowed: The user didn't allow you to use Lima."))
}

@Test(.timeLimit(.minutes(1))) func notesSearchListAndTimelinePaginateAndFilter() async throws {
    let (runtime, browser, dir) = try await runtimeWithBrowser()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime)
    for capability in [MCPCapability.notesRead, .notesWrite, .history] {
        try await runtime.mcpAccess.grant("test-client", session: app.session, capability, scope: MCPScope.all, duration: .session)
    }
    var ids: [String] = []
    for index in 1...5 {
        ids.append(try await runtime.notes.create(title: "Trip \(index)", kind: .classic, markdown: "Packing list for the lighthouse trip number \(index).").id)
    }
    browser.noteFolders = Dictionary(uniqueKeysWithValues: ids.map { ($0, "Notes/Travel") })
    let (first, _) = try await app.quiet("notes_list", ["limit": .number(2)])
    #expect(structured(first)["notes"]?.arrayValue?.count == 2 && structured(first)["total"]?.intValue == 5 && structured(first)["nextCursor"] == .string("2"))
    let (inFolder, _) = try await app.quiet("notes_list", ["folder": .string("Travel")])
    #expect(structured(inFolder)["total"]?.intValue == 5)
    let (elsewhere, _) = try await app.quiet("notes_list", ["folder": .string("Work")])
    #expect(structured(elsewhere)["total"]?.intValue == 0)
    // Markdown in, revision guarded.
    let (created, _) = try await app.quiet("notes_create", ["title": .string("Summary"), "markdown": .string("## Key points\n\n- One")])
    let note = try #require(structured(created)["id"]?.stringValue)
    let (read, _) = try await app.quiet("notes_get", ["id": .string(note)])
    #expect(structured(read)["markdown"] == .string("## Key points\n\n- One") && TestApp.text(read).hasSuffix("- One"))
    let (stale, _) = try await app.quiet("notes_update", ["id": .string(note), "markdown": .string("x"), "revision": .number(999)])
    #expect(stale.error?.message.contains("Call notes_get") == true)
    let revision = try #require(structured(read)["revision"])
    #expect(try await app.quiet("notes_update", ["id": .string(note), "markdown": .string("## New"), "revision": revision]).0.ok)
    #expect(try await app.quiet("notes_get", ["id": .string("nope")]).0.error?.message == "No note with id nope. Call notes_search or notes_list to get note ids.")
    // The timeline: closed and cleared tabs, by words, time and reason.
    let now = MCPAccess.now()
    let entries = [
        BrowsingEntry(id: "b1", url: "https://docs.example/rust", title: "Rust book", at: now - 3_600_000, reason: "clear"),
        BrowsingEntry(id: "b2", url: "https://news.example/", title: "News", at: now - 60_000, reason: "closed"),
        BrowsingEntry(id: "b3", url: "https://docs.example/old", title: "Old docs", at: now - 90 * 86_400_000, reason: "cleanup"),
        BrowsingEntry(id: "b4", url: "about:config", title: "Settings", at: now, reason: "closed"),
    ]
    for entry in entries { try await runtime.store.put(entry, collection: Runtime.browsingCollection, id: entry.id) }
    let (all, _) = try await app.quiet("timeline_search")
    #expect(structured(all)["pages"]?.arrayValue?.map { $0["id"] } == [.string("b2"), .string("b1"), .string("b3")], "newest first, never about: pages")
    let (docs, _) = try await app.quiet("timeline_search", ["query": .string("docs"), "since": .string(MCPTools.iso(now - 86_400_000).stringValue!)])
    #expect(structured(docs)["pages"]?.arrayValue?.map { $0["id"] } == [.string("b1")])
    let (cleared, _) = try await app.quiet("timeline_search", ["reason": .string("clear")])
    #expect(structured(cleared)["pages"]?.arrayValue?.first?["reason"] == .string("clear"))
    // Apps find closed pages but never reopen them.
    let (reopen, _) = try await app.quiet("timeline_reopen", ["ids": .array([.string("b1")])])
    #expect(reopen.error?.message.hasPrefix("removed tool timeline_reopen") == true)
}

@Test func resourcesAndPromptsGoThroughTheCatalog() throws {
    #expect(Set(MCPResources.fixed.map(\.uri)) == ["lima://tabs", "lima://page/current", "lima://folders"])
    for resource in MCPResources.fixed { #expect(MCPTools.tool(resource.tool) != nil, "\(resource.uri) reads through a gated tool") }
    let note = try #require(MCPResources.resolve("lima://notes/abc-123"))
    #expect(note.tool == "notes_get" && note.arguments["id"] == .string("abc-123") && note.field == "markdown")
    #expect(MCPResources.resolve("lima://notes/") == nil && MCPResources.resolve("lima://notes/a/b") == nil)
    #expect(MCPResources.resolve("lima://passwords") == nil && MCPResources.resolve("file:///etc/passwd") == nil)
    #expect(MCPResources.templates.first?["uriTemplate"] == .string("lima://notes/{id}"))
    let contents = MCPResources.contents(note, result: .object(["structuredContent": .object(["markdown": .string("# Hi")])]))
    #expect(contents["contents"]?.arrayValue?.first?["text"] == .string("# Hi"))

    #expect(MCPPrompts.all.map(\.title) == ["Summarize this page into a note", "Plan how to organize my tabs", "Find that page I closed"])
    let summary = try MCPPrompts.get("summarize_page_to_note", arguments: ["folder": .string("Reading")])
    let text = summary["messages"]?.arrayValue?.first?["content"]?["text"]?.stringValue ?? ""
    #expect(text.contains("page_read") && text.contains("notes_create") && text.contains("\"Reading\""))
    // Every tool a prompt names exists.
    for prompt in MCPPrompts.all {
        let body = prompt.text(["description": "x"])
        for word in body.split(whereSeparator: { !$0.isLetter && $0 != "_" }) where word.contains("_") && word.first!.isLowercase {
            #expect(MCPTools.tool(String(word)) != nil, "\(prompt.name) names \(word)")
        }
    }
    #expect(throws: BridgeError.self) { try MCPPrompts.get("find_closed_page", arguments: [:]) }
    #expect(throws: BridgeError.self) { try MCPPrompts.get("organize_tabs", arguments: ["shell": .string("rm")]) }
    #expect(throws: BridgeError.self) { try MCPPrompts.get("nope", arguments: [:]) }
}

@Test func serverNegotiatesFieldsAndErrorsPerVersion() throws {
    let tools: JSONValue = .array(MCPTools.catalog.map(\.schema))
    let newest = MCPServer.tools(tools, version: "2025-06-18").arrayValue ?? []
    #expect(newest.allSatisfy { $0["annotations"] != nil && $0["title"] != nil })
    let middle = MCPServer.tools(tools, version: "2025-03-26").arrayValue ?? []
    #expect(middle.allSatisfy { $0["annotations"] != nil && $0["outputSchema"] == nil && $0["title"] == nil })
    let oldest = MCPServer.tools(tools, version: "2024-11-05").arrayValue ?? []
    #expect(oldest.allSatisfy { $0["annotations"] == nil && $0["inputSchema"] != nil })
    let result: JSONValue = .object(["content": .array([]), "structuredContent": .object([:])])
    #expect(MCPServer.callResult(result, version: "2025-03-26")["structuredContent"] == nil)
    #expect(MCPServer.callResult(result, version: "2025-06-18")["structuredContent"] != nil)
    #expect(MCPServer.capabilities()["resources"] != nil && MCPServer.capabilities()["prompts"] != nil)
    // Unknown tools are protocol errors; everything else is a tool error the model can read.
    #expect(MCPServer.toolError(BridgeError(.badRequest, "unknown tool x")).error?["code"] == .number(-32602))
    let invalid = MCPServer.toolError(BridgeError(.badRequest, "invalid arguments for page_read: unknown argument 'x'"))
    // A tool Lima removed (it controlled the browser) is a protocol error that says so.
    let removed = MCPServer.toolError(BridgeError(.badRequest, MCPTools.removedMessage("tabs_open")!))
    #expect(removed.error?["code"] == .number(-32602) && removed.error?["data"]?["removed"] == .bool(true))
    #expect(removed.error?["message"]?.stringValue?.contains("can't control the browser") == true)
    #expect(invalid.result?["isError"] == .bool(true) && invalid.error == nil)
    let denied = MCPServer.toolError(MCPHardDenial.passwords.error)
    #expect(denied.result?["content"]?.arrayValue?.first?["text"]?.stringValue == "Not allowed: " + MCPHardDenial.passwords.message)
    #expect(MCPServer.local("prompts/list", nil)?.result?["prompts"]?.arrayValue?.count == 3)
    #expect(MCPServer.local("prompts/get", .object(["name": .string("nope")]))?.error?["code"] == .number(-32602))
    #expect(MCPServer.local("tools/list", nil) == nil, "tools are listed by the runtime")
}
