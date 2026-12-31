import { Application, Frame } from '@nativescript/core'
declare const FaceclawConfigPort: any

// Apply transferred preferences before settings getters or app workers load.
FaceclawConfigPort.processPendingRequest()
require('./phone-ui/onboarding-register.ios')
Application.on(Application.launchEvent, () => {
  // Keeps a copy of Apple Health, once allowed, whenever the phone is unlocked: Health can't be read while it is locked.
  setTimeout(() => (require('./native/health') as typeof import('./native/health')).healthSource(), 0)
})
// Launched in the background there is no scene, so no page to connect from.
Application.ios.addNotificationObserver(UIApplicationDidFinishLaunchingNotification, () => {
  (require('./g2/ios-glasses-connection') as typeof import('./g2/ios-glasses-connection')).connectOnBackgroundLaunch()
})
const { hasCompletedOnboarding } = require('./phone-ui/onboarding-state') as typeof import('./phone-ui/onboarding-state')
Application.run({ create: () => {
  const frame = new Frame()
  frame.navigate({ moduleName: hasCompletedOnboarding() ? 'phone-ui/main-page' : 'phone-ui/onboarding-page' })
  return frame
} })
