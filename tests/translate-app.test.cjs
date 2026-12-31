const test = require('node:test');
const assert = require('node:assert/strict');
const { listeningApp } = require('./helpers/listening-app.cjs');

const KEY = { openai: 'voice.openAiApiKey', soniox: 'voice.sonioxApiKey' };
// Settings tell their listeners one turn of the event loop later, and the app waits until nothing changes any more.
test.beforeEach(({ mock }) => mock.timers.enable({ apis: ['setTimeout'] }));
const settle = ({ mock }) => { mock.timers.tick(1); mock.timers.tick(1000); };

// Windows left open keep their clocks running.
const open = new Set();
test.afterEach(() => { for (const app of open) app.window.close(); open.clear(); });

/** `phone`: what it hears, the pairs it translates, whether its language model is ready, and what it takes a text for. */
function translate({ settings = {}, phone = {}, isIOS = true } = {}) {
  const state = { hears: ['en', 'es', 'fr'], pairs: {}, model: false, detects: null, ...phone };
  const requests = [], downloads = [];
  /** Each way to translate takes its requests here; the test answers them. */
  const translator = (id) => (options) => {
    const request = { id, text: options.text ?? options.messages[0].content, system: options.system, options, cancelled: false,
      done: (text) => options.onDone(options.messages ? { text } : text) };
    requests.push(request);
    return { cancel() { request.cancelled = true; } };
  };
  const h = listeningApp('apps/translate/translate-app', 'createTranslateAppWindow', { settings, isIOS, native: {
    'native/phone-languages': {
      phoneSpeechLanguages: () => state.hears, phoneLanguage: () => 'en',
      detectLanguage: () => state.detects,
      phoneTranslationStatus: (from, to) => { return state.pairs[`${from}>${to}`] ?? 'unsupported'; },
      translateOnPhone: translator('phone'),
      downloadPhoneTranslation: (from, to, done) => downloads.push({ from, to, done }),
    },
    'native/local-llm': { isLocalModelReady: () => state.model, isLocalModelSupported: () => true, LOCAL_MODEL: { id: 'local', label: 'Apple Intelligence' }, streamLocalModel: translator('local') },
    'native/openai': { streamOpenAiResponse: translator('openai') },
    'native/openai-chat': { isVeniceApiBaseUrl: () => false },
    'native/anthropic': {},
  } });
  open.add(h.app);
  return { ...h, state, requests, downloads,
    tap: () => h.app.window.handleInput({ type: 'click' }, 0),
    running: () => h.current(),
    text: () => h.screen().text.replace(/\n/g, ' '),
  };
}

/** Spanish into English only, through OpenAI; a tap goes on to English into Spanish, then both. */
const ONE_WAY = { 'translate.first': 'es', 'translate.second': 'en', 'translate.direction': 'to-second', [KEY.openai]: 'k', 'voice.provider': 'whisper' };
const STATION = '¿Dónde está la estación';

test('a tap ends the phrase in progress, which stays translated the way it was spoken', async () => {
  const h = translate({ settings: ONE_WAY });
  h.hear(STATION, false);
  h.requests[0].done('Where is the station');
  await h.tap();
  assert.match(h.captures.at(-1), /^whisper:en/);
  h.hear('Over there', false);
  assert.match(h.requests[1].text, /Over there/);
  h.requests[1].done('Allí');
  assert.match(h.text(), /Where is the station.*Allí/);
});

test('a final that comes in while the capture changes belongs to the direction it was spoken in', async () => {
  for (const running of [null, 'before']) {
    const h = translate({ settings: ONE_WAY });
    const before = h.running();
    h.hear(STATION, false);
    h.requests[0].done('Where is the station');
    await h.tap();
    const after = h.running();
    h.runs(running && before);
    h.hear(`${STATION}?`);
    assert.match(h.requests[1].system + h.requests[1].text, /into English/);
    h.requests[1].done('Where is the station?');
    h.runs(after);
    h.hear('Over there');
    assert.match(h.requests[2].system + h.requests[2].text, /into Spanish/);
    h.requests[2].done('Allí');
    assert.match(h.text(), /Where is the station\?.*Allí$/);
  }
});

test('a key is not tried while it is being typed', (t) => {
  const h = translate({ phone: { hears: ['en'], model: true }, settings: { 'translate.first': 'fa', 'translate.second': 'en', 'translate.direction': 'to-second' } });
  const before = h.captures.length;
  for (const key of ['s', 'sk', 'sk-1']) { h.set(KEY.openai, key); t.mock.timers.tick(300); }
  assert.equal(h.captures.length, before);
  settle(t);
  assert.match(h.captures.at(-1), /^whisper:fa/);
});

test('a language the glasses cannot write is only translated from', async () => {
  const h = translate({ settings: { ...ONE_WAY, 'translate.first': 'hi', 'translate.direction': 'both' } });
  assert.match(h.captures.at(-1), /^whisper:hi/);
  const before = h.captures.length;
  await h.tap();
  assert.equal(h.captures.length, before);
  h.hear('नमस्ते');
  assert.match(h.requests[0].system + h.requests[0].text, /into English/);
});

test('Android: no phone recognizer, and no on-phone model for one failed request', () => {
  const alone = translate({ isIOS: false, settings: { 'translate.first': 'en', 'translate.second': 'es', 'translate.direction': 'to-second' }, phone: { hears: ['en'], model: true } });
  assert.deepEqual(alone.captures, ['stop']);
  const h = translate({ isIOS: false, settings: ONE_WAY, phone: { hears: ['en'], model: true } });
  h.hear('Hola');
  h.requests[0].options.onError('no network');
  h.hear('Gracias');
  assert.deepEqual(h.requests.map(({ id }) => id), ['openai', 'openai']);
});
