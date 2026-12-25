import Foundation
import os

/// How fast Lima starts, for measuring by hand (docs/architecture/phone.md
/// "Speed"). Only in a debug build launched with `-LimaSpeed YES`: it logs
/// milestones in milliseconds since the process started ("LimaSpeed first
/// screen 412 ms") and any time the main thread was held up for more than
/// 50 ms ("LimaSpeed stall 230 ms at 980 ms"), to the device's own log.
/// Nothing is kept or sent anywhere, and a release build does none of it.
enum Speed {
    #if DEBUG
    nonisolated(unsafe) private static var marked: Set<String> = []
    private static let lock = NSLock()
    static let on = UserDefaults.standard.bool(forKey: "LimaSpeed")
    private static let log = Logger(subsystem: "dev.lima.phone", category: "speed")

    /// Milliseconds since this process started.
    static func sinceStart() -> Double {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&name, 4, &info, &size, nil, 0) == 0 else { return 0 }
        let start = info.kp_proc.p_un.__p_starttime
        let started = Double(start.tv_sec) * 1000 + Double(start.tv_usec) / 1000
        return Date().timeIntervalSince1970 * 1000 - started
    }
    #endif

    /// Logs `name` the first time it happens.
    static func mark(_ name: String) {
        #if DEBUG
        guard on else { return }
        lock.lock()
        let first = marked.insert(name).inserted
        lock.unlock()
        guard first else { return }
        let at = Int(sinceStart())
        log.notice("LimaSpeed \(name, privacy: .public) \(at) ms")
        NSLog("LimaSpeed %@ %d ms", name, at)
        #endif
    }

    /// Watches the main thread for the first `seconds` after launch.
    static func watchMainThread(seconds: Double = 10) {
        #if DEBUG
        guard on else { return }
        let thread = Thread {
            let end = Date().addingTimeInterval(seconds)
            while Date() < end {
                let sent = DispatchTime.now()
                let answered = DispatchSemaphore(value: 0)
                DispatchQueue.main.async { answered.signal() }
                answered.wait()
                let held = Double(DispatchTime.now().uptimeNanoseconds - sent.uptimeNanoseconds) / 1e6
                if held > 50 {
                    let at = Int(sinceStart())
                    log.notice("LimaSpeed stall \(Int(held)) ms at \(at) ms")
                    NSLog("LimaSpeed stall %d ms at %d ms", Int(held), at)
                }
                Thread.sleep(forTimeInterval: 0.01)
            }
        }
        thread.start()
        #endif
    }
}
