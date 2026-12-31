// Draws Farsi, alone and mixed with English, with the production fonts, to look at:
//   node tests/farsi-picture-native.cjs [out.png]
const path = require('node:path');
const { tmpdir } = require('node:os');
const { appLoader } = require('./helpers/shell-env.cjs');
const { nativeFontRenderer, nativescriptCore, savePng } = require('./helpers/native-fonts.cjs');

const load = appLoader({ 'native/font-renderer': { fontRenderer: nativeFontRenderer() }, '@nativescript/core': nativescriptCore }, { isIOS: true });
const { TtfFont } = load('graphics/ttf-font');
const { getFont, getTerminusFont } = load('graphics/bdffont');
const { GrayImage } = load('graphics/image');
const { truncateText } = load('graphics/textwrap');
const { hasRtl } = load('graphics/bidi');
const { drawRtlGridRow, rtlScreenColumn } = load('apps/terminal/rtl-row');

const FARSI = 'سلام علی جان، فردا ساعت ۱۰:۳۰ جلسه داریم. لطفاً فایل Presentation v2.pdf را بیاور و به Sara هم بگو که iPhone 17 Pro من را (که در دفتر است) با خودش بیاورد؛ ممنون!';
const ENGLISH = 'Reminder: the word سلام means "hello" and خداحافظ means "goodbye", so say سلام دنیا at 9:30 (not 10).';
const LINES = [
  'می‌خواهم گچ، ژاله و پنجره را ببینم (۱۲۳۴)',
  'اللّه، مُحَمَّد، خانهٔ ما، لا، کتابِ خوب',
  'Meeting with علی رضایی at 10:30 tomorrow',
];
const ROWS = [
  '┌────────────────────────────────────────┬───────────┐',
  '│ > سلام Claude، این باگ را درست کن      │  وضعیت    │',
  '│ نام فایل: main.ts  (۳ خطا)             │  running  │',
  '└────────────────────────────────────────┴───────────┘',
  'user@mac ~ % echo "سلام دنیا" && ls',
  'پوشه      42K  گزارش.pdf',
  '● می‌خواهم تست‌ها را اجرا کنم (bun test).',
];
const TEXT = 235, DIM = 170, BORDER = 60, CURSOR = 70;

const image = new GrayImage(640, 640, 1);
const face = (name, size) => TtfFont.load(path.join(__dirname, `../app/fonts/ttf/${name}.ttf`), size);
// The UI's default size, and the same in the Immersive display mode.
const columns = [{ font: face('Roboto-Light', 16), x: 8, width: 296 }, { font: face('Roboto-Light', 21), x: 312, width: 320 }];
for (const { font, x, width } of columns) {
  image.drawRect(x - 4, 4, width + 8, 330, BORDER);
  image.drawTextWrapped({ font, x, y: 8, width, text: `${FARSI}\n${ENGLISH}`, value: TEXT });
  let y = 344;
  for (const text of [FARSI, ENGLISH, ...LINES]) {
    font.drawText(image, x, y, truncateText(font, text, width), DIM);
    y += font.lineHeight + 2;
  }
}
/** Terminal rows as the app draws them, the cursor on the third letter of the second row. */
function drawRows(font, cell, x, y) {
  const rows = new GrayImage(320, ROWS.length * font.lineHeight, 1);
  rows.fillRect(rtlScreenColumn(ROWS[1], 6) * cell, font.lineHeight, cell, font.lineHeight, CURSOR);
  ROWS.forEach((row, index) => {
    const rowY = index * font.lineHeight;
    if (hasRtl(row)) return drawRtlGridRow(rows, font, cell, rowY, row, TEXT);
    [...row].forEach((char, column) => rows.drawGlyph(font, font.getGlyph(char.codePointAt(0)), column * cell, rowY, TEXT));
  });
  rows.composeInto(image, x, y);
}
drawRows(getFont('terminus12'), 6, 4, 500);
drawRows(getTerminusFont(16, false), 8, 312, 500);

const out = process.argv[2] ?? path.join(tmpdir(), 'faceclaw-farsi.png');
savePng(image, out, 2);
console.log(out);
