import SwiftUI

/// Lima's settings on the phone: Sync with your Macs, and which page Lima opens
/// to. Pushed from Pages (its gear); "sync" opens the Sync screen.
struct SettingsView: View {
    private let sync = PhoneSync.shared
    @Bindable private var router = AppRouter.shared

    var body: some View {
        List {
            SwiftUI.Section {
                NavigationLink(value: SettingsRoute.sync) {
                    LabeledContent {
                        Text(sync.paired ? "On" : "Off")
                    } label: {
                        Label("Sync with Your Macs", systemImage: "arrow.triangle.2.circlepath")
                    }
                }
            }
            SwiftUI.Section {
                Picker(selection: $router.startPage) {
                    ForEach(AppSettings.StartPage.allCases) { page in Text(page.title).tag(page) }
                } label: {
                    Label("Open Lima To", systemImage: "rectangle.portrait.on.rectangle.portrait")
                }
                .accessibilityIdentifier("settings-start-page")
            } footer: {
                Text("When Lima starts. Coming back to Lima keeps the page you were on, and a widget opens its own page.")
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
    }
}

enum SettingsRoute: Hashable { case settings, sync }

/// Pair with your Mac by the code in Lima's Sync window, or turn sync off.
struct SyncView: View {
    private let sync = PhoneSync.shared
    private let records = PhoneRecordSync.shared
    private let tabs = PhoneTabs.shared
    @State private var typed = ""
    @State private var working = false
    @State private var failure: String?
    @State private var confirmOff = false
    @FocusState private var focused: Bool

    var body: some View {
        List {
            if let code = sync.paired ? sync.code : nil {
                paired(code)
                kinds
            } else {
                pairing
            }
            SwiftUI.Section {
                Text("Your Notebook and Cookbook sync with your Macs: a note edited here and on a Mac merges, and a note or recipe you delete goes from both. Recipe timers follow too. Locked notes stay on each device. Everything is sealed on the device with your code; Lima's server sees only encrypted data.")
                Text("With “Show iPhone tabs on your Mac” on, your Macs show the pages open in Search in an iPhone container, and a page opened there opens here. A page in front here follows on your Mac, view only; a click there takes it over. YouTube stays on this iPhone.")
                Text("iOS doesn't keep Lima listening while it's closed, so what changed on your Mac arrives the next time Lima is open here.")
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .listRowBackground(Color.clear)
        }
        .navigationTitle("Sync")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Turn off sync on this iPhone?", isPresented: $confirmOff, titleVisibility: .visible) {
            Button("Turn Off", role: .destructive) { Task { await sync.turnOff() } }
        } message: {
            Text("This iPhone forgets the code, and what it sent leaves Lima's server: your Macs' iPhone containers go. Your notes and recipes stay here, and your Macs keep theirs. To sync again, enter the code.")
        }
    }

    private var pairing: some View {
        SwiftUI.Section {
            VStack(alignment: .leading, spacing: 14) {
                Text("Pair with your Mac").font(.title3.weight(.semibold))
                Text("On your Mac, open Lima's Settings, then Sync. Enter the code shown there, under “Code for your other Macs”.")
                    .font(.subheadline).foregroundStyle(.secondary)
                TextField("XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-X", text: $typed)
                    .font(.body.monospaced())
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .focused($focused)
                    .submitLabel(.go)
                    #if DEBUG
                    // `-LimaSyncCode <code>` fills the field on a test device that
                    // nothing can type into; Pair is still a real tap.
                    .onAppear { if typed.isEmpty, let code = UserDefaults.standard.string(forKey: "LimaSyncCode") { typed = code } }
                    #endif
                    .onSubmit(pair)
                    .accessibilityIdentifier("sync-code")
                    .accessibilityLabel("Sync code from your Mac")
                    .padding(12)
                    .padding(.trailing, typed.isEmpty ? 0 : 28)
                    .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(alignment: .trailing) {
                        if !typed.isEmpty {
                            Button("Clear", systemImage: "xmark.circle.fill") { typed = ""; failure = nil; focused = true }
                                .labelStyle(.iconOnly)
                                .foregroundStyle(.secondary)
                                .buttonStyle(.plain)
                                .padding(.trailing, 12)
                        }
                    }
                if let failure {
                    Text(failure).font(.subheadline).foregroundStyle(.red)
                        .accessibilityIdentifier("sync-failure")
                }
                Button(action: pair) {
                    HStack {
                        if working { ProgressView().tint(Color(uiColor: .systemBackground)) }
                        Text(working ? "Checking…" : "Pair")
                    }
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(working || typed.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .padding(.vertical, 8)
        }
    }

    private func paired(_ code: String) -> some View {
        SwiftUI.Section {
            VStack(alignment: .leading, spacing: 8) {
                Label("Paired with your Macs", systemImage: "checkmark.circle.fill")
                    .font(.headline)
                    .foregroundStyle(Theme.signal)
                    .accessibilityIdentifier("sync-paired")
                Text(sync.problem ?? "This iPhone shows up on your Macs as “\(PhoneSync.name)”.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            .padding(.vertical, 6)
            Toggle("Show iPhone tabs on your Mac", isOn: Binding(get: { tabs.on }, set: { value in Task { await tabs.setOn(value) } }))
                .accessibilityIdentifier("sync-show-tabs")
            LabeledContent("Code", value: code).font(.subheadline.monospaced())
            Button("Turn Off", role: .destructive) { confirmOff = true }
        }
    }

    /// The two switches, this iPhone's own, as each Mac's are its own.
    private var kinds: some View {
        SwiftUI.Section {
            kindSwitch("notebook", title: "Notebook", detail: "Notes and their history.")
            kindSwitch("cookbook", title: "Cookbook", detail: "Your saved recipes and their timers.")
        } header: {
            Text("What syncs")
        }
    }

    private func kindSwitch(_ kind: String, title: String, detail: String) -> some View {
        Toggle(isOn: Binding(get: { sync.switchedOn(kind) }, set: { on in Task { await sync.setKind(kind, on: on) } })) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                let coverage = records.coverage(kind)
                Text(coverage.isEmpty ? detail : coverage).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityIdentifier("sync-kind-\(kind)")
    }

    private func pair() {
        guard !working else { return }
        working = true
        failure = nil
        Task {
            defer { working = false }
            do {
                try await sync.pair(typed)
                typed = ""
                focused = false
            } catch {
                failure = error.localizedDescription
            }
        }
    }
}
