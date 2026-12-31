const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');
const { bordered, unbordered } = require('./helpers/viewport.cjs');
const { directionalFallback } = loader({}, {})('app/ui/gestures.ts');

const HUB = 'terminal:hub';
// Framed windows: the shell's messages carry what each edge touches and its padding.
const MIN = bordered(552, 260);
const MAX = bordered(552, 452);
const font = { lineHeight: 12, measureText: (text) => text.length * 6, getGlyph: () => null };
const terminalFont = { ...font, getGlyph: (codePoint) => ({ codePoint, bbxWidth: 6 }) };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// A recording stand-in for the worker's images: enough to see what a frame shows.
function fakeImageModule() {
  class GrayImage {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.texts = [];
      this.positions = [];
      this.glyphs = [];
      return new Proxy(this, { get: (target, key) => (key in target ? target[key] : () => {}) });
    }
    drawGlyph(_font, { codePoint }, x, y) { this.glyphs.push([codePoint, x, y]); }
    drawText(_font, x, y, text) { this.texts.push(text); this.positions.push([text, x, y]); }
    drawGlyph(_font, glyph, x, y) {
      const row = y / terminalFont.lineHeight;
      this.texts[row] = (this.texts[row] ?? '').padEnd(x / glyph.bbxWidth) + String.fromCodePoint(glyph.codePoint);
    }
    drawMenuSelection(row) { this.texts.push(...row.texts.map((text) => `[${text}]`)); }
  }
  return { GrayImage };
}

// Runs the real worker against the shell's message protocol, stubbing only what
// sits behind it: the websocket client, the emulator, the display and the menu host.
// `hosts`: the sessions of each of several computers, by name; otherwise there is one, 'c1', with `sessions`.
function terminal({ sessions = ['vim', 'top'], hosts = { c1: sessions }, presets = '', bellWake = true, launchSession, scrollback = 0, tmux = false, unendable = null, screen = [], realEmulator = false } = {}) {
  const replies = [], clients = [], frames = [], menus = [], linesRead = [], ended = [], launchedOn = [], claudeOptions = [];
  const global = { postMessage: (message) => replies.push(message) };

  class FakeClient {
    constructor(options) {
      this.options = options;
      this.stopped = false;
      this.attached = null;
      this.sent = [];
      this.listeners = { state: [], bell: [], activity: [] };
      this.statusText = 'Connected.';
      this.phase = 'connected';
      clients.push(this);
    }
    state() { return { phase: this.stopped ? 'idle' : this.attached ? 'attached' : this.phase, status: this.statusText, serverName: 'host', sessions: (hosts[this.options.stateKey] ?? sessions).map((title, index) => ({ socket: title, title, cwdHint: '', claude: title.startsWith('claude'), lastOutputAt: index })) }; }
    start() { this.stopped = false; this.listeners.state.forEach((listener) => listener(this.state())); }
    stop() { this.stopped = true; }
    setViewport(cols, rows) { this.viewport = [cols, rows]; }
    connectSession(socket) { this.attached = socket; }
    sendInput(text) { this.sent.push(text); }
    submitInput(text) { this.sent.push(text); }
    listSessions() {}
    launchSession(preset) { return launchSession(preset); }
    launchClaude(options) { launchedOn.push(this.options.stateKey); claudeOptions.push({ ...options }); return launchSession('Claude'); }
    launchCloud() { launchedOn.push(this.options.stateKey); return launchSession('Cloud'); }
    get endSession() { return tmux ? async (socket) => { if (socket === unendable) throw new Error('no channel'); ended.push(socket); } : undefined; }
    view() {}
    requestHistory() {}
    onStateChange(listener) { this.listeners.state.push(listener); return () => {}; }
    onBell(listener) { this.listeners.bell.push(listener); return () => {}; }
    onTitle() { return () => {}; }
    onActivity(listener) { this.listeners.activity.push(listener); return () => {}; }
    onSnapshot(listener) { this.snapshot = listener; return () => {}; }
    onHistoryLines() { return () => {}; }
    onSessionAttached() { return () => {}; }
    onTerminalData(listener) { this.terminalData = listener; return () => {}; }
    onSessionDetached() { return () => {}; }
  }

  class FakeEmulator {
    applicationCursorKeys() { return false; }
    cursorVisible() { return true; }
    afterWrites(run) { run(); }
    dispose() { this.disposed = true; }
    write() {}
    reset() {}
    bufferLength() { return scrollback || screen.length; }
    lineAt(index) { linesRead.push(index); return screen[index] ?? ''; }
    cursorRow() { return 0; }
    cursorCol() { return 0; }
  }

  // A stack of menu pages, moved through and picked from the way the real one is.
  class FakeWindowMenu {
    constructor(options) { this.options = options; this.pages = []; menus.push(this); }
    get opened() { return this.pages.at(-1)?.items ?? null; }
    set opened(items) { this.pages = items ? [{ items, row: 0 }] : []; }
    isOpen() { return this.pages.length > 0; }
    open(items = this.options.items(), title = this.options.title()) { this.pages = [{ items, title, row: 0 }]; }
    close() { this.pages = []; }
    resize(size) { this.options.size = size; }
    paint() { this.options.items(); return [this.options.paintBase()]; }
    async handleInput(rawEvent) {
      const { type } = directionalFallback(rawEvent), page = this.pages.at(-1);
      if (type === 'scroll-down') page.row = (page.row + 1) % page.items.length;
      if (type === 'double-click') this.pages.pop();
      if (type === 'click') {
        await page.items[page.row].onSelect({ stack: {
          pop: () => { this.pages.pop(); },
          push: ({ title, items }) => { this.pages.push({ items, title, row: 0 }); },
          clearToBase: () => this.close(),
        } });
      }
    }
  }

  const setting = (value) => ({ id: 'setting', get: () => value, set() {} });
  const skipPermissions = { id: 'skip', value: false, get: () => skipPermissions.value, set: (value) => { skipPermissions.value = value; } };
  const image = fakeImageModule();
  const load = loader({ global, setTimeout, clearTimeout, setInterval, clearInterval }, {
    '@nativescript/core/globals': {},
    './background': { hasTerminalBackgroundWork: () => false },
    '../../ui/shell/worker-lifecycle': { finishWorkerShutdown() {} },
    '../../graphics/image': image,
    '../graphics/image': image,
    '../../graphics/plane': {
      planesFingerprint: (planes) => JSON.stringify([planes[0].width, planes[0].height, planes[0].texts, planes[0].positions, planes[0].glyphs]),
      flattenPlanesWithDraws: (planes) => ({ image: { ...planes[0], width: planes[0].width, height: planes[0].height, texts: planes[0].texts, to8bppBuffer: () => ({ buffer: planes[0] }) }, draws: [] }),
    },
    '../../graphics/glyph-wire': { prepareFrameDraws: () => null },
    '../../graphics/ui-fonts': {
      getDefaultSmallFont: () => font, getDefaultMediumFont: () => font,
      getTerminalFontConfig: () => ({ font: terminalFont, cellWidth: 6, cellHeight: 12 }),
    },
    '../../graphics/icons': { renderIcon: () => null, TERMINAL_ICON_GLYPHS: ['1', '2', '3'] },
    // The stand-in images can't be drawn into a scroll's strip.
    './menu-scroll-motion': { MenuScrollMotion: class { navigate() {} bounce() {} paint() {} cancel() {} } },
    '../../native/frame-timings': {
      startFrame: () => 1, finishFrame() {}, logFrame() {},
      span: (_frame, _name, run) => run(), runWithFrame: (_frame, run) => run(),
    },
    '../../native/active-display': {
      getActiveDisplay: () => ({
        submitSurfaceFrame: ({ texts, positions }, surfaceId, _x, _y, width, height) => frames.push({ surfaceId, width, height, texts, positions }),
      }),
    },
    '../../ui/gestures': { directionalFallback, GESTURE_DOUBLE_CLICK: 'double-tap', gestureHints: (hints) => hints.map(([, what]) => what).join(' ') },
    '../../native/g2mirror-client': { G2MirrorClient: FakeClient },
    '../../native/ssh': {
      copyToPhoneClipboard() {}, describeSshFailure: (failure) => failure.message, getSshSecret: () => '',
      openSshChannel() { throw new Error('no SSH in this test'); }, removeSshSecret() {}, setSshSecret() {},
      sshClientKey: () => ({ authorizedKey: 'ecdsa-sha2-nistp256 AAAA test', fingerprint: 'SHA256:test' }),
    },
    './tmux-client': { TmuxClient: FakeClient },
    '../../native/settings-store': { onSettingsStoreChanged() {} },
    '../../ui/dashboard-settings': {
      enumSettingMenuItem: (choice) => ({ label: choice.id }), textSettingMenuItem: (text) => ({ label: text.id }), toggleSettingMenuItem: (toggled) => ({ label: toggled.id }),
      terminalAutoReconnectSetting: setting(false),
      terminalClaudeSkipPermissionsSetting: skipPermissions,
      terminalDisplayLayoutSetting: setting('default'),
      terminalLaunchPresetsSetting: setting(presets),
      terminalNewConnectionSetting: setting(''),
      terminalSshPasswordSetting: setting(''),
      terminalWakeOnBellSetting: setting(bellWake),
    },
    '../../ui/font-picker': { terminalFontPickerMenuItem: () => ({ label: 'Font' }) },
    './connections': {
      TERMINAL_CONNECTIONS_KEY: 'terminal.connections',
      connectionDisplayName: (config) => config.id,
      loadConnections: () => Object.keys(hosts).map((id) => ({ id, url: 'ok', serverName: 'host', enabled: true })),
      parseConnectionString: () => ({ host: 'host' }),
      parseAnyConnectionString: () => tmux ? { kind: 'ssh', user: 'me', host: 'host', port: 22 } : { kind: 'g2mirror', secure: false, host: 'host', port: 8737, authToken: 'token' },
      connectionStringHostLabel: () => 'host',
      saveConnections() {}, updateConnection() {},
    },
    ...(realEmulator ? { '@xterm/headless': require('@xterm/headless') } : { './terminal-emulator': { TerminalEmulator: FakeEmulator } }),
    '../../ui/menu': { drawSubmenuIndicator() {}, submenuItem: (label, onSelect) => ({ label, onSelect }) },
    '../../ui/window-menu': { WindowMenu: FakeWindowMenu, WindowMenuLayer: class { constructor(title, items) { Object.assign(this, { title, items }); } } },
    '../../ui/shell/geometry': { appViewportSize: () => MAX },
  });
  load('app/apps/terminal/terminal-app.worker.ts');

  const send = (message) => global.onmessage({ data: message });
  const input = (type, windowId = HUB, timestampMs = Date.now()) => send({ type: 'input', windowId, event: { type, timestampMs }, frameId: 0, focused: true });
  const openWindow = (windowId, viewport) => {
    send({ type: 'open-window', windowId, surfaceId: `window:${windowId}`, title: 'Terminal', viewport });
    send({ type: 'foreground', windowId, foreground: true, focused: true });
  };
  const repliesOf = (type) => replies.filter((reply) => reply.type === type);
  return {
    clients, frames, replies, sessions, linesRead, ended, launchedOn, claudeOptions, skipPermissions, screen, menus, send, input, openWindow, repliesOf,
    lastFrame: () => frames[frames.length - 1],
    // Where the last frame drew a line of text, as [x, y].
    textAt: (text) => frames[frames.length - 1].positions.find((entry) => entry[0] === text).slice(1),
    clearReplies: () => { replies.length = 0; },
    openMenu: (windowId = HUB) => input('short-then-long-press', windowId),
    menuLabels: () => Array.from(menus.find((menu) => menu.isOpen()).opened, (item) => item.label),
    menuTitle: () => menus.find((menu) => menu.isOpen()).pages.at(-1).title,
    /** Moves to a row of the open menu with a hand's gestures, and pinches. */
    pick: async (label, windowId = HUB) => {
      const page = menus.find((menu) => menu.isOpen()).pages.at(-1);
      const row = page.items.findIndex((item) => item.label === label);
      assert.ok(row >= 0, `${label} in ${page.items.map((item) => item.label)}`);
      while (page.row !== row) input('swipe-down', windowId);
      input('click', windowId);
      await tick();
    },
    closeMenu: () => menus.forEach((menu) => menu.close()),
    // Without a Claude button (tmux hosts have one) the list starts on the first session row.
    selectFirstSession: () => {},
    answerHeight: (viewport, windowId = HUB) => send({ type: 'resize-window', windowId, viewport }),
  };
}

function hubShowingList() {
  const t = terminal();
  t.openWindow(HUB, MIN);
  t.selectFirstSession();
  return t;
}

function hubShowingSession() {
  const t = hubShowingList();
  t.input('click');
  t.answerHeight(MAX);
  t.clearReplies();
  return t;
}

test('selecting a session shows it in the same window, at the height the shell answers with', () => {
  const t = hubShowingList();
  assert.equal(t.clients.length, 1, 'just the control connection so far');
  assert.ok(t.lastFrame().texts.includes('[vim]') || t.lastFrame().texts.some((text) => text.includes('vim')));

  t.input('click');
  assert.deepEqual(t.repliesOf('open-window-request'), [], 'no new window');
  assert.deepEqual(t.repliesOf('set-height-mode').map((reply) => reply.heightMode), ['max']);
  assert.equal(t.clients.length, 1, 'no connection before the size is known');

  t.answerHeight(MAX);
  const view = t.clients[1];
  assert.deepEqual([view.options.cols, view.options.rows], [92, 37], 'grid from the answered viewport');
  assert.equal(view.attached, 'vim');
  assert.deepEqual([t.lastFrame().surfaceId, t.lastFrame().width, t.lastFrame().height], [`window:${HUB}`, MAX.width, MAX.height]);
  assert.ok(!t.lastFrame().texts.includes('Terminal'), 'the list is gone');
});

test('a repeated tap before the shell answers starts one view', () => {
  const t = hubShowingList();
  t.input('click');
  t.input('click');
  assert.equal(t.repliesOf('set-height-mode').length, 1);
  t.answerHeight(MAX);
  assert.equal(t.clients.length, 2);
});

test('text input reaches the session shown in place', () => {
  const t = hubShowingSession();
  t.send({ type: 'text-input', windowId: HUB, text: 'ls' });
  assert.deepEqual(t.clients[1].sent, ['ls']);
});

test('sending text while scrolled back returns to the live screen', async () => {
  const t = terminal({ scrollback: 500 });
  t.openWindow(HUB, MIN); t.selectFirstSession(); t.input('click'); t.answerHeight(MAX);
  t.clients[1].snapshot(0, 0);
  t.clients[1].terminalData('output');
  // Whether the session's last line is on screen after this.
  const atBottom = async (step) => {
    step();
    t.linesRead.length = 0; // a step may look at the screen itself; the paint comes later
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(t.linesRead.length, 'it painted');
    return t.linesRead.includes(499);
  };
  assert.equal(await atBottom(() => t.input('scroll-up')), false);
  assert.equal(await atBottom(() => t.send({ type: 'text-input', windowId: HUB, text: 'ls' })), true);
});

test('text for a session that lost its connection is not dropped in silence', async () => {
  const t = hubShowingSession(), client = t.clients[1];
  client.stopped = true;
  t.send({ type: 'text-input', windowId: HUB, text: 'ls' });
  assert.deepEqual(client.sent, []);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(t.lastFrame().texts.some((text) => text.includes('Not sent')), t.lastFrame().texts.join('|'));
});

test('text sent to the session list says to open a session first', async () => {
  const t = hubShowingList();
  t.send({ type: 'text-input', windowId: HUB, text: 'ls' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(t.lastFrame().texts.includes('Open a session to send it text.'));
  t.input('scroll-down');
  assert.ok(!t.lastFrame().texts.includes('Open a session to send it text.'), 'the next input clears it');
});

test('the highlight stays on its session when one above it goes away', () => {
  const t = terminal({ sessions: ['vim', 'top', 'claude'] });
  t.openWindow(HUB, MIN);
  t.selectFirstSession();
  t.input('scroll-down');
  const picked = t.lastFrame().texts.find((text) => text.startsWith('['));
  assert.equal(picked, '[top]');
  t.sessions.shift();
  t.clients[0].listeners.state.forEach((listener) => listener(t.clients[0].state()));
  t.input('click');
  t.answerHeight(MAX);
  assert.ok(picked.includes(t.clients[1].attached), `${t.clients[1].attached} opened, ${picked} was highlighted`);
});

test('launching a session says so, and says why when it fails', async () => {
  let fail;
  const t = terminal({ presets: 'claude', launchSession: () => new Promise((_resolve, reject) => { fail = reject; }) });
  t.openWindow(HUB, MIN);
  t.selectFirstSession();
  // With a preset to launch, the host's own heading is the first row there.
  t.input('click');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(t.lastFrame().texts.includes('Launching claude...'), t.lastFrame().texts.join('|'));
  fail(new Error('no such preset'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.match(t.lastFrame().texts.join('|'), /Could not launch claude: (Error: )?no such preset/);
});

test('double-tap in a session shown in place goes back to the list, not the sidebar', () => {
  const t = hubShowingSession();
  t.input('double-click');
  assert.deepEqual(t.repliesOf('yield-focus'), []);
  assert.deepEqual(t.repliesOf('set-height-mode').map((reply) => reply.heightMode), ['min']);
  assert.equal(t.clients[1].stopped, false, 'the session stays up until the window has resized');

  t.answerHeight(MIN);
  assert.equal(t.clients[1].stopped, true);
  assert.deepEqual([t.lastFrame().width, t.lastFrame().height], [MIN.width, MIN.height]);
  assert.ok(t.lastFrame().texts.includes('Terminal'), 'the list is back');
  assert.ok(t.lastFrame().texts.includes('[vim]'), 'with the session just viewed still selected');

  t.input('double-click');
  assert.deepEqual(t.repliesOf('yield-focus').map((reply) => reply.windowId), [HUB], 'then double-tap yields as usual');
});

test('coming back from a session keeps the list order despite its bumped recency, until the list next becomes visible', () => {
  const t = hubShowingList();
  const sessionRows = () => t.lastFrame().texts.filter((text) => /vim|top/.test(text));
  t.input('scroll-down');
  assert.deepEqual(sessionRows(), ['vim', '[top]']);
  t.input('click');
  t.answerHeight(MAX);
  t.clients[0].listeners.activity.forEach((listener) => listener('top'));

  t.input('double-click');
  t.answerHeight(MIN);
  assert.deepEqual(sessionRows(), ['vim', '[top]']);

  t.send({ type: 'foreground', windowId: HUB, foreground: false, focused: false });
  t.send({ type: 'foreground', windowId: HUB, foreground: true, focused: true });
  assert.deepEqual(sessionRows().map((text) => text.replace(/[[\]]/g, '')), ['top', 'vim'], 're-sorted as usual');
});

test('the session just viewed stays selected when rows above it have shifted', () => {
  const sessions = ['vim', 'top', 'htop'];
  const t = terminal({ sessions });
  t.openWindow(HUB, MIN);
  t.selectFirstSession();
  t.input('scroll-down');
  t.input('click');
  t.answerHeight(MAX);
  // vim exits while top is on show, moving top's row up one (and htop into its place).
  sessions.shift();
  t.clients[0].listeners.state.forEach((listener) => listener(t.clients[0].state()));

  t.input('double-click');
  t.answerHeight(MIN);
  assert.ok(t.lastFrame().texts.includes('[top]'));
});

test('the window menu leads with Open in new window only while a session is selected', () => {
  const t = terminal();
  t.openWindow(HUB, MIN);
  t.openMenu();
  assert.deepEqual(t.menuLabels().slice(0, 2), ['Open in new window', 'Settings']);
  t.closeMenu();
  t.input('scroll-down');
  t.input('scroll-down');
  t.openMenu();
  assert.equal(t.menuLabels()[0], 'Settings', 'Manage Connections is selected');
  t.closeMenu();
  t.input('scroll-down');
  t.openMenu();
  assert.equal(t.menuLabels()[0], 'Settings', 'Settings is selected');
});

test('Open in new window on a selected session opens a window and leaves the list up', async () => {
  const t = hubShowingList();
  t.openMenu();
  t.input('click');
  await tick();
  assert.deepEqual(t.repliesOf('set-height-mode'), []);
  const [request] = t.repliesOf('open-window-request');
  assert.equal(request.title, 'vim');
  assert.equal(request.heightMode, 'max');
  assert.equal(request.focus, true);
  assert.equal(t.repliesOf('open-window-request').length, 1);
});

test('selecting a session already in its own window focuses that window', async () => {
  const t = hubShowingList();
  t.openMenu();
  t.input('click');
  await tick();
  const { windowId } = t.repliesOf('open-window-request')[0];
  t.send({ type: 'foreground', windowId: HUB, foreground: false, focused: false });
  t.openWindow(windowId, MAX);
  t.send({ type: 'foreground', windowId: HUB, foreground: true, focused: true });
  t.clearReplies();

  t.input('click');
  assert.deepEqual(t.repliesOf('focus-window').map((reply) => reply.windowId), [windowId]);
  assert.deepEqual(t.repliesOf('set-height-mode'), []);
});

test('a session in place can move to a new window: the list comes back first, then the window opens', async () => {
  const t = hubShowingSession();
  t.openMenu();
  assert.deepEqual(t.menuLabels().slice(0, 2), ['Open in new window', 'Settings']);
  t.input('click');
  await tick();
  assert.deepEqual(t.repliesOf('set-height-mode').map((reply) => reply.heightMode), ['min']);
  assert.deepEqual(t.repliesOf('open-window-request'), [], 'not while the old connection is up');

  t.answerHeight(MIN);
  assert.equal(t.clients[1].stopped, true);
  const [request] = t.repliesOf('open-window-request');
  assert.equal(request.title, 'vim');
  assert.equal(request.iconGlyph, '1');
  assert.ok(t.lastFrame().texts.includes('Terminal'));
});

test('a session in its own window keeps its plain menu and double-tap yields focus', async () => {
  const t = hubShowingList();
  t.openMenu();
  t.input('click');
  await tick();
  const { windowId } = t.repliesOf('open-window-request')[0];
  t.openWindow(windowId, MAX);
  t.openMenu(windowId);
  assert.equal(t.menuLabels()[0], 'Settings');
  t.closeMenu();
  t.input('double-click', windowId);
  assert.deepEqual(t.repliesOf('yield-focus').map((reply) => reply.windowId), [windowId]);
});

test('waking on a bell leaves the highlight where the session that rang now is', () => {
  const t = hubShowingList();
  const highlighted = () => {
    t.send({ type: 'render', windowId: HUB, focused: true });
    return t.lastFrame().texts.find((text) => text.startsWith('['));
  };
  assert.equal(highlighted(), '[vim]');
  t.send({ type: 'screen', on: false });
  t.clients[0].listeners.bell.forEach((listener) => listener('top', Date.now() + 1000));
  t.send({ type: 'screen', on: true });
  assert.equal(highlighted(), '[top]');
});

test('a bell still finds the window while the hub is showing a session', () => {
  const t = hubShowingSession();
  // A session with no view of its own wakes to the hub's window.
  t.clients[0].listeners.bell.forEach((listener) => listener('top', Date.now() + 1000));
  assert.deepEqual(t.repliesOf('wake-window').map((reply) => reply.windowId), [HUB]);
  t.clearReplies();

  // The session on show: flagged only while the window is in the background.
  t.send({ type: 'foreground', windowId: HUB, foreground: false, focused: false });
  t.clients[0].listeners.bell.forEach((listener) => listener('vim', Date.now() + 2000));
  assert.deepEqual(t.repliesOf('set-attention').map((reply) => reply.windowId), [HUB]);
});

test('a window backgrounded while waiting for the shell picks up the session without painting', () => {
  const t = hubShowingList();
  t.input('click');
  t.send({ type: 'foreground', windowId: HUB, foreground: false, focused: false });
  const painted = t.frames.length;
  t.answerHeight(MAX);
  assert.equal(t.frames.length, painted);
  t.send({ type: 'foreground', windowId: HUB, foreground: true, focused: true });
  assert.equal(t.lastFrame().height, MAX.height);
});

test('a list repaint scheduled before the swap does not paint over the session', async () => {
  const sessions = ['vim', 'top'];
  const t = terminal({ sessions });
  t.openWindow(HUB, MIN);
  t.selectFirstSession();
  t.input('click');
  // A new session makes the list's next paint differ, so it would be submitted.
  sessions.push('htop');
  t.clients[0].listeners.state.forEach((listener) => listener(t.clients[0].state()));
  t.answerHeight(MAX);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(t.lastFrame().height, MAX.height);
  assert.ok(!t.lastFrame().texts.includes('Terminal'));
});

test('a session repaint scheduled before the swap does not paint over the list', async () => {
  const t = hubShowingSession();
  t.input('double-click');
  t.clients[1].statusText = 'Reconnecting...';
  t.clients[1].listeners.state.forEach((listener) => listener(t.clients[1].state()));
  t.answerHeight(MIN);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(t.lastFrame().height, MIN.height);
  assert.ok(t.lastFrame().texts.includes('Terminal'));
});

test('closing the window while the shell has not answered drops the change', () => {
  const t = hubShowingList();
  t.input('click');
  t.send({ type: 'close-window', windowId: HUB });
  t.answerHeight(MAX);
  assert.equal(t.clients.length, 1, 'no view connection started');
});

test('closing the window while it shows a session stops that session', () => {
  const t = hubShowingSession();
  t.send({ type: 'close-window', windowId: HUB });
  assert.equal(t.clients[1].stopped, true);
});

test('a later resize of a session in place reconnects at the new grid, and the list then gets its own size', () => {
  const t = hubShowingSession();
  t.answerHeight(bordered(552, 400));
  assert.equal(t.clients[1].stopped, false);
  assert.deepEqual(t.clients[1].viewport, [92, 33]);
  t.input('double-click');
  t.answerHeight(bordered(552, 240));
  assert.equal(t.lastFrame().height, 240);
});

test('the list lays out inside the padding of its window\'s bordered edges, and follows a change in them', async () => {
  const t = terminal();
  t.openWindow(HUB, MIN);
  // The title lines up with the rows' text: 6px inside their boxes, which start at the left padding.
  assert.deepEqual(t.textAt('Terminal'), [8 + 6, 8 + 2]);
  assert.deepEqual(t.textAt('Connected.'), [8 + 6 + 'Terminal'.length * 6 + 16, 8 + 2]);
  // The window menu's stack gets the whole viewport, for the pages it shows.
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(t.menus[0].options.size), plain(MIN));

  // Same size, nothing bordering it any more (Border: None): a repaint with no padding.
  const painted = t.frames.length;
  t.send({ type: 'resize-window', windowId: HUB, viewport: unbordered(552, 260) });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(t.frames.length, painted + 1);
  assert.deepEqual(t.textAt('Terminal'), [6, 2]);
  assert.deepEqual(plain(t.menus[0].options.size), plain(unbordered(552, 260)));
});

test('a session keeps its connection and grid when only its window\'s edges change', async () => {
  const t = hubShowingSession();
  const painted = t.frames.length;
  t.send({ type: 'resize-window', windowId: HUB, viewport: unbordered(552, 452) });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(t.clients[1].stopped, false);
  assert.equal(t.clients[1].viewport, undefined, 'no new grid negotiated');
  assert.equal(t.clients.length, 2);
  assert.equal(t.frames.length, painted);

  // Back in the list, the hub takes the padding the shell answers with.
  t.input('double-click');
  t.answerHeight(unbordered(552, 260));
  assert.deepEqual(t.textAt('Terminal'), [6, 2]);
});

test('the shell host resizes the surface before answering with the new viewport', async () => {
  const worker = { posted: [], postMessage(message) { this.posted.push(message); } };
  const surfaces = [];
  const windows = [];
  let renders = 0;
  let foreground;
  const load = loader({ global: { isIOS: false }, setTimeout, clearTimeout, Promise }, {
    '../../graphics/image': {},
    './chrome-layer': { windowIcon() {} },
    '../../assistant/tool-registry': { toolRegistry: { removeAppTools() {} } },
    './geometry': { appViewport: (mode) => (mode === 'max' ? MAX : MIN), setAppImmersive: () => false },
    '../../native/frame-timings': {},
    './worker-state': {},
    './shell': { shell: {
      registerWindow: (window) => windows.push(window),
      getWindows: () => windows,
      foregroundWindow: () => foreground,
      isWindowFocused: () => true,
    } },
  });
  const { WorkerAppHost } = load('app/ui/shell/worker-window.ts');
  let finishConfigure = () => {};
  const host = new WorkerAppHost({
    appId: 'terminal', worker,
    configureSurface: (surfaceId, visible, heightMode) => {
      surfaces.push({ surfaceId, visible, heightMode });
      return heightMode === 'min' ? Promise.resolve() : new Promise((resolve) => { finishConfigure = resolve; });
    },
    requestShellRender: () => { renders++; },
    removeSurface() {},
  });
  worker.onmessage({ data: { type: 'worker-ready' } });
  const window = host.openWindow({ windowId: HUB, title: 'Terminal', iconLetter: 'T' });
  foreground = window;
  await tick();
  worker.posted.length = 0;
  renders = 0;

  worker.onmessage({ data: { type: 'set-height-mode', windowId: HUB, heightMode: 'max' } });
  assert.equal(window.heightMode, 'max', 'the chrome reads the band from here');
  const configured = surfaces[surfaces.length - 1];
  assert.equal(configured.heightMode, 'max');
  assert.equal(configured.visible(), true, 'asked late: the window may have lost the foreground');
  foreground = undefined;
  assert.equal(configured.visible(), false);
  foreground = window;
  await tick();
  assert.deepEqual(worker.posted, [], 'no answer before the surface is ready');

  finishConfigure();
  await tick();
  assert.deepEqual(worker.posted.map((message) => [message.type, message.viewport]), [['resize-window', MAX]]);
  assert.equal(renders, 1);

  // Any later relayout (a switcher height change) keeps the new band.
  worker.posted.length = 0;
  window.relayout();
  assert.deepEqual(worker.posted.map((message) => message.viewport), [MAX]);

  // Unchanged band: still answered, so the worker can always wait on it.
  worker.posted.length = 0;
  worker.onmessage({ data: { type: 'set-height-mode', windowId: HUB, heightMode: 'min' } });
  await tick();
  worker.onmessage({ data: { type: 'set-height-mode', windowId: HUB, heightMode: 'min' } });
  await tick();
  assert.deepEqual(worker.posted.map((message) => message.viewport), [MIN, MIN]);

  // A closed window is not touched again.
  window.close();
  const count = surfaces.length;
  worker.onmessage({ data: { type: 'set-height-mode', windowId: HUB, heightMode: 'max' } });
  await tick();
  assert.equal(surfaces.length, count);
});

// ---- the Claude button (tmux hosts) ----

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const emitState = (client) => client.listeners.state.forEach((listener) => listener(client.state()));
/** What the window at `index` in opening order does with a held button. */
const voiceOf = (t, index) => t.menus[index].options.longPressVoice();

test('the Claude button is the first row: one tap starts one session and lands in it, ready to talk', async () => {
  const launches = [];
  let launched;
  const t = terminal({ tmux: true, launchSession: (what) => { launches.push(what); return new Promise((resolve) => { launched = resolve; }); } });
  t.openWindow(HUB, MIN);
  assert.ok(t.lastFrame().texts.includes('[Claude]'), 'and selected');
  t.input('click');
  t.input('click');
  t.input('scroll-down');
  await settle();
  assert.deepEqual(launches, ['Claude'], 'a second tap meanwhile starts nothing');
  assert.ok(t.lastFrame().texts.includes('Starting Claude...'), 'it says so until it has, whatever is done meanwhile');
  launched('%7');
  await settle();
  t.answerHeight(MAX);
  assert.deepEqual(t.repliesOf('open-window-request'), [], 'no window is added');
  assert.equal(t.clients[1].attached, '%7');
  assert.equal(voiceOf(t, t.menus.length - 1), 'send', 'before the host has listed the session');
  t.input('swipe-left');
  t.answerHeight(MIN);
  assert.ok(t.lastFrame().texts.includes('Terminal'), 'back is the list');
  assert.ok(!t.lastFrame().texts.includes('Starting Claude...'));
});

test('the Claude button asks which computer, says how each is, and goes back to a Claude already running there', async () => {
  const t = terminal({ tmux: true, hosts: { mac: ['zsh'], linux: ['claude old', 'fish', 'claude new'], mini: [] }, launchSession: () => Promise.resolve('%7') });
  t.openWindow(HUB, MIN);
  t.clients[2].phase = 'failed'; emitState(t.clients[2]);
  t.input('click');
  assert.deepEqual(t.menuLabels(), ['mac', 'linux  (running)', 'mini  (failed)'], 'one that is off can be picked too');
  await t.pick('linux  (running)');
  t.answerHeight(MAX);
  assert.deepEqual(t.launchedOn, []);
  assert.equal(t.clients[3].attached, 'claude new', 'the one last heard from');
  t.input('double-click');
  t.answerHeight(MIN);
  highlight(t, 'Claude');
  t.input('click');
  await t.pick('mac');
  assert.deepEqual(t.launchedOn, ['mac']);
});

test('Cloud sessions, under Claude, starts its own helper and not another Claude', async () => {
  const launches = [];
  let launched;
  const t = terminal({ tmux: true, launchSession: (what) => { launches.push(what); return new Promise((resolve) => { launched = resolve; }); } });
  t.openWindow(HUB, MIN);
  highlight(t, 'Cloud sessions');
  t.input('click');
  t.input('click');
  await settle();
  assert.deepEqual(launches, ['Cloud'], 'a second tap meanwhile starts nothing');
  assert.ok(t.lastFrame().texts.includes('Starting Cloud sessions...'));
  launched('%9');
  await settle();
  t.answerHeight(MAX);
  assert.equal(t.clients[1].attached, '%9');
  assert.equal(voiceOf(t, t.menus.length - 1), 'send', 'ready to talk');
});

test('picking another computer while the first is being connected gives up on the first', async () => {
  const t = terminal({ tmux: true, hosts: { mac: [], mini: [] }, launchSession: () => Promise.resolve('%7') });
  t.openWindow(HUB, MIN);
  t.clients[0].phase = 'connecting'; emitState(t.clients[0]);
  t.input('click');
  await t.pick('mac  (connecting)');
  t.input('click');
  await t.pick('mini');
  t.clients[0].phase = 'connected'; emitState(t.clients[0]);
  await settle();
  assert.deepEqual(t.launchedOn, ['mini']);
});

test('the Claude button connects first when the host is not up yet, then starts once', async () => {
  const launches = [];
  const t = terminal({ tmux: true, launchSession: (what) => { launches.push(what); return Promise.resolve('%7'); } });
  t.openWindow(HUB, MIN);
  const control = t.clients[0];
  control.phase = 'connecting'; emitState(control);
  t.input('click');
  await settle();
  assert.deepEqual(launches, []);
  assert.ok(t.lastFrame().texts.includes('Connecting to c1...'), t.lastFrame().texts.join('|'));
  control.phase = 'connected'; emitState(control); emitState(control);
  await settle();
  assert.deepEqual(launches, ['Claude']);
  assert.equal(t.repliesOf('set-height-mode').length, 1);
});

test('a host the Claude button cannot reach, or that cannot start it, says so and leaves nothing pending', async () => {
  const launches = [];
  const t = terminal({ tmux: true, sessions: [], launchSession: (what) => { launches.push(what); return Promise.reject(new Error('no tmux')); } });
  t.openWindow(HUB, MIN);
  const control = t.clients[0];
  control.phase = 'connecting'; emitState(control);
  t.input('click');
  control.phase = 'failed'; control.statusText = 'Timed out.'; emitState(control);
  await settle();
  assert.match(t.lastFrame().texts.join(' '), /Can't reach c1\. Timed out\./);
  t.input('scroll-down');
  assert.match(t.lastFrame().texts.join(' '), /Can't reach c1\./, 'a stray move does not take the reason away');
  control.phase = 'connected'; emitState(control);
  await settle();
  assert.deepEqual(launches, [], 'connecting later on its own starts nothing');
  t.input('click');
  await settle();
  assert.match(t.lastFrame().texts.join(' '), /Could not start Claude\. (Error: )?no tmux/);
  t.input('click');
  await settle();
  assert.equal(launches.length, 2, 'it can be tried again');
});

test('closing Terminal while the Claude button waits for its host calls the start off', async () => {
  const launches = [];
  const t = terminal({ tmux: true, launchSession: (what) => { launches.push(what); return Promise.resolve('%7'); } });
  t.openWindow(HUB, MIN);
  const control = t.clients[0];
  control.phase = 'connecting'; emitState(control);
  t.input('click');
  t.send({ type: 'close-window', windowId: HUB });
  control.phase = 'connected'; emitState(control);
  await settle();
  assert.deepEqual(launches, []);
});

test('a g2mirror host has no Claude button', () => {
  const t = terminal();
  t.openWindow(HUB, MIN);
  assert.ok(!t.lastFrame().texts.some((text) => text.includes('Claude')));
});

test('holding the button talks to a session: Claude Code gets the words at once, others after a look', () => {
  for (const [title, voice] of [['claude', 'send'], ['vim', 'review']]) {
    const t = terminal({ tmux: true, sessions: [title] });
    t.openWindow(HUB, MIN);
    assert.equal(voiceOf(t, 0), null, 'the list has nothing to talk to');
    openComputer(t, 'c1');
    highlight(t, title);
    t.input('click');
    t.answerHeight(MAX);
    assert.equal(voiceOf(t, t.menus.length - 1), voice);
    t.clients[1].stopped = true;
    assert.equal(voiceOf(t, t.menus.length - 1), null, 'nor has a session that lost its connection');
  }
});

test('the session menu sends the keys a program\'s own menus need', async () => {
  const t = hubShowingSession();
  for (const [label, bytes] of [['Send <Enter>', '\r'], ['Send <Down>', '\u001b[B'], ['Send <Up>', '\u001b[A'], ['Send <Esc>', '\u001b']]) {
    t.openMenu();
    const menu = t.menus.find((candidate) => candidate.isOpen());
    await menu.opened.find((item) => item.label === label).onSelect({ stack: { pop: () => { menu.opened = null; } } });
    assert.equal(t.clients[1].sent.at(-1), bytes, label);
  }
});

const listing = (t) => t.clients[0].listeners.state.forEach((listener) => listener(t.clients[0].state()));
/** Goes through the list from its top until its highlighted row starts with `label`. */
function highlight(t, label) {
  for (let i = 0; i < 20 && !t.lastFrame().texts.includes('[Claude]'); i++) t.input('scroll-up');
  for (let i = 0; i < 20 && !t.lastFrame().texts.some((text) => text.startsWith(`[${label}`)); i++) t.input('scroll-down');
  assert.ok(t.lastFrame().texts.some((text) => text.startsWith(`[${label}`)), t.lastFrame().texts.join('|'));
}

/** From the list of computers to the page of one. */
function openComputer(t, name) {
  highlight(t, name);
  t.input('click');
  assert.equal(t.lastFrame().texts[0], name, 'titled with its name');
}
/** The rows on show, without the title and status line. */
const rowsOf = (t) => Array.from(t.lastFrame().texts.slice(2), (text) => text.replace(/^\[(.*)\]$/, '$1'));

test('sessions are listed only on the page of the computer they run on', () => {
  const t = terminal({ tmux: true, hosts: { mac: ['zsh'], linux: ['fish', 'top'], mini: [] } });
  t.openWindow(HUB, MIN);
  const all = () => t.lastFrame().texts.join('|');
  assert.doesNotMatch(all(), /zsh|fish|top/);
  assert.match(all(), /mac\|1 session\|.*linux\|2 sessions\|.*mini\|/);
  openComputer(t, 'linux');
  assert.match(all(), /fish/);
  assert.match(all(), /top/);
  assert.doesNotMatch(all(), /zsh/);
  t.input('double-click');
  assert.deepEqual(t.repliesOf('yield-focus'), [], 'back is the list of computers first');
  assert.ok(t.lastFrame().texts.includes('[linux]'), 'on the one just left');
  t.input('swipe-right');
  assert.equal(t.lastFrame().texts[0], 'linux', 'a hand goes in to the right');
  t.input('swipe-left');
  t.input('swipe-left');
  assert.equal(t.repliesOf('yield-focus').length, 1);
});

test('a computer that goes away while its page is up says so, and its sessions come back with it', () => {
  const t = terminal({ tmux: true, sessions: ['vim'] });
  t.openWindow(HUB, MIN);
  openComputer(t, 'c1');
  t.clients[0].phase = 'failed'; emitState(t.clients[0]);
  t.input('scroll-down');
  assert.doesNotMatch(t.lastFrame().texts.join('|'), /vim|Shell/);
  assert.match(t.lastFrame().texts.join('|'), /failed/);
  t.clients[0].phase = 'connected'; emitState(t.clients[0]);
  t.input('scroll-down');
  assert.match(t.lastFrame().texts.join('|'), /vim/);
});

test('a computer opens its page, with Claude first and a shell only when asked for', async () => {
  const launches = [];
  const t = terminal({ tmux: true, sessions: ['claude', 'vim'], launchSession: (what) => { launches.push(what); return Promise.resolve('%9'); } });
  t.openWindow(HUB, MIN);
  openComputer(t, 'c1');
  assert.deepEqual(launches, [], 'nothing starts by picking the computer');
  assert.deepEqual(rowsOf(t).slice(0, 5), ['Claude', 'New Claude', 'Shell', 'claude', 'vim'], 'its sessions follow');
  highlight(t, 'New Claude');
  t.input('click');
  await settle();
  assert.deepEqual(launches, ['Claude'], 'though one is running');
  t.answerHeight(MAX);
  t.input('double-click');
  t.answerHeight(MIN);
  assert.equal(t.lastFrame().texts[0], 'c1', 'back on its page');
  highlight(t, 'Shell');
  t.input('click');
  await settle();
  t.answerHeight(MAX);
  assert.deepEqual(launches, ['Claude', 'shell']);
  assert.deepEqual(t.repliesOf('open-window-request'), []);
});

test('with a hand alone: End all ends a computer\'s sessions after one question, and only that computer\'s', async () => {
  const t = terminal({ tmux: true, hosts: { mac: ['zsh'], linux: ['fish', 'claude', 'top'] } });
  t.openWindow(HUB, MIN);
  for (let i = 0; i < 20 && !t.lastFrame().texts.includes('[linux]'); i++) t.input('swipe-down');
  t.input('swipe-right');
  for (let i = 0; i < 20 && !t.lastFrame().texts.includes('[End sessions]'); i++) t.input('swipe-down');
  t.input('swipe-right');
  await t.pick('End all 3');
  assert.equal(t.menuTitle(), 'End all 3?');
  assert.deepEqual(t.ended, []);
  t.input('double-click');
  assert.deepEqual(t.ended, [], 'going back ends nothing');
  await t.pick('End all 3');
  await t.pick('End');
  assert.deepEqual([...t.ended].sort(), ['claude', 'fish', 'top']);
  assert.ok(!t.lastFrame().texts.some((text) => /fish|top|End sessions/.test(text)), 'gone at once');
});

test('a session that could not be ended comes back with the reason, and the others still end', async () => {
  const t = terminal({ tmux: true, sessions: ['vim', 'top', 'htop'], unendable: 'top' });
  t.openWindow(HUB, MIN);
  openComputer(t, 'c1');
  highlight(t, 'End sessions');
  t.input('click');
  await t.pick('End all 3');
  await t.pick('End');
  await settle();
  assert.deepEqual(t.ended, ['vim', 'htop']);
  assert.ok(t.lastFrame().texts.includes('top'));
  assert.match(t.lastFrame().texts.join(' '), /Could not end the session: (Error: )?no channel/);
});

test('one session is ended from its computer, from its row and from within', async () => {
  const t = terminal({ tmux: true, sessions: ['vim', 'top', 'htop'] });
  t.openWindow(HUB, MIN);
  openComputer(t, 'c1');
  highlight(t, 'End sessions');
  t.input('click');
  assert.deepEqual(t.menuLabels(), ['vim', 'top', 'htop', 'End all 3']);
  await t.pick('top');
  assert.equal(t.menuTitle(), 'top?');
  await t.pick('End');
  assert.deepEqual(t.ended, ['top']);

  highlight(t, 'htop');
  t.input('swipe-right');
  assert.equal(t.menuTitle(), 'htop');
  await t.pick('End session');
  await t.pick('End');
  assert.deepEqual(t.ended, ['top', 'htop']);

  highlight(t, 'vim');
  t.input('click');
  t.answerHeight(MAX);
  t.input('swipe-right');
  await t.pick('End session');
  await t.pick('End');
  assert.deepEqual(t.ended, ['top', 'htop', 'vim']);
  t.answerHeight(MIN);
  assert.equal(t.lastFrame().texts[0], 'c1', 'back on its computer');
});

test('a tilt to the right only ever opens what a row has inside', async () => {
  const launches = [];
  const t = terminal({ tmux: true, launchSession: (what) => { launches.push(what); return Promise.resolve('%9'); } });
  t.openWindow(HUB, MIN);
  const directions = () => t.menus.at(-1).options.takesDirections();
  assert.equal(directions(), true);
  t.input('swipe-right'); // on the Claude button, which starts one at once with a single computer
  highlight(t, 'Manage Connections');
  t.input('swipe-right');
  await settle();
  assert.deepEqual(launches, []);
  assert.ok(t.lastFrame().texts.includes('Terminal'));
  t.input('click');
  assert.equal(directions(), false, 'elsewhere right would press what is there');
});

test('a session that ended closes its view by itself; one not listed yet, or on a host that cannot say, stays', async () => {
  const t = terminal({ tmux: true, launchSession: () => Promise.resolve('%9') });
  t.openWindow(HUB, MIN);
  openComputer(t, 'c1');
  highlight(t, 'vim');
  t.openMenu();
  await t.pick('Open in new window');
  const { windowId } = t.repliesOf('open-window-request')[0];
  t.openWindow(windowId, MAX);
  highlight(t, 'top');
  t.input('click');
  t.answerHeight(MAX);
  t.clearReplies();
  t.sessions.splice(0);
  listing(t);
  assert.deepEqual(t.repliesOf('close-window-request').map((reply) => reply.windowId), [windowId]);
  t.answerHeight(MIN);
  assert.equal(t.lastFrame().texts[0], 'c1');

  highlight(t, 'Claude');
  t.input('click');
  await settle();
  t.answerHeight(MAX);
  t.clearReplies();
  listing(t);
  assert.deepEqual(t.repliesOf('set-height-mode'), []);

  const other = hubShowingSession();
  other.sessions.splice(0);
  listing(other);
  assert.deepEqual(other.repliesOf('set-height-mode'), []);
});

test('a host that cannot end sessions offers nothing to', () => {
  const t = hubShowingList();
  t.openMenu();
  assert.ok(!t.menuLabels().includes('End session'));
});

const QUESTION = '\x1b[?25lRun it?\r\n❯ 1. Yes\r\n  2. No\r\nEsc to cancel';
// The program's redraw with the second choice highlighted.
const MOVED = '\x1b[2;1H \x1b[3;1H❯\x1b[4;14H';
const UP = '\x1b[A', DOWN = '\x1b[B';
// Longer than the terminal's renders are put off to be drawn together.
const drawn = () => new Promise((resolve) => setTimeout(resolve, 60));

/** A session on a real emulator, small enough for its question to fill the screen. */
function askingSession(size = bordered(120, 60)) {
  const t = terminal({ realEmulator: true });
  t.openWindow(HUB, MIN);
  t.input('click');
  t.answerHeight(size);
  const view = t.clients[1];
  return {
    ...t, view,
    write: (text) => view.terminalData(Buffer.from(text), 'output'),
    /** A tap made this long from now: a question is answered once it was on the glasses for a second. */
    tap: (inMs = 1000) => t.input('click', HUB, Date.now() + inMs),
    show: async (text) => { view.terminalData(Buffer.from(text), 'snapshot'); view.snapshot(0, 0); await drawn(); },
  };
}

test('moving and tapping answer a question on the screen, and scroll otherwise', async () => {
  const t = askingSession();
  await t.show(QUESTION);
  t.input('scroll-down');
  t.input('scroll-up');
  t.tap();
  assert.deepEqual(t.view.sent, [DOWN, UP, '\r']);
  await t.show(`${QUESTION}\x1b[?1h`);
  t.input('scroll-down');
  assert.equal(t.view.sent.at(-1), '\x1bOB', 'application cursor keys');
  await t.show('$ make\r\nok\r\n$ ');
  t.input('scroll-up');
  t.tap();
  assert.equal(t.view.sent.length, 4);
  assert.equal(t.repliesOf('start-voice-input').length, 1, 'a tap talks again');
});

test('moving and then tapping picks the choice whose highlight was shown', async () => {
  const t = askingSession();
  await t.show(QUESTION);
  t.input('scroll-down');
  t.tap();
  assert.deepEqual(t.view.sent, [DOWN], 'the highlight has not moved yet');
  t.write(MOVED);
  t.tap();
  await tick();
  assert.deepEqual(t.view.sent, [DOWN], 'it moved, but no frame shows it');
  await drawn();
  t.tap();
  assert.deepEqual(t.view.sent, [DOWN, '\r']);
  t.tap();
  t.input('scroll-up');
  assert.deepEqual(t.view.sent, [DOWN, '\r'], 'answered, and not redrawn yet');
});

test('a tap after a move that did nothing works again a moment later', async () => {
  const t = askingSession();
  await t.show(QUESTION);
  t.input('scroll-up');
  t.tap();
  assert.deepEqual(t.view.sent, [UP]);
  await new Promise((resolve) => setTimeout(resolve, 1050));
  t.tap();
  assert.deepEqual(t.view.sent, [UP, '\r']);
});

test('a tap never answers a question that was not shown', async () => {
  const t = askingSession();
  await t.show(QUESTION);
  t.write('\x1b[HWipe it?');
  t.tap();
  await tick();
  assert.deepEqual(t.view.sent, [], 'replaced by output still being parsed');
  await drawn();
  t.tap();
  assert.deepEqual(t.view.sent, ['\r'], 'shown');
});

test('gestures never reach a shell that a question left behind, or that only prints one', async () => {
  const t = askingSession();
  await t.show(QUESTION);
  t.write('\r\n❯ \x1b[?25h');
  t.input('scroll-up');
  t.tap();
  await drawn();
  // The same words are only text while the cursor shows.
  for (const text of [QUESTION.replace('\x1b[?25l', ''), `${QUESTION}\x1b[!p`, `${QUESTION}\x1b[?25h`]) {
    await t.show(text);
    t.tap();
    t.input('scroll-down');
  }
  assert.deepEqual(t.view.sent, []);
});

test('a tap does not reach a session closed before its output was parsed', async () => {
  const t = askingSession();
  await t.show(QUESTION);
  t.write('\x1b[?25l');
  t.tap();
  t.send({ type: 'close-window', windowId: HUB });
  await tick();
  assert.deepEqual(t.view.sent, []);
});

test('a tap answers only a question that has been on the glasses for a second', async () => {
  const question = (command, highlighted = 1) => `\x1b[?25l\x1b[2J\x1b[H✻ Working\r\n${'─'.repeat(20)}\r\n   ${command}\r\n Proceed?\r\n`
    + ` ${highlighted === 1 ? '❯' : ' '} 1. Yes\r\n ${highlighted === 2 ? '❯' : ' '} 2. No\r\n Esc to cancel`;
  const t = askingSession(bordered(300, 160));
  const tapAfter = (ms) => { t.tap(ms); return t.view.sent.splice(0); };
  await t.show(question('touch first.txt'));
  assert.deepEqual(tapAfter(300), [], 'just shown');
  assert.deepEqual(tapAfter(1000), ['\r']);
  // The program asks the next thing within a few milliseconds; the second tap was meant for the first.
  await t.show(question('rm -rf build'));
  for (const ms of [50, 233, 900]) assert.deepEqual(tapAfter(ms), [], `${ms} ms after the first tap`);
  assert.deepEqual(tapAfter(1000), ['\r']);
  assert.equal(t.repliesOf('start-voice-input').length, 0, 'an early tap does nothing at all');

  // Moving the pointer, or something else moving above the question, does not start the second over.
  await t.show(question('make'));
  const shownAt = Date.now();
  await t.show(question('make', 2).replace('✻', '✶'));
  t.input('click', HUB, shownAt + 1005);
  assert.deepEqual(t.view.sent.splice(0), ['\r']);
});

test('a question behind the menu has not been read', async () => {
  const t = askingSession();
  t.openMenu();
  await t.show(QUESTION);
  t.closeMenu();
  t.tap(5000);
  assert.deepEqual(t.view.sent, []);
});

test('Claude Code asks for permission until its risks were read and taken', async () => {
  const t = terminal({ tmux: true, sessions: [], launchSession: () => Promise.reject(new Error('stand-in')) });
  t.openWindow(HUB, MIN);
  const start = async () => { highlight(t, 'Claude'); t.input('click'); await settle(); return t.claudeOptions.at(-1); };
  assert.deepEqual(await start(), { skipPermissions: false });
  const turnOn = async () => {
    t.openMenu();
    await t.pick('Settings');
    await t.pick('skip');
    assert.match(t.lastFrame().texts.join(' '), /without asking first/);
  };
  await turnOn();
  t.input('double-click');
  assert.equal(t.skipPermissions.value, false, 'cancelled');
  await turnOn();
  t.input('click');
  assert.equal(t.skipPermissions.value, true);
  assert.deepEqual(await start(), { skipPermissions: true });
});
