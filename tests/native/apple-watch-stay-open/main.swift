// Runs the watch's StayOpen on the Mac against a system that ends its sessions.
import Foundation
import WatchKit

var failures = 0
func check(_ condition: @autoclosure () -> Bool, _ message: String, line: Int = #line) {
    if !condition() {
        failures += 1
        print("FAILED line \(line): \(message)")
    }
}

/** Lets what waits on the main actor run. */
@MainActor
func settle() async {
    for _ in 0..<20 { await Task.yield() }
}

/** Sessions started when each one ends at once for `reason`, having begun or not. */
@MainActor
func sessions(endingWith reason: WKExtendedRuntimeSessionInvalidationReason, begun: Bool, drive: (StayOpen) async -> Void) async -> Int {
    var started = 0
    let limit = 50
    WKExtendedRuntimeSession.onStart = { session in
        started += 1
        guard started < limit else { return }
        if begun { session.delegate?.extendedRuntimeSessionDidStart(session) }
        session.delegate?.extendedRuntimeSession(session, didInvalidateWith: reason, error: nil)
    }
    let session = StayOpen()
    session.update(enabled: true)
    for _ in 0..<limit { await settle() }
    await drive(session)
    for _ in 0..<limit { await settle() }
    return started
}

@MainActor
func testSessions() async {
    for reason in [WKExtendedRuntimeSessionInvalidationReason.error, .none, .sessionInProgress, .resignedFrontmost, .suppressedBySystem] {
        for begun in [false, true] {
            let started = await sessions(endingWith: reason, begun: begun) { _ in }
            check(started == 3, "reason \(reason.rawValue), begun \(begun): gives up after three, not \(started)")
        }
    }
    let again = await sessions(endingWith: .suppressedBySystem, begun: false) { $0.update(enabled: true) }
    check(again == 6, "coming to the front tries again: \(again)")
    let expiring = await sessions(endingWith: .expired, begun: true) { _ in }
    check(expiring > 6, "one that ran its time is always replaced: \(expiring)")
}

await testSessions()
print(failures == 0 ? "watch stay open: all checks passed" : "watch stay open: \(failures) failed")
exit(failures == 0 ? 0 : 1)
