const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

/**
 * The Android voice bridge over a fake native controller and cloud provider,
 * with a clock and timers the tests run by hand.
 */
function harness() {
  const controllers = [], clients = [], timers = new Map();
  let timerId = 0, now = 1_000_000;
  class FakeController {
    constructor() {
      this.calls = []; this.capturing = false; this.captureId = 0;
      controllers.push(this);
      // Setters the tests don't look at are only logged.
      return new Proxy(this, { get: (target, name) => name in target ? target[name] : (...args) => { target.calls.push([name, ...args]); } });
    }
    setListener(listener) { this.listener = listener; }
    start(mode, captureId) { this.calls.push(['start', mode]); this.captureId = captureId; this.capturing = true; }
    stop() { this.calls.push(['stop']); this.capturing = false; }
    isCapturing() { return this.capturing; }
    /** The native capture ended without being stopped: the glasses dropped the mic, say. */
    die(captureId = this.captureId) { this.capturing = false; this.listener.onStopped(captureId); }
    count(name) { return this.calls.filter(call => call[0] === name).length; }
  }
  class FakeDate extends Date { static now() { return now; } }
  const module = loader({
    global: { isAndroid: true },
    com: { faceclaw: { app: { FaceclawVoiceController: FakeController, FaceclawVoiceControllerListener: function (impl) { return impl; } } } },
    Date: FakeDate,
    // NativeScript's way to make a Java array.
    Array: class extends Array { static create() { return []; } },
    setTimeout(callback, ms) { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  }, {
    '@nativescript/core': { Utils: { android: { getApplicationContext: () => ({}) } } },
    './cloud-stt': { toJavaBytes: bytes => Array.from(bytes) },
    './cloud-stt-provider': {
      createCloudSttClient(options, callbacks) {
        if (options.provider !== 'soniox') return null;
        const client = { callbacks, started: 0, stopped: 0, finished: 0,
          start() { this.started++; }, stop() { this.stopped++; }, finish() { this.finished++; }, acceptPcm() {} };
        clients.push(client);
        return client;
      },
      transcriptionKey: options => `${options.provider}:${options.language ?? ''}`,
      transcriptionFor: ({ provider, language = '' }) => ({ provider, language }),
    },
    './mic-recording': { newRecordingPath: name => `/downloads/${name}.mka` },
    '../util/array-util': { toUint8Array: value => value },
  })('app/native/voice-control.ts');
  const options = (extra = {}) => ({
    communicator: {}, provider: 'onboard', elevenLabsApiKey: '', openAiApiKey: '', sonioxApiKey: '', ...extra,
  });
  return {
    ...module, controllers, clients, options,
    /** The delays of the timers waiting to fire. */
    pending: () => Array.from(timers.values(), timer => timer.ms),
    /** Fire every waiting timer, as if its delay had passed. */
    fire() { for (const [id, timer] of [...timers]) { timers.delete(id); now += timer.ms; timer.callback(); } },
    advance(ms) { now += ms; },
  };
}

test('moving a cloud capture to another language keeps the sentence in progress', () => {
  const h = harness();
  const bridge = new h.FaceclawVoiceControlBridge();
  const heard = [];
  bridge.onTranscript(({ text, isFinal }) => heard.push([text, isFinal]));
  bridge.startContinuousCapture(h.options({ provider: 'soniox', language: 'es' }));
  h.clients[0].callbacks.onTranscript({ text: 'Buenos', isFinal: false });
  h.clients[0].callbacks.onTranscript({ text: 'Buenos días', isFinal: false });
  bridge.retargetContinuousCapture(h.options({ provider: 'soniox', language: 'fr' }));
  assert.deepEqual(heard.at(-1), ['Buenos días', true]);
  // Nothing in progress: nothing to keep, and nothing twice.
  h.clients[1].callbacks.onTranscript({ text: 'Bonjour', isFinal: true });
  bridge.retargetContinuousCapture(h.options({ provider: 'soniox', language: 'es' }));
  assert.equal(heard.length, 4);
  h.clients[2].callbacks.onTranscript({ text: 'Hola', isFinal: false });
  bridge.stopContinuousCapture();
  assert.equal(heard.length, 5, 'closing the window settles nothing');
});

/** A bridge that heard half a sentence in Spanish; the finals it gave are collected. */
function halfway(extra) {
  const h = harness();
  const bridge = new h.FaceclawVoiceControlBridge(), finals = [];
  bridge.onTranscript(({ text, isFinal }) => { if (isFinal) finals.push(text); });
  const spanish = h.options({ provider: 'soniox', language: 'es', ...extra }), french = h.options({ provider: 'soniox', language: 'fr', ...extra });
  const say = (text) => h.clients.at(-1).callbacks.onTranscript({ text, isFinal: false });
  return { h, bridge, finals, spanish, french, say };
}

test('a sentence nobody finished is not handed to the next capture', () => {
  const ends = {
    'the window closed': ({ bridge }) => bridge.stopContinuousCapture(),
    'it ended as an utterance': ({ bridge }) => bridge.finishContinuousCapture(),
    'everything was stopped': ({ bridge }) => bridge.stop(),
    'the session ended': ({ bridge }) => bridge.handleSessionEnded(),
    'the provider gave up': ({ h }) => h.clients[0].callbacks.onError('Soniox: invalid request'),
    'the glasses dropped the mic': ({ h }) => h.controllers[0].die(),
  };
  for (const [name, end] of Object.entries(ends)) {
    for (const next of ['startPushToTalk', 'startContinuousCapture', 'resumeCapture']) {
      const c = halfway();
      c.bridge.startContinuousCapture(c.spanish);
      c.say('Buenos días');
      end(c);
      // The client that ended may still say something; one that gave up stays, silent.
      if (name !== 'the provider gave up') c.say('Buenos días a');
      c.bridge[next](c.french);
      c.bridge.retargetContinuousCapture(c.spanish);
      assert.deepEqual(c.finals, [], `${name}, then ${next}`);
    }
  }
});

test('a push-to-talk press that replaces a running capture is not given its sentence', () => {
  const c = halfway();
  c.bridge.startContinuousCapture(c.spanish);
  c.say('Buenos días');
  c.bridge.startPushToTalk(c.french);
  assert.deepEqual(c.finals, []);
});

test('what push-to-talk alone heard is not settled for a window that opens', () => {
  const c = halfway();
  c.bridge.startPushToTalk(c.spanish);
  c.say('Buenos días');
  c.bridge.startContinuousCapture(c.french);
  assert.deepEqual(c.finals, []);
  // Nor when the window shares the stream first and moves it then.
  const shared = halfway();
  shared.bridge.startPushToTalk(shared.spanish);
  shared.say('Buenos días');
  shared.bridge.startContinuousCapture(shared.spanish);
  shared.bridge.retargetContinuousCapture(shared.french);
  assert.deepEqual(shared.finals, []);
});

test('with "my voice only" a sentence without a verdict is not settled', () => {
  const c = halfway({ speakerVerification: { speakerModelPath: '', wearerEmbedding: [], threshold: 0.5 } });
  c.bridge.startContinuousCapture(c.spanish);
  c.say('Buenos días');
  c.bridge.retargetContinuousCapture(c.french);
  assert.deepEqual(c.finals, []);
});
