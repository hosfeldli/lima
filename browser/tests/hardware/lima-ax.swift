// lima-ax: what the hardware runner needs from macOS that a headless browser
// can't give: Lima's accessibility tree (what VoiceOver reads), native menus
// drawn by the window server (for dark-mode screenshots), which app is in
// front, and real key presses. Run on the Mac runner, which has
// Accessibility and Screen Recording granted to its runner process
// (docs/architecture/hardware-runner.md):
//
//   swiftc -O -o build/lima-ax browser/tests/hardware/lima-ax.swift
//   build/lima-ax trust                         # exits 1 without Accessibility
//   build/lima-ax tree <pid> [--depth 14]       # the front window's tree, JSON
//   build/lima-ax menu <pid> <out.png> [--row N] [--dark|--light]
//   build/lima-ax frontmost <seconds> <bundle-id>   # exits 1 if that app came to the front
//   build/lima-ax key <keycode> [cmd,shift,opt,ctrl]
//
// It only reads Lima and presses what a person would; it never changes
// another app's data.
import AppKit
import ApplicationServices
import Foundation

func fail(_ message: String, code: Int32 = 2) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(code)
}

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func string(_ element: AXUIElement, _ name: String) -> String? {
    attribute(element, name) as? String
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    (attribute(element, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

func frame(_ element: AXUIElement) -> CGRect? {
    guard let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute) else { return nil }
    var point = CGPoint.zero, extent = CGSize.zero
    AXValueGetValue(position as! AXValue, .cgPoint, &point)
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
    return CGRect(origin: point, size: extent)
}

/// One node as VoiceOver would announce it: role, name, value and state.
/// Positions are left out so the tree compares across window sizes.
func describe(_ element: AXUIElement, depth: Int, limit: Int) -> [String: Any] {
    var node: [String: Any] = ["role": string(element, kAXRoleAttribute) ?? "?"]
    if let subrole = string(element, kAXSubroleAttribute) { node["subrole"] = subrole }
    let name = string(element, kAXTitleAttribute).flatMap { $0.isEmpty ? nil : $0 }
        ?? string(element, kAXDescriptionAttribute).flatMap { $0.isEmpty ? nil : $0 }
    if let name { node["name"] = name }
    if let value = attribute(element, kAXValueAttribute) { node["value"] = "\(value)" }
    if let selected = attribute(element, kAXSelectedAttribute) as? Bool, selected { node["selected"] = true }
    if let expanded = attribute(element, "AXExpanded") as? Bool { node["expanded"] = expanded }
    if let enabled = attribute(element, kAXEnabledAttribute) as? Bool, !enabled { node["enabled"] = false }
    if let identifier = string(element, "AXDOMIdentifier") ?? string(element, kAXIdentifierAttribute), !identifier.isEmpty { node["id"] = identifier }
    if depth < limit {
        let kids = children(element).map { describe($0, depth: depth + 1, limit: limit) }
        if !kids.isEmpty { node["children"] = kids }
    }
    return node
}

func app(_ pid: pid_t) -> AXUIElement {
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, 5)
    return element
}

func frontWindow(_ pid: pid_t) -> AXUIElement {
    let application = app(pid)
    if let window = attribute(application, kAXFocusedWindowAttribute) { return window as! AXUIElement }
    if let window = (attribute(application, kAXWindowsAttribute) as? [AXUIElement])?.first { return window }
    fail("Lima (pid \(pid)) has no window")
}

/// Rows of the sidebar's tab list, in order: the elements VoiceOver reads
/// as tabs (Gecko exposes them as AXRadioButton with the subrole AXTabButton,
/// or as list items, depending on the version).
func tabRows(_ root: AXUIElement) -> [AXUIElement] {
    var rows: [AXUIElement] = []
    func walk(_ element: AXUIElement, _ depth: Int) {
        guard depth < 30 else { return }
        let role = string(element, kAXRoleAttribute) ?? ""
        let subrole = string(element, kAXSubroleAttribute) ?? ""
        if subrole == "AXTabButton" || (role == "AXRadioButton" && string(element, kAXRoleDescriptionAttribute) == "tab") {
            rows.append(element)
            return
        }
        for child in children(element) { walk(child, depth + 1) }
    }
    walk(root, 0)
    return rows
}

func setAppearance(dark: Bool) {
    let script = "tell application \"System Events\" to tell appearance preferences to set dark mode to \(dark)"
    var error: NSDictionary?
    NSAppleScript(source: script)?.executeAndReturnError(&error)
    if let error { fail("Couldn't set the appearance: \(error)") }
    Thread.sleep(forTimeInterval: 1.0)
}

/// The topmost menu window the window server shows for `pid`.
func menuWindow(_ pid: pid_t) -> (id: CGWindowID, bounds: CGRect)? {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    for info in list {
        guard (info[kCGWindowOwnerPID as String] as? Int32) == pid,
              let layer = info[kCGWindowLayer as String] as? Int, layer >= Int(CGWindowLevelForKey(.popUpMenuWindow)),
              let number = info[kCGWindowNumber as String] as? CGWindowID,
              let bounds = info[kCGWindowBounds as String] as? [String: CGFloat] else { continue }
        return (number, CGRect(x: bounds["X"] ?? 0, y: bounds["Y"] ?? 0, width: bounds["Width"] ?? 0, height: bounds["Height"] ?? 0))
    }
    return nil
}

func capture(window: CGWindowID, to path: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    // -o: no shadow, -x: no sound, -l: just this window.
    process.arguments = ["-o", "-x", "-l\(window)", path]
    try? process.run()
    process.waitUntilExit()
    if process.terminationStatus != 0 { fail("screencapture failed (Screen Recording not granted?)") }
}

func press(_ keyCode: CGKeyCode, flags: CGEventFlags = []) {
    let source = CGEventSource(stateID: .hidSystemState)
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.03)
    }
}

func flags(_ text: String) -> CGEventFlags {
    var out: CGEventFlags = []
    for part in text.split(separator: ",") {
        switch part {
        case "cmd": out.insert(.maskCommand)
        case "shift": out.insert(.maskShift)
        case "opt": out.insert(.maskAlternate)
        case "ctrl": out.insert(.maskControl)
        default: fail("Unknown modifier \(part)")
        }
    }
    return out
}

func option(_ name: String) -> String? {
    guard let index = CommandLine.arguments.firstIndex(of: name), index + 1 < CommandLine.arguments.count else { return nil }
    return CommandLine.arguments[index + 1]
}

let arguments = CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("--") }
guard let command = arguments.first else { fail("usage: lima-ax trust|tree|menu|frontmost|key …") }
let rest = Array(arguments.dropFirst())

switch command {
case "trust":
    let trusted = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": false] as CFDictionary)
    print(trusted ? "trusted" : "not trusted")
    exit(trusted ? 0 : 1)

case "tree":
    guard let pid = rest.first.flatMap(Int32.init) else { fail("usage: lima-ax tree <pid>") }
    let window = frontWindow(pid)
    let tree = describe(window, depth: 0, limit: Int(option("--depth") ?? "") ?? 14)
    let rows = tabRows(window).map { row -> [String: Any] in
        var item: [String: Any] = ["name": string(row, kAXTitleAttribute) ?? string(row, kAXDescriptionAttribute) ?? ""]
        if let selected = attribute(row, kAXSelectedAttribute) as? Bool { item["selected"] = selected }
        if let description = string(row, kAXRoleDescriptionAttribute) { item["roleDescription"] = description }
        return item
    }
    let data = try JSONSerialization.data(withJSONObject: ["window": tree, "tabRows": rows], options: [.prettyPrinted, .sortedKeys])
    FileHandle.standardOutput.write(data)

case "menu":
    guard rest.count >= 2, let pid = Int32(rest[0]) else { fail("usage: lima-ax menu <pid> <out.png> [--row N] [--dark|--light]") }
    if CommandLine.arguments.contains("--dark") { setAppearance(dark: true) }
    if CommandLine.arguments.contains("--light") { setAppearance(dark: false) }
    NSRunningApplication(processIdentifier: pid)?.activate()
    Thread.sleep(forTimeInterval: 0.6)
    let rows = tabRows(frontWindow(pid))
    let index = Int(option("--row") ?? "") ?? 0
    guard index < rows.count else { fail("The sidebar has \(rows.count) tab rows") }
    guard AXUIElementPerformAction(rows[index], kAXShowMenuAction as CFString) == .success else { fail("The tab row has no menu action") }
    var found: (id: CGWindowID, bounds: CGRect)?
    for _ in 0..<30 where found == nil {
        Thread.sleep(forTimeInterval: 0.1)
        found = menuWindow(pid)
    }
    guard let found else { fail("No menu appeared") }
    Thread.sleep(forTimeInterval: 0.4) // the menu's fade-in
    capture(window: found.id, to: rest[1])
    press(53) // Escape closes it
    print("{\"menu\": \"\(rest[1])\", \"width\": \(Int(found.bounds.width)), \"height\": \(Int(found.bounds.height))}")

case "frontmost":
    guard rest.count >= 2, let seconds = Double(rest[0]) else { fail("usage: lima-ax frontmost <seconds> <bundle-id>") }
    let watched = rest[1]
    let started = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
    var stole: [String] = []
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
        if let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier, front == watched, started != watched {
            stole.append(ISO8601DateFormatter().string(from: Date()))
        }
        Thread.sleep(forTimeInterval: 0.25)
    }
    print("{\"front\": \"\(started)\", \"tookFocus\": \(stole.count)}")
    exit(stole.isEmpty ? 0 : 1)

case "key":
    guard let code = rest.first.flatMap(UInt16.init) else { fail("usage: lima-ax key <keycode> [cmd,shift,opt,ctrl]") }
    press(code, flags: rest.count > 1 ? flags(rest[1]) : [])

default:
    fail("Unknown command \(command)")
}
