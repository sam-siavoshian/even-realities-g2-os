const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');

// Windows left open keep their clocks running.
const opened = new Set();
test.afterEach(() => { for (const app of opened) app.window.close(); opened.clear(); });

const plain = (value) => JSON.parse(JSON.stringify(value));
const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Transcribe and Translate in the real shell, on a phone that hears and
 * translates what `phone` says it does.
 */
function apps({ settings = {}, phone = {} } = {}) {
  const state = { hears: ['en', 'es', 'fr'], pairs: {}, model: false, language: 'en', ...phone };
  const captures = [], listeners = { status: new Set(), transcript: new Set() }, requests = [], downloads = [], known = new Set();
  let current = { status: 'Listening (on-device)...', listening: true, detail: '' };
  // `running` is what the capture transcribes with, when that isn't what the window asked for.
  const bridge = { get transcription() { return h.running ?? h.asked; }, recording: false, recordingFailed: false, onMicLevel: () => () => {}, onSpeechPause: () => () => {}, onRecordingChange: () => () => {},
    onStatus: (fn) => { listeners.status.add(fn); fn(current); return () => listeners.status.delete(fn); },
    onTranscript: (fn) => { listeners.transcript.add(fn); return () => listeners.transcript.delete(fn); } };
  /** Each way to translate takes its requests here; the test answers them. */
  const translator = (id) => (options) => {
    requests.push({ id, text: options.text ?? options.messages[0].content, options, done: (text) => options.onDone(options.messages ? { text } : text) });
    return { cancel() {} };
  };
  const env = shellEnv({ settings, globals: { isIOS: true }, native: {
    'native/voice-control': { voiceControlBridge: bridge },
    'native/reconnecting-stt': { CONNECTION_LOST_STATUS: 'Connection lost.' },
    'native/phone-languages': {
      phoneSpeechLanguages: () => state.hears, phoneLanguage: () => state.language, detectLanguage: () => null,
      phoneTranslationStatus: (from, to, onKnown) => { known.add(onKnown); return state.pairs[`${from}>${to}`] ?? 'unsupported'; },
      translateOnPhone: translator('phone'),
      downloadPhoneTranslation: (from, to, done) => downloads.push({ from, to, done }),
    },
    'native/local-llm': { isLocalModelReady: () => state.model, isLocalModelSupported: () => true, LOCAL_MODEL: { id: 'local', label: 'Apple Intelligence' }, streamLocalModel: translator('local') },
    'native/openai': { streamOpenAiResponse: translator('openai') },
    'native/openai-chat': { isVeniceApiBaseUrl: () => false },
    'native/whisper-server-stt': { normalizeWhisperServerUrl: (url) => url },
  } });
  const { noopLayerActions } = env.load('ui/layers');
  const open = (module, create, id) => {
    const app = env.load(module)[create]({ actions: { ...noopLayerActions }, submitFrame: async () => {}, setSurfaceVisible() {}, removeSurface() {}, onClosed() {},
      startContinuousVoiceCapture: ({ transcription }) => { h.asked = transcription; captures.push(`${transcription.provider}:${transcription.language}`); },
      stopContinuousVoiceCapture: () => { h.asked = null; captures.push('stop'); } });
    opened.add(app);
    h.app = app;
    env.shell.registerWindow(app.window);
    env.shell.focusWindow(id);
    return app;
  };
  // What each view draws, as text.
  const header = env.load('ui/listening-header');
  const paintHeader = header.paintListeningHeader;
  let shownStatus = '', shownLines = [];
  header.paintListeningHeader = (...args) => { shownStatus = args[3]; return paintHeader(...args); };
  const { GrayImage } = env.load('graphics/image');
  const drawText = GrayImage.prototype.drawText;
  const screen = (app) => {
    shownLines = [];
    GrayImage.prototype.drawText = function (font, x, y, text, gray) { shownLines.push(text); return drawText.call(this, font, x, y, text, gray); };
    app.stack.paint();
    GrayImage.prototype.drawText = drawText;
    return { status: shownStatus, text: shownLines.join('\n') };
  };
  const h = { asked: null, running: null, env, state, captures, requests, downloads, screen,
    set: (key, value) => env.load('native/settings-store').setStringSetting(key, value),
    status: (status, more = {}) => { current = { status, listening: false, detail: '', ...more }; for (const fn of [...listeners.status]) fn(current); },
    hear: (text, isFinal = true, more = {}) => { for (const fn of [...listeners.transcript]) fn({ text, isFinal, paragraphBreakAfter: isFinal, ...more }); },
    phoneKnows: (pairs) => { Object.assign(state.pairs, pairs); for (const fn of [...known]) fn(); },
    transcribe: () => open('apps/transcribe/transcribe-app', 'createTranscribeAppWindow', 'transcribe'),
    translate: () => open('apps/translate/translate-app', 'createTranslateAppWindow', 'translate') };
  return h;
}
/** The app menu's items, opened as the wearer does. */
async function menu(h) {
  await h.env.send('short-then-long-press');
  return h.app.stack.layers.at(-1).items;
}
async function select(h, label) {
  const items = await menu(h);
  const index = items.findIndex((item) => item.label.startsWith(label));
  assert.notEqual(index, -1, `${label} in ${items.map((item) => item.label)}`);
  for (let i = 0; i < index; i++) await h.env.send('scroll-down');
  await h.env.send('click');
}
const KEY = { openai: 'voice.openAiApiKey', soniox: 'voice.sonioxApiKey' };

test('language table: codes every engine takes, English and Farsi among them, each with its own name', () => {
  const { load } = apps().env;
  const { SPOKEN_LANGUAGES, SPOKEN_LANGUAGE_CODES } = load('speech/languages');
  assert.ok(SPOKEN_LANGUAGE_CODES.length >= 60);
  assert.ok(SPOKEN_LANGUAGE_CODES.every((code) => /^[a-z]{2}$/.test(code) && SPOKEN_LANGUAGES[code].own));
  assert.deepEqual(plain(SPOKEN_LANGUAGES.fa), { name: 'Farsi', own: 'فارسی' });
});

test('requests survive being written as one string', () => {
  const { formatSpokenRequest: format, parseSpokenRequest: parse, singleSpokenLanguage: single } = apps().env.load('speech/languages');
  for (const text of ['', 'fa', 'fa+en', 'fa,en']) assert.equal(format(parse(text)), text);
  assert.deepEqual(['', ' JA ', 'fa+en', 'fa,en'].map(single), ['', 'ja', 'fa', '']);
});

test('the language of a text goes by most of its words, loans aside', () => {
  const { languageByScript: of } = apps().env.load('speech/languages');
  const pair = ['fa', 'en'];
  assert.equal(of('سلام', pair), 'fa');
  assert.equal(of('Hello there', pair), 'en');
  assert.equal(of('من فردا یک meeting مهم دارم', pair), 'fa');
  assert.equal(of('meeting داریم', pair), 'fa', 'a tie goes to the language that borrows');
  assert.equal(of('Her name is زهرا', pair), 'en');
  assert.equal(of('12:30', pair), null);
  assert.equal(of('Hola', ['es', 'en']), null, 'same letters');
  assert.equal(of('東京に行きます', ['zh', 'ja']), 'ja');
});

test('what hears a language: the chosen service, else the phone, else a service that is set up', () => {
  const cases = [
    [{}, 'en', 'onboard:en'], [{}, 'fa', null],
    [{ [KEY.openai]: 'k' }, 'en', 'onboard:en'], [{ [KEY.openai]: 'k' }, 'fa', 'whisper:fa'],
    [{ [KEY.openai]: 'k', [KEY.soniox]: 'k' }, 'fa', 'soniox:fa'],
    [{ [KEY.openai]: 'k', [KEY.soniox]: 'k', 'voice.provider': 'whisper' }, 'en', 'whisper:en'],
    [{ 'voice.provider': 'whisper' }, 'fa', null],
  ];
  for (const [settings, language, expected] of cases) {
    const choice = apps({ settings }).env.load('speech/engine').chooseEngine({ languages: [language], mixed: false });
    assert.equal(choice && `${choice.provider}:${choice.language}`, expected, JSON.stringify([settings, language]));
  }
});

test('Transcribe listens at once, and one menu tap switches to Farsi and back in the same transcript', async () => {
  const h = apps({ settings: { [KEY.openai]: 'k' } });
  const app = h.transcribe();
  assert.deepEqual(h.captures, ['onboard:en+fa']);
  assert.match(h.screen(app).status, /^English · /);
  h.hear('Hello.', false);
  await select(h, 'Listen in Farsi');
  assert.equal(h.captures.at(-1), 'whisper:fa+en');
  h.hear('Hello.');
  h.hear('یک meeting دارم');
  const shown = h.screen(app);
  assert.match(shown.status, /^Farsi via OpenAI · /);
  assert.match(shown.text, /Hello\.\n/);
  await select(h, 'Listen in English');
  assert.equal(h.captures.at(-1), 'onboard:en+fa');
  app.window.close();
  assert.equal(h.captures.at(-1), 'stop');
});

test('the header names the service that hears the audio now, not the one asked for', () => {
  const h = apps({ settings: { [KEY.openai]: 'k', 'voice.provider': 'whisper' } });
  const app = h.transcribe();
  assert.match(h.screen(app).status, /^English via OpenAI · /);
  h.running = { provider: 'soniox', language: h.asked.language };
  assert.match(h.screen(app).status, /^English via Soniox · /, 'another window chose it');
  h.running = { provider: 'onboard', language: h.asked.language };
  assert.match(h.screen(app).status, /^English · /, 'its key is gone');
  h.running = { provider: 'soniox', language: 'ja' };
  assert.match(h.screen(app).status, /^Listening \(on-device\)/, 'it listens for something else');
});

test('Transcribe remembers the language', async () => {
  const settings = { [KEY.openai]: 'k' };
  const first = apps({ settings });
  first.transcribe();
  await select(first, 'Listen in Farsi');
  const again = apps({ settings: { ...settings, ...Object.fromEntries(first.env.values) } });
  again.transcribe();
  assert.deepEqual(again.captures, ['whisper:fa+en']);
  assert.ok((await menu(again)).some((item) => item.label === 'Listen in English'));
});

test('a language nothing hears: says what it takes, a tap goes back, and a key put in starts it', async () => {
  const h = apps();
  const app = h.transcribe();
  await select(h, 'Listen in Farsi');
  assert.equal(h.captures.at(-1), 'stop');
  const { status, text } = h.screen(app);
  assert.equal(status, 'Farsi');
  assert.match(text.replace(/\n/g, ' '), /can't understand Farsi by itself.*OpenAI key/);
  await h.env.send('click');
  assert.equal(h.captures.at(-1), 'onboard:en+fa');
  await select(h, 'Listen in Farsi');
  h.set(KEY.openai, 'k');
  // It may still be being typed.
  await settle(1050);
  assert.equal(h.captures.at(-1), 'whisper:fa+en');
});

test('without a network Transcribe goes on with the phone where it knows the language, and says so where not', async () => {
  const settings = { [KEY.openai]: 'k', 'voice.provider': 'whisper' };
  const h = apps({ settings });
  const app = h.transcribe();
  assert.deepEqual(h.captures, ['whisper:en+fa']);
  h.status('Connection lost. Reconnecting in 1s...', { listening: true });
  await settle();
  assert.deepEqual(h.captures, ['whisper:en+fa', 'onboard:en+fa']);
  h.status('Listening (on-device)...', { listening: true });
  assert.match(h.screen(app).status, /^English · /);
  await select(h, 'Listen in Farsi');
  h.status('Connection lost. Reconnecting in 1s...', { listening: true });
  await settle();
  assert.equal(h.captures.at(-1), 'whisper:fa+en');
  assert.match(h.screen(app).status, /^Connection lost/);
});

test('a refused microphone is not taken for a failing service, and nothing restarts after closing', async () => {
  const h = apps();
  const app = h.transcribe();
  h.status('Microphone access is off.', { notListening: 'failed', detail: 'Allow it in iPhone Settings.' });
  await settle();
  assert.deepEqual(h.captures, ['onboard:en+fa']);
  assert.match(h.screen(app).text, /Allow it in iPhone Settings/);

  const cloud = apps({ settings: { [KEY.openai]: 'k', 'voice.provider': 'whisper' } });
  const closing = cloud.transcribe();
  cloud.status('Connection lost. Reconnecting in 1s...');
  closing.window.close();
  await settle();
  assert.equal(cloud.captures.at(-1), 'stop');
});

test('the language list: own languages first, all of them by their own names, Automatic only with a service', async () => {
  const labels = async (settings) => {
    const h = apps({ settings });
    h.transcribe();
    await select(h, 'Language');
    return h.app.stack.layers.at(-1).items.map((item) => item.label);
  };
  assert.deepEqual((await labels({})).slice(0, 3), ['English', 'فارسی', 'Afrikaans']);
  assert.deepEqual((await labels({ [KEY.openai]: 'k' })).slice(0, 3), ['Automatic', 'English', 'فارسی']);
  assert.equal(new Set(await labels({})).size, (await labels({})).length);
});

test('Translate without a key: the direction the phone can hear, then why the other one does not work', async () => {
  const h = apps({ phone: { model: true } });
  const app = h.translate();
  assert.deepEqual(h.captures, ['onboard:en+fa']);
  assert.match(h.screen(app).status, /^English → Farsi/);
  h.hear('Where is the', false);
  assert.equal(h.requests.length, 0, "the phone's model only gets finished speech");
  h.hear('Where is the station?');
  assert.equal(h.requests[0].id, 'local');
  assert.match(h.requests[0].text, /this English speech into Farsi/);
  h.requests[0].done('ایستگاه کجاست؟');
  assert.match(h.screen(app).text, /Where is the station\?/);
  await h.env.send('click');
  const shown = h.screen(app);
  assert.match(shown.status, /^Farsi → English/);
  assert.match(shown.text.replace(/\n/g, ' '), /can't understand Farsi by itself.*● English → Farsi/);
  assert.equal(h.captures.at(-1), 'stop');
  await h.env.send('click');
  assert.equal(h.captures.at(-1), 'onboard:en+fa');
});

test('Translate with a key: a conversation, each side into the other language', async () => {
  const h = apps({ settings: { [KEY.openai]: 'k' } });
  const app = h.translate();
  assert.deepEqual(h.captures, ['whisper:fa,en']);
  assert.equal(h.screen(app).status, 'Farsi ↔ English via OpenAI');
  h.hear('ساعت چنده؟');
  assert.match(h.requests.at(-1).text, /this Farsi speech into English/);
  h.requests.at(-1).done('What time is it?');
  h.hear('Half past ten.');
  assert.match(h.requests.at(-1).text, /this English speech into Farsi/);
  h.requests.at(-1).done('ده و نیم.');
  h.hear('Merci', true, { language: 'fa' });
  assert.match(h.requests.at(-1).text, /this Farsi speech into English/, 'the engine knows better than the letters');
  await h.env.send('click');
  assert.deepEqual([h.captures.at(-1), h.screen(app).status], ['whisper:fa+en', 'Farsi → English via OpenAI']);
  await h.env.send('click');
  assert.equal(h.captures.at(-1), 'onboard:en+fa', 'the phone knows English by itself');
  await h.env.send('click');
  assert.equal(h.captures.at(-1), 'whisper:fa,en');
});

test('Translate goes on to the next translator when one fails, and passes it over for a while', () => {
  const h = apps({ settings: { [KEY.openai]: 'k', 'translate.first': 'es' }, phone: { model: true, pairs: { 'es>en': 'installed', 'en>es': 'installed' } } });
  h.translate();
  assert.deepEqual(h.captures, ['onboard:es,en']);
  h.hear('Hola', true, { language: 'es' });
  assert.deepEqual(h.requests.map(({ id }) => id), ['openai']);
  h.requests[0].options.onError('no network');
  assert.deepEqual(h.requests.map(({ id }) => id), ['openai', 'phone']);
  h.requests[1].options.onError('not now');
  assert.equal(h.requests[2].id, 'local');
  h.requests[2].done('Hello');
  h.hear('Gracias', true, { language: 'es' });
  assert.equal(h.requests[3].id, 'local', 'the only one that has not just failed');
});

test('a translation language is downloaded from the menu, and translating starts once it is there', async () => {
  const h = apps({ settings: { 'translate.first': 'es' }, phone: { pairs: { 'es>en': 'supported', 'en>es': 'supported' } } });
  const app = h.translate();
  assert.match(h.screen(app).text.replace(/\n/g, ' '), /can't translate Spanish to English.*Download in the app menu/);
  await select(h, 'Download Spanish ↔ English');
  assert.deepEqual([h.downloads[0].from, h.downloads[0].to], ['es', 'en']);
  assert.match(h.screen(app).status, /^Downloading/);
  h.downloads[0].done('cancelled');
  assert.match(h.screen(app).status, /^Not downloaded: cancelled/);
  h.phoneKnows({ 'es>en': 'installed', 'en>es': 'installed' });
  h.downloads[0].done('');
  assert.equal(h.captures.at(-1), 'onboard:es,en');
  assert.ok((await menu(h)).every((item) => !item.label.startsWith('Download')));
});

test('choosing one language for both trades them', () => {
  const { load } = apps().env;
  const { setTranslateLanguages, translateFirstSetting: first, translateSecondSetting: second } = load('apps/translate/translate-settings');
  setTranslateLanguages('en', 'en');
  assert.deepEqual([first.get(), second.get()], ['en', 'fa']);
  setTranslateLanguages('en', 'en');
  assert.deepEqual([first.get(), second.get()], ['fa', 'en']);
  setTranslateLanguages('auto', 'en');
  setTranslateLanguages('en', 'en');
  assert.deepEqual([first.get(), second.get()], ['en', 'fa']);
});
