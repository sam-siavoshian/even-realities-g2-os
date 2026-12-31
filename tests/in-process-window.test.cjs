const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

/** An in-process window over the real layer stack. `defers`: the host paints inputs when `flush` runs, as iOS does. */
function windowEnv({ defers = true, handleInput = () => {} } = {}) {
  const frames = [], finished = [], pending = new Set(), errors = [];
  let nextFrame = 100, paints = 0;
  class GrayImage { constructor(width, height) { this.width = width; this.height = height; } }
  const load = loader({ console: { ...console, error: text => errors.push(text) } }, {
    '../../graphics/image': { GrayImage }, '../graphics/image': { GrayImage }, '../../graphics/plane': {},
    '../graphics/plane': { dimPlanes: planes => planes }, '../graphics/screen-size': { screenWidth: () => 640, screenHeight: () => 480 },
    '../../native/frame-timings': { startFrame: () => nextFrame++, annotateFrame() {}, finishFrame: (id, why) => finished.push([id, why]),
      span: (_id, _name, fn) => fn(), spanAsync: (_id, _name, fn) => fn(), runWithFrame: (_id, fn) => fn() },
    '../native/frame-timings': { spanCurrent: (_name, fn) => fn() },
    '../../util/render-freshness': { beginRenderPass() {}, endRenderPass: () => false },
    '../window-menu': { WindowMenuLayer: class { paint(_ctx, below) { return below(); } handleInput() {} } },
    './chrome-layer': { windowIcon: () => () => null }, './geometry': { appViewport: () => ({ width: 576, height: 260 }), setAppImmersive() {} },
    './shell': { shell: { isWindowFocused: () => true, openSystemMenu() {},
      deferInputPaint(paint) { if (defers) pending.add(paint); return defers; } } },
  });
  const { makeInputEvent } = load('app/ui/gestures.ts');
  const { createInProcessWindow } = load('app/ui/shell/in-process-window.ts');
  let position = 0;
  const app = createInProcessWindow({
    appId: 'test', windowId: 'test', title: 'Test', iconLetter: 'T', closeable: true,
    baseLayer: {
      paint: ({ stack }) => { paints++; return Object.assign(new GrayImage(1, 1), { position, depth: stack.depth }); },
      handleInput(event, ctx) { if (event.type === 'scroll-down') position++; return handleInput(event, ctx, app); },
    },
    menuItems: () => [{ label: 'One', onSelect() {} }],
    actions: load('app/ui/layers.ts').noopLayerActions, setSurfaceVisible() {},
    submitFrame: async (planes, _ms, frameId) => { frames.push({ frameId, position: planes[0].image.position }); },
  });
  let nextInput = 1;
  return { app, frames, finished, errors, paints: () => paints, pending,
    input: type => app.window.handleInput(makeInputEvent({ type }), nextInput++),
    settle: () => { for (const paint of pending) paint.settle(); },
    async flush() { const paints = [...pending]; pending.clear(); for (const paint of paints) await paint.paint(); } };
}

test('a burst of inputs submits one frame at the newest state; each skipped frame is closed off', async () => {
  const env = windowEnv();
  await env.input('scroll-down'); env.settle(); await env.input('scroll-down'); env.settle(); await env.input('scroll-down');
  assert.deepEqual(env.frames, []);
  assert.equal(env.paints(), 2, 'layers that advance as they paint still do, for each input that is not shown');
  await env.flush();
  assert.deepEqual(env.frames, [{ frameId: 1, position: 3 }]);
  assert.deepEqual(env.finished, [[2, 'coalesced into frame#1'], [3, 'coalesced into frame#1']]);
  await env.flush(); env.settle();
  assert.equal(env.frames.length, 1); assert.equal(env.paints(), 3, 'nothing left to settle');
});

test('a host that does not defer paints every input before the next', async () => {
  const env = windowEnv({ defers: false });
  await env.input('scroll-down'); await env.input('scroll-down');
  assert.deepEqual(env.frames, [{ frameId: 1, position: 1 }, { frameId: 2, position: 2 }]);
});

test('touch reports reach the layer but repaint only what it asks for', async () => {
  const seen = [];
  const env = windowEnv({ handleInput: event => { seen.push(event.type); } });
  await env.input('ring-press'); await env.input('long-press-release'); await env.flush();
  assert.deepEqual(seen, ['ring-press', 'long-press-release']);
  assert.deepEqual(env.frames, []); assert.equal(env.finished.length, 2);

  for (const defers of [true, false]) {
    const asking = windowEnv({ defers, handleInput: (_event, ctx) => ctx.actions.requestRender() });
    await asking.input('ring-press'); await asking.flush();
    assert.equal(asking.frames.length, 1, 'a layer that acted on the touch is shown');
    const pushing = windowEnv({ defers, handleInput: (_event, ctx) => ctx.stack.push({ paint: (_c, below) => below(), handleInput() {} }) });
    await pushing.input('ring-press'); await pushing.flush();
    assert.equal(pushing.frames.length, 1, 'so is a layer it opened');
  }
});

test('a render requested while handling an input joins the input\'s own', async () => {
  const env = windowEnv({ handleInput: (_event, ctx) => { ctx.actions.requestRender(); ctx.actions.requestRender(); } });
  await env.input('scroll-down'); await env.flush();
  assert.equal(env.frames.length, 1);
  // One from outside paints at once and covers the input waiting.
  await env.input('scroll-down'); env.app.requestRender(); await env.flush();
  assert.deepEqual(env.frames.map(frame => frame.position), [1, 2]);
});

test('an async handler shows what it asks for while it waits, and its result after', async () => {
  let finish;
  const env = windowEnv({ handleInput: (_event, ctx) => { ctx.actions.requestRender(); return new Promise(resolve => { finish = resolve; }); } });
  const handled = env.input('scroll-down');
  await env.flush(); assert.equal(env.frames.length, 1, 'a spinner, say');
  finish(); await handled; await env.flush();
  assert.equal(env.frames.length, 2);
});

test('a handler that throws leaves the window able to repaint', async () => {
  let failing = true;
  const env = windowEnv({ handleInput: () => { if (failing) throw new Error('bad input'); } });
  await assert.rejects(env.input('scroll-down'), /bad input/);
  env.app.requestRender(); assert.equal(env.frames.length, 1, 'painted at once: no input is being handled');
  failing = false; await env.input('scroll-down'); await env.flush();
  assert.deepEqual(env.frames.map(frame => frame.position), [1, 2]);
});

test('a window closed before its deferred paint submits nothing', async () => {
  const env = windowEnv();
  await env.input('scroll-down'); env.app.window.close(); env.settle(); await env.flush();
  assert.deepEqual(env.frames, []); assert.equal(env.paints(), 0);
  assert.deepEqual(env.finished, [[1, 'discarded: window closed']]);
});
