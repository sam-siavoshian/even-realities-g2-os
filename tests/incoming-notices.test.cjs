/** Calls and banners in the real shell: what shows, what each input does, and what never happens by accident. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');
const { phoneNotifications } = require('./helpers/phone-notifications.cjs');

const SETTLE_MS = 1000;
const ANSWER = 0, DECLINE = 1;

function setup(t, settings = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 27, 12) });
  const phone = phoneNotifications();
  const env = shellEnv({ settings: { 'notifications.newNotificationDisplay': '5s', ...settings },
    native: { 'native/notification-icons': phone.native, 'native/notification-access': { notificationEmptyMessage: () => 'Nothing.' } } });
  const { GrayImage } = env.load('graphics/image');
  env.openApp('files');
  env.input.length = 0;
  const text = () => {
    const seen = [], drawText = GrayImage.prototype.drawText;
    GrayImage.prototype.drawText = function (font, x, y, line, value) { seen.push(line); return drawText.call(this, font, x, y, line, value); };
    try { env.shell.paintSurface(); } finally { GrayImage.prototype.drawText = drawText; }
    env.shell.paintScene();
    return seen;
  };
  return { ...env, phone, text, wait: (ms) => t.mock.timers.tick(ms),
    shows: (line) => text().some((seen) => seen.includes(line)),
    /** As the controllers do for a notification that just arrived. */
    arrive(fields, key = phone.add(fields)) {
      const woke = !env.shell.isScreenOn() && env.shell.wake('sidebar');
      env.shell.openNotificationModal(key, woke);
      return key;
    } };
}
const message = (text, fields = {}) => ({ title: 'Miriam', text, ...fields });

test('a call over an app: big name, the app, both choices, and nothing chosen', (t) => {
  const e = setup(t);
  e.arrive(e.phone.call({ packageName: 'com.apple.facetime', appName: 'facetime' }));
  const text = e.text();
  for (const line of ['Incoming call', 'Miriam', 'FaceTime', 'Decline', 'Answer']) assert.ok(text.includes(line), `${line} in ${text}`);
  assert.ok(e.shell.underlayDim() < 1, 'what is under it steps back');
});

test('no stray input answers or declines a call', async (t) => {
  const e = setup(t);
  e.arrive(e.phone.call());
  // On its way to the app when the call came up.
  await e.send('scroll-down', 'click', 'click');
  e.wait(SETTLE_MS);
  // And later, with nothing chosen.
  await e.send('click', 'click');
  assert.deepEqual(e.phone.actions, []);
  assert.deepEqual(e.input, [], 'nor does the app get it');
  assert.ok(e.shows('Incoming call'));
});

test('down then tap answers, up then tap declines, and it says where the talking happens', async (t) => {
  for (const [swipe, index] of [['scroll-down', ANSWER], ['scroll-up', DECLINE], ['swipe-down', ANSWER], ['swipe-up', DECLINE], ['swipe-right', ANSWER]]) {
    await t.test(swipe, async (t) => {
      const e = setup(t);
      const key = e.arrive(e.phone.call());
      e.wait(SETTLE_MS);
      await e.send(swipe);
      assert.equal(e.shows('You will talk on your iPhone'), index === ANSWER);
      assert.equal(e.phone.actions.length, 0, 'choosing is not doing');
      await e.send('click', 'click');
      assert.deepEqual(e.phone.actions.map((action) => [action.key, action.index]), [[key, index]], 'and it is done once');
      assert.ok(e.shows(index === ANSWER ? 'Answering...' : 'Declining...'));
      e.phone.actions[0].settled(true);
      if (index === ANSWER) assert.ok(e.shows('Answered. Talk on your iPhone.'));
      e.phone.remove(key);
      assert.equal(e.where(), 'files');
      e.wait(10_000);
      assert.equal(e.where(), 'files');
    });
  }
});

test('an answer the iPhone did not take says so and can be tried again', async (t) => {
  const e = setup(t);
  e.arrive(e.phone.call());
  e.wait(SETTLE_MS);
  await e.send('scroll-down', 'click');
  e.phone.actions[0].settled(false);
  assert.ok(e.shows('Use your iPhone'));
  await e.send('click');
  assert.equal(e.phone.actions.length, 2);
});

test('a call answered elsewhere or ended is gone at once, however long it rang', (t) => {
  const e = setup(t);
  const key = e.arrive(e.phone.call());
  e.wait(60_000);
  assert.ok(e.shows('Incoming call'), 'it stays for as long as it rings');
  e.phone.remove(key);
  assert.equal(e.where(), 'files');
  assert.equal(e.phone.listeners.size, 0, 'and nothing is left watching');
});

test('going back hides a call and leaves it ringing', async (t) => {
  for (const back of ['double-click', 'swipe-left']) {
    await t.test(back, async (t) => {
      const e = setup(t);
      const key = e.arrive(e.phone.call());
      await e.send(back);
      assert.equal(e.where(), 'files');
      assert.deepEqual(e.phone.actions, []);
      e.phone.change(key, { text: 'Incoming Call…' });
      assert.equal(e.where(), 'files', 'it does not come back');
      assert.equal(e.phone.native.readActiveNotifications().length, 1, 'the list still has it');
    });
  }
});

test('two calls take turns, and one that stopped ringing meanwhile is skipped', (t) => {
  const e = setup(t);
  const first = e.arrive(e.phone.call({ title: 'First' }));
  const second = e.arrive(e.phone.call({ title: 'Second' })), third = e.arrive(e.phone.call({ title: 'Third' }));
  assert.ok(e.shows('First') && !e.shows('Second'));
  e.phone.remove(second);
  e.phone.remove(first);
  assert.ok(e.shows('Third'));
  e.phone.remove(third);
  assert.equal(e.where(), 'files');
});

test('a call from a dark display shows alone, holds off the screen timeout, and leaves it dark', (t) => {
  const e = setup(t);
  e.shell.config.getScreenTimeoutMs = () => 15_000;
  e.shell.sleep();
  const key = e.arrive(e.phone.call());
  const planes = e.shell.paintSurface();
  assert.equal(planes[0].image.getPixel(0, 0), 1, 'black over what would be there');
  e.wait(40_000);
  assert.equal(e.shell.applyScreenTimeout(), false);
  assert.ok(e.shows('Incoming call'));
  e.phone.remove(key);
  assert.equal(e.where(), 'off');
});

test('in silent mode nothing shows, and what was up goes', (t) => {
  const e = setup(t);
  e.arrive(e.phone.call());
  e.shell.setSilentMode(true, false);
  assert.equal(e.where(), 'off');
  e.arrive(e.phone.call()); e.arrive(message('Hello'));
  assert.equal(e.where(), 'off');
  assert.deepEqual(e.text(), []);
  assert.equal(e.phone.listeners.size, 0);
});

test('a missed call neither pops up nor wakes the display', (t) => {
  const e = setup(t);
  const { isQuietNotification } = e.load('ui/notification-groups');
  assert.equal(isQuietNotification({ category: '2' }), true);
  assert.equal(isQuietNotification({ category: '1' }), false);
  e.arrive(e.phone.call({ category: '2', text: 'Missed Call', actions: [] }));
  assert.equal(e.where(), 'files');
  assert.ok(!e.shows('Missed Call'));
});

test('long, missing and emoji names, and calls the iPhone offers less for, all draw', async (t) => {
  for (const fields of [{ title: 'Dr. Christopher Montgomery-Featherstone of the Scholarship Office in Kyoto '.repeat(3) }, { title: '', text: '' },
    { title: '👩‍👩‍👧 Mom ❤️' }, { title: 'سارا' }, { actions: [] }, { actions: [{ index: DECLINE, title: 'Decline', enabled: true }] }]) {
    await t.test(JSON.stringify(fields).slice(0, 60), async (t) => {
      for (const layout of ['immersive', 'tall', 'band-middle']) {
        const e = setup(t, { 'display.layout': layout });
        e.arrive(e.phone.call(fields));
        e.wait(SETTLE_MS);
        await e.send('scroll-down');
        const text = e.text();
        assert.ok(text.includes('Incoming call'));
        if (fields.title === '') assert.ok(text.includes('Unknown caller'));
        if (fields.actions) {
          await e.send('click');
          assert.equal(e.phone.actions.length, fields.actions.length);
        }
        t.mock.timers.reset();
      }
    });
  }
});

test('a banner shows over the app without taking its input', async (t) => {
  const e = setup(t);
  e.arrive(message('Are you still coming?'));
  assert.equal(e.where(), 'files');
  const text = e.text();
  for (const line of ['Miriam', 'Are you still coming?', 'WhatsApp']) assert.ok(text.includes(line), `${line} in ${text}`);
  // Busy with the app: taps and swipes are the app's, for as long as they keep coming.
  await e.send('click', 'scroll-down');
  e.wait(SETTLE_MS - 1);
  await e.send('click');
  e.wait(SETTLE_MS - 1);
  await e.send('click');
  assert.deepEqual(e.input, ['click', 'scroll-down', 'click', 'click']);
  assert.ok(e.shows('Are you still coming?'));
});

test('after a pause a tap opens the banner, and scrolling is still the app\'s', async (t) => {
  const e = setup(t);
  e.arrive(message('Are you still coming?'));
  e.wait(SETTLE_MS);
  await e.send('scroll-down');
  assert.deepEqual(e.input, ['scroll-down']);
  e.wait(SETTLE_MS);
  await e.send('click');
  assert.equal(e.where(), 'ShellModalLayer');
  assert.ok(e.shows('Are you still coming?'));
  assert.deepEqual(e.input, ['scroll-down']);
  await e.send('double-click');
  assert.equal(e.where(), 'files');
  assert.ok(!e.shows('Miriam'), 'the banner does not come back');
});

test('after a pause going back hides the banner and those behind it, not the notifications', async (t) => {
  for (const back of ['double-click', 'swipe-left']) {
    await t.test(back, async (t) => {
      const e = setup(t);
      e.arrive(message('One')); e.arrive(message('Two', { title: 'Ali' }));
      e.wait(SETTLE_MS);
      await e.send(back);
      assert.deepEqual([e.where(), e.shows('Miriam'), e.shows('Ali')], ['files', false, false]);
      assert.deepEqual([e.input, e.phone.cleared], [[], []]);
      assert.equal(e.phone.native.readActiveNotifications().length, 2);
      assert.equal(e.phone.listeners.size, 0);
    });
  }
});

test('messages from one chat share a banner; other chats take turns', (t) => {
  const e = setup(t);
  e.arrive(message('Hey')); e.arrive(message('Are you there?'));
  e.arrive(message('Lunch?', { title: 'Ali' }));
  e.arrive(message('We moved it to 8'));
  const text = e.text();
  assert.ok(text.indexOf('Hey') < text.indexOf('Are you there?') && text.indexOf('Are you there?') < text.indexOf('We moved it to 8'), `${text}`);
  assert.ok(e.shows('3 new') && !e.shows('Ali'));
  e.wait(6000);
  assert.ok(e.shows('Lunch?') && !e.shows('Miriam'));
  e.wait(6000);
  assert.ok(!e.shows('Lunch?'));
});

test('a long app name is cut, never the count after it', (t) => {
  const e = setup(t);
  const from = { appName: 'An App With Quite A Long Name Of Its Own', title: 'A Group With Quite A Long Name Of Its Own' };
  e.arrive(message('One', from)); e.arrive(message('Two', from));
  assert.ok(e.text().some((line) => /^An App.*\.\.\.  2 new$/.test(line)), `${e.text()}`);
});

test('a banner stays at least as long as set, longer with more to read, and until hidden if so set', (t) => {
  const e = setup(t);
  const { bannerReadMs } = e.load('ui/shell/notification-banner');
  const of = (length) => bannerReadMs([{ title: 'Ali', text: 'x'.repeat(length), lines: [] }]);
  assert.ok(of(10) < of(80) && of(80) < of(160) && of(160) <= of(5000) && of(5000) <= 12_000);
  e.arrive(message('Hi'));
  e.wait(4999); assert.ok(e.shows('Hi'));
  e.wait(1); assert.ok(!e.shows('Hi'));
  e.arrive(message('word '.repeat(32)));
  e.wait(9000); assert.ok(e.shows('Miriam'));
  e.wait(4000); assert.ok(!e.shows('Miriam'));
  e.values.set('notifications.newNotificationDisplay', 'until-dismissed');
  e.arrive(message('Hi'));
  e.wait(600_000); assert.ok(e.shows('Hi'));
});

test('a banner whose message is read or withdrawn on the phone goes at once', (t) => {
  const e = setup(t);
  const key = e.arrive(message('Hello'));
  e.phone.remove(key);
  assert.ok(!e.shows('Miriam'));
  assert.equal(e.where(), 'files');
});

test('from a dark display only the banner lights up, and it goes dark again', async (t) => {
  const e = setup(t);
  e.shell.sleep();
  e.arrive(message('Hello'));
  assert.equal(e.shell.isScreenOn(), true);
  assert.equal(e.shell.paintSurface()[0].image.getPixel(0, 0), 1);
  await e.send('click');
  assert.ok(e.shows('Hello'), 'a tap this early is not for it');
  e.wait(6000);
  assert.equal(e.where(), 'off');
  // Asking for the display itself while it shows.
  e.arrive(message('Hello again'));
  await e.send('double-click');
  assert.notEqual(e.shell.paintSurface()[0].image.getPixel(0, 0), 1);
  e.wait(6000);
  assert.equal(e.shell.isScreenOn(), true);
});

test('opened from dark, closing the page goes dark again', async (t) => {
  const e = setup(t);
  e.shell.sleep();
  e.arrive(message('Hello'));
  e.wait(SETTLE_MS);
  await e.send('click');
  assert.equal(e.where(), 'ShellModalLayer');
  e.text();
  await e.send('click');
  assert.equal(e.where(), 'off');
});

test('a call goes over a banner and over an open page, which are there again after it', async (t) => {
  const e = setup(t);
  e.arrive(message('Hello'));
  const first = e.arrive(e.phone.call({ title: 'Ali' }));
  assert.ok(e.shows('Ali') && !e.shows('Hello'));
  e.arrive(message('Another', { title: 'Sara' }));
  e.wait(20_000);
  e.phone.remove(first);
  assert.ok(e.shows('Hello'));
  e.wait(SETTLE_MS);
  await e.send('click');
  assert.equal(e.where(), 'ShellModalLayer');
  const second = e.arrive(e.phone.call({ title: 'Ali' }));
  assert.equal(e.where(), 'CallLayer');
  e.phone.remove(second);
  assert.equal(e.where(), 'ShellModalLayer');
});

test('no banner for what is on screen already', async (t) => {
  const e = setup(t);
  e.arrive(message('Hello'));
  e.wait(SETTLE_MS);
  await e.send('click');
  e.text();
  e.arrive(message('More'));
  assert.equal(e.text().filter((line) => line === 'Miriam').length, 1, 'the open page has it');
  assert.ok(e.shows('More'));
  await e.send('double-click');
  const { NotificationsListLayer } = e.load('ui/notifications');
  e.openApp('notifications', { baseLayer: new NotificationsListLayer() });
  e.arrive(message('In the list'));
  assert.ok(!e.shows('In the list'), 'the shell adds nothing over the list');
});

test('a call lets go of a hold the app was getting', async (t) => {
  const e = setup(t);
  e.shell.getWindows().find((window) => window.windowId === 'files').holdToTalk = true;
  await e.send('long-press');
  e.arrive(e.phone.call());
  assert.deepEqual(e.input, ['long-press', 'long-press-release']);
});

/** The list in its app, with what it says. */
function list(t, notifications) {
  const e = setup(t);
  for (const notification of notifications) e.phone.add(notification);
  const { NotificationsListLayer } = e.load('ui/notifications');
  const app = e.openApp('notifications', { baseLayer: new NotificationsListLayer() });
  const { GrayImage } = e.load('graphics/image');
  const lines = () => {
    const seen = [], drawText = GrayImage.prototype.drawText;
    GrayImage.prototype.drawText = function (font, x, y, line, value) { seen.push(line); return drawText.call(this, font, x, y, line, value); };
    try { app.stack.paint(); } finally { GrayImage.prototype.drawText = drawText; }
    return seen;
  };
  lines();
  return { ...e, lines };
}
const NOW = Date.UTC(2026, 11, 27, 12);
const SEVERAL = [
  message('Oldest', { postTime: NOW - 9000 }), message('Newest', { postTime: NOW - 1000 }),
  { title: 'Ali', text: 'Missed Call', category: '2', packageName: 'com.apple.mobilephone', appName: 'Phone', postTime: NOW - 5000 },
  { title: 'Streak', text: 'Keep it', category: '0', packageName: 'com.duolingo', appName: 'Duolingo', postTime: NOW - 7000 },
  { title: 'League', text: 'You are 3rd', category: '0', packageName: 'com.duolingo', appName: 'Duolingo', postTime: NOW - 6000 },
];

test('the list has a card for each chat and app, newest first', (t) => {
  const e = list(t, SEVERAL);
  const lines = e.lines();
  assert.deepEqual(lines.filter((line) => ['Miriam', 'Ali', 'League', 'Streak'].includes(line)), ['Miriam', 'Ali', 'League']);
  assert.ok(lines.includes('Newest') && !lines.includes('Oldest'));
  assert.equal(lines.filter((line) => line.startsWith('2 new')).length, 2);
});

test('a card opens all of its messages; Clear takes just those', async (t) => {
  const e = list(t, SEVERAL);
  await e.send('click');
  const page = e.lines();
  assert.ok(page.indexOf('Newest') >= 0 && page.indexOf('Newest') < page.indexOf('Oldest'));
  await e.send('scroll-down', 'click');
  assert.deepEqual(e.phone.cleared, ['k2', 'k1']);
  const lines = e.lines();
  assert.ok(!lines.includes('Miriam') && lines.includes('Ali'));
});

test('Clear all is above the first card and after the last', async (t) => {
  for (const way of [['scroll-up'], ['scroll-down', 'scroll-down', 'scroll-down']]) {
    await t.test(way.join(), async (t) => {
      const e = list(t, SEVERAL);
      await e.send(...way);
      assert.deepEqual(e.phone.cleared, []);
      await e.send('click');
      assert.deepEqual(e.phone.cleared, ['all']);
      assert.ok(e.lines().includes('Nothing.'));
    });
  }
});

test('a page that has not been drawn yet does not move on to Clear', async (t) => {
  const e = list(t, [message('word '.repeat(400))]);
  await e.send('click', 'scroll-down', 'click');
  assert.deepEqual(e.phone.cleared, []);
});
