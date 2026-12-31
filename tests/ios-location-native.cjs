// Permission, locked phones and background sessions: FaceclawLocation.m on the Mac, with Core Location played by iOS's rules.
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const root = resolve(__dirname, '..'), dir = mkdtempSync(join(tmpdir(), 'faceclaw-location-'));
try {
  execFileSync('xcrun', ['clang', '-fobjc-arc', '-framework', 'Foundation', '-I', 'tests/native/location-stubs', '-I', 'App_Resources/iOS/src',
    'tests/native/ios-location-test.m', 'App_Resources/iOS/src/FaceclawLocation.m', '-o', join(dir, 'test')], { cwd: root, stdio: 'inherit' });
  execFileSync(join(dir, 'test'), { stdio: 'inherit' });
} catch {
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
