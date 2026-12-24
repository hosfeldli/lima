import Foundation
import Observation
import UIKit
import UserNotifications

/// Kitchen timers from a recipe's own times. Each one is also a local notification,
/// so it rings with the screen off or Lima in the background. Nothing leaves the phone.
@Observable
@MainActor
final class CookTimers: NSObject {
    static let shared = CookTimers()

    struct Running: Identifiable, Equatable {
        let id: UUID
        let label: String
        let recipe: String
        let step: Int
        let seconds: Int
        let endsAt: Date

        func left(at now: Date) -> TimeInterval { max(0, endsAt.timeIntervalSince(now)) }
        func finished(at now: Date) -> Bool { now >= endsAt }
    }

    private(set) var running: [Running] = []
    @ObservationIgnored private var asked = false

    func timers(for recipe: String) -> [Running] { running.filter { $0.recipe == recipe } }

    func timer(recipe: String, step: Int, seconds: Int) -> Running? {
        running.first { $0.recipe == recipe && $0.step == step && $0.seconds == seconds }
    }

    @discardableResult
    func start(label: String, recipe: String, recipeTitle: String, step: Int, seconds: Int) -> Running {
        let timer = Running(id: UUID(), label: label, recipe: recipe, step: step, seconds: seconds, endsAt: Date().addingTimeInterval(TimeInterval(seconds)))
        running.append(timer)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        Task { await schedule(timer, title: recipeTitle) }
        return timer
    }

    func cancel(_ id: UUID) {
        running.removeAll { $0.id == id }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id.uuidString])
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id.uuidString])
    }

    private func schedule(_ timer: Running, title: String) async {
        let center = UNUserNotificationCenter.current()
        if !asked {
            asked = true
            center.delegate = self
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        }
        let content = UNMutableNotificationContent()
        content.title = "\(timer.label) is up"
        content.body = title
        content.sound = .default
        content.interruptionLevel = .timeSensitive
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: TimeInterval(max(1, timer.seconds)), repeats: false)
        try? await center.add(UNNotificationRequest(identifier: timer.id.uuidString, content: content, trigger: trigger))
    }

    /// "4:05", "1:02:30".
    static func clock(_ seconds: TimeInterval) -> String {
        let total = Int(seconds.rounded(.up))
        let (h, m, s) = (total / 3600, total % 3600 / 60, total % 60)
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }
}

extension CookTimers: UNUserNotificationCenterDelegate {
    /// A timer that ends while Lima is open still rings.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }
}
