import Foundation
import Observation

/**
 Moves the glasses with the hand wearing the watch, while the wearer has it switched on and the remote
 is in front, wrist down included (see StayOpen). It switches itself off once forgotten, since an arm
 that is busy with something else makes moves nobody meant.

 Glasses that are dark wake up at two quick pinches. Lit, rolling the forearm a little to the left
 goes back, out of a popup, a list or an app, and to the right goes in; in a grid both move across it first. Tipping it moves up and down. A quick flick does the same as a tilt. A pinch or a fist selects
 and two go back as well. A pinch and then the hand lifted is a hold, which opens the menu or
 talks where there is something to talk to, until the hand comes down.

 The glasses show what each did, so the watch doesn't buzz; its pad names what it read.
 */
@MainActor
@Observable
final class HandControl {
    /** One of the watch's own screens is open over the pad: the other hand is at work there. */
    var isPaused = false
    var isInFront = false {
        // A wearer who comes back much later didn't ask for this.
        didSet { if isInFront != oldValue { forgetWhenIdle() } }
    }
    /** What the hand did a moment ago, for the pad to show. */
    private(set) var justRead: AirGesture?
    /** The sensors are being read. */
    private(set) var isListening = false
    @ObservationIgnored private let air = AirGestures()
    @ObservationIgnored private let link: PhoneLink
    @ObservationIgnored private let prefs: WatchPrefs
    @ObservationIgnored private var clock: Task<Void, Never>?
    @ObservationIgnored private var lastInUse = Date()
    @ObservationIgnored private var isHolding = false
    @ObservationIgnored private var wokeAt = Date.distantPast
    @ObservationIgnored private var fading: Task<Void, Never>?

    private static let tickNanos: UInt64 = 30_000_000_000
    /** Not in front, or in front of glasses that are dark or off, for this long: forgotten. */
    private static let idleLimit: TimeInterval = 10 * 60
    private static let readShownNanos: UInt64 = 1_200_000_000
    /** What the hand does while the glasses light up is still part of waking them. */
    private static let wakeTime: TimeInterval = 0.8

    init(link: PhoneLink, prefs: WatchPrefs) {
        self.link = link
        self.prefs = prefs
        air.onGesture = { [weak self] in self?.gesture($0) }
        follow()
        clock = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: Self.tickNanos)
                self?.tick()
            }
        }
    }

    /** The other hand uses the watch itself. */
    func watchTouched() { air.watchTouched() }

    func toggle() {
        lastInUse = Date()
        prefs.handControl.toggle()
    }

    private var glassesInUse: Bool {
        guard let state = link.state else { return false }
        return state.connected && state.worn != false
    }

    private var shouldListen: Bool {
        guard prefs.handControl, !isPaused, isInFront, let state = link.state else { return false }
        return state.takesInput && state.worn != false && !(state.locked && state.screenOn)
    }

    /** Not a view's onChange: no view is updated with the wrist down. */
    private func follow() {
        withObservationTracking {
            let listens = shouldListen
            air.isInUse = link.state?.screenOn == true
            if listens != air.isRunning { listens ? air.start() : air.stop() }
            if !listens { letGo() }
            // Whether or not the phone seems reachable: this link may be what reaches it.
            link.wantsRadio = isInFront && glassesInUse
        } onChange: { [weak self] in
            Task { @MainActor in self?.follow() }
        }
        if isListening != air.isRunning { isListening = air.isRunning }
        // After, or switching itself off here would go unnoticed.
        tick()
    }

    private func tick() {
        if isInFront, glassesInUse, link.state?.screenOn == true { lastInUse = Date() }
        forgetWhenIdle()
    }

    private func forgetWhenIdle() {
        if prefs.handControl, Date().timeIntervalSince(lastInUse) > Self.idleLimit { prefs.handControl = false }
    }

    /** Also when the watch stops listening: a hold may have a microphone open. */
    private func letGo() {
        guard isHolding else { return }
        isHolding = false
        link.sendGesture(.longPressRelease, byHand: true)
    }

    private func gesture(_ gesture: AirGesture) {
        if gesture == .letGo { return letGo() }
        guard let state = link.state, state.takesInput, Date().timeIntervalSince(wokeAt) > Self.wakeTime else { return }
        guard state.screenOn else {
            guard gesture == .doublePinch else { return }
            wokeAt = Date()
            // Locked glasses only wake to a double tap.
            if state.locked { link.sendGesture(.doubleClick, byHand: true) } else { link.sendCommand(PhoneCommand.wake, byHand: true) }
            return
        }
        guard !state.locked else { return }
        send(gesture)
    }

    private func show(_ gesture: AirGesture) {
        justRead = gesture
        fading?.cancel()
        fading = Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.readShownNanos)
            if !Task.isCancelled { self?.justRead = nil }
        }
    }

    private func send(_ gesture: AirGesture) {
        if gesture.label != nil { show(gesture) }
        switch gesture {
        case .up: link.sendGesture(.tiltUp, byHand: true)
        case .down: link.sendGesture(.tiltDown, byHand: true)
        case .left: link.sendGesture(.tiltLeft, byHand: true)
        case .right: link.sendGesture(.tiltRight, byHand: true)
        case .pinch: link.sendGesture(.click, byHand: true)
        case .doublePinch: link.sendGesture(.doubleClick, byHand: true)
        case .hold:
            isHolding = true
            link.sendGesture(.longPressStart, byHand: true)
        case .letGo, .ready: break
        }
    }
}

extension AirGesture {
    /** Its name and symbol on the pad; nil for a part of another gesture. */
    var label: (text: String, symbol: String)? {
        switch self {
        case .up: ("Up", "arrow.up")
        case .down: ("Down", "arrow.down")
        case .left: ("Left", "arrow.left")
        case .right: ("Right", "arrow.right")
        case .pinch: ("Select", "checkmark")
        case .doublePinch: ("Back", "arrow.uturn.backward")
        case .hold: ("Hold", "hand.raised")
        case .letGo, .ready: nil
        }
    }
}
