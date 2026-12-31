// What FaceclawLocation.m needs of Core Location, played by ios-location-test.m by iOS's own rules.
#import <Foundation/Foundation.h>
typedef double CLLocationAccuracy, CLLocationDirection, CLLocationDistance, CLLocationDegrees;
typedef struct { double latitude, longitude; } CLLocationCoordinate2D;
typedef NS_ENUM(int, CLAuthorizationStatus) { kCLAuthorizationStatusNotDetermined, kCLAuthorizationStatusRestricted, kCLAuthorizationStatusDenied,
    kCLAuthorizationStatusAuthorizedAlways, kCLAuthorizationStatusAuthorizedWhenInUse };
typedef NS_ENUM(NSInteger, CLAccuracyAuthorization) { CLAccuracyAuthorizationFullAccuracy, CLAccuracyAuthorizationReducedAccuracy };
typedef NS_ENUM(NSInteger, CLActivityType) { CLActivityTypeOther = 1, CLActivityTypeAutomotiveNavigation, CLActivityTypeFitness, CLActivityTypeOtherNavigation };
enum { kCLErrorLocationUnknown, kCLErrorDenied, kCLErrorNetwork };
static const CLLocationAccuracy kCLLocationAccuracyBestForNavigation = -2, kCLLocationAccuracyBest = -1, kCLLocationAccuracyNearestTenMeters = 10,
    kCLLocationAccuracyKilometer = 1000, kCLLocationAccuracyThreeKilometers = 3000;
static const CLLocationDistance kCLDistanceFilterNone = -1;
@interface CLLocation : NSObject
@property(nonatomic) CLLocationCoordinate2D coordinate;
@property(nonatomic) CLLocationAccuracy horizontalAccuracy;
@property(nonatomic) CLLocationDirection course, courseAccuracy;
@property(nonatomic) double speed;
@property(nonatomic, strong) NSDate *timestamp;
@end
@interface CLHeading : NSObject
@property(nonatomic) double headingAccuracy, trueHeading, magneticHeading;
@property(nonatomic, strong) NSDate *timestamp;
@end
@interface CLBackgroundActivitySession : NSObject
+ (instancetype)backgroundActivitySession;
- (void)invalidate;
@end
@class CLLocationManager;
@protocol CLLocationManagerDelegate <NSObject>
@optional
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager;
- (void)locationManager:(CLLocationManager *)manager didUpdateLocations:(NSArray<CLLocation *> *)locations;
- (void)locationManager:(CLLocationManager *)manager didUpdateHeading:(CLHeading *)heading;
- (void)locationManager:(CLLocationManager *)manager didFailWithError:(NSError *)error;
- (BOOL)locationManagerShouldDisplayHeadingCalibration:(CLLocationManager *)manager;
@end
@interface CLLocationManager : NSObject
+ (BOOL)headingAvailable;
@property(nonatomic, weak) id<CLLocationManagerDelegate> delegate;
@property(nonatomic, readonly) CLAuthorizationStatus authorizationStatus;
@property(nonatomic, readonly) CLAccuracyAuthorization accuracyAuthorization;
@property(nonatomic) CLLocationAccuracy desiredAccuracy;
@property(nonatomic) CLLocationDistance distanceFilter;
@property(nonatomic) CLActivityType activityType;
@property(nonatomic) BOOL pausesLocationUpdatesAutomatically, allowsBackgroundLocationUpdates, showsBackgroundLocationIndicator;
- (void)requestWhenInUseAuthorization;
- (void)requestAlwaysAuthorization;
- (void)requestTemporaryFullAccuracyAuthorizationWithPurposeKey:(NSString *)key completion:(void (^)(NSError *))completion;
- (void)startUpdatingLocation;
- (void)stopUpdatingLocation;
- (void)startUpdatingHeading;
- (void)stopUpdatingHeading;
@end
