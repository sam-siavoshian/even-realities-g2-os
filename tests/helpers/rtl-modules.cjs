/**
 * The modules the fonts and wrapping lay right-to-left text out with, for tests
 * that hand each module its dependencies. The Farsi face draws through native
 * code, and is only asked for text that has such letters.
 */
const { loader } = require('./load-typescript.cjs');

const load = loader();
exports.rtlModules = {
  './bidi': load('app/graphics/bidi.ts'),
  './rtl-line': load('app/graphics/rtl-line.ts'),
  './farsi-font': {},
};
