import Observation
import SwiftUI

/// Lima's toast, as LimaToast is on the Mac: one line saying what Lima did,
/// and Undo in lime when it can be undone. One at a time; a new one replaces
/// the last. It stays 6 seconds with Undo, 2.5 without.
@Observable
@MainActor
final class LimaToast {
    static let shared = LimaToast()

    struct Item: Identifiable, Equatable {
        let id = UUID()
        var text: String
        var detail: String?
        @ObservationIgnored var undo: (@MainActor () -> Void)?
        var canUndo: Bool { undo != nil }

        static func == (a: Item, b: Item) -> Bool { a.id == b.id }
    }

    private(set) var current: Item?
    /// How far above the bottom a screen's own bar (the Notebook's suggestions
    /// and dictation) needs the toast, so it doesn't cover it.
    var lift: CGFloat = 0
    @ObservationIgnored private var timer: Task<Void, Never>?

    func show(_ text: String, detail: String? = nil, undo: (@MainActor () -> Void)? = nil) {
        let item = Item(text: text, detail: detail, undo: undo)
        current = item
        AccessibilityNotification.Announcement(undo == nil ? text : "\(text). Undo available.").post()
        timer?.cancel()
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(undo == nil ? 2.5 : 6))
            guard !Task.isCancelled, self?.current?.id == item.id else { return }
            self?.current = nil
        }
    }

    func performUndo() {
        guard let item = current else { return }
        current = nil
        timer?.cancel()
        item.undo?()
    }

    func dismiss() {
        timer?.cancel()
        current = nil
    }
}

/// The toast at the bottom of a screen, above the tab bar.
struct LimaToastView: View {
    @State private var toast = LimaToast.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if let item = toast.current {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(item.text).font(.subheadline.weight(.semibold))
                        if let detail = item.detail {
                            Text(detail).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .lineLimit(2)
                    Spacer(minLength: 0)
                    if item.canUndo {
                        Button("Undo") { toast.performUndo() }
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.signal)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(Theme.signalFill, in: .capsule)
                            .accessibilityIdentifier("toast-undo")
                    }
                }
                .padding(.leading, 16)
                .padding(.trailing, item.canUndo ? 8 : 16)
                .padding(.vertical, 10)
                .background(.regularMaterial, in: .rect(cornerRadius: 18))
                .shadow(color: .black.opacity(0.12), radius: 10, y: 3)
                .padding(.horizontal, 14)
                .padding(.bottom, 10 + toast.lift)
                .id(item.id)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("toast")
                .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
                .gesture(DragGesture(minimumDistance: 12).onEnded { if $0.translation.height > 10 { toast.dismiss() } })
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy(duration: 0.3), value: toast.current)
    }
}
