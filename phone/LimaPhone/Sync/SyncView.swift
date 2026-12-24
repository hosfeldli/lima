import SwiftUI

/// Lima's settings on the phone: for now, Sync with your Macs. Pushed from Pages
/// (its gear); "sync" opens the Sync screen.
struct SettingsView: View {
    private let sync = PhoneSync.shared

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
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
    }
}

enum SettingsRoute: Hashable { case settings, sync }

/// Pair with your Mac by the code in Lima's Sync window, or turn sync off.
struct SyncView: View {
    private let sync = PhoneSync.shared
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
            } else {
                pairing
            }
            SwiftUI.Section {
                Text("With “Show iPhone tabs on your Mac” on, your Macs show the pages open in Search in an iPhone container, and a page opened there opens here. A page in front here follows on your Mac, view only; a click there takes it over. YouTube stays on this iPhone.")
                Text("Recipe timers in your Cookbook follow your Macs: start, pause or add time on either. Everything is sealed on the device with your code; Lima's server sees only encrypted data.")
                Text("iOS doesn't keep Lima listening while it's closed, so a timer started on your Mac arrives the next time Lima is open here.")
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
            Text("This iPhone forgets the code, and its timers and tabs leave Lima's server: your Macs' iPhone containers go. Your Macs keep their own. To sync again, enter the code.")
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
