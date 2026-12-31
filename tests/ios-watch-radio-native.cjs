// The watch's direct link for input, both ends on the Mac.
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const root = resolve(__dirname, '..'), dir = mkdtempSync(join(tmpdir(), 'faceclaw-watch-radio-'));
const watch = 'apple-watch/Faceclaw', phone = 'App_Resources/iOS/src', tests = 'tests/native';
const xcrun = (...args) => execFileSync('xcrun', args, { cwd: root, stdio: 'inherit' });
const frameworks = (...names) => names.flatMap((name) => ['-framework', name]);

/** PhoneRadio.swift makes the frames, FaceclawWatchRadio.m opens them. */
function frames() {
  xcrun('swiftc', `${watch}/Protocol.swift`, `${watch}/PhoneRadio.swift`, `${tests}/apple-watch-radio/main.swift`, '-o', join(dir, 'frame'));
  xcrun('clang', '-fobjc-arc', ...frameworks('Foundation', 'CoreBluetooth', 'Security'),
    '-I', phone, `${tests}/ios-watch-radio-test.m`, `${phone}/FaceclawWatchRadio.m`, '-o', join(dir, 'radio'));
  execFileSync(join(dir, 'radio'), [join(dir, 'frame')], { stdio: 'inherit' });
}

/** Which copies of an input count, and when the phone can be found. */
function phoneEnd() {
  xcrun('clang', '-fobjc-arc', '-Wno-incomplete-implementation', '-Wno-objc-property-implementation', ...frameworks('Foundation'),
    '-I', phone, '-I', `${tests}/ios-watch-bridge`, `${tests}/ios-watch-bridge/test.m`, `${phone}/FaceclawWatchBridge.m`, '-o', join(dir, 'bridge'));
  execFileSync(join(dir, 'bridge'), { stdio: 'inherit' });
}

/** What the watch sends over the direct link alone. */
function watchEnd() {
  const libraries = ['WatchConnectivity', 'WatchKit'].map((name) => {
    const library = join(dir, `lib${name}.a`);
    xcrun('swiftc', '-emit-library', '-static', '-emit-module', '-module-name', name, '-emit-module-path', join(dir, `${name}.swiftmodule`),
      `${tests}/apple-watch-phone-link/${name}.swift`, '-o', library);
    return library;
  });
  xcrun('swiftc', '-I', dir, ...libraries, ...['Protocol', 'PadStatus', 'PhoneLink'].map((name) => `${watch}/${name}.swift`),
    `${tests}/apple-watch-phone-link/main.swift`, '-o', join(dir, 'link'));
  execFileSync(join(dir, 'link'), { stdio: 'inherit' });
}

/** The session that keeps the remote in front, when the system keeps ending it. */
function stayingOpen() {
  const library = join(dir, 'libStayOpenWatchKit.a'), modules = mkdtempSync(join(dir, 'stay-open-'));
  xcrun('swiftc', '-emit-library', '-static', '-emit-module', '-module-name', 'WatchKit', '-emit-module-path', join(modules, 'WatchKit.swiftmodule'),
    `${tests}/apple-watch-stay-open/WatchKit.swift`, '-o', library);
  xcrun('swiftc', '-I', modules, library, `${watch}/StayOpen.swift`, `${tests}/apple-watch-stay-open/main.swift`, '-o', join(dir, 'open'));
  execFileSync(join(dir, 'open'), { stdio: 'inherit' });
}

for (const run of [frames, phoneEnd, watchEnd, stayingOpen]) {
  try { run(); } catch { process.exitCode = 1; }
}
rmSync(dir, { recursive: true, force: true });
