import SwiftUI

/// Cooking mode: one step at a time, large, with the screen kept on. Each step's
/// timers come from the recipe's own times (or a typical time when it gives none).
/// Swipe or tap Next; what you need is one tap away.
struct CookingView: View {
    let model: RecipeModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var position = 0
    @State private var forward = true
    @State private var hints: [RecipeModel.Hint] = []
    @State private var showIngredients = false
    private let timers = CookTimers.shared

    var body: some View {
        let steps = model.facts?.cookingOrder ?? []
        NavigationStack {
            VStack(spacing: 0) {
                progress(steps.count)
                if steps.indices.contains(position) {
                    stepPage(steps[position], count: steps.count)
                        .id(position)
                        .transition(transition)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .gesture(swipe(steps.count))
                }
                running
                controls(steps)
            }
            .navigationTitle(model.facts?.title ?? "Cooking")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("What You Need", systemImage: "list.bullet") { showIngredients = true }
                }
            }
            .sheet(isPresented: $showIngredients) { ingredientsSheet }
        }
        .onAppear {
            // The screen stays on while you cook.
            UIApplication.shared.isIdleTimerDisabled = true
            model.cooked()
        }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        .task(id: position) {
            guard steps.indices.contains(position) else { return }
            hints = await model.hints(for: steps[position].index)
        }
    }

    private var transition: AnyTransition {
        reduceMotion ? .opacity : .asymmetric(insertion: .move(edge: forward ? .trailing : .leading).combined(with: .opacity),
                                               removal: .move(edge: forward ? .leading : .trailing).combined(with: .opacity))
    }

    private func go(to next: Int, count: Int) {
        guard (0..<count).contains(next), next != position else { return }
        forward = next > position
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy(duration: 0.32)) { position = next }
    }

    private func swipe(_ count: Int) -> some Gesture {
        DragGesture(minimumDistance: 30).onEnded { value in
            guard abs(value.translation.width) > abs(value.translation.height) else { return }
            go(to: position + (value.translation.width < 0 ? 1 : -1), count: count)
        }
    }

    private func progress(_ count: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(count > 0 ? "Step \(position + 1) of \(count)" : "No steps")
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .foregroundStyle(.secondary)
                .contentTransition(.numericText())
            GeometryReader { geometry in
                ZStack(alignment: .leading) {
                    Capsule().fill(.quaternary)
                    Capsule().fill(Theme.accent)
                        .frame(width: count > 0 ? geometry.size.width * CGFloat(position + 1) / CGFloat(count) : 0)
                }
            }
            .frame(height: 4)
            .animation(reduceMotion ? nil : .snappy, value: position)
        }
        .padding(.horizontal, 24)
        .padding(.top, 8)
    }

    private func stepPage(_ step: RecipeFacts.Step, count: Int) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if !step.section.isEmpty {
                    Text(step.section).font(.headline).foregroundStyle(.secondary).textCase(.uppercase)
                }
                Text(step.text)
                    .font(.system(.title, design: .default, weight: .medium))
                    .lineSpacing(6)
                    .fixedSize(horizontal: false, vertical: true)
                if !step.timers.isEmpty {
                    FlowRow {
                        ForEach(step.timers, id: \.self) { timer in
                            TimerChip(timer: timer, recipe: model.id, recipeTitle: model.facts?.title ?? "", step: step.index, index: timer.index, large: true)
                        }
                    }
                }
                if !hints.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(hints, id: \.self) { hint in
                            VStack(alignment: .leading, spacing: 2) {
                                if !hint.title.isEmpty { Text(hint.title).font(.subheadline.weight(.semibold)) }
                                Text(hint.text).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                }
            }
            .padding(24)
        }
    }

    /// Timers running for this recipe, wherever they were started.
    @ViewBuilder
    private var running: some View {
        let mine = timers.timers(for: model.id)
        if !mine.isEmpty {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(mine) { timer in
                            let status = timer.status(at: context.date)
                            Menu {
                                TimerActions(timer: timer)
                            } label: {
                                HStack(spacing: 8) {
                                    if status == .paused { Image(systemName: "pause.fill").font(.caption) }
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(status == .done ? "Done" : CookTimers.clock(timer.left(at: context.date)))
                                            .font(.headline.monospacedDigit())
                                        Text("Step \((model.facts?.cookingOrder.firstIndex { $0.index == timer.step } ?? 0) + 1) · \(Self.plain(timer.label))")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                .padding(.horizontal, 14).padding(.vertical, 8)
                                .background(.quaternary.opacity(status == .paused ? 0.3 : 0.6), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            } primaryAction: {
                                timers.toggle(timer.sid)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Step \((model.facts?.cookingOrder.firstIndex { $0.index == timer.step } ?? 0) + 1) timer, \(status == .done ? "done" : status == .paused ? "paused" : "running")")
                            .accessibilityHint(status == .running ? "Pauses the timer; hold for more" : status == .paused ? "Resumes the timer; hold for more" : "Puts the timer away")
                        }
                    }
                    .padding(.horizontal, 24)
                }
            }
            .padding(.bottom, 8)
            .transition(.opacity)
        }
    }

    /// A Mac's timer label starts "Step 2, …"; the row says the step itself.
    static func plain(_ label: String) -> String {
        label.replacingOccurrences(of: #"^Step \d+, "#, with: "", options: .regularExpression)
    }

    private func controls(_ steps: [RecipeFacts.Step]) -> some View {
        HStack(spacing: 12) {
            Button {
                go(to: position - 1, count: steps.count)
            } label: {
                Label("Back", systemImage: "chevron.left").frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .disabled(position == 0)
            Button {
                if steps.indices.contains(position) { model.markDone(steps[position].index) }
                if position == steps.count - 1 { dismiss() } else { go(to: position + 1, count: steps.count) }
            } label: {
                Label(position == steps.count - 1 ? "Finish" : "Next", systemImage: position == steps.count - 1 ? "checkmark" : "chevron.right")
                    .labelStyle(TrailingIcon())
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
        }
        .font(.title3.weight(.semibold))
        .controlSize(.large)
        .padding(.horizontal, 24)
        .padding(.bottom, 12)
    }

    private var ingredientsSheet: some View {
        NavigationStack {
            List {
                if let facts = model.facts {
                    SwiftUI.Section {
                        ForEach(facts.ingredients) { item in
                            if let group = item.group {
                                Text(group).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                            } else if let index = item.index {
                                IngredientRow(item: item, checked: model.checked.contains(index)) { model.toggleChecked(index) }
                            }
                        }
                    } header: {
                        Text("\(facts.servings) serving\(facts.servings == 1 ? "" : "s")")
                    }
                }
            }
            .navigationTitle("What You Need")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showIngredients = false } } }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct TrailingIcon: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) { configuration.title; configuration.icon }
    }
}

/// Lays chips out in rows, wrapping as needed.
struct FlowRow: Layout {
    var spacing: CGFloat = 10

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width { x = 0; y += row + spacing; row = 0 }
            x += size.width + spacing
            row = max(row, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: widest, height: y + row)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, row: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX { x = bounds.minX; y += row + spacing; row = 0 }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            row = max(row, size.height)
        }
    }
}
