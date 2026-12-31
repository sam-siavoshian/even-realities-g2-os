#import "FaceclawLocation.h"
#import <CoreLocation/CoreLocation.h>
#import <UIKit/UIKit.h>
#import <math.h>

/** iOS's questions that were put to the user, in NSUserDefaults. */
static NSString *const kAskedPermission = @"location.asked.permission";
static NSString *const kAskedPrecise = @"location.asked.precise";
static NSString *const kAskedAlways = @"location.asked.always";
/** Someone who hasn't opened the phone app by now isn't going to Settings any more. */
static const NSTimeInterval kSettingsWaitSeconds = 120;

static BOOL wasAsked(NSString *question) { return [NSUserDefaults.standardUserDefaults boolForKey:question]; }
static void noteAsked(NSString *question) { [NSUserDefaults.standardUserDefaults setBool:YES forKey:question]; }
/** iOS shows its questions only over the app itself. */
static BOOL isAppInFront(void) { return UIApplication.sharedApplication.applicationState == UIApplicationStateActive; }

@interface FaceclawLocation () <CLLocationManagerDelegate>
@property(nonatomic, strong) id settingsObserver;
@property(nonatomic) BOOL isAskingPermission;
@property(nonatomic, strong) CLLocationManager *manager;
@property(nonatomic, strong) NSMutableArray *permissionCallbacks;
@property(nonatomic, strong) NSMutableArray *declinationCallbacks;
@property(nonatomic, strong) NSTimer *timer;
@property(nonatomic, strong) CLLocation *location;
@property(nonatomic, strong) CLHeading *heading;
@end

@implementation FaceclawLocation
+ (instancetype)shared {
    static FaceclawLocation *instance;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ instance = [FaceclawLocation new]; });
    return instance;
}
- (instancetype)init {
    if ((self = [super init])) {
        _permissionCallbacks = [NSMutableArray new];
        _declinationCallbacks = [NSMutableArray new];
        _manager = [CLLocationManager new];
        _manager.delegate = self;
        _manager.desiredAccuracy = kCLLocationAccuracyKilometer;
    }
    return self;
}
- (BOOL)hasPermission {
    CLAuthorizationStatus status = self.manager.authorizationStatus;
    return status == kCLAuthorizationStatusAuthorizedAlways || status == kCLAuthorizationStatusAuthorizedWhenInUse;
}
- (NSString *)access {
    switch (self.manager.authorizationStatus) {
        // "Allow Once" runs out into this too, after its question was asked.
        case kCLAuthorizationStatusNotDetermined: return wasAsked(kAskedPermission) ? @"denied" : @"not-asked";
        case kCLAuthorizationStatusAuthorizedAlways:
        case kCLAuthorizationStatusAuthorizedWhenInUse: break;
        default: return @"denied";
    }
    if (self.manager.accuracyAuthorization != CLAccuracyAuthorizationFullAccuracy) return @"imprecise";
    return self.manager.authorizationStatus == kCLAuthorizationStatusAuthorizedAlways ? @"always" : @"in-use";
}
- (void)requestPermission:(void (^)(BOOL))completion {
    BOOL isUnanswered = self.manager.authorizationStatus == kCLAuthorizationStatusNotDetermined;
    if (isUnanswered && self.isAskingPermission) {
        [self.permissionCallbacks addObject:[completion copy]];
        return;
    }
    if (!isUnanswered || wasAsked(kAskedPermission) || !isAppInFront()) {
        completion([self hasPermission]);
        return;
    }
    self.isAskingPermission = YES;
    [self.permissionCallbacks addObject:[completion copy]];
    [self.manager requestWhenInUseAuthorization];
}
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
    if (manager.authorizationStatus != kCLAuthorizationStatusNotDetermined) {
        // Noted with the answer: a question that went away unanswered may be asked again.
        noteAsked(kAskedPermission);
        self.isAskingPermission = NO;
        NSArray *callbacks = [self.permissionCallbacks copy];
        [self.permissionCallbacks removeAllObjects];
        for (void (^callback)(BOOL) in callbacks) callback([self hasPermission]);
        if (![self hasPermission]) [self finishWithError:@"Location permission is required for true north"];
    }
    if (self.accessChanged) self.accessChanged([self access]);
}
- (void)requestPrecisePermission:(void (^)(BOOL))completion {
    [self requestPermission:^(BOOL granted) {
        BOOL isPrecise = self.manager.accuracyAuthorization == CLAccuracyAuthorizationFullAccuracy;
        if (!granted || isPrecise || wasAsked(kAskedPrecise) || !isAppInFront()) {
            completion(granted && isPrecise);
            return;
        }
        noteAsked(kAskedPrecise);
        [self.manager requestTemporaryFullAccuracyAuthorizationWithPurposeKey:@"Navigation" completion:^(NSError *error) {
            completion([self hasPermission] && self.manager.accuracyAuthorization == CLAccuracyAuthorizationFullAccuracy);
        }];
    }];
}
- (void)openSettings {
    [self stopWaitingForSettings];
    if (isAppInFront()) {
        [self showSettings];
        return;
    }
    __weak typeof(self) weakSelf = self;
    NSDate *asked = [NSDate date];
    self.settingsObserver = [NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidBecomeActiveNotification
        object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
        __strong typeof(self) self = weakSelf;
        [self stopWaitingForSettings];
        if (-asked.timeIntervalSinceNow < kSettingsWaitSeconds) [self showSettings];
    }];
}
- (void)showSettings {
    [UIApplication.sharedApplication openURL:[NSURL URLWithString:UIApplicationOpenSettingsURLString] options:@{} completionHandler:nil];
}
- (void)stopWaitingForSettings {
    if (self.settingsObserver) [NSNotificationCenter.defaultCenter removeObserver:self.settingsObserver];
    self.settingsObserver = nil;
}
- (void)requestDeclination:(void (^)(double, double, double, NSString *))completion {
    if (![self hasPermission] || ![CLLocationManager headingAvailable]) {
        completion(0, 0, 0, @"Location or heading unavailable for true north");
        return;
    }
    [self.declinationCallbacks addObject:[completion copy]];
    if (self.timer) return;
    self.location = nil;
    self.heading = nil;
    // trueHeading is valid only while the same manager receives location updates.
    // Subtracting magneticHeading cancels the phone's orientation: the result is
    // a local correction to the GLASSES heading, never the phone's heading.
    [self.manager startUpdatingLocation];
    [self.manager startUpdatingHeading];
    self.timer = [NSTimer scheduledTimerWithTimeInterval:20 repeats:NO block:^(NSTimer *timer) {
        [self finishWithError:@"Timed out obtaining the true-north correction"];
    }];
}
- (void)locationManager:(CLLocationManager *)manager didUpdateLocations:(NSArray<CLLocation *> *)locations {
    CLLocation *location = locations.lastObject;
    if (!location || location.horizontalAccuracy < 0 || fabs(location.timestamp.timeIntervalSinceNow) > 60) return;
    self.location = location;
    [self finishIfReady];
}
- (void)locationManager:(CLLocationManager *)manager didUpdateHeading:(CLHeading *)heading {
    if (heading.headingAccuracy < 0 || heading.trueHeading < 0 || heading.magneticHeading < 0 ||
        fabs(heading.timestamp.timeIntervalSinceNow) > 60) return;
    self.heading = heading;
    [self finishIfReady];
}
- (BOOL)locationManagerShouldDisplayHeadingCalibration:(CLLocationManager *)manager { return NO; }
- (void)locationManager:(CLLocationManager *)manager didFailWithError:(NSError *)error {
    if (error.code != kCLErrorLocationUnknown) [self finishWithError:error.localizedDescription];
}
- (void)finishIfReady {
    if (self.location && self.heading) [self finishWithError:@""];
}
- (void)finishWithError:(NSString *)error {
    double degrees = self.heading.trueHeading - self.heading.magneticHeading;
    if (degrees > 180) degrees -= 360;
    if (degrees < -180) degrees += 360;
    CLLocationCoordinate2D coordinate = self.location.coordinate;
    NSArray *callbacks = [self.declinationCallbacks copy];
    [self.declinationCallbacks removeAllObjects];
    [self.timer invalidate]; self.timer = nil;
    [self.manager stopUpdatingLocation];
    [self.manager stopUpdatingHeading];
    self.location = nil; self.heading = nil;
    for (void (^callback)(double, double, double, NSString *) in callbacks)
        callback(degrees, coordinate.latitude, coordinate.longitude, error);
}
@end

/** A bearing vaguer than this doesn't say which way someone is going. */
static const CLLocationDirection kUsableCourseAccuracy = 60;
/** Fixes older than this are what iOS remembered, not where the phone is. */
static const NSTimeInterval kMaxFixAge = 60;
static const NSTimeInterval kOnceTimeoutSeconds = 20;

@interface FaceclawLocationUpdates () <CLLocationManagerDelegate>
@property(nonatomic, strong) CLLocationManager *manager;
@property(nonatomic, strong) NSTimer *timeout;
@property(nonatomic) BOOL running;
@property(nonatomic) BOOL once;
@property(nonatomic) NSTimeInterval lastTimestamp;
@property(nonatomic, copy) NSString *activity;
@property(nonatomic, copy) NSString *effort;
@property(nonatomic, strong) id activationObserver;
/** A CLBackgroundActivitySession (iOS 17): with it, While Using permission goes on counting behind the lock screen. */
@property(nonatomic, strong) id backgroundSession;
@end

@implementation FaceclawLocationUpdates
- (void)startOnce {
    if (self.running) return;
    self.once = YES;
    [self makeManager];
    if (![FaceclawLocation.shared hasPermission]) {
        [self fail:@"Location permission is required. Allow location in the phone's Settings, then retry." code:@"denied"];
        return;
    }
    self.manager.desiredAccuracy = kCLLocationAccuracyKilometer;
    [self.manager startUpdatingLocation];
    self.timeout = [NSTimer scheduledTimerWithTimeInterval:kOnceTimeoutSeconds repeats:NO block:^(NSTimer *timer) {
        [self fail:@"Couldn't get a current location. Check Location Services and retry." code:@"failed"];
    }];
}
- (void)startTracking:(NSString *)activity {
    if (self.running) return;
    self.once = NO;
    self.activity = activity;
    self.effort = @"precise";
    [self makeManager];
    [self applyEffort];
    self.manager.pausesLocationUpdatesAutomatically = NO;
    self.manager.allowsBackgroundLocationUpdates = YES;
    self.manager.showsBackgroundLocationIndicator = YES;
    if ([self mustWaitForPhone]) [self startWhenOpened];
    else [self beginTracking];
}
- (void)makeManager {
    self.running = YES;
    self.lastTimestamp = 0;
    self.manager = [CLLocationManager new];
    self.manager.delegate = self;
    self.manager.distanceFilter = kCLDistanceFilterNone;
}
- (void)changeActivity:(NSString *)activity effort:(NSString *)effort {
    self.activity = activity;
    self.effort = effort;
    if (self.running && !self.once) [self applyEffort];
}
- (void)applyEffort {
    BOOL riding = [self.activity isEqualToString:@"ride"];
    BOOL relaxed = riding || [self.effort isEqualToString:@"relaxed"];
    self.manager.desiredAccuracy = [self.effort isEqualToString:@"standby"] ? kCLLocationAccuracyThreeKilometers
        : relaxed ? kCLLocationAccuracyNearestTenMeters : kCLLocationAccuracyBestForNavigation;
    self.manager.activityType = riding ? CLActivityTypeOtherNavigation
        : [self.activity isEqualToString:@"drive"] ? CLActivityTypeAutomotiveNavigation : CLActivityTypeFitness;
}
/**
 * Behind a locked phone iOS neither shows a question nor, with While Using permission, lets a
 * stream start. One that is running goes on, and with Always a new one starts.
 */
- (BOOL)mustWaitForPhone {
    if (UIApplication.sharedApplication.applicationState != UIApplicationStateBackground) return NO;
    NSString *access = [FaceclawLocation.shared access];
    return [access isEqualToString:@"in-use"] || [access isEqualToString:@"not-asked"];
}
- (void)startWhenOpened {
    __weak typeof(self) weakSelf = self;
    self.activationObserver = [NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidBecomeActiveNotification
        object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
        __strong typeof(self) self = weakSelf;
        if (!self.running) return;
        [self stopWaitingForPhone];
        [self beginTracking];
    }];
    [self emit:@{@"waiting": @"open-phone"}];
}
- (void)stopWaitingForPhone {
    if (self.activationObserver) [NSNotificationCenter.defaultCenter removeObserver:self.activationObserver];
    self.activationObserver = nil;
}
- (void)beginTracking {
    __weak typeof(self) weakSelf = self;
    [FaceclawLocation.shared requestPrecisePermission:^(BOOL granted) {
        __strong typeof(self) self = weakSelf;
        if (!self.running) return;
        if (!granted) {
            [self failWithoutAccess];
            return;
        }
        if (self.manager.authorizationStatus == kCLAuthorizationStatusAuthorizedWhenInUse) {
            if (@available(iOS 17.0, *)) self.backgroundSession = [CLBackgroundActivitySession backgroundActivitySession];
            // With Always, the next trip can start from the glasses with the phone locked.
            if (isAppInFront() && !wasAsked(kAskedAlways)) {
                noteAsked(kAskedAlways);
                [self.manager requestAlwaysAuthorization];
            }
        }
        [self.manager startUpdatingLocation];
    }];
}
- (void)stop {
    self.running = NO;
    [self stopWaitingForPhone];
    [self.timeout invalidate]; self.timeout = nil;
    [self.manager stopUpdatingLocation];
    self.manager.delegate = nil; self.manager = nil;
    if (@available(iOS 17.0, *)) [(CLBackgroundActivitySession *)self.backgroundSession invalidate];
    self.backgroundSession = nil;
    self.eventHandler = nil;
}
- (void)emit:(NSDictionary *)event {
    NSData *data = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
    if (data && self.eventHandler) self.eventHandler([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]);
}
/** The last event of a stream or lookup. */
- (void)finish:(NSDictionary *)event {
    void (^handler)(NSString *) = self.eventHandler;
    [self stop];
    NSData *data = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
    if (handler) handler([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]);
}
/** code: "denied" or "imprecise" when the phone's Settings are what stands in the way, else "failed". */
- (void)fail:(NSString *)message code:(NSString *)code {
    [self finish:@{@"error": message, @"code": code}];
}
- (void)failWithoutAccess {
    if ([[FaceclawLocation.shared access] isEqualToString:@"imprecise"])
        [self fail:@"Precise location is required for navigation. Turn on Precise Location in the phone's Settings." code:@"imprecise"];
    else [self fail:@"Location permission is required. Allow location in the phone's Settings, then retry." code:@"denied"];
}
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
    if (!self.running) return;
    CLAuthorizationStatus status = manager.authorizationStatus;
    BOOL isRefused = status == kCLAuthorizationStatusDenied || status == kCLAuthorizationStatusRestricted;
    // A stream still waiting, for the phone or for an answer, hears about it from beginTracking.
    BOOL isImprecise = self.lastTimestamp && !self.once && manager.accuracyAuthorization != CLAccuracyAuthorizationFullAccuracy;
    if (isRefused || isImprecise) [self failWithoutAccess];
}
- (void)locationManager:(CLLocationManager *)manager didUpdateLocations:(NSArray<CLLocation *> *)locations {
    // After a pause several come at once, oldest first.
    for (CLLocation *fix in locations) {
        if (!self.running) return;
        [self report:fix];
    }
}
- (void)report:(CLLocation *)fix {
    NSTimeInterval timestamp = fix.timestamp.timeIntervalSince1970;
    if (fix.horizontalAccuracy < 0 || fabs(fix.timestamp.timeIntervalSinceNow) > kMaxFixAge || timestamp <= self.lastTimestamp) return;
    self.lastTimestamp = timestamp;
    if ([self.effort isEqualToString:@"standby"] && !self.once) return;
    BOOL hasCourse = fix.course >= 0 && fix.courseAccuracy >= 0 && fix.courseAccuracy <= kUsableCourseAccuracy;
    NSDictionary *event = @{@"latitude": @(fix.coordinate.latitude), @"longitude": @(fix.coordinate.longitude),
        @"accuracyMeters": @(fix.horizontalAccuracy), @"timestampMs": @(timestamp * 1000),
        @"bearingDeg": hasCourse ? @(fix.course) : NSNull.null,
        @"speedMps": fix.speed >= 0 ? @(fix.speed) : NSNull.null};
    if (self.once) [self finish:event];
    else [self emit:event];
}
- (void)locationManager:(CLLocationManager *)manager didFailWithError:(NSError *)error {
    if (!self.running) return;
    if (error.code == kCLErrorDenied) [self failWithoutAccess];
    // A stream outlives everything else: in a tunnel the fixes just stop coming for a while.
    else if (self.once && error.code != kCLErrorLocationUnknown) [self fail:error.localizedDescription code:@"failed"];
}
@end
