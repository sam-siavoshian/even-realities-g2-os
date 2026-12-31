import OSLog
import WatchKit

/**
 Keeps the remote in front between glances. watchOS returns to the clock some time after
 the wrist drops, unless the app in front holds an extended runtime session. Pressing the
 crown still leaves the app, which ends the session.

 The session type in WatchInfo.plist is mindfulness: of the types that stay in front it has
 the longest limit, an hour. A session can only start while the app is active, so one that
 runs out with the wrist down is replaced at the next wrist raise.
 */
@MainActor
final class StayOpen: NSObject, WKExtendedRuntimeSessionDelegate {
    private var session: WKExtendedRuntimeSession?
    private var wanted = false
    /** Sessions that ended before their time: the system may start one and end it at once, again and again. */
    private var failures = 0

    private static let maxFailures = 3
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "watchremote", category: "stay-open")

    /** Call whenever the app becomes active or the setting changes, which is when it tries again after giving up. */
    func update(enabled: Bool) {
        wanted = enabled
        failures = 0
        if enabled { startIfNeeded() } else { stop() }
    }

    private func startIfNeeded() {
        guard wanted, session == nil, failures < Self.maxFailures,
              WKApplication.shared().applicationState == .active else { return }
        let next = WKExtendedRuntimeSession()
        next.delegate = self
        session = next
        next.start()
    }

    private func stop() {
        session?.invalidate()
        session = nil
    }

    private func ended(_ ended: WKExtendedRuntimeSession, failed: Bool) {
        // A late report about a session already replaced must not drop the current one.
        guard ended === session else { return }
        session = nil
        if failed { failures += 1 }
        startIfNeeded()
    }

    nonisolated func extendedRuntimeSessionDidStart(_ extendedRuntimeSession: WKExtendedRuntimeSession) {
        Task { @MainActor in
            Self.log.notice("started, until \(extendedRuntimeSession.expirationDate?.description ?? "unknown", privacy: .public)")
        }
    }

    nonisolated func extendedRuntimeSessionWillExpire(_ extendedRuntimeSession: WKExtendedRuntimeSession) {}

    nonisolated func extendedRuntimeSession(
        _ extendedRuntimeSession: WKExtendedRuntimeSession,
        didInvalidateWith reason: WKExtendedRuntimeSessionInvalidationReason,
        error: Error?
    ) {
        Task { @MainActor in
            Self.log.notice("ended, reason \(reason.rawValue, privacy: .public) \(error?.localizedDescription ?? "", privacy: .public)")
            ended(extendedRuntimeSession, failed: reason != .expired)
        }
    }
}
