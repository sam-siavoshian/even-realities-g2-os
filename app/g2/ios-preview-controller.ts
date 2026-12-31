import { startRemoteInput } from "../remote/service"
import type { KeyboardInputSession } from '../ui/shell/keyboard-input'
import { acceptInput, resetRingInputFilter } from "../ui/input-monitor";
import { bindIosNotifications, iosNotificationsChanged, notificationListOpen, notificationsClearedAt, onAndroidNotificationsChanged, onIosNotificationPopup, readActiveNotifications, wasNotificationCleared } from '../native/notification-icons.ios'
import { readNotificationSources } from '../native/notification-sources'
import { launcherEntries } from '../apps/launcher'
import { isAppRemoved } from '../apps/launcher/removed-apps'
import { discardZeroedEvenHubPackage, getInstalledEvenHubAppById, installedEvenHubPackageId, uninstallEvenHubPackage } from '../apps/evenhub/installed-apps'
import { isInstalledPackagePresent } from '../apps/evenhub/updates'
import { openEvenHubStoreForPackage } from '../apps/evenhub'
import { launchInstalledPackage, closeRunningPackage, onPhoneShownChanged, phoneUiButton, showOnPhone, type PhoneUiButton } from '../apps/evenhub/manager'
import { registerSystemTools } from '../assistant/system-tools'
import { registerWindowTools } from '../assistant/window-tools'
import { registerNavigateTools } from '../assistant/navigate-tools'
import { registerRoamTools } from '../assistant/roam-tools'
import { stopAssistantBridge, syncAssistantBridge } from '../assistant/bridge-sync'
import { IosNavigationSensors } from '../native/ios-navigation-sensors'
import { bindCompassSession, receiveCompassEvent } from '../native/compass.ios'
import { bindBandwidthBenchmarkSession } from '../native/bandwidth-benchmark.ios'
import { Dialogs, File, knownFolders, path, Utils, type ImageSource } from '@nativescript/core'
import { iosVoiceInput } from '../native/ios-voice-input'
import { voiceActivity } from '../ui/shell/voice-activity'
import { nightscoutBridge } from '../native/nightscout-bridge'
import { weatherBridge } from '../native/weather'
import { FaceclawCommunicatorBridge, resolveIosPeripherals, type CommunicatorState, type PeripheralIdentifiers, type RawInputEvent } from '../native/faceclaw-communicator.ios'
import { PreviewDisplayTarget, type DisplayTarget } from '../native/preview-display.ios'
import { AncsClient, ANCS_FIRMWARE_VERSION } from './ancs-client'
import { G1V0_IMAGE } from '../g1/firmware/g1v0-image'
import { GlanceHost, type GlanceDisplay } from './glance-host'
import { GLANCE_TILT_MAX_MS, glanceTiltMaxMs, type GlanceEvent } from './glance-state'
import { applyGlanceAngle, glassesHeadUpTrigger, syncGlanceAngleOriginal } from './head-angle'
import { glanceAngleTriggerDegrees, glanceTapTimeoutMs } from '../apps/glanceboard/glanceboard-settings'
import { followTimeZone } from '../native/time-zone'
import { SilentModeLink } from './silent-mode'
import { createLockScreenImage, LOCK_SCREEN_SURFACE_ID, LOCK_SCREEN_TIMEOUT_MS } from './lock-screen'
import { OsEventTypeList } from './events'
import { loadDeviceAddresses } from './device-addresses'
import { directRingRole, handRingBackToGlassesIfNeeded, noteRingSessionMode } from './ring-connection'
import { updateGlassesPresence } from './glasses-presence'
import { glassesPadStatus, type GlassesPadStatus } from './glasses-display-state'
import { firmwareIncompatibilityMessage, hasCompatibleFirmware } from './firmware-compat'
import { keyboardService } from './keyboard/service'
import type { KeyEvent } from './keyboard/keys'
import { isHaltedSessionPhase, resumeAutoReconnect, suppressAutoReconnect } from './reconnect-policy'
import { WearRemote, type WearRemoteInputKind } from './wear-remote'
import { deviceAddressError } from './ios-peripheral-identity'
import { createLauncherWindow, LAUNCHER_SURFACE_ID } from '../apps/launcher/launcher-app'
import { isQuietNotification } from '../ui/notification-groups'
import { createNotificationsAppWindow, NOTIFICATIONS_SURFACE_ID, NOTIFICATIONS_WINDOW_ID } from '../apps/notifications/notifications-app'
import { ALL_APPS } from '../apps/all-apps'
import type { AppContext, AppDefinition, AppLaunchParams, TextEditorHost } from '../apps/app-definition'
import { WorkerAppHost } from '../ui/shell/worker-window'
import { readWorkerState } from '../ui/shell/worker-state'
import { NAVIGATE_TRIP_STATE } from '../apps/navigate/trip-state'
import { createInProcessWindow, YieldAtRootLayer, type InProcessAppOptions, type InProcessWindow } from '../ui/shell/in-process-window'
import { readPhoneBatteryState } from '../native/phone-battery'
import { iosAppUnavailableReason } from '../apps/ios-availability'
import { flattenPlanesWithDraws, planesFingerprint, type Plane } from '../graphics/plane'
import { prepareFrameDraws } from '../graphics/glyph-wire'
import { G2_LENS_WIDTH, G2_LENS_HEIGHT } from '../graphics/image'
import { isScroll, isTouchReport, makeInputEvent, type InputEvent, type InputEventPayload } from '../ui/gestures'
import { noopLayerActions, type ContinuousCaptureOptions, type TranscriptionChoice, type LayerActions } from '../ui/layers'
import { TextViewerLayer } from '../apps/files/text-viewer'
import { shell, rawInputEventToInputEvent, type DeferredInputPaint, type ShellInputOutcome, type ShellWindow } from '../ui/shell/shell'
import { appViewportRect, isOnSwitcherEdge, sidebarStripVisible, windowEdges, type ScreenRect } from '../ui/shell/geometry'
import { mirrorToPanelFraction, phonePreviewCrop } from './phone-preview-crop'
import { onAnySettingChanged,
  previewColorSetting, lockScreenEnabledSetting, screenTimeoutSetting, screenTimeoutSettingToMs, getBrightnessPreferences, getStringSettingById,
  nightscoutSiteUrlSetting, nightscoutApiTokenSetting, voiceProviderSetting, elevenLabsApiKeySetting,
  openAiApiKeySetting, sonioxApiKeySetting, whisperServerApiKeySetting, whisperServerLanguageSetting,
  whisperServerModelSetting, whisperServerUrlSetting, effectiveRingConnectionMode, type RingConnectionMode, saveRecordingSetting, glassesTypeSetting, glassesModelName, shouldPopUpNewNotification, statusBarNotificationIconsSetting } from '../ui/dashboard-settings'
import { transcriptionKey, type VoiceProviderSelection } from '../native/cloud-stt-provider'
import type { PhoneGesture } from '../phone-ui/phone-gestures'
import { claimGlassesOnboardingAutoLaunch, ONBOARDING_APP_ID } from '../apps/onboarding/onboarding-progress'
import { APP_NAME } from '../version'

/** Input that waited this long came out of a stall, and the wearer has likely tried again since. */
const LATE_INPUT_MS = 700
/** How long the rest of what piled up in a stall takes to arrive here. */
const LATE_INPUTS_SETTLE_MS = 60
const SHELL_SURFACE_ID = 'shell'
// voiceActivity holder for continuous capture (Transcribe), as on Android.
const CONTINUOUS_CAPTURE_HOLDER = 'continuous-capture'
const CONTINUOUS_UNSUPPORTED_MESSAGE = 'On-device transcription for Transcribe needs iOS 26 or later; before that, choose a cloud or Whisper server transcription provider (Settings > Voice > Transcription Provider).'
// What a window waiting for continuous capture says meanwhile.
const CONTINUOUS_LOCKED_MESSAGE = 'Glasses locked. Transcription resumes when you unlock your phone.'
const CONTINUOUS_DISCONNECTED_MESSAGE = 'Waiting for the glasses to connect.'
const CONTINUOUS_BACKGROUND_MESSAGE = `Paused while ${APP_NAME} is in the background.`
/** A continuous capture that ends with a problem is started again after this long, at most this often without a word heard. */
const CONTINUOUS_RETRY_MS = 3000
const CONTINUOUS_RETRY_LIMIT = 5
const SHELL_SURFACE_Z_ORDER = 1
const LOCK_SURFACE_Z_ORDER = 1000
/** The shell render loop waits this long for the glasses to take a frame before moving on. */
const FRAME_TRANSMIT_BACKPRESSURE_TIMEOUT_MS = 2000
const SCREEN_TIMEOUT_CHECK_MS = 1000
const MINUTE_MS = 60_000
/** After an input, how long the link is kept clear for the pictures it causes (see AncsHost.busy). */
const INPUT_PRIORITY_MS = 1000
/** The log says how long an input took from here on. */
const SLOW_INPUT_LOG_MS = 300
/** Lines of Bluetooth log kept in memory; the file holds at most twice as many between rewrites. */
const MAX_LOG_LINES = 1000

export type SessionPhase = 'disconnected' | 'connecting' | 'connected' | 'retrying' | 'disconnecting' | 'error'
export type SessionState = { phase: SessionPhase; status: string; battery: number | null; charging: boolean | null;
  ring: boolean; ringBattery: number | null; ringCharging: boolean | null; frames: number; capabilities: string; leftVersion: string; rightVersion: string;
  /** Why the connected firmware can't run Faceclaw (firmware-compat.ts), or '' when it can or is unknown. */
  firmwareWarning: string }

function ancsCapable(capabilities: string): boolean {
  return /^Faceclaw\/(\d+)/.test(capabilities) && Number(capabilities.split('/')[1]) >= ANCS_FIRMWARE_VERSION
}

/**
 * iOS host for the shared app registry, shell and BLE session. The session,
 * compositor and transport live in shared Kotlin (FaceclawCommunicatorBridge
 * over FaceclawKitIosGlassesSession); with no glasses connected the same
 * compositor runs headless (PreviewDisplayTarget) so the phone mirror works.
 */
/** Input that does something by itself, unlike a finger going down or up and a hold's two ends. */
function actsOnce(input: RawInputEvent): boolean {
  return input.kind !== 'display-wake' && (input.eventType === OsEventTypeList.CLICK_EVENT || input.eventType === OsEventTypeList.DOUBLE_CLICK_EVENT ||
    input.eventType === OsEventTypeList.SCROLL_TOP_EVENT || input.eventType === OsEventTypeList.SCROLL_BOTTOM_EVENT)
}

export class IosPreviewController {
  private previewTarget: PreviewDisplayTarget | null = null
  private communicator: FaceclawCommunicatorBridge | null = null
  /** The peripherals [communicator] was made for: a session keeps the identifiers it started with. */
  private communicatorIdentifiers: PeripheralIdentifiers | null = null
  /** Ring connection mode the current session was started with (it applies per connection). */
  private ringModeAtConnect: RingConnectionMode = 'glasses'
  private findingArmsAgain = false
  private readonly startedCommunicators = new WeakSet<FaceclawCommunicatorBridge>()
  state: SessionState = { phase: 'disconnected', status: 'Preview only', battery: null, charging: null, ring: false,
    ringBattery: null, ringCharging: null, frames: 0, capabilities: '', leftVersion: '', rightVersion: '', firmwareWarning: '' }
  private notifications: AncsClient | null = null
  private readonly sessionOffs: (() => void)[] = []
  private stopping: Promise<void> | null = null
  /** Resolves once the current display target has every surface configured. */
  private displayReady: Promise<void> = Promise.resolve()
  private connecting = false
  private sessionCreated = false
  private wearDetectionRequested = false
  /** The last firmware report was Faceclaw's firmware at the required revision. */
  private firmwareCompatible = false
  private readonly glanceDisplay: GlanceDisplay = {
    configureSurface: async (id, options) => { await this.display?.configureSurface(id, options) },
    setSurfaceVisible: async (id, visible) => { await this.display?.setSurfaceVisible(id, visible); this.schedulePreviewUpdate() },
    setSurfaceDepth: async (id, depth) => { await this.display?.setSurfaceDepth(id, depth) },
    setScreenBlanked: async blanked => { await this.display?.setScreenBlanked(blanked); this.schedulePreviewUpdate() },
    // Only a glasses session has anything to upload; the headless preview doesn't.
    preloadSurface: async id => { await this.communicator?.preloadSurface(id) },
    submitSurfaceFrame: async (id, pixels, rect, fingerprint, paintMs, frameId, draws) => {
      await this.display?.submitSurfaceFrame(id, pixels, rect, fingerprint, paintMs, frameId, draws); this.schedulePreviewUpdate()
    },
  }
  private readonly glance = new GlanceHost({
    getDisplay: () => this.display ? this.glanceDisplay : null,
    getProvider: () => ALL_APPS.find(app => app.glanceboard)?.glanceboard ?? null,
    canShow: () => this.runtimeNeeded && !this.glassesLocked && !shell.isSilentMode(),
    // iOS retains the EvenHub session while the shell sleeps. The board's
    // opaque first frame is ready before we unblank the compositor.
    ensureSessionActive: async () => {
      await this.display?.setScreenBlanked(false); this.schedulePreviewUpdate(); return true
    },
    onHiddenWhileAsleep: () => {
      if (!shell.isScreenOn()) void this.display?.setScreenBlanked(true).then(() => this.schedulePreviewUpdate())
      else this.schedulePreviewUpdate()
    },
    onVisibilityChanged: () => this.schedulePreviewUpdate(),
    appendLog: message => this.logBluetooth(message),
  })
  private previewTimer: ReturnType<typeof setTimeout> | null = null
  /** The screen area the mirror's image shows (Preview scaling), or null for the whole panel. */
  private previewCrop: ScreenRect | null = null
  private clockTimer: ReturnType<typeof setTimeout> | null = null
  private screenTimeoutTimer: ReturnType<typeof setInterval> | null = null
  private offSettings: (() => void) | null = null
  private lastBrightness: string | null = null
  private active = false
  private runtimeRunning = false
  private clockMinute = -1
  private lookUpDegrees = 0
  private shellRenderInProgress = false
  private shellRenderQueued = false
  /** Repaints inputs asked for (see deferInputPaint), each with whether it was settled since the last input. */
  private readonly inputPaints = new Map<DeferredInputPaint, boolean>()
  private inputPaintTimer: ReturnType<typeof setTimeout> | null = null
  private applyingInput = false
  private lastInputAt = 0
  /** An input's shell render that hasn't painted yet. */
  private inputShellRenderPending = false
  private readonly shellInputPaint: DeferredInputPaint = {
    settle: () => { if (this.inputShellRenderPending) shell.settlePaint() },
    // Doesn't wait for the previous frame's ACK like other shell renders: the session sends it as
    // soon as it can, and drops it for a newer one until then.
    paint: async () => { if (this.inputShellRenderPending) await this.submitShell() },
  }
  /** The shell woke; the next shell render unblanks the compositor after submitting. */
  private unblankAfterShellRender = false
  /** The display that already has the empty scene the shell paints while the screen is off. */
  private asleepDisplay: DisplayTarget | null = null
  private nextFrameId = 1
  private nextWorkerFrame = 0
  private inputQueue: Promise<void> = Promise.resolve()
  private newestInput: RawInputEvent | null = null
  private lastLayout = ''
  /** The phone-UI button last pushed to the page (onEvenHubPhoneUiChanged). */
  private evenHubPhoneUi: PhoneUiButton | null = null
  private readonly appHosts = new Map<string, WorkerAppHost>()
  private readonly inProcessApps = new Map<string, InProcessWindow>()
  private readonly batteryObservers: any[] = []
  private readonly lockObservers: any[] = []
  private phoneLocked = false
  private glassesWorn: boolean | null = null
  private glassesLocked = false
  private lockEnabled = lockScreenEnabledSetting.get()
  private acknowledgedFrames = 0
  private logLines: string[] = []
  /** Newest lines not in the file yet, and how many were appended since it was last written whole (null: not yet). */
  private unsavedLogLines = 0
  private appendedLogLines: number | null = null
  private logTimer: ReturnType<typeof setTimeout> | null = null
  // Windows that want continuous capture, and what each needs of it (a
  // recording, a provider and language). They share one capture, which runs
  // while any of them wants it.
  private readonly continuousClients = new Map<string, ContinuousCaptureOptions>()
  /** The providers and languages those windows asked for, the last to ask at the end. */
  private readonly transcriptionChoices = new Map<string, TranscriptionChoice>()
  // transcriptionKey of the running continuous capture (provider and
  // language); one that no longer matches what its windows need is drained
  // and restarted.
  private continuousTranscription = ''
  // Continuous capture should (re)start once audio is available: a window
  // asked, the glasses connected or disconnected, or the glasses lock or the
  // app lifecycle cut it short. A capture that fails doesn't set it: that one
  // is retried a few times (retryContinuousCapture), then on the next such change.
  private continuousPending = false
  private continuousRetries = 0
  private continuousRetryTimer: ReturnType<typeof setTimeout> | null = null
  private continuousCaptureToken = 0
  /** A text setting picked on the glasses while the phone app was in the background, waiting for it to open. */
  private waitingEdit: ((proceed: boolean) => void) | null = null
  /** The Settings app's editor page on the glasses, while that app is open. */
  private textEditorHost: TextEditorHost | null = null
  private readonly silentLink: SilentModeLink
  private sessionConnected = false
  /** The Apple Watch remote; constructed last so it sees a fully wired shell. */
  private wearRemote: WearRemote | null = null
  private readonly actions: LayerActions = {
    ...noopLayerActions,
    playBuzzerSequence: payload => { if (!shell.isSilentMode()) return this.communicator?.playBuzzerSequence(payload) },
    requestRender: () => this.requestShellRender(),
    disconnect: () => this.disconnect(),
    startVoiceCapture: endpointing => this.startVoiceCapture(endpointing),
    stopVoiceCapture: () => iosVoiceInput.stopPushToTalk(),
    startContinuousVoiceCapture: (client, options) => this.startContinuousVoiceCapture(client, options),
    stopContinuousVoiceCapture: client => this.stopContinuousVoiceCapture(client),
    startTextSettingEdit: setting => this.editSettingFromGlasses(setting),
    endTextSettingEdit: () => this.settleWaitingEdit(false),
    startTextSettingsEdit: async (settings, title, finished, toggle, cancelled) => {
      for (const setting of settings) if (!await this.editSetting(setting)) { cancelled?.(); return }
      if (toggle) {
        const choice = await Dialogs.action({ title, cancelButtonText: 'Cancel', actions: [toggle.label, 'This session only'] })
        if (choice === 'Cancel') { cancelled?.(); return }
        toggle.setting.set(choice === toggle.label)
      }
      finished?.()
    },
  }

  constructor(private readonly onFrame: (image: ImageSource, pad: GlassesPadStatus) => void,
    private readonly onError: (message: string) => void,
    private readonly onConnectionState: (state: SessionState) => void = () => {},
    private readonly onKeyboardInputChanged: (session: KeyboardInputSession | null) => void = () => {},
    private readonly onEvenHubPhoneUiChanged: (button: PhoneUiButton | null) => void = () => {}) {
    this.ensurePreviewDisplay()
    shell.configure({
      actions: this.actions,
      voiceInputEnabled: true,
      onKeyboardInputChanged: session => this.onKeyboardInputChanged(session ? {
        targets: session.targets,
        setText: text => { if (this.active && !this.glassesLocked) session.setText(text) },
        send: () => { if (this.active && !this.glassesLocked) session.send() },
        sendTo: id => { if (this.active && !this.glassesLocked) session.sendTo(id) },
        discard: () => session.discard(),
        get visibility() { return session.visibility },
        setVisibility: visibility => { if (this.active && !this.glassesLocked) session.setVisibility(visibility) },
        get history() { return session.history },
      } : null),
      prepareVoiceCapture: () => this.prepareVoiceCapture(),
      getScreenTimeoutMs: () =>
        this.glassesLocked ? LOCK_SCREEN_TIMEOUT_MS : screenTimeoutSettingToMs(screenTimeoutSetting.get()),
      requestShellRender: () => this.requestShellRender(),
      deferInputPaint: paint => this.deferInputPaint(paint),
      onWindowsChanged: () => { this.requestShellRender(); this.syncEvenHubPhoneUi(); this.wearRemote?.schedulePublish() },
      openNotificationsWindow: () =>
        this.openInProcessAppInBackground(NOTIFICATIONS_WINDOW_ID, NOTIFICATIONS_SURFACE_ID,
          options => createNotificationsAppWindow(options, section => { void this.launchApp('settings', { section }) })),
      onSwitcherBarHeightChanged: () => {
        this.relayout()
        shell.foregroundWindow()?.requestRender()
        this.requestShellRender()
      },
      onScreenStateChanged: on => {
        if (on) this.glance.dismiss()
        // A wake unblanks only once the next shell render has staged an awake
        // scene: unblanking composites the retained one, painted while asleep
        // with no chrome and depth 0, and that first frame is the one the
        // brightness fade-in starts on.
        this.unblankAfterShellRender = on
        this.syncScreenTimers()
        if (!on) {
          void this.display?.setScreenBlanked(true).catch(error => this.fail(error))
          this.prepareGlance()
        }
        this.requestShellRender()
        this.wearRemote?.schedulePublish()
        if (on) keyboardService.retryNow()
      },
    })
    const launcher = createLauncherWindow({
      actions: this.actions,
      apps: () => launcherEntries(ALL_APPS),
      launchApp: id => this.launchApp(id),
      uninstallApp: id => this.uninstallApp(id),
      submitFrame: planes => this.submit(LAUNCHER_SURFACE_ID, planes),
      setSurfaceVisible: visible => this.setWindowSurfaceVisible(LAUNCHER_SURFACE_ID, visible),
    })
    void this.configureWindow(launcher)
    shell.registerWindow(launcher)
    shell.wake('window')
    shell.focusWindow(launcher.windowId)
    this.silentLink = new SilentModeLink({
      release: () => { void this.communicator?.setSilentMode(false).catch(error => this.logBluetooth(`Silent mode: ${String(error)}`)) },
      log: line => { this.logBluetooth(line); this.schedulePreviewUpdate(); this.wearRemote?.schedulePublish() },
    })
    onAndroidNotificationsChanged(() => { if (shell.showsNotifications()) this.requestShellRender() })
    onIosNotificationPopup(key => {
      const notification = readActiveNotifications(128).find(n => n.key === key)
      if (this.glassesLocked || !notification || isQuietNotification(notification) || !shouldPopUpNewNotification(notification.packageName)) return
      const woke = !shell.isScreenOn() && shell.wake('sidebar')
      shell.openNotificationModal(key, woke)
      this.requestShellRender()
    })
    startRemoteInput({
      ready: () => this.runtimeRunning,
      locked: () => this.glassesLocked,
      input: (gesture, source) => {
        // Share the controller queue with physical input. A discrete hold includes its release.
        const task = this.inputQueue.then(async () => {
          await this.receiveInput(makeInputEvent({ type: gesture, source } as InputEventPayload))
          if (gesture === 'long-press') await this.receiveInput(makeInputEvent({ type: 'long-press-release', source }))
        })
        this.inputQueue = task.catch(error => this.fail(error))
        return task
      },
      acceptsText: () => !!shell.foregroundWindow()?.receiveTextInput,
      text: (text, submit) => { if (!shell.isScreenOn()) shell.wake('window'); shell.sendTextToForegroundWindow(text, { submit }); this.requestShellRender() },
      assistantAvailable: () => shell.isAssistantAvailable(),
      assistant: text => shell.sendToAssistant(text),
    })
    // A keyboard paired through the glasses (the CFW keyboard bridge). The service decides what
    // each key means (app/g2/keyboard/key-router.ts); its gestures share the controller queue
    // with physical input, like the watch's.
    const queueKeyboardInput = (run: () => Promise<void>): Promise<void> => {
      const task = this.inputQueue.then(() => { this.onActivity(); return run() })
      this.inputQueue = task.catch(error => this.fail(error))
      return task
    }
    keyboardService.setHost({
      ready: () => this.state.phase === 'connected',
      locked: () => this.glassesLocked,
      wake: () => { void queueKeyboardInput(() => this.receiveInput(makeInputEvent({ type: 'display-wake' }))).catch(() => {}) },
      gesture: (gesture, origin) => queueKeyboardInput(async () => {
        await this.receiveInput(makeInputEvent({ type: gesture, source: origin } as InputEventPayload))
        // A discrete hold includes its release.
        if (gesture === 'long-press') await this.receiveInput(makeInputEvent({ type: 'long-press-release', source: origin }))
      }),
      keyPressed: () => this.wearRemote?.noteTouch(),
      log: line => this.logBluetooth(line),
      // Only while the display is on: a keyboard that is switched off would otherwise keep the
      // glasses' radio looking for it around the clock.
      shouldReconnect: () => this.state.phase === 'connected' && shell.isScreenOn(),
    })
    // The header's EvenHub phone-UI button hides while that UI is showing.
    onPhoneShownChanged(() => this.syncEvenHubPhoneUi())
    registerSystemTools()
    registerWindowTools({ apps: () => ALL_APPS.filter(app => app.isSupported?.() !== false && !isAppRemoved(app.appId) && !iosAppUnavailableReason(app.appId)),
      launchApp: id => this.launchApp(id), requestShellRender: () => this.requestShellRender() })
    registerNavigateTools(id => this.launchApp(id))
    registerRoamTools(id => this.launchApp(id))
    // Every capture end (drained, failed, replaced) may leave continuous capture to restart.
    iosVoiceInput.onSpeechEnd(() => { this.syncContinuousCapture(); this.retryContinuousCapture() })
    iosVoiceInput.onTranscript(() => { this.continuousRetries = 0 })
    followTimeZone(() => this.handleTimeZoneChange())
    for (const app of ALL_APPS) if (app.appId !== 'launcher' && !iosAppUnavailableReason(app.appId)) app.boot?.(this.buildAppContext(app))
    this.wearRemote = new WearRemote({
      apps: () => ALL_APPS.filter(app => app.showInLauncher !== false && app.isSupported?.() !== false && !isAppRemoved(app.appId) && !iosAppUnavailableReason(app.appId)),
      injectInput: kind => this.injectWatchInput(kind),
      launchApp: id => this.launchApp(id),
      // The watch's Connect/Disconnect are explicit user choices, like the phone's own buttons.
      connect: () => { resumeAutoReconnect(); return this.connect(true) },
      disconnect: () => { suppressAutoReconnect(); return this.disconnect() },
      setGlassesLocked: locked => this.setGlassesLocked(locked),
      requestShellRender: () => this.requestShellRender(),
      previewInputActive: () => !this.communicator && this.runtimeRunning,
      getState: () => ({ phase: this.state.phase, status: this.state.status, glassesLocked: this.glassesLocked,
        glassesWorn: this.glassesWorn, silentMode: shell.isSilentMode(), lastHeadsetBattery: this.state.battery }),
      appendLog: line => this.logBluetooth(line),
    })
  }

  /** The compositor frames go to: the live session, else the headless preview. */
  private get display(): DisplayTarget | null { return this.communicator ?? this.previewTarget }

  private ensurePreviewDisplay(): void {
    if (this.communicator || this.previewTarget) return
    const target = new PreviewDisplayTarget()
    this.previewTarget = target
    target.activate(() => this.schedulePreviewUpdate())
    this.displayReady = this.registerSurfaces(target).catch(error => this.fail(error))
  }

  private teardownPreviewDisplay(): void {
    const target = this.previewTarget
    if (!target) return
    this.previewTarget = null
    this.glance.reset()
    target.release()
  }

  /** (Re)create every compositor surface on a fresh display target. */
  private async registerSurfaces(target: DisplayTarget): Promise<void> {
    await target.configureCompositorScreen(G2_LENS_WIDTH, G2_LENS_HEIGHT)
    await target.configureSurface(SHELL_SURFACE_ID, { x: 0, y: 0, width: G2_LENS_WIDTH, height: G2_LENS_HEIGHT,
      zOrder: SHELL_SURFACE_Z_ORDER, transparency: 'color-key' })
    await target.setUnderlayDim(SHELL_SURFACE_Z_ORDER, 1)
    await target.configureSurface(LOCK_SCREEN_SURFACE_ID, {
      x: 0, y: 0, width: G2_LENS_WIDTH, height: G2_LENS_HEIGHT, zOrder: LOCK_SURFACE_Z_ORDER, transparency: 'opaque',
    })
    if (this.glassesLocked) await this.submitLockImage(target)
    await target.setSurfaceVisible(LOCK_SCREEN_SURFACE_ID, this.glassesLocked)
    await target.setScreenBlanked(!shell.isScreenOn())
    this.lastLayout = ''
    for (const window of shell.getWindows()) await this.configureWindow(window, target)
    this.prepareGlance()
  }

  /** While the screen is off, have the Glanceboard ready for the next look up. */
  private prepareGlance(): void {
    if (this.runtimeRunning && !shell.isScreenOn() && !this.glassesLocked) this.glance.prepare()
  }

  private async submitLockImage(target: DisplayTarget): Promise<void> {
    const image = createLockScreenImage()
    await target.submitSurfaceFrame(LOCK_SCREEN_SURFACE_ID, image.to8bppBuffer(),
      { x: 0, y: 0, width: image.width, height: image.height }, 'lock-screen', 0, 0)
  }

  resume(): void {
    if (this.active) return
    this.active = true
    this.syncRuntime()
    this.handlePhoneLockState(!UIApplication.sharedApplication.protectedDataAvailable)
    this.logBluetooth('Phone foreground')
    if (this.communicator) this.onConnectionState({ ...this.state })
    this.relayout()
    shell.foregroundWindow()?.requestRender()
    this.requestShellRender()
    this.syncEvenHubPhoneUi()
    this.syncContinuousCapture()
    this.settleWaitingEdit(true)
  }
  pause(): void {
    if (!this.active) return
    this.active = false
    if (iosVoiceInput.continuousSource === 'phone') this.continuousPending = true
    iosVoiceInput.stopPhoneCapture()
    // The phone preview is hidden; the glasses still own their screen and input.
    this.syncRuntime()
    this.logBluetooth(`Phone background; glasses ${this.state.phase}`)
    this.flushBluetoothLog()
  }
  /** Overlay an EvenHub app's phone UI (the app-icon button under the mirror). */
  showEvenHubPhoneUi(windowId: string): void {
    showOnPhone(windowId)
  }
  /**
   * Tell the page when the foreground window's EvenHub phone-UI button
   * changes. A paused controller skips this and catches up on resume.
   */
  private syncEvenHubPhoneUi(): void {
    if (!this.active) return
    const button = phoneUiButton()
    const current = this.evenHubPhoneUi
    if (current?.windowId === button?.windowId && current?.icon === button?.icon) return
    this.evenHubPhoneUi = button
    this.onEvenHubPhoneUiChanged(button)
  }
  private get runtimeNeeded(): boolean {
    return this.active || ['connected', 'connecting', 'retrying', 'disconnecting'].includes(this.state.phase)
  }
  private syncRuntime(): void {
    const running = this.runtimeNeeded
    if (running === this.runtimeRunning) return
    this.runtimeRunning = running
    for (const window of shell.getWindows()) window.setScreenOn?.(running && shell.isScreenOn())
    if (!running) {
      void nightscoutBridge.stop().catch(error => this.fail(error))
      weatherBridge.setSessionActive(false)
      stopAssistantBridge()
      this.glance.dismiss()
      void this.display?.setScreenBlanked(!shell.isScreenOn()).catch(error => this.fail(error))
      this.offSettings?.(); this.offSettings = null
      for (const observer of this.batteryObservers.splice(0)) NSNotificationCenter.defaultCenter.removeObserver(observer)
      for (const observer of this.lockObservers.splice(0)) NSNotificationCenter.defaultCenter.removeObserver(observer)
      UIDevice.currentDevice.batteryMonitoringEnabled = false
      this.syncScreenTimers()
      if (this.previewTimer !== null) clearTimeout(this.previewTimer)
      this.previewTimer = null
      return
    }
    UIDevice.currentDevice.batteryMonitoringEnabled = true
    // Keep these observers alive while BLE owns the runtime, including background.
    for (const [name, locked] of [
      [UIApplicationProtectedDataWillBecomeUnavailable, true],
      [UIApplicationProtectedDataDidBecomeAvailable, false],
    ] as const) {
      this.lockObservers.push(NSNotificationCenter.defaultCenter.addObserverForNameObjectQueueUsingBlock(
        name, null, NSOperationQueue.mainQueue, () => this.handlePhoneLockState(locked)))
    }
    this.handlePhoneLockState(!UIApplication.sharedApplication.protectedDataAvailable)
    this.syncLockSetting()
    void nightscoutBridge.start().catch(error => this.fail(error))
    weatherBridge.setSessionActive(true)
    // The agent bridge, when it is the assistant backend: connected for as long as the runtime
    // runs (iOS suspends the app, and its sockets, without one), so the agent's proactive tool
    // calls work outside voice turns.
    syncAssistantBridge()
    iosVoiceInput.warmUp(this.voiceProvider())
    for (const name of [UIDeviceBatteryLevelDidChangeNotification, UIDeviceBatteryStateDidChangeNotification]) {
      this.batteryObservers.push(NSNotificationCenter.defaultCenter.addObserverForNameObjectQueueUsingBlock(name, null, NSOperationQueue.mainQueue, () => this.requestShellRender()))
    }
    const phone = readPhoneBatteryState()
    this.logBluetooth(`Phone battery ${phone.battery ?? "unknown"}% charging=${phone.charging}`)
    this.offSettings = onAnySettingChanged(() => {
      syncAssistantBridge()
      this.syncLockSetting()
      this.syncContinuousRecording()
      this.notifications?.resume()
      this.pushBrightness()
      this.syncLookUpAngle()
      this.prepareGlance()
      this.relayout()
      shell.foregroundWindow()?.requestRender()
      this.requestShellRender()
    })
    this.syncScreenTimers()
    this.prepareGlance()
  }
  /** Run the clock and the screen timeout only while there is a lit screen: a wake repaints everything. */
  private syncScreenTimers(): void {
    if (this.clockTimer !== null) clearTimeout(this.clockTimer)
    if (this.screenTimeoutTimer !== null) clearInterval(this.screenTimeoutTimer)
    this.clockTimer = this.screenTimeoutTimer = null
    if (!this.runtimeRunning || !shell.isScreenOn()) return
    // As on Android. A sleep blanks the display and repaints through onScreenStateChanged.
    this.screenTimeoutTimer = setInterval(() => { shell.applyScreenTimeout() }, SCREEN_TIMEOUT_CHECK_MS)
    const nextMinute = () => {
      this.clockTimer = setTimeout(() => { this.refreshClock(); nextMinute() }, MINUTE_MS - Date.now() % MINUTE_MS)
    }
    nextMinute()
  }
  /** The wearer travelled: every time on screen is another one now. */
  private handleTimeZoneChange(): void {
    this.logBluetooth('Time zone changed')
    for (const window of shell.getWindows()) window.requestRender()
    this.requestShellRender()
    this.glance.refresh()
  }
  /** Have the glasses wake at the look-up angle set; `connected` states it anew for a new session. */
  private syncLookUpAngle(connected = false): void {
    const degrees = glanceAngleTriggerDegrees()
    if (!connected && degrees === this.lookUpDegrees) return
    this.lookUpDegrees = degrees
    applyGlanceAngle()
  }
  /** As on Android: a look-up the glasses may never report the end of closes by itself. */
  private lookUpEvent(event: GlanceEvent | null): GlanceEvent | null {
    if (event?.type !== 'tilt') return event
    return { type: 'tilt', maxMs: glanceTiltMaxMs({
      capMs: event.maxMs === undefined ? GLANCE_TILT_MAX_MS : event.maxMs, resumedSession: false,
      triggerDegrees: glassesHeadUpTrigger() ?? (glanceAngleTriggerDegrees() || null), tapTimeoutMs: glanceTapTimeoutMs(),
    }) }
  }
  private pushBrightness(): void {
    const communicator = this.communicator
    if (!communicator || this.state.phase !== 'connected') { this.lastBrightness = null; return }
    const preferences = getBrightnessPreferences()
    const value = JSON.stringify(preferences)
    if (value === this.lastBrightness) return
    this.lastBrightness = value
    void communicator.configureBrightness(preferences).catch(error => {
      this.lastBrightness = null
      this.logBluetooth(`Brightness: ${String(error)}`)
    })
  }
  private syncLockSetting(): void {
    const enabled = lockScreenEnabledSetting.get()
    if (enabled === this.lockEnabled) return
    this.lockEnabled = enabled
    if (!enabled) this.setGlassesLocked(false)
    else {
      if (this.phoneLocked && this.glassesWorn === false) this.setGlassesLocked(true)
      if (this.communicator && this.state.phase === 'connected' && this.firmwareCompatible)
        void this.communicator.enableWearDetectionAndRequestState().catch(error => this.fail(error))
    }
  }
  private handlePhoneLockState(locked: boolean): void {
    this.phoneLocked = locked
    this.communicator?.onPhoneLockSignal()
    if (!locked) this.setGlassesLocked(false)
    else if (this.lockEnabled && this.glassesWorn === false) this.setGlassesLocked(true)
  }
  private handleWearState(wearing: boolean): void {
    // Sample false to catch a notification missed during suspension. Do not
    // sample true here: WillBecomeUnavailable precedes the property transition.
    if (!UIApplication.sharedApplication.protectedDataAvailable) this.handlePhoneLockState(true)
    // Putting the glasses on (an observed OFF_HEAD -> ON_HEAD transition, not
    // a session's first snapshot) wakes the screen, to the lock notice if locked.
    const putOn = wearing && this.glassesWorn === false
    this.glassesWorn = wearing
    this.wearRemote?.schedulePublish()
    this.syncPresence()
    this.logBluetooth(`Glasses wear state: ${wearing ? 'ON_HEAD' : 'OFF_HEAD'}`)
    if (!wearing && this.phoneLocked && this.lockEnabled) this.setGlassesLocked(true)
    if (putOn && this.runtimeRunning && !shell.isScreenOn()) shell.wake('sidebar')
  }
  private setGlassesLocked(locked: boolean): void {
    if (locked === this.glassesLocked) return
    this.glassesLocked = locked
    this.wearRemote?.schedulePublish()
    if (locked) {
      this.glance.dismiss()
      if (iosVoiceInput.continuousSource === 'glasses') this.continuousPending = true
      iosVoiceInput.handleSessionEnded('Glasses locked. Unlock your phone to start voice input again.',
        CONTINUOUS_LOCKED_MESSAGE)
    } else {
      this.syncContinuousCapture()
      this.prepareGlance()
    }
    this.syncRawMicSession()
    void (async () => {
      await this.displayReady
      const display = this.display
      if (!display) return
      {
        if (locked) await this.submitLockImage(display)
        await display.setSurfaceVisible(LOCK_SCREEN_SURFACE_ID, locked)
        this.schedulePreviewUpdate()
      }
    })().catch(error => this.fail(error))
    this.logBluetooth(`Glasses ${locked ? 'locked' : 'unlocked'}`)
    this.requestShellRender()
  }
  private refreshClock(): void {
    // A wake repaints the shell, clock included.
    if (!shell.isScreenOn()) return
    const minute = Math.floor(Date.now() / MINUTE_MS)
    if (minute !== this.clockMinute) { this.clockMinute = minute; this.requestShellRender() }
    syncGlanceAngleOriginal()
  }
  private async configureWindow(window: ShellWindow, target: DisplayTarget | null = this.display): Promise<void> {
    if (!target) return
    await target.configureSurface(window.surfaceId, {
      ...appViewportRect(window.heightMode, window.appId), zOrder: 0, transparency: 'opaque',
    })
    await target.setSurfaceVisible(window.surfaceId, shell.foregroundWindow()?.windowId === window.windowId)
  }
  private relayout(): void {
    // Each window's rect, and what its edges touch (which sets its padding).
    const layout = shell.getWindows().map(window =>
      JSON.stringify([appViewportRect(window.heightMode, window.appId), windowEdges(window.appId)])).join(";")
    if (layout === this.lastLayout) return
    this.lastLayout = layout
    for (const window of shell.getWindows()) {
      void this.configureWindow(window).catch(error => this.fail(error))
      window.relayout?.()
    }
  }
  /** Submit a painted frame for an in-process window (e.g. the launcher). */
  private async submit(id: string, planes: Plane[], live: () => boolean = () => true): Promise<void> {
    await this.displayReady
    const display = this.display
    // The window can close (removing its surface) while this frame waits.
    if (!display || !live()) return
    const fingerprint = planesFingerprint(planes)
    if (display.isSurfaceCurrent(id, fingerprint)) return
    const { image, draws } = flattenPlanesWithDraws(planes)
    await display.submitSurfaceFrame(id, image.pixels, { x: 0, y: 0, width: image.width, height: image.height },
      fingerprint, -1, 0, prepareFrameDraws(draws))
    this.schedulePreviewUpdate()
  }
  /** Worker windows ship baked pixels; every submit is new content to the compositor. */
  private async submitWorkerPixels(id: string, pixels: Uint8Array, width: number, height: number, draws: ArrayBuffer | null): Promise<void> {
    await this.displayReady
    const display = this.display
    if (!display) return
    await display.submitSurfaceFrame(id, pixels, { x: 0, y: 0, width, height }, `${id}#${++this.nextWorkerFrame}`, -1, 0, draws)
    this.schedulePreviewUpdate()
  }
  private setWindowSurfaceVisible(id: string, visible: boolean): void {
    void this.display?.setSurfaceVisible(id, visible).then(() => this.schedulePreviewUpdate()).catch(error => this.fail(error))
  }
  private removeWindowSurface(id: string): void {
    void this.display?.removeSurface(id).then(() => this.schedulePreviewUpdate()).catch(error => this.fail(error))
  }
  /**
   * Paint for an input once the inputs already waiting have been applied. Each
   * raw event arrives on a timer of its own (emitAsync), and this one falls due
   * after those, so events that piled up behind a slow paint share the next.
   */
  private deferInputPaint(paint: DeferredInputPaint): void {
    this.inputPaints.set(paint, false)
    if (this.inputPaintTimer !== null) return
    this.inputPaintTimer = setTimeout(() => {
      this.inputPaintTimer = null
      void this.runInputPaints()
    }, 0)
  }
  private async runInputPaints(): Promise<void> {
    const paints = [...this.inputPaints.keys()]
    this.inputPaints.clear()
    for (const { paint } of paints) {
      try { await paint() } catch (error) { this.fail(error) }
    }
  }
  /** Before another input is applied on top of ones that haven't painted (see DeferredInputPaint). */
  private settleInputPaints(): void {
    for (const [paint, settled] of this.inputPaints) {
      if (settled) continue
      this.inputPaints.set(paint, true)
      try { paint.settle() } catch (error) { this.fail(error) }
    }
  }
  /** requestShellRender for an input: with the inputs waiting behind it (see deferInputPaint). */
  private requestInputShellRender(): void {
    this.inputShellRenderPending = true
    this.deferInputPaint(this.shellInputPaint)
  }
  /** Re-render and resubmit the shell surface. */
  private requestShellRender(): void {
    // The input being applied repaints the shell when it is done; don't paint twice.
    if (this.applyingInput) this.requestInputShellRender()
    else this.startShellRender()
  }
  /** One shell render in flight, at most one queued; inputs go past both (see shellInputPaint). */
  private startShellRender(): void {
    if (this.shellRenderInProgress) { this.shellRenderQueued = true; return }
    this.shellRenderInProgress = true
    void (async () => {
      try {
        do {
          await this.renderShell()
        } while (this.shellRenderQueued)
      } catch (error) { this.fail(error) }
      finally { this.shellRenderInProgress = false }
    })()
  }
  private async renderShell(): Promise<void> {
    const submitted = await this.submitShell()
    if (!submitted) return
    // Backpressure: the next shell render waits for this one to reach the
    // glasses (the preview target resolves immediately; nothing transmits).
    await submitted.display.waitForFrameFinished(submitted.frameId, FRAME_TRANSMIT_BACKPRESSURE_TIMEOUT_MS)
  }
  /** Paint the shell as it is now and hand it to the display, which also covers any render still queued. */
  private async submitShell(): Promise<{ display: DisplayTarget; frameId: number } | null> {
    await this.displayReady
    this.inputShellRenderPending = false
    this.shellRenderQueued = false
    const display = this.display
    if (!display) return null
    const asleep = !shell.isScreenOn()
    if (asleep && this.asleepDisplay === display) { this.schedulePreviewUpdate(); return null }
    // Taken with the paint, so a render that painted before the wake can't unblank.
    const unblank = this.unblankAfterShellRender
    this.unblankAfterShellRender = false
    const frameId = this.allocateFrameId()
    try {
      const startedAt = Date.now()
      const bytes = shell.paintScene()
      await display.submitShellScene(bytes, Date.now() - startedAt, frameId)
      this.asleepDisplay = asleep ? display : null
    } finally {
      // Even if the render failed, so the screen doesn't stay dark; not if it
      // went back to sleep meanwhile (that sleep re-blanked).
      if (unblank && shell.isScreenOn()) await display.setScreenBlanked(false)
    }
    this.schedulePreviewUpdate()
    return { display, frameId }
  }
  private allocateFrameId(): number {
    const id = this.nextFrameId
    this.nextFrameId = this.nextFrameId >= 0x7fffffff ? 1 : this.nextFrameId + 1
    return id
  }
  /** Refresh the phone mirror from the composited screen, coalesced at 30 fps. */
  private schedulePreviewUpdate(): void {
    if (!this.active || this.previewTimer !== null) return
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null
      if (!this.active) return
      try {
        const crop = phonePreviewCrop(this.glassesLocked, this.glance.screenRect())
        const image = this.display?.getCompositePreview(previewColorSetting.get() === 'green', crop)
        if (!image) return
        this.previewCrop = crop
        this.onFrame(image, this.padStatus())
      } catch (error) { this.fail(error) }
    }, 33)
  }
  /**
   * What the watch-style pad shows, worded as on Android ("Display off", the foreground
   * window's title...). iOS has no charging phase, so that never shows.
   */
  private padStatus(): GlassesPadStatus {
    const batteries = shell.getBatteryLevels()
    return glassesPadStatus({
      phase: this.state.phase, silentMode: shell.isSilentMode(), screenOn: shell.isScreenOn(),
      battery: this.state.battery, glassesModel: glassesModelName(),
      caseBattery: batteries.case, caseCharging: batteries.caseCharging,
      foregroundTitle: shell.getForegroundApp()?.title ?? null,
      // The headless preview has a live (simulated) screen with no glasses connected.
      previewMode: !this.communicator && this.previewTarget !== null,
    })
  }
  private fail(error: unknown): void {
    const message = error instanceof Error ? error.stack ?? error.message : String(error)
    console.error(`[ios-preview] ${message}`)
    this.logBluetooth(`App error: ${message}`)
    if (this.active) this.onError(error instanceof Error ? error.message : String(error))
  }
  gesture(gesture: PhoneGesture, origin: 'watch' | 'ring' | 'mirror', nx = 0, ny = 0): void {
    this.inputQueue = this.inputQueue.then(async () => {
      if (!this.active) return
      // A mirror tap may land on a hit target rather than being a gesture.
      if (gesture === 'press' && origin === 'mirror') return
      this.wearRemote?.noteTouch()
      if (gesture === 'tap' && origin === 'mirror' && shell.isScreenOn() && !this.glassesLocked) {
        await this.mirrorTap(nx, ny)
      } else {
        let type: string = ({ press: 'ring-press', tap: 'click', 'double-tap': 'double-click' } as Record<string, string>)[gesture] ?? gesture
        if (origin === 'ring' && type.startsWith('swipe-')) {
          if (type === 'swipe-left' || type === 'swipe-right') return
          type = type === 'swipe-up' ? 'scroll-up' : 'scroll-down'
        }
        const event = makeInputEvent({ type, source: origin === 'ring' ? 'ring' : 'watch' } as InputEventPayload)
        await this.receiveInput(event)
      }
      console.log(`[ios-preview] ${origin} ${gesture}: ${shell.describeInputTarget()}`)
    }).catch(error => this.fail(error))
  }
  /** Input from the Apple Watch: shares the controller queue with physical input. */
  private injectWatchInput(kind: WearRemoteInputKind): Promise<void> {
    const task = this.inputQueue.then(async () => {
      this.onActivity()
      // As on Android, and because the watch may be acting on a stale state snapshot: a dark
      // display takes a double-click (wake) or a tap/hold (Glanceboard), and scrolls mean nothing.
      if (!shell.isScreenOn() && (kind === 'scroll-up' || kind === 'scroll-down' || kind === 'short-then-long-press')) return
      // A real hold releases when the finger lifts; a discrete long-press releases at once.
      const type = kind === 'long-press-start' ? 'long-press' : kind
      await this.receiveInput(makeInputEvent(kind === 'tilt-right'
        ? { type: 'swipe-right', source: 'watch', tilted: true } : { type, source: 'watch' } as InputEventPayload))
      if (kind === 'long-press') await this.receiveInput(makeInputEvent({ type: 'long-press-release', source: 'watch' }))
      console.log(`[ios-preview] apple-watch ${kind}: ${shell.describeInputTarget()}`)
    })
    this.inputQueue = task.catch(error => this.fail(error))
    return task
  }
  private async receiveInput(event: InputEvent, headTilt = false): Promise<void> {
    // Input can change the foreground app or the display state, and the shell doesn't announce those.
    this.wearRemote?.schedulePublish()
    if (!acceptInput(event)) return
    this.wearRemote?.noteInput(event)
    if (shell.takeSilentInput(event, headTilt)) return
    if (this.glassesLocked) {
      // Preserve the locked display's sleep/wake controls without dispatching
      // gestures to apps, shell menus, voice input or the Glanceboard.
      if (event.type === 'double-click' && (event.source === 'ring' || event.source === 'watch')) {
        if (shell.isScreenOn()) shell.sleep()
        else shell.wake('sidebar')
      } else if (event.type === 'display-wake' && !shell.isScreenOn()) shell.wake('sidebar')
      this.requestShellRender()
      return
    }
    if (!shell.isScreenOn()) {
      const action = this.glance.handleInput(event)
      if (action === 'handled') return
      if (action) {
        this.glance.dismiss()
        shell.wake('window')
        await this.launchApp(action.launch)
        this.requestShellRender()
        return
      }
      const glanceEvent = this.lookUpEvent(this.glance.eventForGesture(headTilt ? 'head-tilt' : event.type))
      const isLook = glanceEvent?.type === 'tilt' || event.type === 'click'
      if (isLook && !this.glance.isVisible() && this.showTrip()) return
      if (glanceEvent?.type === 'dismiss') this.glance.dismiss()
      else if (glanceEvent) {
        await this.glance.handleEvent(glanceEvent, 0)
        return
      }
    }
    await this.applyInput(event)
  }
  /** While a route is being followed, a look at the dark display is for the directions. */
  private showTrip(): boolean {
    const windowId = readWorkerState(NAVIGATE_TRIP_STATE)
    return typeof windowId === 'string' && (this.appHosts.get('navigate')?.wakeWindow(windowId, true) ?? false)
  }
  /** Hand an input to the shell and have what it changed repainted. */
  private async applyInput(event: InputEvent): Promise<void> {
    this.lastInputAt = Date.now()
    this.settleInputPaints()
    this.applyingInput = true
    let outcome: ShellInputOutcome
    try { outcome = await shell.receiveInput(event) } finally { this.applyingInput = false }
    if (outcome.shell || !(isTouchReport(event) || isScroll(event))) this.requestInputShellRender()
  }
  private async mirrorTap(mirrorNx: number, mirrorNy: number): Promise<void> {
    const { nx, ny } = mirrorToPanelFraction(this.previewCrop, mirrorNx, mirrorNy)
    const x = Math.max(0, Math.min(639, Math.floor(nx * 640)))
    const y = Math.max(0, Math.min(479, Math.floor(ny * 480)))
    if (!shell.hasOverlay() && shell.focusStatusItemAt(x, y)) { this.requestShellRender(); return }
    const window = shell.foregroundWindow()
    if (!shell.hasOverlay() && sidebarStripVisible(shell.getFocus(), window?.appId)
      && isOnSwitcherEdge(x, y, window?.heightMode ?? 'min', window?.appId)) {
      const target = shell.windowAtSidebarPoint(x, y)
      if (target) { shell.focusWindow(target.windowId); target.requestRender(); this.requestShellRender() }
      return
    }
    if (window && !shell.hasOverlay()) {
      const rect = appViewportRect(window.heightMode, window.appId)
      if (x < rect.x || x >= rect.x + rect.width || y < rect.y || y >= rect.y + rect.height) return
      shell.focusWindow(window.windowId)
      if (await window.hitTest?.(x - rect.x, y - rect.y)) { this.requestShellRender(); return }
    }
    await this.applyInput(makeInputEvent({ type: 'click', source: 'watch' }))
  }
  async launchApp(id: string, params?: AppLaunchParams): Promise<void> {
    const app = ALL_APPS.find(candidate => candidate.appId === id)
    if (!app) {
      const installed = getInstalledEvenHubAppById(id)
      const host = ALL_APPS.find(candidate => candidate.appId === 'evenhub')
      if (installed && host) {
        try {
          if (isInstalledPackagePresent(installed.packageId)) {
            try { await launchInstalledPackage(this.buildAppContext({ ...host, appId: id }), installed); return }
            catch (error) {
              // Checked only after a failure: it reads the whole package again.
              if (!discardZeroedEvenHubPackage(installed.packageId)) throw error
              console.log(`[ios-preview] Discarded zeroed package for ${installed.packageId}; opening store page`)
            }
          }
          await openEvenHubStoreForPackage(this.buildAppContext(host), installed)
        }
        catch (error) { this.launchFailed(installed.name, error) }
      }
      return
    }
    try {
      const reason = iosAppUnavailableReason(id)
      if (reason) {
        await this.launchInProcessApp(id, `window:${id}`, options => createInProcessWindow({
          ...options, appId: id, windowId: id, title: app.title, icon: app.icon,
          iconLetter: app.title[0], closeable: true,
          baseLayer: new YieldAtRootLayer(new TextViewerLayer(reason, app.title)),
        }))
      } else await app.launch(this.buildAppContext(app), params)
      console.log(`[ios-preview] Launched ${id}`)
    } catch (error) { this.launchFailed(app.title, error) }
  }
  /** The phone may be in a pocket: say on the glasses why nothing opened. */
  private launchFailed(title: string, error: unknown): void {
    this.fail(error)
    if (!this.glassesLocked) shell.showAlert(error instanceof Error ? error.message : String(error), `Could not open ${title}`)
  }
  private async uninstallApp(id: string): Promise<void> {
    const packageId = installedEvenHubPackageId(id)
    if (!packageId) return
    closeRunningPackage(packageId)
    uninstallEvenHubPackage(packageId)
    this.requestShellRender()
  }
  private buildAppContext(app: AppDefinition): AppContext {
    return {
      appId: app.appId, apps: ALL_APPS, actions: this.actions,
      launchApp: (id, params) => this.launchApp(id, params), uninstallApp: id => this.uninstallApp(id),
      launchInProcessApp: (id, surface, create) => this.launchInProcessApp(id, surface, create),
      openInProcessAppInBackground: (id, surface, create) => this.openInProcessAppInBackground(id, surface, create),
      ensureWorkerHost: create => this.ensureWorkerHost(app.appId, create),
      submitWindowFrame: (id, planes) => this.submit(id, planes),
      setWindowSurfaceVisible: (id, visible) => this.setWindowSurfaceVisible(id, visible),
      requestShellRender: () => this.requestShellRender(), appendLog: message => console.log(`[ios-app] ${message}`),
      setTextEditorHost: host => { this.textEditorHost = host },
    }
  }
  private async launchInProcessApp(windowId: string, surfaceId: string,
    create: (options: InProcessAppOptions) => InProcessWindow): Promise<void> {
    const existing = this.inProcessApps.get(windowId)
    if (existing) { shell.focusWindow(windowId); existing.requestRender(); this.requestShellRender(); return }
    const { app, surface } = this.createInProcessApp(windowId, surfaceId, create)
    await this.configureWindow(app.window)
    surface.ready = true
    shell.registerWindow(app.window); shell.focusWindow(windowId)
    app.requestRender(); this.requestShellRender()
  }
  /**
   * An in-process singleton app's window, opened in the background (neither
   * foregrounded nor focused) unless it is open already, for the shell to
   * bring forward itself: the Notifications window under a notification
   * selected in the switcher, or an app widget's window under the widget.
   * Display calls run in order and frames wait on displayReady before
   * queueing, so the surface configure queued here lands ahead of any frame
   * and of the shell foregrounding the window, which it may do at once.
   */
  private openInProcessAppInBackground(windowId: string, surfaceId: string,
    create: (options: InProcessAppOptions) => InProcessWindow): { window: InProcessWindow; opened: boolean } {
    const existing = this.inProcessApps.get(windowId)
    if (existing) return { window: existing, opened: false }
    const { app, surface } = this.createInProcessApp(windowId, surfaceId, create)
    void this.configureWindow(app.window).catch(error => this.fail(error))
    surface.ready = true
    shell.registerWindow(app.window)
    return { window: app, opened: true }
  }
  /**
   * Create an in-process singleton app's window (not yet registered with the
   * shell). Its frames reach the compositor only while `surface.ready`: apps
   * can request a render while their factory runs (Nightscout's tray
   * subscription does), before the caller has configured the surface.
   */
  private createInProcessApp(windowId: string, surfaceId: string,
    create: (options: InProcessAppOptions) => InProcessWindow): { app: InProcessWindow; surface: { ready: boolean } } {
    const surface = { ready: false }
    const app = create({
      actions: this.actions, submitFrame: planes => surface.ready ? this.submit(surfaceId, planes, () => surface.ready) : Promise.resolve(),
      setSurfaceVisible: visible => this.setWindowSurfaceVisible(surfaceId, visible),
      removeSurface: () => { surface.ready = false; this.removeWindowSurface(surfaceId) },
      reconfigureSurface: () => {
        const window = shell.getWindows().find(w => w.windowId === windowId)
        if (window) void this.configureWindow(window).catch(error => this.fail(error))
        this.requestShellRender()
      },
      onClosed: () => { this.inProcessApps.delete(windowId) },
    })
    this.inProcessApps.set(windowId, app)
    return { app, surface }
  }
  private ensureWorkerHost(appId: string, create: () => Worker): WorkerAppHost {
    const existing = this.appHosts.get(appId)
    if (existing) return existing
    const worker = create()
    const navigationSensors = appId === 'navigate'
      ? new IosNavigationSensors(event => worker.postMessage({ type: 'navigation-sensors', event })) : undefined
    const host = new WorkerAppHost({
      appId, worker, navigationSensors,
      onStopping: () => { if (this.appHosts.get(appId) === host) this.appHosts.delete(appId) },
      playBuzzerSequence: payload => this.actions.playBuzzerSequence(payload),
      openUrl: url => { void Utils.openUrl(url) },
      configureSurface: async (id, visible, heightMode) => {
        const display = this.display
        if (!display) return
        await display.configureSurface(id, { ...appViewportRect(heightMode, appId), zOrder: 0, transparency: 'opaque' })
        await display.setSurfaceVisible(id, typeof visible === 'function' ? visible() : visible)
      },
      setSurfaceVisible: (id, visible) => this.setWindowSurfaceVisible(id, visible),
      removeSurface: id => this.removeWindowSurface(id),
      unhandledKey: event => keyboardService.handleUnhandledKey(event as KeyEvent),
      submitPixels: (id, pixels, width, height, draws) => {
        void this.submitWorkerPixels(id, pixels, width, height, draws).catch(error => this.fail(error))
      },
      requestShellRender: () => this.requestShellRender(),
      openSettings: section => { void this.launchApp('settings', { section }) },
      startTextSettingEdit: id => { const setting = getStringSettingById(id); if (setting) void this.editSettingFromGlasses(setting) },
      endTextSettingEdit: () => this.settleWaitingEdit(false),
      startTextInput: () => shell.startVoiceInput(),
    })
    this.appHosts.set(appId, host)
    return host
  }
  get connectionState(): SessionState | null { return this.sessionCreated ? this.state : null }
  get connectionDetails(): string {
    const state = this.connectionState
    return state ? `${state.status}\nL: ${state.leftVersion || 'unknown'}\nR: ${state.rightVersion || 'unknown'}\nBattery: ${state.battery ?? '?'}%\nRing: ${state.ring ? 'connected' : 'disconnected'}\nFrames acknowledged: ${state.frames}\n${state.capabilities}\n\n${this.logLines.slice(-12).join('\n')}` : 'Preview only. Configure devices, then connect.'
  }
  private update(phase: SessionPhase, status: string): void {
    this.state = { ...this.state, phase, status }
    this.logBluetooth(status)
    this.emitState()
    this.syncKeyboardLink()
  }
  /**
   * Tell the keyboard bridge whether the session can host a keyboard: a G2 on firmware with
   * the bridge, connected. On a disconnect the user asked for, the link is still up when the
   * phase turns, so the firmware is told to let the keyboard go first.
   */
  private syncKeyboardLink(): void {
    const up = !!this.communicator && this.state.phase === 'connected' && this.firmwareCompatible
      && glassesTypeSetting.get() === 'g2'
    if (up) keyboardService.linkReady()
    else keyboardService.linkLost(this.state.phase === 'disconnecting')
  }
  /** Mirror the session into glasses-presence (read by EvenHub's device status and Timers). */
  private syncPresence(): void {
    updateGlassesPresence({ connected: this.state.phase === 'connected', worn: this.glassesWorn, charging: this.state.charging ?? false })
  }
  private emitState(): void {
    if (this.state.phase !== 'connected') { resetRingInputFilter(); this.silentLink.reset() }
    this.pushBrightness()
    this.maybeLaunchOnboarding(this.state)
    if (this.state.phase !== 'connected' && this.state.phase !== 'connecting') this.glassesWorn = null
    // Unbound first, so a speech capture ending below doesn't hand the mic back to the dead session.
    this.syncRawMicSession()
    if (this.state.phase !== 'connected') iosVoiceInput.handleSessionEnded()
    this.syncContinuousSession()
    this.pushBatteryLevels()
    this.syncPresence()
    this.syncRuntime()
    if (this.active) this.onConnectionState({ ...this.state })
    this.requestShellRender()
    this.wearRemote?.schedulePublish()
  }
  /** The ring level arrives through the glasses, so like Android it is shown only while connected. */
  private pushBatteryLevels(): void {
    const connected = this.state.phase === 'connected'
    shell.setBatteryLevels({ headset: this.state.battery, headsetCharging: this.state.charging,
      ring: connected ? this.state.ringBattery : null, ringCharging: connected ? this.state.ringCharging : null })
  }
  /** `fromBackground`: the watch asked, and the phone may be in a pocket with the app suspended. */
  async connect(fromBackground = false): Promise<void> {
    if ((!this.active && !fromBackground) || this.connecting || this.stopping) return
    if (this.communicator && ['connecting', 'connected', 'retrying', 'disconnecting'].includes(this.state.phase)) return
    const addresses = loadDeviceAddresses(), error = deviceAddressError(addresses)
    if (error) {
      if (this.active) this.onError(error)
      else this.logBluetooth(error)
      return
    }
    this.connecting = true
    this.sessionCreated = true
    try {
      this.state = { ...this.state, capabilities: '', leftVersion: '', rightVersion: '', firmwareWarning: '', battery: null, charging: null, ring: false,
        ringBattery: null, ringCharging: null }
      this.firmwareCompatible = false
      this.update('connecting', 'Finding configured devices…')
      let identifiers
      // Connect to the ring only in "Direct" mode; otherwise a phone-side connect fails and
      // retries every few seconds, starving the glasses link.
      const ringMode = effectiveRingConnectionMode()
      const ring = ringMode === 'direct' ? addresses.ring : ''
      try { identifiers = await resolveIosPeripherals({ ...addresses, ring }) }
      catch (failure) {
        this.update('error', failure instanceof Error ? failure.message : String(failure))
        return
      }
      if (this.communicator) await this.closeCommunicator()
      const communicator = new FaceclawCommunicatorBridge({ ...identifiers, ringRole: directRingRole(ringMode), glassesType: glassesTypeSetting.get() })
      this.ringModeAtConnect = ringMode
      noteRingSessionMode(ringMode, ring)
      this.teardownPreviewDisplay()
      this.communicator = communicator
      this.communicatorIdentifiers = identifiers
      this.wearDetectionRequested = false
      this.bindCommunicator(communicator)
      this.displayReady = this.registerSurfaces(communicator)
      await this.displayReady
      this.update('connecting', 'Connecting to the glasses…')
      await communicator.configureBrightness(getBrightnessPreferences())
      // Keep Even's own screens away for the whole session, its dashboard as well as Even AI:
      // the shell handles "Hey Even" whatever its action is set to. Asked before start(), so
      // every connect, and every reconnect, takes the lease as soon as both arms are up.
      if (glassesTypeSetting.get() === 'g2') await communicator.setFaceclawWakeLeaseEnabled(true)
      this.startedCommunicators.add(communicator)
      await communicator.start()
      for (const window of shell.getWindows()) window.requestRender()
      this.requestShellRender()
    } catch (failure) {
      this.fail(failure)
      await this.closeCommunicator().catch(() => {})
      this.ensurePreviewDisplay()
      this.update('error', failure instanceof Error ? failure.message : String(failure))
    } finally {
      this.connecting = false
    }
  }
  private bindCommunicator(communicator: FaceclawCommunicatorBridge): void {
    const notifications = new AncsClient(packet => communicator.writeRawToRight(packet), iosNotificationsChanged,
      message => this.logBluetooth('ANCS: ' + message), {
        appNames: () => readNotificationSources().map((source): [string, string] => [source.packageName, source.appName]),
        clearedAt: notificationsClearedAt,
        wasCleared: wasNotificationCleared,
        listed: () => statusBarNotificationIconsSetting.get() || notificationListOpen(),
        busy: () => Date.now() - this.lastInputAt < INPUT_PRIORITY_MS,
      })
    this.notifications = notifications
    bindIosNotifications(notifications)
    bindCompassSession(communicator)
    bindBandwidthBenchmarkSession(communicator)
    communicator.setRequiresAncs(true)
    this.sessionOffs.push(
      communicator.onStateChange(state => this.handleSessionState(communicator, state)),
      communicator.onRingEvent(input => this.handleRingEvent(input)),
      communicator.onBatteryState(state => {
        if (this.communicator !== communicator) return
        // Unlike the headset level, an unavailable ring reading (-1: ring away or old
        // firmware) clears the indicator, as on Android.
        const ringBattery = state.ringBattery ?? -1, hasRingBattery = Number.isInteger(ringBattery) && ringBattery >= 0 && ringBattery <= 100
        const previous = JSON.stringify(this.state)
        this.state = { ...this.state, battery: state.battery >= 0 && state.battery <= 100 ? state.battery : this.state.battery,
          charging: state.chargingStatus >= 0 ? state.chargingStatus > 0 : this.state.charging,
          ring: hasRingBattery || this.state.ring,
          ringBattery: hasRingBattery ? ringBattery : null, ringCharging: hasRingBattery ? state.ringChargingStatus === 1 : null }
        // Most polls read the same levels again.
        if (JSON.stringify(this.state) === previous) return
        this.pushBatteryLevels()
        if (this.active) this.onConnectionState({ ...this.state })
        this.requestShellRender()
        this.wearRemote?.schedulePublish()
      }),
      communicator.onCaseState(state => {
        if (this.communicator !== communicator) return
        // As on Android: keep the last level when a reading has none (out of the case);
        // the case's own charging is only known while the glasses are docked.
        shell.setBatteryLevels({ ...(state.battery !== null ? { case: state.battery } : {}),
          caseCharging: state.docked ? state.charging : null })
        this.wearRemote?.schedulePublish()
      }),
      communicator.onFirmwareInfo(info => {
        if (this.communicator !== communicator) return
        this.logBluetooth(`Firmware: L=${info.leftVersion || '?'} R=${info.rightVersion || '?'}` +
          (info.extension ? ` ext="${info.extension}"` : ' (no firmware extension string)'))
        // The shared session halts on incompatible firmware by itself ("incompatible-firmware"
        // phase, handled in handleSessionState); this only records why, for the warning.
        const firmwareWarning = firmwareIncompatibilityMessage(info) ?? ''
        if (firmwareWarning && firmwareWarning !== this.state.firmwareWarning) this.logBluetooth(`Firmware compatibility warning: ${firmwareWarning}`)
        this.firmwareCompatible = !firmwareWarning && hasCompatibleFirmware(info)
        this.syncKeyboardLink()
        this.state = { ...this.state, leftVersion: info.leftVersion || this.state.leftVersion,
          rightVersion: info.rightVersion || this.state.rightVersion, capabilities: info.extension || this.state.capabilities,
          firmwareWarning }
        if (this.active) this.onConnectionState({ ...this.state })
        this.syncNotifications(communicator)
        this.ensureWearDetection(communicator)
      }),
      communicator.onFrameMetrics(() => {
        if (this.communicator !== communicator) return
        this.state = { ...this.state, frames: this.state.frames + 1 }
        this.onActivity()
        this.maybeLaunchOnboarding(this.state)
      }),
      communicator.onPreviewAnimationFrame(() => { if (this.communicator === communicator) this.schedulePreviewUpdate() }),
      communicator.onSilentMode(silent => {
        if (this.communicator === communicator) this.silentLink.report(silent)
      }),
      communicator.onWearState(wearing => { if (this.communicator === communicator) this.handleWearState(wearing) }),
      communicator.addCompassListener(receiveCompassEvent),
      communicator.onAncsRelayFrame(frame => { if (this.communicator === communicator) notifications.receive(frame) }),
      communicator.onAncsAuthorization(authorized => {
        if (this.communicator !== communicator) return
        if (authorized) { this.syncNotifications(communicator); return }
        const active = notifications.state !== 'disconnected'
        const command = notifications.stopCommand()
        notifications.stop('Enable Share System Notifications in iPhone Settings → Bluetooth → right lens.')
        if (active && this.state.phase === 'connected') void communicator.writeRawToRight(command).catch(() => {})
      }),
    )
  }
  private handleSessionState(communicator: FaceclawCommunicatorBridge, state: CommunicatorState): void {
    if (this.communicator !== communicator) return
    // Registering the listener makes the Kotlin session report its current state, which is
    // "disconnected" before start(); that must not be mistaken for the session ending.
    if (!this.startedCommunicators.has(communicator)) return
    // The shared session parked its retry loop (an arm unpaired, or firmware Faceclaw can't
    // run): a redial would fail the same way, so stay down until the user connects explicitly
    // (or re-pairs / installs the custom firmware, which lift the suppression).
    if (isHaltedSessionPhase(state.phase)) suppressAutoReconnect()
    const phase: SessionPhase = state.phase === 'charging' ? 'connected' : isHaltedSessionPhase(state.phase) ? 'error' : state.phase
    // The relay ends with the link, so a reconnected session has to ask for it again (syncNotifications).
    if (phase !== 'connected' && this.notifications && this.notifications.state !== 'disconnected') this.notifications.stop()
    // Wear state is a per-transport snapshot: ask again on every new session.
    if (phase !== 'connected') this.wearDetectionRequested = false
    this.update(phase, state.status)
    if (phase === 'retrying') void this.followMovedArms(communicator)
    if (phase === 'connected') {
      this.syncNotifications(communicator)
      this.ensureWearDetection(communicator)
      this.syncLookUpAngle(true)
      this.handRingBackToGlassesIfNeeded(communicator)
    } else if ((phase === 'disconnected' || phase === 'error') && !this.stopping) {
      // The session ended on its own (an arm unpaired, incompatible firmware): release it and go headless.
      void this.disconnect(state.status)
    }
  }
  /**
   * After a failed attempt, look for the arms again. iOS can come to know an arm under a new identifier
   * (IosBluetooth.refreshIdentifiers), and then no retry of this session reaches it: start a new one.
   */
  private async followMovedArms(communicator: FaceclawCommunicatorBridge): Promise<void> {
    if (this.findingArmsAgain) return
    this.findingArmsAgain = true
    try {
      const addresses = loadDeviceAddresses()
      if (deviceAddressError(addresses)) return
      const ring = effectiveRingConnectionMode() === 'direct' ? addresses.ring : ''
      const found = await resolveIosPeripherals({ ...addresses, ring })
      const used = this.communicatorIdentifiers
      if (this.communicator !== communicator || !used || this.stopping || this.connecting) return
      if (this.state.phase !== 'retrying' && this.state.phase !== 'connecting') return
      if (found.left === used.left && found.right === used.right) return
      this.logBluetooth('An arm has a new Bluetooth identifier; connecting again with it')
      await this.closeCommunicator()
      this.ensurePreviewDisplay()
      await this.connect(!this.active)
    } catch (error) {
      this.logBluetooth(`Finding the arms again: ${String(error)}`)
    } finally {
      this.findingArmsAgain = false
    }
  }
  /** As on Android: after a Direct session took the ring from the glasses, a session in another mode gives it back. */
  private handRingBackToGlassesIfNeeded(communicator: FaceclawCommunicatorBridge): void {
    const ring = loadDeviceAddresses().ring
    if (handRingBackToGlassesIfNeeded(this.ringModeAtConnect, ring, (address, name) => communicator.setGlassesRingLink('connect', address, name)))
      this.logBluetooth(`Handing the R1 ring ${ring} back to the glasses`)
  }
  /**
   * Wear reports come from the custom firmware, so like Android only ask once the session
   * is up and the firmware is confirmed compatible (stock firmware never hears the query).
   */
  private ensureWearDetection(communicator: FaceclawCommunicatorBridge): void {
    if (this.wearDetectionRequested || !this.firmwareCompatible || this.state.phase !== 'connected') return
    this.wearDetectionRequested = true
    void communicator.enableWearDetectionAndRequestState().catch(error => this.logBluetooth(`Wear detection: ${String(error)}`))
  }
  /**
   * After a stall, taps and swipes made meanwhile come all at once. The wearer repeated
   * them because nothing happened, so only the newest still counts.
   */
  private async wasOvertaken(input: RawInputEvent): Promise<boolean> {
    if (input.arrivedAtMs === undefined || Date.now() - input.arrivedAtMs < LATE_INPUT_MS) return false
    // The others may still be on their way here.
    await new Promise<void>(resolve => { setTimeout(resolve, LATE_INPUTS_SETTLE_MS) })
    return this.newestInput !== input
  }
  private handleRingEvent(input: RawInputEvent): void {
    const receivedAt = Date.now()
    const acts = actsOnce(input)
    if (acts) this.newestInput = input
    this.inputQueue = this.inputQueue.then(async () => {
      if (this.state.phase !== 'connected') return
      if (acts && await this.wasOvertaken(input)) {
        this.logBluetooth(`Input ${input.eventType} source ${input.eventSource} skipped, ${Date.now() - (input.arrivedAtMs ?? receivedAt)} ms late`)
        return
      }
      if (input.kind === 'sys-event' && input.eventType === OsEventTypeList.HEAD_DOWN_EVENT) {
        // As on Android: only the Glanceboard uses it (it ends a head-tilt
        // showing); it never reaches the shell or counts as activity.
        const glanceEvent = this.glance.eventForGesture('head-down')
        if (glanceEvent) await this.glance.handleEvent(glanceEvent, 0)
        return
      }
      this.onActivity()
      if (input.ringInput) this.state = { ...this.state, ring: true }
      await this.receiveInput(rawInputEventToInputEvent(input),
        input.kind === 'display-wake' && input.eventType === OsEventTypeList.HEAD_UP_EVENT)
      const took = Date.now() - (input.arrivedAtMs ?? receivedAt)
      this.logBluetooth(`Input ${input.eventType} source ${input.eventSource}${took > SLOW_INPUT_LOG_MS ? ` took ${took} ms` : ''}`)
    }).catch(error => this.fail(error))
  }
  /** Any glasses traffic: CoreBluetooth can wake a suspended process, so refresh what timers would have. */
  private onActivity(): void {
    if (!UIApplication.sharedApplication.protectedDataAvailable) this.handlePhoneLockState(true)
    this.refreshClock()
  }
  /** Start iPhone notification relay once the firmware is known to support it and ANCS is authorized. */
  private syncNotifications(communicator: FaceclawCommunicatorBridge): void {
    const notifications = this.notifications
    if (!notifications || this.state.phase !== 'connected') return
    if (!ancsCapable(this.state.capabilities)) {
      if (this.state.capabilities) notifications.stop(`Update glasses to ${APP_NAME} firmware ${ANCS_FIRMWARE_VERSION} or newer for iPhone notifications.`)
      return
    }
    // A G1 reports no revision that says so: its session knows from what the right arm answered.
    if (!communicator.ancsRelayAvailable()) {
      notifications.stop(`Update the glasses to ${APP_NAME}'s firmware ${G1V0_IMAGE.version} for iPhone notifications, then reconnect.`)
      return
    }
    if (notifications.state !== 'disconnected') return
    notifications.start((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0, communicator.rightWriteLimit())
  }
  async disconnect(reason?: string): Promise<void> {
    if (this.stopping) return this.stopping
    const communicator = this.communicator
    if (!communicator) return
    // Marked before any bridge call: the session may report "disconnected" from inside disconnect().
    let finished!: () => void
    this.stopping = new Promise<void>(resolve => { finished = resolve })
    try {
      const notifications = this.notifications
      if (notifications && notifications.state !== 'disconnected') {
        const command = notifications.stopCommand()
        notifications.stop()
        if (this.state.phase === 'connected') { try { await communicator.writeRawToRight(command) } catch {} }
      }
      if (this.state.phase === 'connected' || this.state.phase === 'connecting' || this.state.phase === 'retrying')
        this.update('disconnecting', 'Disconnecting…')
      await communicator.disconnect().catch(error => this.logBluetooth(`Disconnect: ${String(error)}`))
    } finally {
      await this.closeCommunicator()
      this.ensurePreviewDisplay()
      this.update(reason ? 'error' : 'disconnected', reason ?? 'Preview only')
      this.stopping = null
      finished()
    }
  }
  private async closeCommunicator(): Promise<void> {
    const communicator = this.communicator
    if (!communicator) return
    for (const off of this.sessionOffs.splice(0)) off()
    this.notifications = null
    this.communicator = null
    this.communicatorIdentifiers = null
    bindBandwidthBenchmarkSession(null)
    // Releases an EvenHub app's mic before the session closes.
    this.syncRawMicSession()
    this.glance.reset()
    await communicator.close().catch(error => this.logBluetooth(`Close: ${String(error)}`))
  }
  private maybeLaunchOnboarding(state: SessionState): void {
    const firstNewFrame = state.frames > this.acknowledgedFrames
    this.acknowledgedFrames = state.frames
    // Match Android: wait for an acknowledged frame (a warm session, so the
    // onboarding's welcome jingle isn't dropped) before opening it.
    if (!firstNewFrame || state.phase !== 'connected' || !claimGlassesOnboardingAutoLaunch()) return
    void this.launchApp(ONBOARDING_APP_ID)
  }
  startVoiceInput(): void { if (!this.glassesLocked) shell.startVoiceInput() }
  private async prepareVoiceCapture(): Promise<boolean> {
    if (this.glassesLocked) return false
    const usePhoneMic = this.state.phase !== 'connected'
    if (usePhoneMic && !this.active) return false
    const ready = await iosVoiceInput.prepare(this.active, usePhoneMic, this.voiceProvider())
    if (!ready && !this.glassesLocked) {
      // With the phone away, the glasses are the only place left to say why nothing opened.
      if (this.active) this.onError(iosVoiceInput.statusText)
      else shell.showAlert(iosVoiceInput.statusText, 'Voice input')
    }
    return ready && !this.glassesLocked && (this.state.phase === 'connected' || this.active)
  }
  private async startVoiceCapture(endpointing = false): Promise<void> {
    if (this.glassesLocked) return
    const log = (message: string) => this.logBluetooth(message)
    const communicator = this.communicator
    const voice = this.voiceProvider()
    if (communicator && this.state.phase === 'connected') {
      await iosVoiceInput.startGlassesCapture(communicator, voice, log, endpointing)
    } else if (this.active) {
      // Recheck microphone permission if the glasses disconnected after prepare.
      if (!await iosVoiceInput.prepare(this.active, true, voice) || !this.active || this.glassesLocked) return
      await iosVoiceInput.startPhoneCapture(voice, log, endpointing)
    }
  }
  /**
   * Continuous capture on behalf of `client` (one id per window: Transcribe,
   * Translate, Teleprompter, Calculator); it runs while any client wants it, as
   * on Android. `recordAs` names a recording (.mka) of the audio in Downloads
   * when Save Recording is on.
   */
  private startContinuousVoiceCapture(client: string, options: ContinuousCaptureOptions = {}): void {
    this.continuousClients.set(client, options)
    this.transcriptionChoices.delete(client)
    if (options.transcription) this.transcriptionChoices.set(client, options.transcription)
    if (!iosVoiceInput.supportsContinuous(this.voiceProvider())) {
      // Also ends a capture still running on a provider that is no longer set up.
      this.stopContinuousVoiceCapture(client)
      if (this.active) this.onError(CONTINUOUS_UNSUPPORTED_MESSAGE)
      else shell.showAlert(CONTINUOUS_UNSUPPORTED_MESSAGE, 'Transcription')
      iosVoiceInput.announce(CONTINUOUS_UNSUPPORTED_MESSAGE)
      return
    }
    this.syncContinuousRecording()
    // Asked for by hand, or by a window opening: worth the full number of tries again.
    this.clearContinuousRetry()
    this.continuousRetries = 0
    // A listening capture is shared as it is; otherwise start one (after any drain).
    if (!iosVoiceInput.continuousSource) this.continuousPending = true
    this.syncContinuousCapture()
  }
  private stopContinuousVoiceCapture(client: string): void {
    if (!this.continuousClients.delete(client)) return
    this.transcriptionChoices.delete(client)
    this.syncContinuousRecording()
    // The window that needed its own provider may be the one that left.
    if (this.continuousClients.size > 0) { this.syncContinuousCapture(); return }
    // A start still awaiting permission or the mic backs off.
    ++this.continuousCaptureToken
    this.continuousPending = false
    this.clearContinuousRetry()
    this.syncContinuousClaim()
    void iosVoiceInput.stopContinuousCapture().catch(error => this.logBluetooth(`Stop continuous capture: ${String(error)}`))
  }
  /** A capture ended: unless another is on its way, the windows still listening get a new one shortly. */
  private retryContinuousCapture(): void {
    if (this.continuousClients.size === 0 || this.continuousPending || this.continuousRetryTimer) return
    if (iosVoiceInput.continuousActive || iosVoiceInput.pushToTalkActive || this.continuousRetries >= CONTINUOUS_RETRY_LIMIT) return
    ++this.continuousRetries
    this.continuousRetryTimer = setTimeout(() => {
      this.continuousRetryTimer = null
      if (this.continuousClients.size === 0 || iosVoiceInput.continuousActive) return
      this.logBluetooth(`Voice: starting continuous capture again (${this.continuousRetries} of ${CONTINUOUS_RETRY_LIMIT})`)
      this.continuousPending = true
      this.syncContinuousCapture()
    }, CONTINUOUS_RETRY_MS)
  }
  private clearContinuousRetry(): void {
    if (this.continuousRetryTimer) clearTimeout(this.continuousRetryTimer)
    this.continuousRetryTimer = null
  }
  /** Connecting or losing the glasses moves continuous capture to the new audio source. */
  private syncContinuousSession(): void {
    const connected = this.state.phase === 'connected'
    if (connected !== this.sessionConnected && this.continuousClients.size > 0) this.continuousPending = true
    this.sessionConnected = connected
    this.syncContinuousCapture()
  }
  /**
   * Keep continuous capture running while a window wants it: start a pending
   * one once audio is available, and move a phone capture to the glasses once
   * they connect. A glasses session supplies the audio, even while it
   * reconnects (as on Android); the phone mic stands in only without one, while
   * Faceclaw is in the foreground. Cheap enough to call on every state change.
   */
  private syncContinuousCapture(): void {
    this.syncContinuousClaim()
    if (this.continuousClients.size === 0) return
    if (this.glassesLocked) {
      if (this.continuousPending) iosVoiceInput.announce(CONTINUOUS_LOCKED_MESSAGE)
      return
    }
    const glassesReady = !!this.communicator && this.state.phase === 'connected'
    if (iosVoiceInput.continuousActive) {
      // Draining or listening already. A phone capture from before the glasses
      // connected is drained here, and its end restarts it on the glasses; so
      // is one transcribing with another provider than its windows now need.
      const retarget = this.continuousTranscription !== transcriptionKey(this.voiceProvider())
      if (iosVoiceInput.continuousSource && (retarget || glassesReady && iosVoiceInput.continuousSource === 'phone')) {
        this.continuousPending = true
        void iosVoiceInput.stopContinuousCapture()
      }
      return
    }
    // A dictation has the microphone; its end calls this again.
    if (!this.continuousPending || iosVoiceInput.pushToTalkActive) return
    if (this.communicator ? !glassesReady : !this.active) {
      iosVoiceInput.announce(this.communicator ? CONTINUOUS_DISCONNECTED_MESSAGE : CONTINUOUS_BACKGROUND_MESSAGE)
      return
    }
    this.continuousPending = false
    void this.beginContinuousCapture()
  }
  private async beginContinuousCapture(): Promise<void> {
    const voice = this.voiceProvider()
    if (!iosVoiceInput.supportsContinuous(voice)) return
    this.continuousTranscription = transcriptionKey(voice)
    // A stop during an await below bumps the token; this start then backs off.
    const token = ++this.continuousCaptureToken
    const current = () => token === this.continuousCaptureToken
    const log = (message: string) => this.logBluetooth(message)
    // Claimed before the capture starts so other mic users stand down first, as on Android.
    voiceActivity.setActive(true, CONTINUOUS_CAPTURE_HOLDER)
    const communicator = this.communicator
    if (communicator) {
      await iosVoiceInput.startGlassesCapture(communicator, voice, log, false, true)
    } else if (await iosVoiceInput.prepare(this.active, true, voice) && current() && this.active && !this.glassesLocked && !this.communicator) {
      await iosVoiceInput.startPhoneCapture(voice, log, false, true)
    }
    if (current()) this.syncContinuousClaim()
  }
  /**
   * EvenHub apps' mic (the bridge's raw tap) listens through a connected,
   * unlocked glasses session, as speech capture does; the EvenHub mic router
   * decides which app hears it and when.
   */
  private syncRawMicSession(): void {
    const ready = this.state.phase === 'connected' && !this.glassesLocked
    iosVoiceInput.setRawSession(ready ? this.communicator : null, message => this.logBluetooth(message))
  }
  /** Other mic users stand down while continuous capture really holds the mic, not merely while a window wants it. */
  private syncContinuousClaim(): void {
    voiceActivity.setActive(this.continuousClients.size > 0 && iosVoiceInput.continuousActive, CONTINUOUS_CAPTURE_HOLDER)
  }
  /**
   * Record to the first client's requested name while Save Recording is on (it is
   * toggled from those windows' menus, so this also runs when a setting changes).
   */
  private syncContinuousRecording(): void {
    const name = saveRecordingSetting.get() ? [...this.continuousClients.values()].map(options => options.recordAs).find(Boolean) ?? '' : ''
    iosVoiceInput.recordTo(name)
  }
  /**
   * The transcription provider setting and the keys the cloud ones need. A
   * window that needs its own provider and language (Translate) sets them for
   * every capture while it is open, the last one to ask if there are several; otherwise only Whisper server is told a
   * language (its own setting).
   */
  private voiceProvider(): VoiceProviderSelection {
    const choice = [...this.transcriptionChoices.values()].pop()
    const provider = choice?.provider ?? voiceProviderSetting.get()
    return { provider, language: choice ? choice.language : provider === 'whisper-server' ? whisperServerLanguageSetting.get() : '',
      elevenLabsApiKey: elevenLabsApiKeySetting.get(), openAiApiKey: openAiApiKeySetting.get(), sonioxApiKey: sonioxApiKeySetting.get(),
      whisperServerUrl: whisperServerUrlSetting.get(), whisperServerModel: whisperServerModelSetting.get(),
      whisperServerApiKey: whisperServerApiKeySetting.get() }
  }
  private logBluetooth(message: string): void {
    const line = `${new Date().toISOString()} [${this.active ? 'foreground' : 'background'}${UIApplication.sharedApplication.protectedDataAvailable ? '' : ',protected-data-unavailable'}] ${message}`
    console.log(`[ios-ble] ${line}`); this.logLines.push(line)
    if (this.logLines.length > MAX_LOG_LINES) this.logLines.shift()
    this.unsavedLogLines++
    if (this.logTimer !== null) return
    this.logTimer = setTimeout(() => {
      this.logTimer = null
      this.flushBluetoothLog()
    }, 500)
  }
  private flushBluetoothLog(): void {
    if (this.logTimer !== null) clearTimeout(this.logTimer)
    this.logTimer = null
    const unsaved = this.unsavedLogLines
    if (!unsaved && this.appendedLogLines !== null) return
    this.unsavedLogLines = 0
    try {
      const file = File.fromPath(path.join(knownFolders.documents().path, 'bluetooth.log'))
      const appended = this.appendedLogLines === null ? null : this.appendedLogLines + unsaved
      if (appended === null || appended > MAX_LOG_LINES) {
        file.writeTextSync(this.logLines.join('\n'))
        this.appendedLogLines = 0
      } else {
        // Input logs a line each, so rewriting the whole file every time would add up.
        file.appendTextSync(`\n${this.logLines.slice(-unsaved).join('\n')}`, error => { throw error })
        this.appendedLogLines = appended
      }
    } catch (error) {
      this.appendedLogLines = null // The next flush writes it whole.
      console.warn(`Bluetooth log: ${error}`)
    }
  }
  typeIntoApp(): void {
    if (this.glassesLocked || !this.active) return
    shell.startKeyboardInput()
  }
  /** Edit a setting picked on the glasses, taking their editor page away once the phone is done with it. */
  private async editSettingFromGlasses(setting: Parameters<IosPreviewController['editSetting']>[0]): Promise<void> {
    await this.editSetting(setting)
    if (this.textEditorHost?.closeTextEditor()) this.textEditorHost.requestRender()
  }
  /** True once the phone app is in front; false if the edit is dropped on the glasses, or another one starts, first. */
  private waitForPhone(): Promise<boolean> {
    this.settleWaitingEdit(false)
    return new Promise(resolve => { this.waitingEdit = resolve })
  }
  private settleWaitingEdit(proceed: boolean): void {
    const settle = this.waitingEdit
    this.waitingEdit = null
    settle?.(proceed)
  }
  private async editSetting(setting: { editorTitle: string; inputKind?: string; get(): string; set(value: string): void; validationError?(value?: string): string | null }): Promise<boolean> {
    // The glasses say to look at the phone app: the prompt is there once it opens.
    if (!this.active && !await this.waitForPhone()) return false
    let draft = setting.get()
    while (true) {
      const result = await Dialogs.prompt({ title: setting.editorTitle, defaultText: draft, inputType: setting.inputKind, okButtonText: 'Save', cancelButtonText: 'Cancel' })
      if (!result.result) return false
      draft = result.text
      const error = setting.validationError?.(draft)
      if (error) {
        await Dialogs.alert({ title: setting.editorTitle, message: error, okButtonText: 'OK' })
        continue
      }
      setting.set(draft)
      if (setting === nightscoutSiteUrlSetting || setting === nightscoutApiTokenSetting) await nightscoutBridge.refreshNow()
      return true
    }
  }
}
