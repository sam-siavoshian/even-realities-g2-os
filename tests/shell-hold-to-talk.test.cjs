const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');

/** A window that takes speech, with the microphone and recognizer played by the test. */
async function talking(voice, { prepare = async () => true } = {}) {
  const heard = [], microphone = [];
  const transcripts = new Set();
  const bridge = {
    onTranscript: (listener) => { transcripts.add(listener); return () => transcripts.delete(listener); },
    onStatus: () => () => {}, onSpeechEnd: () => () => {},
  };
  const env = shellEnv({ native: { 'native/voice-control': { voiceControlBridge: bridge } }, globals: { isIOS: true } });
  env.shell.config.prepareVoiceCapture = prepare;
  env.shell.config.actions = { ...env.shell.config.actions,
    startVoiceCapture: () => { microphone.push('on'); }, stopVoiceCapture: () => { microphone.push('off'); } };
  const app = env.openApp('terminal');
  let current = voice;
  app.window.longPressVoice = () => current;
  app.window.receiveTextInput = (text) => heard.push(text);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { env, app, heard, microphone, settle, setVoice: (next) => { current = next; },
    say: (text) => { for (const listener of transcripts) listener({ text, isFinal: true }); },
    waitForSend: () => new Promise((resolve) => setTimeout(resolve, 1400)) };
}

test('holding records and letting go sends, with nothing to confirm', async () => {
  const t = await talking('send');
  await t.env.send('long-press'); await t.settle();
  assert.deepEqual(t.microphone, ['on']);
  t.say('fix the tests');
  await t.env.send('long-press-release'); await t.waitForSend();
  assert.deepEqual(t.microphone, ['on', 'off']);
  assert.deepEqual(t.heard, ['fix the tests']);
  assert.equal(t.env.shell.hasOverlay(), false, 'the dialog is gone');
  assert.deepEqual(t.env.input, [], 'the window itself never saw the press');
});

test('in review mode the words wait for a tap', async () => {
  const t = await talking('review');
  await t.env.send('long-press'); await t.settle();
  t.say('rm the logs');
  await t.env.send('long-press-release'); await t.waitForSend();
  assert.deepEqual(t.heard, []);
  assert.equal(t.env.shell.hasOverlay(), true);
});

test('saying nothing sends nothing', async () => {
  const t = await talking('send');
  await t.env.send('long-press'); await t.settle();
  await t.env.send('long-press-release'); await t.waitForSend();
  assert.deepEqual(t.heard, []);
});

test('letting go before the microphone is ready leaves it listening until a tap', async () => {
  let ready;
  const t = await talking('send', { prepare: () => new Promise((resolve) => { ready = resolve; }) });
  await t.env.send('long-press', 'long-press-release');
  ready(true); await t.settle();
  assert.deepEqual(t.microphone, ['on']);
  t.say('hello');
  await t.env.send('click'); await t.waitForSend();
  assert.deepEqual(t.heard, ['hello']);
});

test('without a session, or from the sidebar, a hold opens the system menu as everywhere', async () => {
  const t = await talking(null);
  await t.env.send('long-press'); await t.settle();
  assert.deepEqual(t.microphone, []);
  assert.equal(t.env.shell.hasOverlay(), true);
  await t.env.send('long-press-release', 'double-click');
  t.setVoice('send');
  t.env.shell.yieldFocusToSidebar();
  await t.env.send('long-press'); await t.settle();
  assert.deepEqual(t.microphone, []);
  assert.equal(t.env.shell.hasOverlay(), true);
});
