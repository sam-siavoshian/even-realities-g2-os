// FaceclawLocation.m against a Core Location that keeps iOS's rules about permission and locked phones.
#import "FaceclawLocation.h"
#import <CoreLocation/CoreLocation.h>
#import <UIKit/UIKit.h>

#define CHECK(condition, ...) do { if (!(condition)) { NSLog(@"FAILED line %d: %@", __LINE__, [NSString stringWithFormat:__VA_ARGS__]); exit(1); } } while (0)

NSString *const UIApplicationDidBecomeActiveNotification = @"active";
NSString *const UIApplicationOpenSettingsURLString = @"app-settings:";

/// The phone: its Settings, its lock, and the questions it showed.
static CLAuthorizationStatus status;
static CLAccuracyAuthorization accuracy;
static CLAuthorizationStatus answer;
static int permissionQuestions, preciseQuestions, alwaysQuestions, sessions;
static NSHashTable<CLLocationManager *> *managers;

@implementation UIApplication
+ (UIApplication *)sharedApplication { static UIApplication *app; if (!app) app = [UIApplication new]; return app; }
- (void)openURL:(NSURL *)url options:(NSDictionary *)options completionHandler:(void (^)(BOOL))completion {
    CHECK(self.applicationState == UIApplicationStateActive, @"iOS opens nothing from behind the lock");
    self.settingsOpened++;
}
@end
@implementation CLLocation
@end
@implementation CLHeading
@end
@implementation CLBackgroundActivitySession { BOOL _on; }
+ (instancetype)backgroundActivitySession { CLBackgroundActivitySession *session = [self new]; session->_on = YES; sessions++; return session; }
- (void)invalidate { if (_on) sessions--; _on = NO; }
@end

static BOOL isActive(void) { return UIApplication.sharedApplication.applicationState == UIApplicationStateActive; }
static void tellAll(void) { for (CLLocationManager *manager in managers.allObjects) [manager.delegate locationManagerDidChangeAuthorization:manager]; }

@interface CLLocationManager ()
@property(nonatomic) BOOL isRunning;
@end
@implementation CLLocationManager
+ (BOOL)headingAvailable { return NO; }
- (instancetype)init { if ((self = [super init])) { if (!managers) managers = [NSHashTable weakObjectsHashTable]; [managers addObject:self]; } return self; }
- (CLAuthorizationStatus)authorizationStatus { return status; }
- (CLAccuracyAuthorization)accuracyAuthorization { return accuracy; }
- (void)requestWhenInUseAuthorization {
    if (status != kCLAuthorizationStatusNotDetermined || !isActive()) return;
    permissionQuestions++;
    if (answer != kCLAuthorizationStatusNotDetermined) { status = answer; tellAll(); }
}
- (void)requestAlwaysAuthorization { if (status == kCLAuthorizationStatusAuthorizedWhenInUse && isActive()) alwaysQuestions++; }
- (void)requestTemporaryFullAccuracyAuthorizationWithPurposeKey:(NSString *)key completion:(void (^)(NSError *))completion {
    preciseQuestions++; completion(nil);
}
- (void)startUpdatingLocation {
    BOOL isAllowed = status == kCLAuthorizationStatusAuthorizedAlways || (status == kCLAuthorizationStatusAuthorizedWhenInUse && isActive());
    self.isRunning = isAllowed;
}
- (void)stopUpdatingLocation { self.isRunning = NO; }
- (void)startUpdatingHeading {}
- (void)stopUpdatingHeading {}
@end

static CLLocationManager *streaming(void) {
    for (CLLocationManager *manager in managers.allObjects) if (manager.isRunning) return manager;
    return nil;
}
static CLLocation *fixAt(NSTimeInterval agoSeconds, double courseAccuracy) {
    CLLocation *fix = [CLLocation new];
    fix.timestamp = [NSDate dateWithTimeIntervalSinceNow:-agoSeconds];
    fix.horizontalAccuracy = 5; fix.course = 90; fix.courseAccuracy = courseAccuracy; fix.speed = 13;
    return fix;
}
static void setLocked(BOOL locked) {
    UIApplication.sharedApplication.applicationState = locked ? UIApplicationStateBackground : UIApplicationStateActive;
    if (!locked) [NSNotificationCenter.defaultCenter postNotificationName:UIApplicationDidBecomeActiveNotification object:nil];
}
/// A phone that never heard of the app, or one with an answer in its Settings.
static void reset(CLAuthorizationStatus newStatus, CLAccuracyAuthorization newAccuracy, BOOL locked) {
    for (NSString *key in @[@"location.asked.permission", @"location.asked.precise", @"location.asked.always"]) [NSUserDefaults.standardUserDefaults removeObjectForKey:key];
    status = newStatus; accuracy = newAccuracy; answer = kCLAuthorizationStatusAuthorizedWhenInUse;
    permissionQuestions = preciseQuestions = alwaysQuestions = 0;
    UIApplication.sharedApplication.settingsOpened = 0;
    setLocked(locked);
}
static FaceclawLocationUpdates *track(NSMutableArray<NSDictionary *> *events) {
    FaceclawLocationUpdates *updates = [FaceclawLocationUpdates new];
    updates.eventHandler = ^(NSString *json) {
        [events addObject:[NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil]];
    };
    [updates startTracking:@"drive"];
    return updates;
}

int main(void) { @autoreleasepool {
    FaceclawLocation *location = FaceclawLocation.shared;
    NSMutableArray<NSDictionary *> *events = [NSMutableArray new];

    // First time ever: one question for permission, one for Always, and never again.
    reset(kCLAuthorizationStatusNotDetermined, CLAccuracyAuthorizationFullAccuracy, NO);
    CHECK([[location access] isEqualToString:@"not-asked"], @"%@", [location access]);
    for (int trip = 0; trip < 3; trip++) {
        FaceclawLocationUpdates *updates = track(events);
        CHECK(streaming() != nil, @"trip %d runs", trip);
        CHECK(sessions == 1, @"a background session is held during the trip");
        setLocked(YES);
        CHECK(streaming() != nil, @"goes on behind the lock");
        [updates stop]; setLocked(NO);
        CHECK(streaming() == nil && sessions == 0, @"nothing is left running");
    }
    CHECK(permissionQuestions == 1 && alwaysQuestions == 1 && preciseQuestions == 0, @"asked %d %d %d", permissionQuestions, alwaysQuestions, preciseQuestions);
    CHECK(events.count == 0, @"no complaints: %@", events);
    CHECK([[location access] isEqualToString:@"in-use"], @"%@", [location access]);

    // While Using, started from the glasses with the phone locked: waits, then starts by itself.
    setLocked(YES);
    FaceclawLocationUpdates *waiting = track(events);
    CHECK(streaming() == nil && [events.lastObject[@"waiting"] isEqualToString:@"open-phone"], @"%@", events);
    setLocked(NO);
    CHECK(streaming() != nil, @"starts once the phone is opened");

    // Standby keeps the stream for the next trip without telling where the phone is.
    [waiting changeActivity:@"walk" effort:@"standby"]; setLocked(YES);
    CLLocationManager *manager = streaming();
    CHECK(manager.desiredAccuracy == kCLLocationAccuracyThreeKilometers, @"standby is cheap");
    [events removeAllObjects];
    [manager.delegate locationManager:manager didUpdateLocations:@[fixAt(3, 5)]];
    CHECK(events.count == 0, @"standby is quiet");
    [waiting changeActivity:@"drive" effort:@"precise"];
    CHECK(streaming() == manager && manager.desiredAccuracy == kCLLocationAccuracyBestForNavigation && manager.activityType == CLActivityTypeAutomotiveNavigation, @"resumed behind the lock");

    // Every fix of a batch, in order, none twice; a course iOS isn't sure of is no course.
    [manager.delegate locationManager:manager didUpdateLocations:@[fixAt(2, 5), fixAt(1.6, 90), fixAt(1.2, 5)]];
    [manager.delegate locationManager:manager didUpdateLocations:@[fixAt(1.4, 5), fixAt(90, 5)]];
    CHECK(events.count == 3, @"%@", events);
    CHECK([events[0][@"bearingDeg"] isEqual:@90] && events[1][@"bearingDeg"] == NSNull.null, @"%@", events);

    // A tunnel is no reason to stop; losing permission is.
    [manager.delegate locationManager:manager didFailWithError:[NSError errorWithDomain:@"cl" code:kCLErrorNetwork userInfo:nil]];
    CHECK(streaming() == manager, @"survives a passing error");
    [waiting changeActivity:@"drive" effort:@"relaxed"];
    CHECK(manager.desiredAccuracy == kCLLocationAccuracyNearestTenMeters, @"relaxed");
    status = kCLAuthorizationStatusDenied; tellAll();
    CHECK(streaming() == nil && [events.lastObject[@"code"] isEqualToString:@"denied"], @"%@", events);

    // Always: starts behind the lock, without a question and without a session to hold.
    reset(kCLAuthorizationStatusAuthorizedAlways, CLAccuracyAuthorizationFullAccuracy, YES);
    [events removeAllObjects];
    FaceclawLocationUpdates *always = track(events);
    CHECK(streaming() != nil && events.count == 0 && sessions == 0, @"%@", events);
    CHECK(permissionQuestions + preciseQuestions + alwaysQuestions == 0, @"asks nothing");
    CHECK([[location access] isEqualToString:@"always"], @"%@", [location access]);
    [always stop];

    // Precise Location off: asked once, then only said.
    reset(kCLAuthorizationStatusAuthorizedAlways, CLAccuracyAuthorizationReducedAccuracy, NO);
    [events removeAllObjects];
    for (int i = 0; i < 3; i++) (void)track(events);
    CHECK(preciseQuestions == 1 && events.count == 3 && [events.lastObject[@"code"] isEqualToString:@"imprecise"], @"%d %@", preciseQuestions, events);

    // "Allow Once" has run out: not asked again, Settings is the way.
    reset(kCLAuthorizationStatusNotDetermined, CLAccuracyAuthorizationFullAccuracy, NO);
    FaceclawLocationUpdates *once = track(events); [once stop];
    status = kCLAuthorizationStatusNotDetermined; tellAll(); [events removeAllObjects];
    (void)track(events);
    CHECK(permissionQuestions == 1 && [events.lastObject[@"code"] isEqualToString:@"denied"], @"%@", events);
    __block NSString *told = nil;
    location.accessChanged = ^(NSString *access) { told = access; };
    setLocked(YES); [location openSettings]; CHECK(UIApplication.sharedApplication.settingsOpened == 0, @"not behind the lock");
    setLocked(NO); setLocked(YES); setLocked(NO); CHECK(UIApplication.sharedApplication.settingsOpened == 1, @"once, when opened");
    status = kCLAuthorizationStatusAuthorizedAlways; tellAll();
    CHECK([told isEqualToString:@"always"], @"%@", told);

    // Never asked and locked: nothing is asked where it can't be seen.
    reset(kCLAuthorizationStatusNotDetermined, CLAccuracyAuthorizationFullAccuracy, YES);
    __block int answers = 0;
    [location requestPrecisePermission:^(BOOL granted) { answers += granted ? 100 : 1; }];
    CHECK(answers == 1 && permissionQuestions == 0, @"answered without asking");
    // Two callers at once share one question.
    setLocked(NO); answer = kCLAuthorizationStatusNotDetermined;
    [location requestPermission:^(BOOL granted) { answers += granted ? 100 : 1; }];
    [location requestPrecisePermission:^(BOOL granted) { answers += granted ? 100 : 1; }];
    CHECK(permissionQuestions == 1 && answers == 1, @"%d %d", permissionQuestions, answers);
    status = kCLAuthorizationStatusAuthorizedWhenInUse; tellAll();
    CHECK(answers == 201, @"%d", answers);
    NSLog(@"ios-location-test passed");
} return 0; }
