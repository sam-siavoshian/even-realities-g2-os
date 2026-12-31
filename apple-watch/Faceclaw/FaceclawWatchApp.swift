import SwiftUI

@main
struct FaceclawWatchApp: App {
    private let link: PhoneLink
    private let prefs: WatchPrefs
    private let hand: HandControl

    init() {
        link = PhoneLink()
        prefs = WatchPrefs(link: link)
        // Here rather than in a view: a background launch never builds one.
        link.start()
        hand = HandControl(link: link, prefs: prefs)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(link)
                .environment(prefs)
                .environment(hand)
        }
        .backgroundTask(.appRefresh(WatchBattery.refreshIdentifier)) { [link] in
            await link.reportBatteryFromBackground()
        }
    }
}

enum Destination: Hashable {
    case assistant, apps, status, settings
}

private struct RootView: View {
    @Environment(PhoneLink.self) private var link
    @Environment(WatchPrefs.self) private var prefs
    @Environment(HandControl.self) private var hand
    @Environment(\.scenePhase) private var scenePhase
    @State private var path: [Destination] = []
    @State private var stayOpen = StayOpen()

    var body: some View {
        NavigationStack(path: $path) {
            RemoteScreen(link: link, prefs: prefs, hand: hand, isOnTop: path.isEmpty, open: { path.append($0) })
                .navigationDestination(for: Destination.self) { destination in
                    switch destination {
                    case .assistant: AssistantScreen()
                    case .apps: AppsScreen()
                    case .status: StatusScreen(openSettings: { path.append(.settings) })
                    case .settings: SettingsScreen()
                    }
                }
        }
        // The watch face button always lands on the pad.
        .onOpenURL { _ in
            path = []
        }
        .overlay(alignment: .bottom) { NoticeOverlay(notice: link.notice) }
        .onChange(of: path.isEmpty) { _, _ in updateHand() }
        .onChange(of: scenePhase, initial: true) { _, phase in
            updateHand()
            if phase == .active {
                link.becameActive()
                stayOpen.update(enabled: staysOpen)
            } else {
                link.resignedActive()
            }
        }
        .onChange(of: staysOpen) { _, enabled in stayOpen.update(enabled: enabled) }
        // A refused or unanswered gesture gets a distinct buzz, so the wrist
        // knows without looking; the notice pill says why.
        .onChange(of: link.notice?.id) { _, _ in
            if link.notice?.isError == true { Haptics(prefs: prefs).error() }
        }
    }

    private func updateHand() {
        hand.isInFront = scenePhase != .background
        hand.isPaused = scenePhase == .active && !path.isEmpty
    }

    /** Hand control only hears the hand while the app is in front. */
    private var staysOpen: Bool {
        prefs.stayOpen || (prefs.handControl && link.state?.takesInput == true)
    }
}
