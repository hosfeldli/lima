// A stand-in for "an app in full screen" for mini_fullscreen.py, with no
// permissions needed (no Accessibility, no Screen Recording):
//
//   mini-fullscreen app        opens a window, puts it in full screen (its
//                              own Space), prints "ready" once it's there,
//                              and leaves full screen when stdin closes.
//   mini-fullscreen windows P  prints, as JSON, the windows of process P on
//                              screen in the Space you're looking at (owner,
//                              layer and bounds; window titles need Screen
//                              Recording and aren't read), the frontmost app,
//                              and whether this helper's full-screen window
//                              is still on screen.
import AppKit
import Foundation

final class Delegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var window: NSWindow!

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 700, height: 500), styleMask: [.titled, .resizable, .closable], backing: .buffered, defer: false)
        window.title = "Lima full-screen check"
        window.collectionBehavior = [.fullScreenPrimary]
        window.delegate = self
        let label = NSTextField(labelWithString: "An app in full screen. Mini Lima should appear over it.")
        label.font = .systemFont(ofSize: 22)
        label.frame = NSRect(x: 40, y: 220, width: 640, height: 40)
        window.contentView?.addSubview(label)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { self.window.toggleFullScreen(nil) }
        // Leaves full screen and quits when the test closes stdin.
        DispatchQueue.global().async {
            while readLine() != nil {}
            DispatchQueue.main.async { self.leave() }
        }
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        print("ready \(ProcessInfo.processInfo.processIdentifier)")
        fflush(stdout)
    }

    func windowDidExitFullScreen(_ notification: Notification) { NSApp.terminate(nil) }

    func leave() {
        if window.styleMask.contains(.fullScreen) {
            window.toggleFullScreen(nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { NSApp.terminate(nil) }
        } else {
            NSApp.terminate(nil)
        }
    }
}

func windows(of pid: Int32) {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    func describe(_ info: [String: Any]) -> [String: Any] {
        let bounds = info[kCGWindowBounds as String] as? [String: Any] ?? [:]
        // Its place front to back on this Space (0 is frontmost).
        let index = list.firstIndex { ($0[kCGWindowNumber as String] as? Int) == (info[kCGWindowNumber as String] as? Int) } ?? -1
        return ["index": index, "pid": info[kCGWindowOwnerPID as String] as? Int32 ?? 0, "layer": info[kCGWindowLayer as String] as? Int ?? 0,
                "x": bounds["X"] ?? 0, "y": bounds["Y"] ?? 0, "width": bounds["Width"] ?? 0, "height": bounds["Height"] ?? 0,
                "alpha": info[kCGWindowAlpha as String] as? Double ?? 1]
    }
    let mine = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid }.map(describe)
        .filter { (($0["width"] as? Double) ?? 0) > 200 && (($0["height"] as? Double) ?? 0) > 150 }
    let helpers = list.filter { ($0[kCGWindowOwnerName as String] as? String) == "mini-fullscreen" }.map(describe)
    // Front to back: the index of Lima's first big window and of the helper's.
    let order = list.compactMap { $0[kCGWindowOwnerPID as String] as? Int32 }
    let front = NSWorkspace.shared.frontmostApplication
    let out: [String: Any] = ["lima": mine, "helper": helpers, "limaIndex": order.firstIndex(of: pid) ?? -1,
                              "helperIndex": list.firstIndex { ($0[kCGWindowOwnerName as String] as? String) == "mini-fullscreen" } ?? -1,
                              "front": front?.bundleIdentifier ?? front?.localizedName ?? "", "frontPid": front?.processIdentifier ?? 0]
    let data = try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
    print(String(data: data, encoding: .utf8)!)
}

let arguments = CommandLine.arguments
if arguments.count >= 3, arguments[1] == "windows", let pid = Int32(arguments[2]) {
    windows(of: pid)
} else {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let delegate = Delegate()
    app.delegate = delegate
    app.run()
}
