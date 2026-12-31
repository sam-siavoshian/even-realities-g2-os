/** The most a shell surface can take on the glasses (encodeShellScene), at two pixels a byte. */
const MAX_SURFACE_BYTES = 65530;

/** The tallest shell surface of this width. */
export function maxSurfaceHeight(width: number): number {
  return Math.floor(MAX_SURFACE_BYTES / Math.ceil(width / 2));
}
