const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

// ui-fonts.ts and screen-size.ts over an in-memory settings store, with each
// TTF "loaded" as its path and size.
function fixture(entries = []) {
  const store = new Map(entries);
  const listeners = [];
  const load = loader({}, {
    '../native/settings-store': {
      getStringSetting: (key, fallback) => store.get(key) ?? fallback,
      setStringSetting: (key, value) => { store.set(key, value); for (const listener of listeners) listener(key); },
      onSettingsStoreChanged: (listener) => listeners.push(listener),
    },
    './image': { G2_LENS_WIDTH: 640, G2_LENS_HEIGHT: 480, RAYNEO_IO_WIDTH: 540, RAYNEO_IO_HEIGHT: 220 },
    './bdffont': { TERMINUS_SIZES: [12, 14, 16, 18, 20, 22, 24, 28, 32], getTerminusFont: (size) => ({ name: `terminus${size}`, lineHeight: size }),
      getFont: (name) => ({ name, lineHeight: Number(name.match(/\d+/)[0]) }) },
    './ttf-font': { TtfFont: { load: (path, size) => ({ path, size, lineHeight: size + 4 }) } },
    './installed-fonts': { ensurePreinstalledFonts() {}, getInstalledFont: () => null, installedFontPath: (file) => `/fonts/${file}` },
  });
  return { fonts: load('app/graphics/ui-fonts.ts'), screen: load('app/graphics/screen-size.ts'), store, listeners };
}

test('the screen and the default UI font follow the paired glasses: 640x480 at 16px, or a RayNeo iO\'s 540x220 at 14px', () => {
  const { fonts, screen, store, listeners } = fixture();
  assert.deepEqual([screen.screenWidth(), screen.screenHeight(), screen.isRayNeoIoConfigured()], [640, 480, false]);
  assert.equal(fonts.defaultUiFontSize(), 16);
  assert.deepEqual({ ...fonts.getUiFontSelection() }, { kind: 'ttf', file: 'Roboto-Light.ttf', size: 16 });
  assert.equal(fonts.getDefaultSmallFont().size, 16);
  // Pairing a RayNeo iO: the cached fonts re-resolve at its size.
  store.set(screen.GLASSES_TYPE_KEY, 'rayneo-io');
  for (const listener of listeners) listener(screen.GLASSES_TYPE_KEY);
  assert.deepEqual([screen.screenWidth(), screen.screenHeight(), screen.isRayNeoIoConfigured()], [540, 220, true]);
  assert.equal(fonts.defaultUiFontSize(), 14);
  assert.deepEqual({ ...fonts.getUiFontSelection() }, { kind: 'ttf', file: 'Roboto-Light.ttf', size: 14 });
  assert.equal(fonts.getDefaultSmallFont().size, 14);
});

test('a chosen UI font keeps its size on either glasses', () => {
  const { fonts, screen, store } = fixture([['deviceType', 'rayneo-io']]);
  fonts.setUiFontSelection({ kind: 'ttf', file: 'Roboto-Light.ttf', size: 17 });
  assert.equal(fonts.getUiFontSelection().size, 17);
  store.set(screen.GLASSES_TYPE_KEY, 'g2');
  assert.equal(fonts.getUiFontSelection().size, 17);
});

test('the Immersive display mode, and only it, draws text a step larger', () => {
  const roboto = JSON.stringify({ kind: 'ttf', file: 'Roboto-Regular.ttf', size: 16 });
  const { fonts, store, listeners } = fixture([['display.uiFont2', roboto]]);
  const setLayout = (layout) => { store.set('display.layout', layout); for (const listener of listeners) listener('display.layout'); };
  const sizes = () => [fonts.getDefaultSmallFont(), fonts.getDefaultMediumFont(), fonts.getDefaultLargeFont()].map((font) => font.size);
  const normal = sizes();
  assert.deepEqual(normal, [16, 16, 22]);
  for (const layout of ['band-middle', 'tall', 'fullscreen']) {
    setLayout(layout);
    assert.deepEqual(sizes(), normal, layout);
  }
  setLayout('immersive');
  assert.deepEqual(sizes(), [21, 22, 30]);
  assert.equal(fonts.getUnscaledSmallFont().size, 16);
  // The setting itself is untouched, and leaving goes straight back.
  assert.equal(fonts.getUiFontSelection().size, 16);
  setLayout('tall');
  assert.deepEqual(sizes(), normal);
});

test('at the largest text size, Immersive keeps lines within the status bar', () => {
  const { fonts } = fixture([['display.layout', 'immersive'], ['display.uiFont2', JSON.stringify({ kind: 'ttf', file: 'Roboto-Regular.ttf', size: 17 })]]);
  assert.equal(fonts.getDefaultSmallFont().lineHeight, 26);
  // A font at its smallest grows too, rather than rounding to nothing.
  assert.equal(fonts.scaledTtfSize('/fonts/Roboto-Regular.ttf', 8), 10);
});

test('Immersive takes the bitmap fonts and the terminal to their next size', () => {
  const { fonts, store, listeners } = fixture([['display.uiFont2', JSON.stringify({ kind: 'bitmap', face: 'terminusv' })]]);
  const names = () => [fonts.getDefaultSmallFont(), fonts.getDefaultMediumFont(), fonts.getDefaultLargeFont()].map((font) => font.name);
  const cell = () => { const { font, cellWidth, cellHeight } = fonts.getTerminalFontConfig(); return [font.name, cellWidth, cellHeight]; };
  assert.deepEqual(names(), ['terminusv12', 'terminus16', 'terminus24']);
  assert.deepEqual(cell(), ['terminus12', 6, 12]);
  store.set('display.layout', 'immersive');
  for (const listener of listeners) listener('display.layout');
  assert.deepEqual(names(), ['terminus16', 'terminus22', 'terminus32']);
  assert.deepEqual(cell(), ['terminus16', 8, 16]);
});
