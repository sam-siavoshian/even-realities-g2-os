const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Run the worker's actual hub session-list builder with its collaborators stubbed.
function hub({ presets = [], kind } = {}) {
  const file = 'app/apps/terminal/terminal-app.worker.ts';
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ts.ScriptTarget.Latest, true);
  const functions = new Set(['hubSessionItems', 'disconnectedHostAction', 'sshIssueAction', 'isControlConnected', 'controlStatusWord', 'orderedSessions', 'recencyKey', 'sessionLabel', 'claudeHosts', 'connectedControls', 'shownComputer', 'sessionItem', 'sessionCount']);
  const selected = source.statements.filter((s) => ts.isFunctionDeclaration(s) && functions.has(s.name?.text));
  const connected = [], fixes = [];
  const context = {
    CLAUDE_KINDS: { cloud: { label: 'Cloud sessions' } },
    controls: new Map(), sessionRecency: new Map(), endingSessions: new Set(),
    launchPresetNames: () => presets,
    connectionDisplayName: (config) => config.name,
    clientOptionsFor: (config) => (config.url === 'bad' ? null : { kind }),
    isSessionActive: () => false, viewGlyphForSocket: () => null, viewWindowIdForSocket: () => null,
    openSshIssuePage: (_window, control) => fixes.push(control.config.name),
    connectControl: (control) => connected.push(control.config.name),
  };
  vm.runInNewContext(ts.transpileModule(selected.map((s) => s.getText(source)).join('\n'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  const window = { mode: 'sessions', computerId: null, sessionOrder: [] };
  return {
    connected, fixes,
    add(name, { enabled = true, phase = null, sessions = [], retrying = false, url = 'ok', issue = null, status, retryable } = {}) {
      context.controls.set(name, {
        config: { id: name, name, url, enabled },
        sshIssue: issue,
        state: phase && { phase, status, retryable, sessions: sessions.map((title) => ({ socket: title, title, command: title })) },
        reconnectTimer: retrying ? 1 : null,
      });
    },
    items: () => context.hubSessionItems(window).slice(0, -2), // before Manage Connections + Settings
  };
}

// Array.from: the items are arrays from the vm realm.
const rows = (items) => Array.from(items, (item) =>
  `${item.host ? '# ' : ''}${item.label}${item.detail ? `: ${item.detail}` : ''}${item.onSelect ? '' : ' [x]'}`);

test('every configured host gets one row in stored order, whatever its state', () => {
  const h = hub();
  h.add('alpha', { phase: 'connecting' });
  h.add('beta', { phase: 'connected', sessions: ['vim'] });
  h.add('gamma', { phase: 'failed', retrying: true });
  h.add('delta', { enabled: false });
  h.add('epsilon', { url: 'bad' });
  assert.deepEqual(rows(h.items()), [
    '# alpha: connecting',
    '# beta [x]',
    'vim',
    '# gamma: retrying',
    '# delta: off',
    '# epsilon: bad connection string [x]',
  ]);
  for (const name of ['gamma', 'delta']) h.items().find((item) => item.label === name).onSelect();
  assert.deepEqual(h.connected, ['gamma', 'delta']);
});

test('a lone host still shows its row; connected hosts launch when presets exist', () => {
  const h = hub({ presets: ['shell'] });
  h.add('solo', { phase: 'connected' });
  assert.deepEqual(rows(h.items()), ['# solo', '(no live sessions; run g2mirror <command>)']);
  const lone = hub();
  lone.add('solo', { phase: 'connecting' });
  assert.deepEqual(rows(lone.items()), ['# solo: connecting'], 'keeps the highlight of the tap that connected it');
  lone.items()[0].onSelect();
  assert.deepEqual(lone.connected, []);
});

test('a tap on a host that needs the user opens what it needs', () => {
  const h = hub({ kind: 'tmux' });
  h.add('new', { phase: 'failed', issue: { kind: 'hostkey-unknown' } });
  h.add('locked', { phase: 'failed', issue: { kind: 'auth', passwordAllowed: true } });
  h.add('bare', { phase: 'failed', retryable: false, status: 'tmux is not installed.' });
  h.add('idle', { phase: 'connected' });
  h.add('busy', { phase: 'connected', sessions: ['vim', 'top'] });
  const items = h.items();
  assert.deepEqual(rows(items), ['Claude', 'Cloud sessions', '# new: Verify host key...', '# locked: Enter password...', '# bare: tmux is not installed.', '# idle', '# busy: 2 sessions']);
  for (const item of items.slice(2, 5)) item.onSelect();
  assert.deepEqual(h.fixes, ['new', 'locked']);
  assert.deepEqual(h.connected, ['bare'], 'one the user can only fix on the host is tried again');
});
