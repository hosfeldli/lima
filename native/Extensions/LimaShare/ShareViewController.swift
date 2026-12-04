import AppKit
import Foundation
import UniformTypeIdentifiers

// "Save to Lima" in the Share menu of Safari, Finder, Notes and other apps.
// Lima's share extension is sandboxed: it can't reach Lima's runtime, so it
// seals each item to Lima's key and leaves it in Lima's Shared Items folder
// (LimaShareDrop, compiled in beside this file). Lima opens it into the
// Notebook's Inbox the next time it starts, or straight away if it's open.
// Built by browser/scripts/share_extension.sh.

@objc(ShareViewController)
final class ShareViewController: NSViewController {
    private let label = NSTextField(labelWithString: "Saving to Lima…")

    override func loadView() {
        label.font = .systemFont(ofSize: NSFont.systemFontSize)
        label.alignment = .center
        label.lineBreakMode = .byWordWrapping
        label.maximumNumberOfLines = 3
        label.translatesAutoresizingMaskIntoConstraints = false
        let view = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 80))
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
        self.view = view
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        Task { @MainActor in
            let outcome = await ShareSaver.save(items)
            label.stringValue = outcome.message
            try? await Task.sleep(for: .milliseconds(outcome.saved > 0 ? 900 : 2400))
            if outcome.saved > 0 {
                extensionContext?.completeRequest(returningItems: nil)
            } else {
                extensionContext?.cancelRequest(withError: NSError(domain: "dev.lima.share", code: 1,
                                                                   userInfo: [NSLocalizedDescriptionKey: outcome.message]))
            }
        }
    }
}

/// Turns what another app shared into Lima drops.
enum ShareSaver {
    struct Outcome { var saved: Int; var message: String }

    @MainActor
    static func save(_ items: [NSExtensionItem]) async -> Outcome {
        var drops: [ShareDrop] = []
        for item in items {
            let title = item.attributedTitle?.string ?? item.attributedContentText?.string
            var pageURL: URL?
            var text: String?
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
                   let url = await load(URL.self, provider, UTType.fileURL), url.isFileURL {
                    if let drop = fileDrop(url) { drops.append(drop) }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                          let url = await load(URL.self, provider, UTType.url) {
                    pageURL = url
                } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier),
                          let data = await loadData(provider, UTType.image) {
                    drops.append(ShareDrop(kind: .file, title: title, fileName: provider.suggestedName ?? "Image", fileType: UTType.image.identifier, data: data))
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let string = await load(String.self, provider, UTType.plainText) {
                    text = [text, string].compactMap { $0 }.joined(separator: "\n\n")
                }
            }
            if let pageURL, ["http", "https"].contains(pageURL.scheme?.lowercased() ?? "") {
                drops.append(ShareDrop(kind: .url, title: title, url: pageURL.absoluteString, text: text))
            } else if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                drops.append(ShareDrop(kind: .text, text: text))
            }
        }
        guard !drops.isEmpty else { return Outcome(saved: 0, message: "Lima can save web pages, text, images, PDFs and text files.") }
        var saved = 0
        for drop in drops {
            do { try ShareDropFolder.write(drop); saved += 1 }
            catch let error as ShareDropError { return Outcome(saved: saved, message: error.description) }
            catch { return Outcome(saved: saved, message: "Lima couldn't save that. Try again.") }
        }
        return Outcome(saved: saved, message: saved == 1 ? "Saved to your Notebook's Inbox in Lima." : "Saved \(saved) items to your Notebook's Inbox in Lima.")
    }

    /// A file from Finder: images, PDFs and text files, up to 25 MB.
    static func fileDrop(_ url: URL) -> ShareDrop? {
        let values = try? url.resourceValues(forKeys: [.contentTypeKey, .fileSizeKey, .isRegularFileKey])
        guard values?.isRegularFile == true, (values?.fileSize ?? .max) <= ShareDropFolder.maxBytes,
              let type = values?.contentType, type.conforms(to: .image) || type.conforms(to: .pdf) || type.conforms(to: .text),
              let data = try? Data(contentsOf: url) else { return nil }
        return ShareDrop(kind: .file, fileName: url.lastPathComponent, fileType: type.identifier, data: data, source: "Finder")
    }

    @MainActor static func load<T: Sendable>(_ type: T.Type, _ provider: NSItemProvider, _ uti: UTType) async -> T? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: uti.identifier, options: nil) { item, _ in
                if let value = item as? T { continuation.resume(returning: value); return }
                if T.self == URL.self, let data = item as? Data, let url = URL(dataRepresentation: data, relativeTo: nil) {
                    continuation.resume(returning: url as? T); return
                }
                if T.self == String.self, let data = item as? Data { continuation.resume(returning: String(decoding: data, as: UTF8.self) as? T); return }
                continuation.resume(returning: nil)
            }
        }
    }

    @MainActor static func loadData(_ provider: NSItemProvider, _ uti: UTType) async -> Data? {
        await withCheckedContinuation { continuation in
            _ = provider.loadDataRepresentation(forTypeIdentifier: uti.identifier) { data, _ in
                continuation.resume(returning: data.flatMap { $0.count <= ShareDropFolder.maxBytes ? $0 : nil })
            }
        }
    }
}
