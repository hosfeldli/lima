import AppKit
import CoreImage
import EventKit
import Foundation
import LimaProtocol

/// Send To… from a page, a selection or a tab: a reminder in the Reminders
/// app, an event in Calendar, or a QR code. Each happens only when you
/// choose it; macOS asks once for Reminders or Calendar. Only Lima's own
/// windows can ask (never an app over MCP), and nothing is kept here.
extension Runtime {
    /// A QR code for `text` as PNG bytes, `scale` pixels per module.
    static func qrCode(_ text: String, scale: CGFloat = 10) -> Data? {
        guard !text.isEmpty, text.utf8.count <= 2_000, let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(text.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) else { return nil }
        let rep = NSCIImageRep(ciImage: output)
        let image = NSImage(size: rep.size)
        image.addRepresentation(rep)
        guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff) else { return nil }
        return bitmap.representation(using: .png, properties: [:])
    }

    /// Text for a reminder or event's notes: what was sent, and where from.
    static func sentNotes(_ notes: String?, url: String?) -> String? {
        let parts = [notes?.trimmingCharacters(in: .whitespacesAndNewlines), url].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : String(parts.joined(separator: "\n\n").prefix(4_000))
    }

    static func webURL(_ text: String?) -> URL? {
        guard let text, let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil else { return nil }
        return url
    }

    func registerSendTo() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can send things from Lima.") }
        }
        register("tools.qr") { params, _ in
            let text = try params.string("text")
            guard let png = Self.qrCode(text) else { throw BridgeError(.badRequest, "That's too long for a QR code.") }
            return .object(["png": .string(png.base64EncodedString())])
        }
        register("reminders.add") { params, context in
            try userOnly(context)
            let title = String(try params.string("title").trimmingCharacters(in: .whitespacesAndNewlines).prefix(300))
            guard !title.isEmpty else { throw BridgeError(.badRequest, "A reminder needs a title.") }
            let store = EKEventStore()
            if EKEventStore.authorizationStatus(for: .reminder) == .notDetermined { _ = try? await store.requestFullAccessToReminders() }
            guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess else {
                throw BridgeError(.notAuthorized, "Lima can't reach Reminders. Allow it in System Settings → Privacy & Security → Reminders.")
            }
            let reminder = EKReminder(eventStore: store)
            reminder.title = title
            reminder.notes = Self.sentNotes(params.optionalString("notes"), url: params.optionalString("url"))
            reminder.url = Self.webURL(params.optionalString("url"))
            reminder.calendar = store.defaultCalendarForNewReminders()
            if let due = params?["due"]?.doubleValue, due > 0 {
                reminder.dueDateComponents = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: Date(timeIntervalSince1970: due / 1000))
                reminder.addAlarm(EKAlarm(absoluteDate: Date(timeIntervalSince1970: due / 1000)))
            }
            guard reminder.calendar != nil else { throw BridgeError(.badRequest, "Reminders has no list to add to.") }
            try store.save(reminder, commit: true)
            return .object(["id": .string(reminder.calendarItemIdentifier), "list": .string(reminder.calendar.title)])
        }
        register("calendar.addEvent") { params, context in
            try userOnly(context)
            let title = String(try params.string("title").trimmingCharacters(in: .whitespacesAndNewlines).prefix(300))
            guard !title.isEmpty, let start = params?["start"]?.doubleValue, start > 0 else { throw BridgeError(.badRequest, "An event needs a title and a time.") }
            let store = EKEventStore()
            let status = EKEventStore.authorizationStatus(for: .event)
            if status == .notDetermined { _ = try? await store.requestWriteOnlyAccessToEvents() }
            guard [.fullAccess, .writeOnly].contains(EKEventStore.authorizationStatus(for: .event)) else {
                throw BridgeError(.notAuthorized, "Lima can't add to Calendar. Allow it in System Settings → Privacy & Security → Calendars.")
            }
            let event = EKEvent(eventStore: store)
            event.title = title
            let begins = Date(timeIntervalSince1970: start / 1000)
            event.isAllDay = params?["allDay"]?.boolValue == true
            event.startDate = begins
            event.endDate = params?["end"]?.doubleValue.map { Date(timeIntervalSince1970: $0 / 1000) } ?? begins.addingTimeInterval(event.isAllDay ? 86_400 : 3_600)
            event.notes = Self.sentNotes(params.optionalString("notes"), url: params.optionalString("url"))
            event.url = Self.webURL(params.optionalString("url"))
            event.calendar = store.defaultCalendarForNewEvents
            guard event.calendar != nil else { throw BridgeError(.badRequest, "Calendar has no calendar to add to.") }
            try store.save(event, span: .thisEvent, commit: true)
            return .object(["id": .string(event.calendarItemIdentifier)])
        }
    }
}
