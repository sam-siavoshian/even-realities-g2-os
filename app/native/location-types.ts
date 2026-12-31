export type CurrentLocation = {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  timestampMs: number;
};

/** A reverse-geocoded place; parts the geocoder doesn't know are empty. */
export type Place = {
  /** City or town. */
  locality: string;
  /** State, province or similar. */
  region: string;
  country: string;
};

export type TrackedLocation = {
  latitude: number;
  longitude: number;
  /** Meters, or null when the fix doesn't report accuracy. */
  accuracyMeters: number | null;
  /** Degrees clockwise from true north, or null (common when stationary). */
  bearingDeg: number | null;
  /** Meters per second, or null. */
  speedMps: number | null;
  timestampMs: number;
};

/**
 * What the wearer is doing, which sets how hard GPS works. Kept in step with
 * FaceclawLocation.m; Android ignores it.
 */
export type TrackingActivity = "walk" | "bike" | "drive" | "ride";

/**
 * "relaxed" saves battery on a long way with nothing to do; "standby" reports
 * nothing and only keeps the stream allowed. Kept in step with FaceclawLocation.m;
 * Android ignores it.
 */
export type TrackingEffort = "precise" | "relaxed" | "standby";

/** What the phone's Settings allow. Kept in step with FaceclawLocation.m. */
export type LocationAccess = "always" | "in-use" | "imprecise" | "denied" | "not-asked";

/** Why a stream failed: the phone's Settings forbid it or make it too vague, or anything else. */
export type LocationErrorCode = "denied" | "imprecise" | "failed";

export type LocationTrackerCallbacks = {
  onLocation: (location: TrackedLocation) => void;
  onError: (message: string, code?: LocationErrorCode) => void;
  /** The stream only starts once the phone app is opened (iOS, with While Using permission, behind the lock screen). */
  onWaitingForPhone?: () => void;
};
