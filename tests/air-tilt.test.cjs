const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');

/** Tilts the hand the way wear-remote.ts does: ask the shell what it means, then deliver that. */
function tilting(env) {
  return async (...ways) => {
    for (const way of ways) {
      const type = env.shell.tiltInput(way);
      if (type) await env.shell.receiveInput(env.makeInputEvent({ type, source: 'watch' }));
    }
  };
}

test('left leads out of anything, and at the left edge of the apps to the switcher', async () => {
  const env = shellEnv(), tilt = tilting(env);
  env.openApp('files');
  assert.equal(env.where(), 'files');
  await tilt('left');
  assert.match(env.where(), /^switcher:/);

  env.shell.focusWindow('launcher');
  assert.equal(env.where(), 'grid');
  for (let i = 0; i < 12 && env.where() === 'grid'; i++) await tilt('left');
  assert.match(env.where(), /^switcher:/);
});

test('left closes a menu, up and down move in it, and right presses nothing', async () => {
  const env = shellEnv(), tilt = tilting(env);
  env.openApp('files');
  await env.send('long-press');
  const open = env.where();
  assert.notEqual(open, 'files');
  await tilt('down', 'up', 'right');
  assert.equal(env.where(), open);
  await tilt('left');
  assert.equal(env.where(), 'files');
});

test('right in an app that knows no directions does nothing, while up and down scroll', async () => {
  const env = shellEnv(), tilt = tilting(env);
  env.openApp('files');
  await tilt('right', 'down', 'up');
  assert.deepEqual(env.input, ['scroll-down', 'scroll-up']);
});

test('up and down go through the switcher wherever it lies, and never put the display out', async () => {
  for (const position of ['left', 'right', 'bottom', 'popup']) {
    const env = shellEnv({ settings: { 'display.appSwitcherPosition': position } }), tilt = tilting(env);
    env.openApp('files');
    env.openApp('timer');
    env.shell.yieldFocusToSidebar();
    const before = env.where();
    await tilt('up');
    assert.match(env.where(), /^switcher:/);
    assert.notEqual(env.where(), before, position);
    await tilt('down');
    assert.equal(env.where(), before, position);
  }
});
