import AppKit
import LimaRuntime
import LimaStorage
@preconcurrency import LocalAuthentication
import LocalAuthenticationEmbeddedUI
import OpenDirectory
import QuartzCore

/// `lima-helper.app … unlock-card`: Lima's unlock card (UnlockCard.swift in
/// LimaRuntime has the request, the outcome and the behaviour). Reads one
/// request on stdin, shows the card centred over the Lima window that asked,
/// prints one JSON outcome on stdout and exits.
///
/// Touch ID runs inside the card: an `LAContext` bound to an
/// `LAAuthenticationView` shows its fingerprint in the card and macOS shows
/// no sheet. The card comes forward (Lima's helper becomes the active app
/// for the moment it shows) so Touch ID and the password field get the
/// sensor and the keyboard, then hands both back to Lima as it closes.
enum UnlockCardPanel {
    /// Called from main.swift, on the main thread.
    static func run() -> Never {
        let input = FileHandle.standardInput.readDataToEndOfFile()
        guard let request = try? JSONDecoder().decode(UnlockCard.Request.self, from: input) else {
            emit(.init(result: .unavailable, message: "Lima's unlock card got a request it couldn't read."))
            exit(1)
        }
        MainActor.assumeIsolated { UnlockCardController.start(request) }
        exit(0)
    }

    static func emit(_ outcome: UnlockCard.Outcome) {
        guard let data = try? JSONEncoder().encode(outcome) else { return }
        FileHandle.standardOutput.write(data + Data("\n".utf8))
    }

    /// Checks the Mac's login password with Open Directory: no prompt, no
    /// Keychain. Slow on purpose (it's a login check), so off the main thread.
    static func verifyPassword(_ password: String) -> Bool {
        do {
            let node = try ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeAuthentication))
            let record = try node.record(withRecordType: kODRecordTypeUsers, name: NSUserName(), attributes: nil)
            try record.verifyPassword(password)
            return true
        } catch {
            return false
        }
    }
}

/// A borderless panel that can take the keyboard; Escape cancels.
private final class CardPanel: NSPanel {
    var onCancel: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { onCancel?() }
}

/// Lima's mark: the dark rounded square, the white stem, the lime dot.
private final class MarkView: NSView {
    override var intrinsicContentSize: NSSize { NSSize(width: 40, height: 40) }
    override func draw(_ dirtyRect: NSRect) {
        let unit = bounds.width / 16
        func rect(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> NSRect {
            // The SVG's y runs down.
            NSRect(x: x * unit, y: bounds.height - (y + h) * unit, width: w * unit, height: h * unit)
        }
        NSColor(srgbRed: 0x2c / 255, green: 0x2f / 255, blue: 0x34 / 255, alpha: 1).setFill()
        NSBezierPath(roundedRect: rect(0.5, 0.5, 15, 15), xRadius: 4 * unit, yRadius: 4 * unit).fill()
        NSColor.white.setFill()
        NSBezierPath(roundedRect: rect(4.1, 3.5, 2.2, 8.6), xRadius: 1.1 * unit, yRadius: 1.1 * unit).fill()
        NSColor(srgbRed: 0xb2 / 255, green: 0xcb / 255, blue: 0x67 / 255, alpha: 1).setFill()
        NSBezierPath(ovalIn: rect(7.7, 7.8, 4.4, 4.4)).fill()
    }
}

@MainActor
final class UnlockCardController: NSObject, NSTextFieldDelegate {
    private static var current: UnlockCardController?

    static func start(_ request: UnlockCard.Request) {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let controller = UnlockCardController(request)
        current = controller
        DispatchQueue.main.async { controller.show() }
        app.run()
    }

    private let request: UnlockCard.Request
    private var machine: UnlockCardMachine
    private let previous: NSRunningApplication?
    private let panel: CardPanel
    private let card = NSVisualEffectView()
    private let stack = NSStackView()
    private let message = NSTextField(labelWithString: "")
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let touchSlot = NSView()
    private let passwordRow = NSStackView()
    private let passwordField = NSSecureTextField()
    private let buttons = NSStackView()
    private var context: LAContext?
    private var authView: NSView?
    private var checking = false
    private var finishing = false

    init(_ request: UnlockCard.Request) {
        self.request = request
        let biometrics = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        machine = UnlockCardMachine(biometrics: biometrics, allowPIN: request.allowPIN, passwordStyle: UnlockCard.passwordStyle(request))
        // The browser that asked gets the keyboard back; else whoever had it.
        previous = request.pid.flatMap { NSRunningApplication(processIdentifier: pid_t($0)) } ?? NSWorkspace.shared.frontmostApplication
        panel = CardPanel(contentRect: NSRect(x: 0, y: 0, width: 300, height: 240), styleMask: [.borderless],
                          backing: .buffered, defer: false)
        super.init()
        build()
    }

    // MARK: Building

    private func build() {
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .modalPanel
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient]
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.onCancel = { [weak self] in self?.send(.cancel) }

        card.material = .popover
        card.blendingMode = .behindWindow
        card.state = .active
        card.wantsLayer = true
        card.layer?.cornerRadius = 16
        card.layer?.cornerCurve = .continuous
        card.layer?.masksToBounds = true
        card.layer?.borderWidth = 0.5
        card.layer?.borderColor = NSColor.separatorColor.cgColor

        let (titleText, detailText) = UnlockCard.wording(request)
        let title = NSTextField(labelWithString: titleText)
        title.font = .systemFont(ofSize: 15, weight: .semibold)
        title.alignment = .center
        detail.stringValue = detailText
        detail.font = .systemFont(ofSize: 12)
        detail.textColor = .secondaryLabelColor
        detail.alignment = .center
        detail.preferredMaxLayoutWidth = 252
        message.font = .systemFont(ofSize: 12)
        message.textColor = .secondaryLabelColor
        message.alignment = .center
        message.lineBreakMode = .byWordWrapping
        message.maximumNumberOfLines = 2
        message.preferredMaxLayoutWidth = 252

        touchSlot.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([touchSlot.widthAnchor.constraint(equalToConstant: 64), touchSlot.heightAnchor.constraint(equalToConstant: 64)])

        passwordField.placeholderString = "Mac password"
        passwordField.delegate = self
        passwordField.target = self
        passwordField.action = #selector(submitPassword)
        passwordField.bezelStyle = .roundedBezel
        passwordField.translatesAutoresizingMaskIntoConstraints = false
        passwordField.widthAnchor.constraint(equalToConstant: 196).isActive = true
        let unlock = NSButton(title: "Unlock", target: self, action: #selector(submitPassword))
        unlock.bezelStyle = .rounded
        unlock.keyEquivalent = "\r"
        passwordRow.orientation = .horizontal
        passwordRow.spacing = 6
        passwordRow.setViews([passwordField, unlock], in: .center)

        buttons.orientation = .horizontal
        buttons.spacing = 14

        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 22, left: 24, bottom: 16, right: 24)
        let mark = MarkView()
        stack.setViews([mark, title, detail, touchSlot, passwordRow, message, buttons], in: .top)
        stack.setCustomSpacing(10, after: mark)
        stack.setCustomSpacing(12, after: detail)
        stack.setCustomSpacing(10, after: message)
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor),
            stack.topAnchor.constraint(equalTo: card.topAnchor),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor),
            card.widthAnchor.constraint(equalToConstant: 300),
        ])
        panel.contentView = card
        card.setAccessibilityElement(true)
        card.setAccessibilityRole(.group)
        card.setAccessibilityLabel(titleText)
    }

    private func button(_ title: String, _ action: Selector) -> NSButton {
        let button = NSButton(title: title, target: self, action: action)
        button.isBordered = false
        button.font = .systemFont(ofSize: 12, weight: .medium)
        button.contentTintColor = .controlAccentColor
        return button
    }

    /// Draws the machine's state: Touch ID or the password, the message
    /// and the choices.
    private func render() {
        let touch = machine.mode == .touchID
        detail.stringValue = touch ? UnlockCard.wording(request).detail : "Enter your Mac's password."
        touchSlot.isHidden = !touch || !machine.biometrics || machine.touchIDLocked
        passwordRow.isHidden = touch || machine.passwordStyle != .inCard
        passwordField.isEnabled = machine.passwordEnabled && !checking
        message.stringValue = machine.message ?? ""
        message.isHidden = (machine.message ?? "").isEmpty
        message.textColor = machine.passwordFailures > 0 ? .systemRed : .secondaryLabelColor
        var views: [NSView] = []
        for choice in machine.choices {
            switch choice {
            case .usePIN: views.append(button("Use PIN", #selector(usePIN)))
            case .usePassword: views.append(button("Use Mac Password", #selector(usePassword)))
            case .useTouchID: views.append(button("Use Touch ID", #selector(useTouchID)))
            case .cancel: views.append(button("Cancel", #selector(cancel)))
            }
        }
        buttons.setViews(views, in: .center)
        card.layoutSubtreeIfNeeded()
        let size = card.fittingSize
        var frame = panel.frame
        frame.origin.y += frame.height - size.height
        frame.size = size
        panel.setFrame(frame, display: true)
        if !passwordRow.isHidden, passwordField.isEnabled { panel.makeFirstResponder(passwordField) }
    }

    /// `lima-host unlock-card-preview <out.png> [light|dark] [password]`:
    /// draws the card into an image without showing it or asking for
    /// Touch ID, for reviewing its layout. (Vibrancy needs a window on
    /// screen, so the preview has a plain background.)
    static func preview(to url: URL, dark: Bool, password: Bool) {
        _ = NSApplication.shared
        let controller = UnlockCardController(.init(purpose: .unlock, allowPIN: true))
        if password { controller.machine.handle(.choosePassword) }
        controller.card.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        controller.card.state = .inactive
        controller.render()
        if controller.machine.mode == .touchID {
            // A stand-in glyph where the Touch ID view sits on screen.
            let glyph = NSImageView(image: NSImage(systemSymbolName: "touchid", accessibilityDescription: nil) ?? NSImage())
            glyph.symbolConfiguration = .init(pointSize: 44, weight: .regular)
            glyph.contentTintColor = .systemRed
            glyph.frame = NSRect(x: 4, y: 4, width: 56, height: 56)
            controller.touchSlot.addSubview(glyph)
        }
        let size = controller.card.fittingSize
        controller.card.frame = NSRect(origin: .zero, size: size)
        controller.card.layoutSubtreeIfNeeded()
        controller.card.layer?.backgroundColor = (dark ? NSColor(white: 0.16, alpha: 1) : NSColor(white: 0.97, alpha: 1)).cgColor
        guard let bitmap = controller.card.bitmapImageRepForCachingDisplay(in: controller.card.bounds) else { return }
        controller.card.cacheDisplay(in: controller.card.bounds, to: bitmap)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: url)
    }

    // MARK: Showing

    private func show() {
        render()
        let screens = NSScreen.screens
        let frame = UnlockCard.cardFrame(window: request.frame, card: card.fittingSize,
                                         screens: screens.map(\.visibleFrame), mainHeight: Double(screens.first?.frame.height ?? 900))
        panel.setFrame(frame, display: false)
        let motion = UnlockCard.motion(reduceMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
        panel.alphaValue = motion.duration > 0 ? 0 : 1
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKeyAndOrderFront(nil)
        if motion.duration > 0 {
            animateScale(from: motion.fromScale, to: 1, duration: motion.duration)
            NSAnimationContext.runAnimationGroup { context in
                context.duration = motion.duration
                context.timingFunction = CAMediaTimingFunction(name: .easeOut)
                panel.animator().alphaValue = 1
            }
        }
        if machine.mode == .touchID { startTouchID() }
        DispatchQueue.main.asyncAfter(deadline: .now() + UnlockCard.timeout) { [weak self] in self?.send(.timeout) }
    }

    /// Scales the card about its centre (an AppKit layer's anchor is its
    /// corner, so the scale carries a translation).
    private func animateScale(from: Double, to: Double, duration: Double) {
        guard let layer = card.layer else { return }
        let size = card.bounds.size
        func transform(_ scale: Double) -> CATransform3D {
            CATransform3DScale(CATransform3DMakeTranslation(size.width * (1 - scale) / 2, size.height * (1 - scale) / 2, 0), scale, scale, 1)
        }
        let animation = CABasicAnimation(keyPath: "transform")
        animation.fromValue = transform(from)
        animation.toValue = transform(to)
        animation.duration = duration
        animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.transform = transform(to)
        layer.add(animation, forKey: "scale")
    }

    // MARK: Touch ID

    private func startTouchID() {
        guard machine.biometrics, !machine.touchIDLocked, !machine.finished else { return }
        context?.invalidate()
        let context = LAContext()
        context.localizedFallbackTitle = ""
        context.localizedCancelTitle = "Cancel"
        self.context = context
        authView?.removeFromSuperview()
        let view = LAAuthenticationView(context: context, controlSize: .large)
        view.translatesAutoresizingMaskIntoConstraints = false
        touchSlot.addSubview(view)
        NSLayoutConstraint.activate([view.centerXAnchor.constraint(equalTo: touchSlot.centerXAnchor),
                                     view.centerYAnchor.constraint(equalTo: touchSlot.centerYAnchor)])
        authView = view
        let reason = UnlockCard.wording(request).detail
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { ok, error in
            let code = (error as? LAError)?.code
            DispatchQueue.main.async { [weak self] in
                guard let self, self.context === context else { return }
                self.touchIDAnswered(ok, code, context: context)
            }
        }
    }

    private func touchIDAnswered(_ ok: Bool, _ code: LAError.Code?, context: LAContext) {
        if ok {
            finish(after: .touchIDSucceeded, context: context)
            return
        }
        switch code {
        case .biometryLockout: send(.touchIDFailed(.lockedOut))
        case .biometryNotAvailable, .biometryNotEnrolled, .biometryDisconnected, .invalidContext: send(.touchIDFailed(.unavailable))
        case .userCancel, .appCancel, .systemCancel:
            // Lima cancelled it (a switch to the password) or you did.
            if machine.mode == .touchID && !finishing { send(.touchIDFailed(.cancelled)) }
        default:
            send(.touchIDFailed(.notRecognised))
            if machine.mode == .touchID { startTouchID() }
        }
    }

    // MARK: Password

    @objc private func submitPassword() {
        guard machine.passwordEnabled, !checking else { return }
        let typed = passwordField.stringValue
        guard !typed.isEmpty else { return }
        checking = true
        render()
        Task.detached {
            let ok = UnlockCardPanel.verifyPassword(typed)
            await MainActor.run { [weak self] in
                guard let self else { return }
                self.checking = false
                self.passwordField.stringValue = ""
                if ok { self.finish(after: .passwordChecked(true), context: nil) } else { self.send(.passwordChecked(false)); self.shake() }
            }
        }
    }

    /// A key macOS opens only after your password: its own sheet.
    private func systemPassword() {
        let context = LAContext()
        context.localizedCancelTitle = "Cancel"
        self.context?.invalidate()
        self.context = context
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: UnlockCard.wording(request).detail) { ok, _ in
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                if ok { self.finish(after: .systemPassword(true), context: context) } else { self.send(.systemPassword(false)); self.startTouchID() }
            }
        }
    }

    private func shake() {
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let animation = CAKeyframeAnimation(keyPath: "transform.translation.x")
        animation.values = [0, -8, 8, -5, 5, 0]
        animation.duration = 0.3
        passwordRow.wantsLayer = true
        passwordRow.layer?.add(animation, forKey: "shake")
    }

    // MARK: Choices

    @objc private func usePIN() { send(.usePIN) }
    @objc private func cancel() { send(.cancel) }
    @objc private func useTouchID() {
        send(.chooseTouchID)
        startTouchID()
    }
    @objc private func usePassword() {
        if machine.passwordStyle == .system { systemPassword(); return }
        send(.choosePassword)
        context?.invalidate()
    }

    func controlTextDidChange(_ notification: Notification) {
        if machine.passwordFailures > 0 && machine.passwordEnabled { message.stringValue = "" }
    }

    // MARK: Ending

    private func send(_ event: UnlockCardMachine.Event) {
        machine.handle(event)
        if let outcome = machine.outcome { close(outcome) } else { render() }
    }

    /// It's you: with a key to open, the enclave's half is computed here
    /// with the context that just said yes.
    private func finish(after event: UnlockCardMachine.Event, context: LAContext?) {
        machine.handle(event)
        guard var outcome = machine.outcome else { render(); return }
        if let agreement = request.agreement {
            do {
                outcome.key = try EnclaveSeal.wrappingKey(handle: agreement.handle, peer: agreement.peer, info: agreement.info, context: context)
                    .withUnsafeBytes { Data($0) }
            } catch {
                outcome = .init(result: .cancelled, message: "This key can't be opened on this Mac any more.")
            }
        }
        close(outcome)
    }

    private func close(_ outcome: UnlockCard.Outcome) {
        guard !finishing else { return }
        finishing = true
        context?.invalidate()
        UnlockCardPanel.emit(outcome)
        let motion = UnlockCard.motion(reduceMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
        guard motion.duration > 0 else { hideAndExit(); return }
        animateScale(from: 1, to: 0.97, duration: motion.duration * 0.75)
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = motion.duration * 0.75
            context.timingFunction = CAMediaTimingFunction(name: .easeIn)
            panel.animator().alphaValue = 0
        }, completionHandler: { MainActor.assumeIsolated { UnlockCardController.current?.hideAndExit() } })
    }

    private func hideAndExit() {
        panel.orderOut(nil)
        // The keyboard goes back to Lima (the PIN dots, or the page).
        if let previous, previous.processIdentifier != ProcessInfo.processInfo.processIdentifier {
            previous.activate()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { exit(0) }
    }
}
