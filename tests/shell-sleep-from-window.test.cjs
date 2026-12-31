const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');

test('a window with nothing to show may darken the display only while it has the wearer', async () => {
  const { shell, openApp, send } = shellEnv();
  openApp('weather'); openApp('music');
  shell.sleepFromWindow('weather'); assert.equal(shell.isScreenOn(), true, 'another app is in use');
  await send('short-then-long-press'); assert.equal(shell.hasOverlay(), true);
  shell.sleepFromWindow('music'); assert.equal(shell.isScreenOn(), true, 'the menu is open');
  await send('double-click'); shell.focusWindow('music');
  shell.sleepFromWindow('music'); assert.equal(shell.isScreenOn(), false);
});
