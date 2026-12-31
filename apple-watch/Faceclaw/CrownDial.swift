import Foundation

/**
 Turns crown rotation into steps the glasses can follow: one step per detent, and never
 faster than the eye. Rotation beyond that is dropped rather than queued, so the selection
 stops when the finger does.

 No clock of its own: the owner passes the time, which is what makes it testable.
 */
struct CrownDial {
    /** Shortest time between two steps. */
    static let minStepGap: TimeInterval = 0.09
    /** After this long without turning, a half-finished detent is forgotten. */
    static let restTime: TimeInterval = 0.4

    private var partial = 0.0
    private var lastTurnAt = -TimeInterval.infinity
    private var lastStepAt = -TimeInterval.infinity

    /** `detents` turned since the last call, signed. Returns -1, 0 or 1. */
    mutating func turned(by detents: Double, at time: TimeInterval) -> Int {
        // Turning back, or starting afresh, owes nothing to the turn before it.
        if time - lastTurnAt > Self.restTime || partial * detents < 0 { partial = 0 }
        lastTurnAt = time
        partial += detents
        // The dial reports detents as sums of small fractions, which can land just short of one.
        guard abs(partial) >= 0.999 else { return 0 }
        guard time - lastStepAt >= Self.minStepGap else {
            partial = partial > 0 ? 0.999 : -0.999
            return 0
        }
        let step = partial > 0 ? 1 : -1
        partial = (partial - Double(step)).truncatingRemainder(dividingBy: 1)
        lastStepAt = time
        return step
    }
}
