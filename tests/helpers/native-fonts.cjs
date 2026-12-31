/**
 * The app's font modules drawing with the real fonts: FaceclawFontRenderer.m
 * (Core Text) compiled for macOS stands in for the native renderer. For
 * pictures to look at; needs Xcode's command line tools.
 */
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '../..');

function nativeFontRenderer() {
  const dir = mkdtempSync(path.join(tmpdir(), 'faceclaw-fonts-'));
  const command = path.join(dir, 'fonts');
  // The one class the renderer takes from the Kotlin framework, which has no macOS build.
  mkdirSync(path.join(dir, 'FaceclawKit'));
  writeFileSync(path.join(dir, 'FaceclawKit/FaceclawKit.h'), `#import <Foundation/Foundation.h>
@interface FaceclawKitIosColorGlyph : NSObject
+ (instancetype)shared;
- (NSData *)shadeRgba:(NSData *)raster;
@end
`);
  execFileSync('xcrun', ['clang', '-fobjc-arc', '-framework', 'Foundation', '-framework', 'CoreText', '-framework', 'CoreGraphics',
    '-I', dir, '-I', 'App_Resources/iOS/src', 'tests/native/farsi-font-cli.m', 'App_Resources/iOS/src/FaceclawFontRenderer.m', '-o', command],
  { cwd: ROOT, stdio: 'inherit' });
  const run = (...args) => execFileSync(command, args.map(String));
  return {
    canLoadFont: () => true,
    getFontName: () => 'Roboto Light',
    getFontMetrics: (file, size) => run('metrics', file, size, '').toString(),
    measureTextExact: (file, text, size) => Number(run('measure', file, size, text)),
    renderGlyphCell: (file, size, codePoint) => new Uint8Array(run('cell', file, size, codePoint)),
  };
}

/** Stands in for @nativescript/core: the app's files are the repo's. */
const nativescriptCore = { knownFolders: {
  currentApp: () => ({ getFile: (file) => ({ path: path.join(ROOT, 'app', file), readTextSync: () => readFileSync(path.join(ROOT, 'app', file), 'utf8') }) }),
} };

/** Write a GrayImage as a PNG, each pixel `zoom` wide. */
function savePng(image, file, zoom = 1) {
  const { width, height } = image;
  const pixels = image.to8bppBuffer();
  const rows = Buffer.alloc(height * zoom * (width * zoom + 1));
  for (let y = 0; y < height * zoom; y++) for (let x = 0; x < width * zoom; x++) {
    rows[y * (width * zoom + 1) + 1 + x] = pixels[Math.floor(y / zoom) * width + Math.floor(x / zoom)];
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width * zoom, 0);
  header.writeUInt32BE(height * zoom, 4);
  header[8] = 8; // bits per pixel; the rest: gray, deflate, no filter, not interlaced
  writeFileSync(file, Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
}

module.exports = { nativeFontRenderer, nativescriptCore, savePng };
