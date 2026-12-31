/** GlassesSessionCore.getHeadUpStatus. switch -1 = not read on this connection. */
export type HeadUpStatus = {
  switch: number;
  angle: number;
  calibration: number;
  /** The trigger Faceclaw is maintaining, or -1 when it leaves the glasses' own setting. */
  desired: number;
  readAgeMs: number;
  /** The glasses' own switch and angle from before Faceclaw changed them (switch -1 = none held). */
  originalSwitch: number;
  originalAngle: number;
  /** Those originals are being written back. */
  restorePending: boolean;
};
