// What FaceclawLocation.m needs of UIKit, played by ios-location-test.m.
#import <Foundation/Foundation.h>
typedef NS_ENUM(NSInteger, UIApplicationState) { UIApplicationStateActive, UIApplicationStateInactive, UIApplicationStateBackground };
extern NSString *const UIApplicationDidBecomeActiveNotification;
extern NSString *const UIApplicationOpenSettingsURLString;
@interface UIApplication : NSObject
+ (UIApplication *)sharedApplication;
@property(nonatomic) UIApplicationState applicationState;
@property(nonatomic) int settingsOpened;
- (void)openURL:(NSURL *)url options:(NSDictionary *)options completionHandler:(void (^)(BOOL))completion;
@end
