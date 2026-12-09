import CoreGraphics
import Foundation
@testable import LimaRuntime
import Testing

// Mini Lima opens beside the app a link came from: its front window's bounds,
// read from the window list without titles.

private func window(pid: Int32, layer: Int = 0, _ rect: CGRect) -> [String: Any] {
    [kCGWindowOwnerPID as String: NSNumber(value: pid), kCGWindowLayer as String: NSNumber(value: layer),
     kCGWindowBounds as String: rect.dictionaryRepresentation as NSDictionary]
}

@Test func theAppsFrontOrdinaryWindowIsTheOneMiniLimaOpensBeside() {
    let list = [
        window(pid: 7, layer: 25, CGRect(x: 0, y: 0, width: 1470, height: 24)),   // its menu bar extra
        window(pid: 9, CGRect(x: 100, y: 100, width: 900, height: 700)),          // another app, in front
        window(pid: 7, CGRect(x: 10, y: 10, width: 120, height: 40)),             // a small palette
        window(pid: 7, CGRect(x: 40, y: 60, width: 640, height: 780)),            // Slack's window
        window(pid: 7, CGRect(x: 300, y: 300, width: 640, height: 500)),          // one behind it
    ]
    #expect(FrontApps.frontWindow(of: 7, in: list) == CGRect(x: 40, y: 60, width: 640, height: 780))
    #expect(FrontApps.frontWindow(of: 42, in: list) == nil)
    #expect(FrontApps.frontWindow(of: 7, in: []) == nil)
}
