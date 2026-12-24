import SwiftUI

/// Lima's recipe view on the phone: the recipe and nothing else. Scale the servings,
/// switch grams and cups, tick what you have, start a step's timer, then cook.
struct RecipeView: View {
    @State private var model: RecipeModel
    /// Offers Save to Cookbook: the recipe came from a page.
    private let showsSave: Bool
    private let onDelete: (() -> Void)?

    init(model: RecipeModel, showsSave: Bool = false, onDelete: (() -> Void)? = nil) {
        _model = State(initialValue: model)
        self.showsSave = showsSave
        self.onDelete = onDelete
    }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var cooking = false
    @State private var note = ""
    @State private var noteTask: Task<Void, Never>?
    @State private var saving = false
    @State private var saveError: String?
    @State private var confirmDelete = false
    @State private var chapters: [String] = []
    private let timers = CookTimers.shared
    private let store = CookbookStore.shared

    var body: some View {
        Group {
            if let facts = model.facts {
                content(facts)
            } else if let failure = model.failure {
                ContentUnavailableView("This recipe didn't open", systemImage: "exclamationmark.triangle", description: Text(failure))
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task {
            note = model.note
            await model.refresh()
            if let names = try? await ModuleHost.shared.call("phone-cookbook.js", "library", [.array(store.newestFirst)])["names"].array {
                chapters = names.compactMap(\.string)
            }
        }
        .fullScreenCover(isPresented: $cooking) { CookingView(model: model) }
        .toolbar { toolbar }
        .confirmationDialog("Delete this recipe from the Cookbook?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete Recipe", role: .destructive) {
                store.delete(model.id)
                onDelete?()
                dismiss()
            }
        }
        .alert("The recipe wasn't saved", isPresented: .constant(saveError != nil), presenting: saveError) { _ in
            Button("OK") { saveError = nil }
        } message: { Text($0) }
    }

    private func content(_ facts: RecipeFacts) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                header(facts)
                ingredients(facts)
                method(facts)
                if model.saved { notes }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) { cookBar(facts) }
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: Header

    private func header(_ facts: RecipeFacts) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let url = facts.imageURL {
                AsyncImage(url: url, transaction: Transaction(animation: .easeOut(duration: 0.25))) { phase in
                    if let image = phase.image {
                        image.resizable().aspectRatio(contentMode: .fill)
                    } else {
                        Rectangle().fill(.quaternary)
                    }
                }
                .frame(height: 220)
                .frame(maxWidth: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                .accessibilityHidden(true)
            }
            Text(facts.title)
                .font(.largeTitle.weight(.bold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
            if !facts.facts.isEmpty {
                Text(facts.facts).font(.subheadline).foregroundStyle(.secondary)
            }
            if !facts.description.isEmpty {
                Text(facts.description).font(.body).foregroundStyle(.secondary).lineLimit(5)
            }
        }
    }

    // MARK: Ingredients

    private func ingredients(_ facts: RecipeFacts) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center) {
                Text("You'll need").font(.title2.weight(.semibold))
                Spacer()
                Picker("Measures", selection: Binding(get: { facts.system }, set: { model.setSystem($0) })) {
                    Text("Grams").tag("grams")
                    Text("Cups").tag("cups")
                }
                .pickerStyle(.segmented)
                .frame(width: 150)
            }
            ServingsControl(servings: facts.servings) { model.setServings($0) }
            if facts.scaled {
                Text("Scaled from \(facts.written). Times and temperatures stay the same.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(facts.ingredients) { item in
                    if let group = item.group {
                        Text(group).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                            .textCase(.uppercase).padding(.top, 14).padding(.bottom, 4)
                    } else if let index = item.index {
                        IngredientRow(item: item, checked: model.checked.contains(index)) { model.toggleChecked(index) }
                    }
                }
            }
        }
    }

    // MARK: Method

    private func method(_ facts: RecipeFacts) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Text("Method").font(.title2.weight(.semibold))
                Spacer()
                if !facts.parts.isEmpty { Text(facts.parts).font(.footnote).foregroundStyle(.secondary) }
            }
            ForEach(Array(facts.steps.enumerated()), id: \.element.id) { position, step in
                if !step.section.isEmpty, position == 0 || facts.steps[position - 1].section != step.section {
                    Text(step.section).font(.footnote.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
                }
                HStack(alignment: .top, spacing: 14) {
                    StepMark(number: position + 1, done: model.done.contains(step.index)) { model.toggleDone(step.index) }
                    VStack(alignment: .leading, spacing: 10) {
                        Text(step.text)
                            .foregroundStyle(model.done.contains(step.index) ? .secondary : .primary)
                            .fixedSize(horizontal: false, vertical: true)
                        if !step.timers.isEmpty {
                            FlowRow(spacing: 8) {
                                ForEach(Array(step.timers.enumerated()), id: \.offset) { index, timer in
                                    TimerChip(timer: timer, recipe: model.id, recipeTitle: facts.title, step: step.index, index: index)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private var notes: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Your notes").font(.title2.weight(.semibold))
            TextField("What you'd change next time", text: $note, axis: .vertical)
                .lineLimit(3...10)
                .padding(12)
                .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .onChange(of: note) { _, text in
                    noteTask?.cancel()
                    noteTask = Task {
                        try? await Task.sleep(for: .milliseconds(500))
                        if !Task.isCancelled { model.setNote(text) }
                    }
                }
        }
    }

    private func cookBar(_ facts: RecipeFacts) -> some View {
        Button {
            cooking = true
        } label: {
            Label(timers.timers(for: model.id).isEmpty ? "Start Cooking" : "Back to Cooking", systemImage: "frying.pan")
                .font(.headline)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .disabled(facts.steps.isEmpty)
        .padding(.horizontal, 20)
        .padding(.vertical, 10)
        .background(.bar)
    }

    // MARK: Toolbar

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if showsSave && !model.saved {
            ToolbarItem(placement: .confirmationAction) {
                Button {
                    saving = true
                    Task {
                        do { try await model.save() } catch { saveError = error.localizedDescription }
                        saving = false
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    }
                } label: {
                    if saving { ProgressView() } else { Text("Save to Cookbook").bold() }
                }
                .disabled(saving || model.facts == nil)
            }
        } else if showsSave {
            ToolbarItem(placement: .confirmationAction) {
                Label("In your Cookbook", systemImage: "checkmark.circle.fill")
                    .labelStyle(.titleAndIcon).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
            }
        }
        if model.saved {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button(store.isShopping(model.id) ? "Remove from Shopping List" : "Add to Shopping List",
                           systemImage: store.isShopping(model.id) ? "cart.badge.minus" : "cart.badge.plus") {
                        store.toggleShopping(model.id)
                    }
                    Menu("Chapter", systemImage: "book") {
                        Picker("Chapter", selection: Binding(get: { model.record["chapter"].textValue }, set: { model.setChapter($0) })) {
                            Text("Picked for you").tag("")
                            ForEach(chapters, id: \.self) { Text($0).tag($0) }
                        }
                    }
                    if let url = model.facts?.sourceURL {
                        Link(destination: url) { Label("Original on \(model.facts?.source.site ?? "the web")", systemImage: "safari") }
                    }
                    Divider()
                    Button("Delete Recipe", systemImage: "trash", role: .destructive) { confirmDelete = true }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("More")
            }
        }
    }
}

/// "− 4 servings +".
struct ServingsControl: View {
    let servings: Int
    var change: (Int) -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button { change(servings - 1) } label: { Image(systemName: "minus").frame(width: 44, height: 36) }
                .disabled(servings <= 1)
                .accessibilityLabel("Fewer servings")
            Text("\(servings) serving\(servings == 1 ? "" : "s")")
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .frame(minWidth: 96)
                .contentTransition(.numericText(value: Double(servings)))
            Button { change(servings + 1) } label: { Image(systemName: "plus").frame(width: 44, height: 36) }
                .disabled(servings >= 99)
                .accessibilityLabel("More servings")
        }
        .buttonStyle(.plain)
        .background(.quaternary.opacity(0.6), in: Capsule())
        .sensoryFeedback(.selection, trigger: servings)
        .animation(.snappy, value: servings)
    }
}

struct IngredientRow: View {
    let item: RecipeFacts.Ingredient
    let checked: Bool
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(checked ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(.tertiary))
                    .font(.body)
                VStack(alignment: .leading, spacing: 2) {
                    (Text(item.amount ?? "").fontWeight(.semibold) + Text((item.amount ?? "").isEmpty ? "" : " ") + Text(item.name ?? ""))
                        .strikethrough(checked, color: .secondary)
                        .foregroundStyle(checked ? .secondary : .primary)
                        .multilineTextAlignment(.leading)
                    if item.gentle == true {
                        Text("Scaled gently: taste and adjust").font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 9)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            if let swap = item.swap { Text("Swap: \(swap)") }
        }
        .accessibilityAddTraits(checked ? .isSelected : [])
    }
}

/// A step's number; tap it when the step is done.
struct StepMark: View {
    let number: Int
    let done: Bool
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            ZStack {
                Circle().fill(done ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(.quaternary.opacity(0.7)))
                if done {
                    Image(systemName: "checkmark").font(.footnote.weight(.bold)).foregroundStyle(Color(uiColor: .systemBackground))
                } else {
                    Text("\(number)").font(.footnote.weight(.semibold).monospacedDigit())
                }
            }
            .frame(width: 30, height: 30)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Step \(number)\(done ? ", done" : "")")
        .sensoryFeedback(.selection, trigger: done)
    }
}

/// A step's time: tap to start a timer, tap again to pause or resume it. Hold for
/// five more minutes or Reset. A timer started on a Mac shows on its step here.
struct TimerChip: View {
    let timer: RecipeFacts.Timer
    let recipe: String
    let recipeTitle: String
    let step: Int
    /// The timer's place in its step: with the recipe and step, its id on every device.
    let index: Int
    var large = false
    private let timers = CookTimers.shared

    var body: some View {
        let current = timers.timer(recipe: recipe, step: step, index: index)
        Button {
            if let current { timers.toggle(current.sid) } else {
                timers.start(label: timer.label, recipe: recipe, recipeTitle: recipeTitle, step: step, index: index, seconds: timer.seconds)
            }
        } label: {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let status = current?.status(at: context.date)
                HStack(spacing: 6) {
                    Image(systemName: status == .done ? "bell.fill" : status == .paused ? "pause.fill" : "timer")
                    if let current {
                        Text(status == .done ? "Done" : CookTimers.clock(current.left(at: context.date)))
                            .monospacedDigit()
                    } else {
                        Text(timer.label)
                    }
                }
                .font(large ? .title3.weight(.semibold) : .subheadline.weight(.medium))
                .padding(.horizontal, large ? 18 : 12)
                .padding(.vertical, large ? 12 : 7)
                .foregroundStyle(status == .running || status == .done ? Color(uiColor: .systemBackground) : .primary)
                .background(status == .running || status == .done ? AnyShapeStyle(Theme.accent)
                            : status == .paused ? AnyShapeStyle(Theme.accent.opacity(0.18)) : AnyShapeStyle(.quaternary.opacity(0.7)), in: Capsule())
            }
        }
        .buttonStyle(.plain)
        .contextMenu {
            if let current { TimerActions(timer: current) }
        }
        .accessibilityLabel(label(current))
        .accessibilityHint(timer.typical ? "A typical time for this step; the recipe doesn't give one." : "")
        .accessibilityActions {
            if let current { TimerActions(timer: current) }
        }
    }

    private func label(_ current: CookTimers.Timer?) -> String {
        switch current?.status(at: Date()) {
        case nil: "Start a \(timer.label) timer"
        case .running: "Pause the \(timer.label) timer"
        case .paused: "Resume the \(timer.label) timer"
        default: "Put away the \(timer.label) timer"
        }
    }
}

/// Pause or Resume, Add 5 Minutes and Reset, for a timer's menu.
struct TimerActions: View {
    let timer: CookTimers.Timer
    private let timers = CookTimers.shared

    var body: some View {
        let status = timer.status(at: Date())
        if status == .running {
            Button("Pause", systemImage: "pause") { timers.pause(timer.sid) }
        } else if status == .paused {
            Button("Resume", systemImage: "play") { timers.resume(timer.sid) }
        }
        Button("Add 5 Minutes", systemImage: "plus") { timers.addFive(timer.sid) }
        Button("Reset", systemImage: "arrow.counterclockwise", role: .destructive) { timers.reset(timer.sid) }
    }
}
