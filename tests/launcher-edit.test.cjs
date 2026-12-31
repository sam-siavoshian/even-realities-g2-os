const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');

const app = (appId, label = appId[0].toUpperCase() + appId.slice(1), rest = {}) => ({ appId, label, icon: 'file', ...rest });
const APPS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'settings'].map((id) => app(id));
const LETTERS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Settings'];
const FOLDERS = 'launcher.folders', ORDER = 'launcher.order', REMOVED = 'launcher.removedApps';

/** The launcher with nothing in a folder, unless `folders` says otherwise. */
function launcher({ folders = {}, order, removed, apps = APPS, ...options } = {}) {
  const env = shellEnv({ apps, settings: {
    [FOLDERS]: JSON.stringify(folders),
    ...(order ? { [ORDER]: JSON.stringify(order) } : {}), ...(removed ? { [REMOVED]: JSON.stringify(removed) } : {}),
  }, ...options });
  const layer = env.launcherLayer;
  let stack = null;
  const { paint } = layer;
  layer.paint = (ctx) => { stack = ctx.stack; return paint.call(layer, ctx); };
  env.launcher.requestRender();
  /** Input from one device; `via` is how that device moves by one, by a row, chooses and goes back. */
  const input = async (source, ...types) => {
    for (const type of types) {
      await env.shell.receiveInput(env.makeInputEvent({ type, source }));
      // An input can leave a paint for later.
      env.launcher.requestRender();
    }
  };
  const watch = (...types) => input('watch', ...types), ring = (...types) => input('ring', ...types);
  const cells = () => layer.entries().filter((entry) => entry.kind !== 'control').map((entry) => entry.label);
  const controls = () => layer.entries().filter((entry) => entry.kind === 'control');
  const rows = () => stack.top.items.map((item) => item.label);
  /** Put the selection on a cell, as the steps there would. */
  const goTo = (label) => {
    const index = layer.entries().findIndex((entry) => entry.label === label);
    assert.ok(index >= 0, `${label} is in ${layer.entries().map((entry) => entry.label)}`);
    layer.grid.mode = 'item';
    layer.grid.selectIndex(index);
  };
  const tap = async (label, source = 'watch') => { goTo(label); await input(source, 'click'); };
  const pick = async (label, source = 'watch') => {
    const index = rows().indexOf(label);
    assert.ok(index >= 0, `${label} is in ${rows()}`);
    stack.top.selectItem(index);
    await input(source, 'click');
  };
  const stored = (key) => { const raw = env.values.get(key); return raw ? JSON.parse(raw) : undefined; };
  return { ...env, layer, stack: () => stack, input, watch, ring, cells, controls, rows, goTo, tap, pick, stored,
    selected: () => layer.grid.selectedItem?.label, isAtGrid: () => stack.isAtBase(),
    edit: () => tap('Edit'), edits: () => layer.isEditing };
}

/** How each device moves what it carries by one place, puts it down and cancels. */
const DEVICES = [
  { source: 'ring', next: 'scroll-down', previous: 'scroll-up' },
  { source: 'right-arm', next: 'scroll-down', previous: 'scroll-up' },
  { source: 'left-arm', next: 'scroll-down', previous: 'scroll-up' },
  { source: 'watch', next: 'swipe-right', previous: 'swipe-left' },
  { source: 'watch', next: 'scroll-down', previous: 'scroll-up' },
];

test('Edit is the last cell of every grid, and turns it into one with a row of controls first', async () => {
  const env = launcher({ folders: { alpha: 'Work' } });
  assert.deepEqual(env.layer.entries().map((entry) => entry.label), [...LETTERS.slice(1), 'Work', 'Edit']);
  await env.edit();
  assert.deepEqual(env.controls().map((control) => control.label), ['Done', 'New folder', 'Add apps', 'Undo', 'A to Z']);
  assert.deepEqual(env.controls().map((control) => !control.disabled), [true, true, false, false, false]);
  assert.equal(env.selected(), 'Bravo', 'on the first app');
  await env.tap('Work');
  await env.pick('Open');
  assert.deepEqual(env.controls().map((control) => control.label), ['Done', 'Rename', 'Add apps', 'Undo', 'Ungroup']);
  assert.deepEqual(env.cells(), ['Alpha']);
  assert.equal(env.selected(), 'Alpha');
  await env.watch('double-click');
  assert.ok(env.edits() && env.selected() === 'Work', 'back to the folder in the top grid');
  await env.watch('double-click');
  assert.ok(!env.edits());
  assert.equal(env.selected(), 'Work');
});

for (const { source, next, previous } of DEVICES) {
  test(`${source} (${next}): the whole way from the plain grid to a moved app`, async () => {
    const env = launcher();
    const step = (type, times = 1) => env.input(source, ...Array(times).fill(type));
    if (source === 'watch') {
      env.layer.onFocus(env.makeInputEvent({ type: 'click', source }));
      await env.input(source, ...Array(LETTERS.length).fill('scroll-down'), 'click');
    } else {
      // By row, then the one cell of the last row that has it.
      await step('scroll-down');
      await step('click');
      while (env.selected() !== 'Edit') await step('scroll-down');
      await step('click');
    }
    assert.ok(env.edits());
    env.goTo('Bravo');
    await step('click');
    assert.deepEqual(env.rows(), ['Move', 'Add to folder', 'Remove']);
    await step('click');
    assert.ok(env.isAtGrid());
    await step(next, 2);
    assert.deepEqual(env.cells().slice(0, 4), ['Alpha', 'Charlie', 'Delta', 'Bravo'], 'the others make room as it goes');
    assert.equal(env.values.get(ORDER), undefined, 'nothing is saved until it is put down');
    await step(previous);
    await step('click');
    assert.deepEqual(env.cells().slice(0, 4), ['Alpha', 'Charlie', 'Bravo', 'Delta']);
    assert.deepEqual(env.stored(ORDER).slice(0, 4), ['alpha', 'charlie', 'bravo', 'delta']);
    assert.equal(env.selected(), 'Bravo');
    // And back out with nothing moved.
    await step('click');
    await step('click');
    await step(next, 3);
    await step('double-click');
    assert.deepEqual(env.cells().slice(0, 4), ['Alpha', 'Charlie', 'Bravo', 'Delta'], 'cancelled');
    assert.equal(env.selected(), 'Bravo');
    assert.ok(env.edits());
  });

  test(`${source} (${next}): an app goes into a folder it is moved onto, or past it`, async () => {
    const env = launcher({ folders: { golf: 'Box' }, order: ['alpha', 'folder:Box', 'bravo'] });
    const step = (type, times = 1) => env.input(source, ...Array(times).fill(type));
    await env.edit();
    await env.tap('Alpha', source);
    await step('click');
    await step(next);
    assert.deepEqual(env.cells().slice(0, 3), ['Alpha', 'Box', 'Bravo'], 'over the folder nothing moves');
    assert.equal(env.selected(), 'Box');
    assert.equal(env.layer.header().title, 'Alpha to Box');
    await step(previous);
    assert.equal(env.selected(), 'Alpha', 'and back');
    assert.equal(env.layer.header().title, 'Move Alpha');
    await step(next, 2);
    assert.deepEqual(env.cells().slice(0, 3), ['Box', 'Alpha', 'Bravo'], 'on again goes past');
    await step(previous);
    await step('click');
    assert.deepEqual(env.cells().slice(0, 2), ['Box', 'Bravo']);
    assert.deepEqual(env.stored(FOLDERS), { golf: 'Box', alpha: 'Box' });
    assert.equal(env.selected(), 'Box');
  });
}

test('four ways: up and down go by rows, onto the last one where it is shorter, and the ends bounce', async () => {
  const env = launcher();
  await env.edit();
  await env.tap('Echo');
  await env.pick('Move');
  await env.watch('swipe-down');
  assert.equal(env.cells().indexOf('Echo'), 7, 'the last place of the shorter row');
  await env.watch('swipe-down', 'swipe-right');
  assert.equal(env.cells().indexOf('Echo'), 7);
  await env.watch('swipe-up');
  assert.equal(env.cells().indexOf('Echo'), 2);
  await env.watch('swipe-up', 'swipe-left', 'swipe-left', 'swipe-left', 'swipe-left');
  assert.equal(env.cells().indexOf('Echo'), 0, 'left stops at the first place instead of backing out');
  assert.ok(env.layer.carry);
  await env.watch('click');
  assert.deepEqual(env.cells().slice(0, 3), ['Echo', 'Alpha', 'Bravo']);
});

test('a folder is moved too, and never into another', async () => {
  const env = launcher({ folders: { alpha: 'One', bravo: 'Two' }, order: ['folder:One', 'folder:Two'] });
  await env.edit();
  await env.tap('One');
  assert.deepEqual(env.rows(), ['Open', 'Move', 'Rename', 'Add apps', 'Ungroup']);
  await env.pick('Move');
  await env.watch('swipe-right', 'click');
  assert.deepEqual(env.cells().slice(0, 2), ['Two', 'One']);
  assert.deepEqual(env.stored(FOLDERS), { alpha: 'One', bravo: 'Two' });
});

test('apps inside a folder have an order of their own', async () => {
  const env = launcher({ folders: { alpha: 'Box', bravo: 'Box', charlie: 'Box' } });
  await env.edit();
  await env.tap('Box');
  await env.pick('Open');
  await env.tap('Charlie');
  await env.pick('Move');
  await env.watch('swipe-left', 'swipe-left', 'click');
  assert.deepEqual(env.cells(), ['Charlie', 'Alpha', 'Bravo']);
  await env.watch('double-click');
  assert.deepEqual(env.cells(), ['Box', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Settings'], 'the top grid keeps its own');
});

test('a new folder from an app: the name that suits it is one tap away, then more apps can go in', async () => {
  const env = launcher({ apps: [...APPS, app('spotify'), app('music')] });
  await env.edit();
  await env.tap('Spotify');
  await env.pick('Add to folder');
  assert.deepEqual(env.rows(), ['New folder'], 'no folders yet');
  await env.pick('New folder');
  assert.equal(env.rows()[0], 'Media');
  assert.equal(env.rows().at(-1), 'Say a name');
  await env.watch('click');
  assert.deepEqual(env.rows().slice(0, 2), ['Spotify', 'Alpha'], 'its own apps first');
  await env.pick('Music');
  await env.watch('double-click');
  assert.deepEqual(env.stored(FOLDERS), { spotify: 'Media', music: 'Media' });
  assert.equal(env.selected(), 'Media');
  await env.tap('Undo');
  assert.deepEqual(env.stored(FOLDERS), {}, 'made and filled is one step');
  assert.ok(env.controls().find((control) => control.label === 'Undo').disabled);
});

test('a new folder from the controls is empty until apps are chosen, and vanishes if none are', async () => {
  const env = launcher({ folders: { golf: 'Games' } });
  await env.edit();
  await env.tap('New folder');
  assert.ok(!env.rows().includes('Games'), 'names in use are not offered');
  await env.pick('Work');
  await env.watch('double-click');
  assert.ok(!env.cells().includes('Work'));
  await env.tap('New folder');
  await env.pick('Work');
  assert.equal(env.rows().at(-1), 'Golf (Games)', 'apps of other folders come last');
  await env.pick('Alpha');
  await env.pick('Golf (Games)');
  assert.deepEqual(env.stored(FOLDERS), { golf: 'Work', alpha: 'Work' });
  await env.pick('Golf (Games)');
  assert.deepEqual(env.stored(FOLDERS), { golf: 'Games', alpha: 'Work' }, 'switched off, it goes back');
  await env.watch('double-click');
  assert.deepEqual(env.cells(), ['Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Games', 'Settings', 'Work']);
});

test('take out, other folder, and the last app out ends the folder', async () => {
  const env = launcher({ folders: { alpha: 'Box', bravo: 'Box', golf: 'Bag' } });
  await env.edit();
  await env.tap('Box');
  await env.pick('Open');
  await env.tap('Alpha');
  assert.deepEqual(env.rows(), ['Move', 'Take out', 'Other folder', 'Remove']);
  await env.pick('Other folder');
  assert.deepEqual(env.rows(), ['Bag', 'New folder']);
  await env.pick('Bag');
  assert.deepEqual(env.cells(), ['Bravo']);
  await env.tap('Bravo');
  await env.pick('Take out');
  assert.deepEqual(env.stored(FOLDERS), { golf: 'Bag', alpha: 'Bag' });
  assert.equal(env.selected(), 'Bravo', 'on the app, in the top grid');
  assert.ok(env.edits() && !env.cells().includes('Box'));
});

test('an app taken out stands beside its folder in an arranged grid', async () => {
  const env = launcher({ folders: { golf: 'Box', echo: 'Box' }, order: ['bravo', 'folder:Box', 'alpha', 'golf'] });
  await env.edit();
  await env.tap('Box');
  await env.pick('Open');
  await env.tap('Golf');
  await env.pick('Take out');
  await env.watch('double-click');
  assert.deepEqual(env.cells().slice(0, 4), ['Bravo', 'Golf', 'Box', 'Alpha']);
});

test('ungroup and rename, from the folder and from inside it, keep the place', async () => {
  const env = launcher({ folders: { golf: 'Box', echo: 'Box' }, order: ['bravo', 'folder:Box', 'alpha'] });
  await env.edit();
  await env.tap('Box');
  await env.pick('Rename');
  await env.pick('Travel');
  assert.deepEqual(env.cells().slice(0, 3), ['Bravo', 'Travel', 'Alpha']);
  assert.equal(env.selected(), 'Travel');
  await env.tap('Travel');
  await env.pick('Open');
  await env.tap('Rename');
  await env.pick('Daily');
  assert.equal(env.layer.header().title, 'Daily');
  await env.tap('Ungroup');
  assert.deepEqual(env.stored(FOLDERS), {});
  assert.ok(env.edits() && env.cells().includes('Golf'));
  await env.tap('Undo');
  await env.tap('Undo');
  await env.tap('Undo');
  assert.deepEqual(env.cells().slice(0, 3), ['Bravo', 'Box', 'Alpha']);
});

test('renaming a folder to the name it has keeps its place, and the case of its letters can be corrected', async () => {
  const order = ['bravo', 'folder:Road trip', 'alpha'];
  const env = launcher({ folders: { golf: 'Road trip', echo: 'Work' }, order });
  await env.edit();
  const rename = async (name) => {
    await env.tap(env.cells().find((label) => label.toLowerCase() === 'road trip'));
    await env.pick('Rename');
    env.launcher.receiveTextInput(name);
  };
  await rename('road trip');
  assert.deepEqual(env.stored(ORDER), order);
  assert.equal(env.controls().find((control) => control.label === 'Undo').disabled, true, 'nothing changed');
  await rename('road Trip');
  assert.deepEqual(env.stored(ORDER), ['bravo', 'folder:Road Trip', 'alpha']);
  assert.deepEqual(env.stored(FOLDERS), { golf: 'Road Trip', echo: 'Work' });
  assert.equal(env.selected(), 'Road Trip');
  await rename('work');
  assert.deepEqual(env.stored(FOLDERS), { golf: 'Work', echo: 'Work' }, 'the name of another folder still means that one');
});

test('a move ends as soon as input goes to the app switcher or the screen goes off', async () => {
  const env = launcher();
  for (const leave of [() => env.shell.yieldFocusToSidebar(), () => env.shell.sleep()]) {
    env.goTo('Bravo');
    env.layer.menuItems().find((item) => item.label === 'Move').onSelect({ stack: env.stack() });
    await env.watch('swipe-right');
    assert.equal(env.layer.header().title, 'Move Bravo');
    leave();
    assert.equal(env.layer.header(), null);
    assert.deepEqual(env.cells(), LETTERS);
    env.shell.wake('window');
  }
  assert.equal(env.stored(ORDER), undefined);
});

test('tap-then-hold over a page of apps does not offer to move what is under it', async () => {
  const env = launcher({ folders: { golf: 'Box' }, removed: ['echo'] });
  await env.edit();
  for (const open of [async () => { await env.tap('Box'); await env.pick('Add apps'); }, () => env.tap('Add apps')]) {
    await open();
    assert.ok(!env.isAtGrid());
    assert.deepEqual(Array.from(env.layer.menuItems()), [], 'the system menu opens instead');
    await env.watch('double-click');
    assert.ok(env.isAtGrid());
    assert.ok(env.layer.menuItems().length > 0);
  }
});

test('a name can be spoken or typed only while one is asked for', async () => {
  const env = launcher({ folders: { golf: 'Box' } });
  await env.edit();
  assert.equal(env.launcher.receiveTextInput, undefined);
  assert.equal(env.launcher.longPressVoice(), null);
  await env.tap('Alpha');
  await env.pick('Add to folder');
  await env.pick('New folder');
  assert.equal(env.launcher.longPressVoice(), 'send');
  env.launcher.receiveTextInput(' ... ');
  assert.equal(env.rows().at(-1), 'Say a name', 'nothing said, nothing named');
  env.launcher.receiveTextInput('my  road trip.');
  assert.deepEqual(env.stored(FOLDERS), { golf: 'Box', alpha: 'My road trip' });
  assert.equal(env.launcher.receiveTextInput, undefined);
  await env.watch('double-click');
  await env.tap('Bravo');
  await env.pick('Add to folder');
  await env.pick('New folder');
  env.launcher.receiveTextInput('box');
  assert.equal(env.stored(FOLDERS).bravo, 'Box', 'the name of one there is means that one');
});

test('Say a name opens the voice dialog over the page, and leaves edit mode as it is', async () => {
  const env = launcher();
  await env.edit();
  await env.tap('Alpha');
  await env.pick('Add to folder');
  await env.pick('New folder');
  await env.pick('Say a name');
  assert.ok(env.shell.hasOverlay(), 'the dialog');
  assert.ok(env.edits());
  assert.equal(env.rows().at(-1), 'Say a name');
});

test('names are cleaned, cut to length and may be in any script', () => {
  const env = launcher();
  const { cleanFolderName, suggestedFolderNames } = env.load('apps/launcher/folder-names');
  const { FOLDER_NAME_MAX_LENGTH } = env.load('apps/launcher/launcher-folders');
  assert.equal(cleanFolderName('road trip!'), 'Road trip');
  assert.equal(cleanFolderName('\u0628\u0627\u0632\u06cc\u061f'), '\u0628\u0627\u0632\u06cc');
  assert.equal(cleanFolderName(' \n '), '');
  assert.equal(cleanFolderName('x'.repeat(80)).length, FOLDER_NAME_MAX_LENGTH);
  assert.equal(suggestedFolderNames(['blocks', 'pinball', 'files'], [])[0], 'Games', 'by most of the apps');
  assert.equal(suggestedFolderNames(['blocks'], ['games'])[0], 'Daily');
  assert.equal(suggestedFolderNames(['unknown'], []).length, 9);
});

test('Remove asks once, closes the app, and Add apps brings it back', async () => {
  const env = launcher();
  env.openApp('bravo');
  env.shell.focusWindow('launcher');
  await env.edit();
  await env.tap('Bravo');
  await env.pick('Remove');
  assert.deepEqual(env.rows(), ['Remove', 'Cancel']);
  await env.pick('Cancel');
  assert.ok(env.cells().includes('Bravo'));
  await env.pick('Remove');
  await env.pick('Remove');
  assert.ok(env.isAtGrid() && !env.cells().includes('Bravo'));
  assert.ok(!env.shell.getWindows().some((window) => window.appId === 'bravo'));
  assert.deepEqual(env.stored(REMOVED), ['bravo']);
  await env.tap('Add apps');
  assert.deepEqual(env.rows(), ['Bravo']);
  await env.watch('click', 'double-click');
  assert.deepEqual(env.cells(), LETTERS);
  assert.ok(env.controls().find((control) => control.label === 'Add apps').disabled, 'none left to add');
  await env.tap('Add apps');
  assert.ok(env.isAtGrid(), 'a dim control does nothing');
});

test('a removed app comes back to its folder and its place', async () => {
  const env = launcher({ folders: { bravo: 'Box', golf: 'Box' }, order: ['golf', 'bravo'] });
  const removed = env.load('apps/launcher/removed-apps');
  removed.setAppRemoved('golf', true);
  removed.setAppRemoved('bravo', true);
  assert.ok(!env.cells().includes('Box'), 'a folder with only removed apps is not shown');
  removed.setAppRemoved('bravo', false);
  removed.setAppRemoved('golf', false);
  await env.edit();
  await env.tap('Box');
  await env.pick('Open');
  assert.deepEqual(env.cells(), ['Golf', 'Bravo']);
});

test('Settings cannot be removed; an installed app is uninstalled, which cannot be undone', async () => {
  const env = launcher({ apps: [...APPS, app('store:x', 'Extra', { uninstallable: true })], folders: { 'store:x': 'Box' } });
  await env.edit();
  await env.tap('Settings');
  assert.deepEqual(env.rows(), ['Move', 'Add to folder']);
  await env.watch('double-click');
  await env.tap('Box');
  await env.pick('Open');
  await env.tap('Extra');
  assert.deepEqual(env.rows(), ['Move', 'Take out', 'Other folder', 'Uninstall']);
  await env.pick('Uninstall');
  await env.pick('Uninstall');
  assert.deepEqual(env.stored(FOLDERS), {});
  assert.ok(env.controls().find((control) => control.label === 'Undo').disabled);
});

test('A to Z drops the arrangement and leaves the folders', async () => {
  const env = launcher({ folders: { golf: 'Box' }, order: ['settings', 'folder:Box'] });
  await env.edit();
  assert.deepEqual(env.cells().slice(0, 2), ['Settings', 'Box']);
  await env.tap('A to Z');
  assert.deepEqual(env.cells(), ['Alpha', 'Box', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Settings']);
  await env.tap('Undo');
  assert.deepEqual(env.cells().slice(0, 2), ['Settings', 'Box']);
});

test('undo stops where something else changed the grid', async () => {
  const env = launcher();
  await env.edit();
  await env.tap('Alpha');
  await env.pick('Move');
  await env.watch('swipe-right', 'click');
  env.load('apps/launcher/launcher-folders').setAppFolder('golf', 'Box');
  assert.ok(env.controls().find((control) => control.label === 'Undo').disabled);
  await env.tap('Undo');
  assert.deepEqual(env.stored(FOLDERS), { golf: 'Box' });
});

test('the context menu does the same from the plain grid, and moving one app returns there', async () => {
  const env = launcher();
  env.goTo('Charlie');
  await env.ring('short-then-long-press');
  assert.equal(env.stack().top.title, 'Charlie');
  assert.deepEqual(env.rows(), ['Move', 'Add to folder', 'Remove', 'Edit apps']);
  await env.pick('Move', 'ring');
  await env.ring('scroll-up', 'click');
  assert.deepEqual(env.cells().slice(0, 3), ['Alpha', 'Charlie', 'Bravo']);
  assert.ok(!env.edits() && env.selected() === 'Charlie');
  await env.ring('short-then-long-press');
  await env.pick('Move', 'ring');
  await env.ring('scroll-up', 'short-then-long-press');
  assert.deepEqual(env.rows(), ['Place here', 'Cancel']);
  await env.pick('Cancel', 'ring');
  assert.deepEqual(env.cells().slice(0, 3), ['Alpha', 'Charlie', 'Bravo']);
  await env.ring('double-click', 'short-then-long-press');
  assert.equal(env.stack().top.title, 'Apps', 'no app is selected');
  assert.deepEqual(env.rows(), ['Edit apps']);
});

test('a watch tap that puts down or acts waits to be sure it is not a double one', async () => {
  const env = launcher();
  env.goTo('Alpha');
  assert.equal(env.launcher.clickOnlyOpens(), true);
  await env.edit();
  env.goTo('Done');
  assert.equal(env.launcher.clickOnlyOpens(), false);
  await env.tap('Alpha');
  await env.pick('Move');
  assert.equal(env.launcher.clickOnlyOpens(), false);
});

test('coming back to the window finds the plain grid, with what was carried back in place', async () => {
  const env = launcher();
  await env.edit();
  await env.tap('Alpha');
  await env.pick('Move');
  await env.watch('swipe-right');
  env.openApp('golf');
  env.shell.focusWindow('launcher');
  env.launcher.onFocus?.(null);
  assert.ok(!env.edits());
  assert.deepEqual(env.cells(), LETTERS);
  assert.equal(env.values.get(ORDER), undefined);
});

test('an app that goes missing while it is carried is let go', async () => {
  const env = launcher();
  await env.edit();
  await env.tap('Alpha');
  await env.pick('Move');
  env.load('apps/launcher/launcher-folders').setAppFolder('alpha', 'Box');
  await env.watch('swipe-right');
  assert.equal(env.layer.carry, null);
  assert.ok(env.cells().includes('Box'));
});

test('a touch on the mirror opens the cell under it, but only puts down what is carried', async () => {
  const env = launcher();
  await env.edit();
  await env.tap('Alpha');
  await env.pick('Move');
  assert.equal(await env.launcher.hitTest(300, 100), false);
  assert.ok(env.layer.carry);
});

test('damaged or foreign saved data gives a whole grid in A to Z', () => {
  for (const raw of ['{', '{}', 'null', '7', '[1,null,{}]', '["nobody","folder:Gone"]']) {
    const env = launcher();
    env.values.set(ORDER, raw);
    assert.deepEqual(env.cells(), LETTERS, `order ${raw}`);
  }
  for (const raw of ['{', '[]', '7', '{"alpha":7}', '{"nobody":"Gone"}']) {
    const env = launcher();
    env.values.set(FOLDERS, raw);
    assert.deepEqual(env.cells(), LETTERS, `folders ${raw}`);
  }
  for (const raw of ['{', '{}', '[1, null]', '["nobody"]']) {
    const env = launcher();
    env.values.set(REMOVED, raw);
    assert.deepEqual(env.cells(), LETTERS, `removed ${raw}`);
  }
});

test('places of apps that are not there now are kept, and new apps come last', async () => {
  const env = launcher({ order: ['golf', 'store:gone', 'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'] });
  await env.edit();
  await env.tap('Golf');
  await env.pick('Move');
  await env.watch('swipe-right', 'click');
  assert.deepEqual(env.stored(ORDER).slice(0, 3), ['alpha', 'store:gone', 'golf']);
  assert.equal(env.cells().at(-1), 'Settings');
});

test('nothing saved: the wearer keeps the everyday apps at the top', () => {
  const ids = ['health', 'navigate', 'calculator', 'translate', 'transcribe', 'teleprompter', 'terminal', 'spotify', 'notifications'];
  const env = shellEnv({ apps: [...ids, 'blocks'].map((id) => app(id)) });
  const cells = env.launcherLayer.entries().filter((entry) => entry.kind !== 'control');
  assert.deepEqual(cells.filter((cell) => cell.kind === 'app').map((cell) => cell.key).sort(), ids.slice().sort());
  assert.deepEqual(cells.filter((cell) => cell.kind === 'folder').map((cell) => cell.name), ['Games']);
});

test('the immersive mode draws larger, so its grids have four columns', async () => {
  const env = launcher({ folders: { golf: 'Box' } });
  await env.edit();
  env.values.set('display.layout', 'immersive');
  assert.deepEqual(env.layer.entries().map((entry) => entry.label),
    ['Done', 'New folder', 'Add apps', 'Undo', 'Alpha', 'Box', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Settings', 'A to Z'],
    'the apps still start a row, with the control left over after them');
  env.goTo('Charlie');
  await env.watch('swipe-down');
  assert.equal(env.selected(), 'Settings', 'right below');
  await env.watch('click');
  await env.pick('Move');
  await env.watch('swipe-up', 'click');
  assert.equal(env.cells().indexOf('Settings'), 3, 'a row is four places');
  await env.tap('A to Z');
  assert.equal(env.cells().at(-1), 'Settings');
  await env.tap('Box');
  await env.pick('Open');
  assert.deepEqual(env.layer.entries().map((entry) => entry.label), ['Done', 'Rename', 'Add apps', 'Undo', 'Golf', 'Ungroup']);
  assert.equal(env.selected(), 'Golf');
  env.values.set('display.layout', 'tall');
  assert.deepEqual(env.layer.entries().map((entry) => entry.label), ['Done', 'Rename', 'Add apps', 'Undo', 'Ungroup', 'Golf']);
});

test('the controls are in view when editing starts from the end of a long grid', async () => {
  const apps = [...APPS, ...Array.from({ length: 40 }, (_, i) => app(`many${i}`))];
  const env = launcher({ apps });
  env.goTo('Edit');
  env.launcher.requestRender();
  assert.ok(env.layer.grid.scrollRow > 0);
  await env.watch('click');
  assert.equal(env.layer.grid.scrollRow, 0);
  assert.equal(env.selected(), 'Alpha');
});

test('any input in any order: no app is ever lost, and there is always a way out', async () => {
  const types = ['click', 'click', 'click', 'double-click', 'scroll-up', 'scroll-down', 'scroll-down',
    'swipe-up', 'swipe-down', 'swipe-left', 'swipe-right', 'short-then-long-press'];
  let seed = 7;
  const random = (count) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % count; };
  const apps = [...APPS, ...Array.from({ length: 25 }, (_, i) => app(`many${i}`, `A quite long name ${i}`))];
  for (let round = 0; round < 12; round++) {
    const env = launcher({ apps, folders: { alpha: 'Box', bravo: 'Box', golf: 'Bag' } });
    if (round % 2) env.values.set('display.layout', 'immersive');
    for (let i = 0; i < 150; i++) {
      await env.input(['watch', 'ring', 'right-arm'][random(3)], types[random(types.length)]);
      // The window host's own way out of an app that got opened, or of the switcher.
      if (env.where() !== 'grid') { env.shell.stack.clearToBase(); env.shell.focusWindow('launcher'); }
      const folders = env.load('apps/launcher/launcher-folders').getFolderAssignments();
      const removed = new Set(env.stored(REMOVED) ?? []);
      const order = env.stored(ORDER) ?? [];
      assert.equal(new Set(order).size, order.length, 'every place is one thing\'s');
      assert.ok(!removed.has('settings'));
      const open = env.layer.currentFolder, carry = env.layer.carry;
      env.layer.currentFolder = null;
      env.layer.carry = null;
      const top = env.layer.placedCells();
      env.layer.currentFolder = open;
      env.layer.carry = carry;
      const shown = top.flatMap((cell) => cell.kind === 'folder' ? cell.apps.map((inside) => inside.appId) : [cell.key]);
      assert.deepEqual(shown.slice().sort(), apps.map((a) => a.appId).filter((id) => !removed.has(id)).sort(), JSON.stringify(folders));
    }
    for (let i = 0; i < 8 && !(env.isAtGrid() && !env.edits()); i++) await env.watch('double-click');
    assert.ok(env.isAtGrid() && !env.edits());
  }
});
