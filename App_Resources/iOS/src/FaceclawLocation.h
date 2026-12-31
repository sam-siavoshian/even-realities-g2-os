#import <Foundation/Foundation.h>

/** Location permission, and short foreground Core Location lookups for the glasses' true-north correction. */
@interface FaceclawLocation : NSObject
+ (instancetype)shared;
/** Told the new access whenever it changes, e.g. in iOS Settings. */
@property(nonatomic, copy) void (^accessChanged)(NSString *access);
- (BOOL)hasPermission;
/**
 * "always", "in-use", "imprecise" (allowed, with Precise Location off), "denied" or "not-asked".
 * Keep in sync with LocationAccess in app/native/location-types.ts.
 */
- (NSString *)access;
/** Each of iOS's questions is asked once at most; after that only iOS Settings changes the answer. */
- (void)requestPermission:(void (^)(BOOL granted))completion;
- (void)requestPrecisePermission:(void (^)(BOOL granted))completion;
/** The app's page in iOS Settings: now if the app is in front, else as soon as it is opened. */
- (void)openSettings;
- (void)requestDeclination:(void (^)(double degrees, double latitude, double longitude, NSString *error))completion;
@end

/** Each lookup/stream owns a separate manager, so stopping one never stops another. Main thread only. */
@interface FaceclawLocationUpdates : NSObject
@property(nonatomic, copy) void (^eventHandler)(NSString *json);
- (void)startOnce;
/**
 * Every fix as it comes, until stop. activity: "drive", "bike" or "walk" (navigation's travel
 * mode), or "ride" for a passenger. When iOS won't let it start behind a locked phone, it
 * reports {"waiting":"open-phone"} and starts by itself once the app is opened.
 */
- (void)startTracking:(NSString *)activity;
/**
 * Change a running stream in place. effort: "precise", "relaxed" for a long way with nothing to
 * do, or "standby": no fixes are reported, but the stream can go on behind a locked phone, where
 * a new one may not be allowed to start.
 * Keep activity and effort in sync with app/native/location-types.ts.
 */
- (void)changeActivity:(NSString *)activity effort:(NSString *)effort;
- (void)stop;
@end
