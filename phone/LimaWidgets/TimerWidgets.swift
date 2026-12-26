import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit
#if canImport(AlarmKit)
import AlarmKit
#endif

/// Cooking Timers: the running and paused recipe timers, counting down live; a tap
/// opens the recipe.
struct TimersWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "dev.lima.phone.timers", provider: SnapshotProvider()) { entry in
            TimersView(timers: entry.snapshot.timersInOrder)
        }
        .configurationDisplayName("Cooking Timers")
        .description("Your recipe timers, from this iPhone and your Macs.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular])
    }
}

extension WidgetSnapshot.TimerItem {
    var link: URL { saved ? LimaLink.recipe(recipe).url : LimaLink.page(.cookbook).url }
    var metadata: CookTimerMetadata { CookTimerMetadata(sid: sid, recipe: recipe, saved: saved, label: label, title: title) }
}

/// Stop on the widget: the timer ends everywhere, its alarm and Live Activity too.
struct StopTimerButton: View {
    let timer: WidgetSnapshot.TimerItem

    var body: some View {
        Button(intent: CookTimerIntent(.stop, timer.metadata, alarm: timer.alarm)) {
            Image(systemName: "xmark").font(.caption.weight(.bold))
                .frame(width: 26, height: 26)
                .background(.quaternary, in: Circle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .accessibilityLabel("Stop \(timer.label)")
    }
}

/// A timer's time left: counting down while it runs, still while it's paused.
struct TimeLeft: View {
    let timer: WidgetSnapshot.TimerItem

    var body: some View {
        if let endsAt = timer.endsAt {
            Text(timerInterval: Date.now...max(endsAt, .now), countsDown: true)
                .monospacedDigit()
        } else {
            Text(Duration.seconds(timer.remaining ?? 0), format: .time(pattern: (timer.remaining ?? 0) >= 3600 ? .hourMinuteSecond : .minuteSecond))
                .monospacedDigit()
        }
    }
}

struct TimersView: View {
    let timers: [WidgetSnapshot.TimerItem]
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            switch family {
            case .accessoryCircular: circular
            case .accessoryRectangular: rectangular
            case .systemMedium: medium
            default: small
            }
        }
        .widgetURL(timers.first?.link ?? LimaLink.page(.cookbook).url)
        .limaWidgetBackground()
    }

    private var empty: some View {
        VStack(spacing: 6) {
            Image(systemName: "timer").font(.title2).foregroundStyle(Theme.accent)
            Text("No timers running").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder
    private var small: some View {
        if let timer = timers.first {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .top) {
                    Label(timer.paused ? "Paused" : "Timer", systemImage: timer.paused ? "pause.fill" : "timer")
                        .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    Spacer(minLength: 4)
                    StopTimerButton(timer: timer)
                }
                Spacer()
                TimeLeft(timer: timer).font(.system(size: 34, weight: .semibold, design: .rounded)).lineLimit(1).minimumScaleFactor(0.6)
                Text(timer.label).font(.subheadline.weight(.medium)).lineLimit(1)
                Text(timer.title).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                if timers.count > 1 {
                    Text("+\(timers.count - 1) more").font(.caption2).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            empty
        }
    }

    @ViewBuilder
    private var medium: some View {
        if timers.isEmpty { empty } else {
            VStack(alignment: .leading, spacing: 6) {
                Label("Cooking Timers", systemImage: "timer").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accent)
                ForEach(timers.prefix(3)) { timer in
                    Link(destination: timer.link) {
                        HStack {
                            VStack(alignment: .leading, spacing: 0) {
                                Text(timer.label).font(.subheadline.weight(.medium)).lineLimit(1)
                                Text(timer.title).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer(minLength: 6)
                            if timer.paused { Image(systemName: "pause.fill").font(.caption).foregroundStyle(.secondary) }
                            TimeLeft(timer: timer).font(.title3.weight(.semibold)).frame(maxWidth: 90, alignment: .trailing)
                            StopTimerButton(timer: timer)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
                Spacer(minLength: 0)
            }
        }
    }

    @ViewBuilder
    private var rectangular: some View {
        if let timer = timers.first {
            VStack(alignment: .leading, spacing: 0) {
                Label(timer.label, systemImage: timer.paused ? "pause.fill" : "timer").font(.headline).lineLimit(1)
                TimeLeft(timer: timer).font(.title3.weight(.semibold))
                Text(timer.title).font(.caption).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            Label("No timers", systemImage: "timer")
        }
    }

    @ViewBuilder
    private var circular: some View {
        if let timer = timers.first, let endsAt = timer.endsAt {
            ProgressView(timerInterval: endsAt.addingTimeInterval(-timer.duration)...max(endsAt, .now), countsDown: true) {
                Image(systemName: "timer")
            } currentValueLabel: {
                Text(timerInterval: Date.now...max(endsAt, .now), countsDown: true).monospacedDigit()
            }
            .progressViewStyle(.circular)
        } else if let timer = timers.first {
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Image(systemName: "pause.fill").font(.caption2)
                    TimeLeft(timer: timer).font(.caption.weight(.semibold))
                }
            }
        } else {
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "timer").font(.title2)
            }
        }
    }
}

#if canImport(AlarmKit)
/// A recipe timer's alarm as a Live Activity, on the Lock Screen and in the
/// Dynamic Island, as AlarmKit asks of an app with countdowns. Its buttons are
/// CookTimerIntent, so they change the timer, synced, not just the alarm.
@available(iOS 26, *)
struct TimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<CookTimerMetadata>.self) { context in
            TimerActivityView(state: context.state, metadata: context.attributes.metadata)
                .padding(16)
                .activityBackgroundTint(Color.black.opacity(0.75))
                .activitySystemActionForegroundColor(CookTimerAlarm.tint)
                .widgetURL(link(context.attributes.metadata))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.attributes.metadata?.label ?? "Timer", systemImage: "timer").font(.headline).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    TimerActivityClock(state: context.state).font(.title2.weight(.semibold))
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack {
                        Text(context.attributes.metadata?.title ?? "").font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                        Spacer()
                        TimerActivityButtons(state: context.state, metadata: context.attributes.metadata)
                    }
                }
            } compactLeading: {
                Image(systemName: "timer").foregroundStyle(CookTimerAlarm.tint)
            } compactTrailing: {
                TimerActivityClock(state: context.state).frame(maxWidth: 56)
            } minimal: {
                Image(systemName: "timer").foregroundStyle(CookTimerAlarm.tint)
            }
            .widgetURL(link(context.attributes.metadata))
        }
    }

    private func link(_ metadata: CookTimerMetadata?) -> URL {
        guard let metadata, metadata.saved else { return LimaLink.page(.cookbook).url }
        return LimaLink.recipe(metadata.recipe).url
    }
}

@available(iOS 26, *)
struct TimerActivityView: View {
    let state: AlarmPresentationState
    let metadata: CookTimerMetadata?

    var body: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                Text(metadata?.label ?? "Timer").font(.headline).foregroundStyle(.white).lineLimit(1)
                Text(metadata?.title ?? "").font(.subheadline).foregroundStyle(.white.opacity(0.7)).lineLimit(1)
                TimerActivityClock(state: state).font(.system(size: 36, weight: .semibold, design: .rounded)).foregroundStyle(.white)
            }
            Spacer()
            TimerActivityButtons(state: state, metadata: metadata)
        }
    }
}

@available(iOS 26, *)
struct TimerActivityClock: View {
    let state: AlarmPresentationState

    var body: some View {
        switch state.mode {
        case .countdown(let countdown):
            Text(timerInterval: Date.now...max(countdown.fireDate, .now), countsDown: true).monospacedDigit()
        case .paused(let paused):
            let left = max(0, paused.totalCountdownDuration - paused.previouslyElapsedDuration)
            Text(Duration.seconds(left), format: .time(pattern: left >= 3600 ? .hourMinuteSecond : .minuteSecond)).monospacedDigit()
        case .alert:
            Text("Done")
        @unknown default:
            Text("")
        }
    }
}

@available(iOS 26, *)
struct TimerActivityButtons: View {
    let state: AlarmPresentationState
    let metadata: CookTimerMetadata?

    var body: some View {
        if let metadata {
            HStack(spacing: 8) {
                switch state.mode {
                case .countdown:
                    button("Pause", "pause.fill", CookTimerIntent(.pause, metadata, alarm: state.alarmID))
                    button("Stop", "xmark", CookTimerIntent(.stop, metadata, alarm: state.alarmID))
                case .paused:
                    button("Resume", "play.fill", CookTimerIntent(.resume, metadata, alarm: state.alarmID))
                    button("Stop", "xmark", CookTimerIntent(.stop, metadata, alarm: state.alarmID))
                default:
                    EmptyView()
                }
            }
        }
    }

    private func button(_ title: LocalizedStringKey, _ symbol: String, _ intent: CookTimerIntent) -> some View {
        Button(intent: intent) {
            Label(title, systemImage: symbol).labelStyle(.iconOnly).font(.title3.weight(.semibold))
                .frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.white)
        .background(.white.opacity(0.18), in: Circle())
    }
}
#endif
