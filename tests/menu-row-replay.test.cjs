const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');
const { Menu } = require('../.test-build/app/ui/menu-core.js');
const { GrayImage, setDrawEncoder } = require('../.test-build/app/graphics/image.js');
const { DrawOp, dimDisplayList, paintDisplayList } = require('../.test-build/app/graphics/display-list.js');

const WIDTH = 60, HEIGHT = 50, ROW = 12;
const BOX = { x: 4, y: 3, width: 50, height: 4 * ROW };
/** 'A' is 4x3 with every coverage from none to full, so its faint edges are in the picture too. */
const font = { fingerprintId: 9100, atlasKey: 'replay-font', ascent: 6, lineHeight: 8 };
const glyph = { encoding: 65, bbxWidth: 4, bbxHeight: 3, bbxX: 0, bbxY: 0, bitmapRows: [], coverage: Uint8Array.from([0, 1, 2, 5, 8, 15, 15, 15, 9, 1, 1, 0]) };
const encode = (draws) => draws.every(d => d.kind === 'glyph') ? { records: new Uint8Array(draws.length), count: draws.length } : null;

const textRow = ({ image, x, y, selected, index }) => {
  for (let n = 0; n <= index; n++) image.drawGlyph(font, glyph, x + 5 + n * 5, y + 2, selected ? 255 : 200);
};
function menu(selected, { draw = textRow, highlight, box = BOX, image = new GrayImage(WIDTH, HEIGHT), encoder = encode } = {}) {
  setDrawEncoder(encoder);
  const m = new Menu({ items: [0, 1, 2, 3], getHeight: () => ROW, draw, onSelect() {}, highlight });
  m.selectedIndex = selected;
  m.paint(image, box, true);
  setDrawEncoder(() => null);
  return image;
}
const listOf = (image) => image.draws.find(d => d.presentation).presentation.displayList;
const levels = (image) => Array.from(image.withDrawsBaked().pixels, v => Math.min(15, (v + 8) >> 4));
const surface = (image) => image.withDrawsBaked(false).pixels;

test('a replayed selection looks the same as an uploaded one, without uploading it', () => {
  for (let selected = 0; selected < 4; selected++) {
    const replayed = menu(selected), uploaded = menu(selected, { encoder: () => null });
    assert.equal(listOf(uploaded).resources.length, 1);
    assert.equal(listOf(replayed).resources.length, 0);
    assert.deepEqual(listOf(replayed).calls.map(c => c.op), [DrawOp.CLEAR, DrawOp.DRAWS, DrawOp.ROUNDED_RECT]);
    assert.deepEqual(levels(replayed), levels(uploaded), `row ${selected}`);
  }
});

test('moving a replayed highlight changes none of the menu\'s own pixels', () => {
  const first = surface(menu(0));
  assert.ok(first.some(v => v), 'the menu has text');
  for (let selected = 1; selected < 4; selected++) assert.deepEqual(surface(menu(selected)), first);
});

test('rows the glasses cannot replay in place keep their uploaded image', () => {
  const uploads = (options, why) => assert.equal(listOf(menu(1, options)).resources.length, 1, why);
  uploads({ draw: (args) => { textRow(args); args.image.fillRect(args.x + 20, args.y + 4, 3, 3, 90); } }, 'raster in the row');
  uploads({ draw: (args) => args.selected ? textRow(args) : args.image.fillRect(args.x + 5, args.y + 4, 3, 3, 90) }, 'raster in the unselected row');
  uploads({ draw: ({ image, x, y }) => image.drawGlyph(font, glyph, x, y + 2, 200) }, 'ink on the outline');
  uploads({ draw: () => {} , encoder: () => ({ records: new Uint8Array(0), count: 0 }) }, 'nothing to draw');
  uploads({ highlight: { depth: 2 } }, 'a highlight at another depth');
  const filled = new GrayImage(WIDTH, HEIGHT);
  filled.fillRect(0, 0, WIDTH, HEIGHT, 60);
  uploads({ image: filled }, 'a menu over a filled background');
});

test('a dimmed replay is its painted image, dimmed', () => {
  const place = (list) => { const out = new Uint8Array(BOX.width * ROW).fill(80); paintDisplayList(out, out.slice(), BOX.width, ROW, { x: 0, y: 0, width: BOX.width, height: ROW, depth: 0, displayList: list }); return out; };
  const list = listOf(menu(1)), dimmed = dimDisplayList(list, 0.5);
  assert.ok(!dimmed.calls.some(c => c.op === DrawOp.DRAWS), 'draws cannot be dimmed on the glasses');
  const full = place(list), half = place(dimmed);
  assert.ok(half.some(v => v >= 96), 'the text is still there');
  assert.ok(half.every((v, i) => v <= full[i]), 'nothing got brighter');
});

test('a black clear covers what is below it', () => {
  const out = new Uint8Array(16).fill(160);
  paintDisplayList(out, out.slice(), 4, 4, { x: 0, y: 0, width: 4, height: 4, depth: 0, displayList: { resources: [], calls: [{ op: DrawOp.CLEAR, color: 0 }] } });
  assert.ok(out.every(v => v > 0 && v < 8), 'black, but not the transparent 0');
});

test('a glyph pixel too faint to show is black, not a hole', () => {
  const image = new GrayImage(8, 8);
  image.drawGlyph(font, glyph, 0, 0, 200);
  const baked = image.withDrawsBaked().pixels;
  glyph.coverage.forEach((coverage, i) => assert.equal(baked[(3 + Math.floor(i / 4)) * 8 + i % 4] > 0, coverage > 0, `pixel ${i}`));
});

test('a text font is registered whole once it shows enough characters, a digit font only as used', () => {
  const registered = [];
  const images = require('../.test-build/app/graphics/image.js');
  const { prepareFrameDraws } = loader({}, {
    './image': images, './presentation-wire': require('../.test-build/app/graphics/presentation-wire.js'),
    '../native/texture-atlas': { textureAtlasAvailable: () => true, textureFontId: () => 1,
      registerTextureGlyphs: (bytes, antialiased) => registered.push([bytes, antialiased]), registerFirmwareGlyphs() {}, textureImageId: () => 0 },
  })('app/graphics/glyph-wire.ts');
  images.setDrawEncoder(() => null);
  const asked = [];
  const face = (atlasKey) => ({ ...font, atlasKey, getGlyph(encoding) { asked.push(encoding); return encoding === 99 ? { ...glyph, encoding: 63 } : { ...glyph, encoding }; } });
  const show = (face, text) => {
    const image = new GrayImage(400, 10);
    [...text].forEach((c, i) => image.drawGlyph(face, { ...glyph, encoding: c.charCodeAt(0) }, i * 5, 0, 200));
    registered.length = 0; asked.length = 0;
    prepareFrameDraws(image.draws);
  };
  const digits = face('digits'), text = face('text');
  show(digits, '0123456789:');
  assert.equal(registered.length, 1); assert.deepEqual(asked, []);
  show(text, 'ABCDEFGHIJKLMNOPQRST');
  assert.equal(registered.length, 1);
  assert.equal(asked.length, 96, 'looked up every character the glasses can hold');
  show(text, 'the brown fox');
  assert.equal(registered.length, 0, 'later characters are on hand already');
});
