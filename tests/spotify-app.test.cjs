// The Spotify app, driven gesture by gesture in the real shell against a fake
// Spotify: what each control asks Spotify for, and what the wearer sees meanwhile.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CLIENT_ID, fakeSettings, plain, playbackBody } = require('./helpers/spotify.cjs');
const { COMPUTERS, detailed, spotifyApp } = require('./helpers/spotify-app.cjs');

/** Run with an open app, closing it after: its progress timer would keep the test alive. */
async function withApp(options, run) {
  const e = spotifyApp(options);
  // From the ring: taps on the glasses' arms in quick succession turn the display off.
  e.send = async (...types) => { for (const type of types) await e.shell.receiveInput(e.makeInputEvent({ type, source: 'ring' })); };
  try {
    await e.ready();
    await run(e);
  } finally {
    e.close();
  }
}
const nowPlaying = (e) => e.app.stack.layers[0].inner;
const NO_DEVICE = { status: 404, body: { error: { status: 404, reason: 'NO_ACTIVE_DEVICE', message: 'none' } } };
const rows = (e) => plain((e.top().list ?? e.top()).source.rows()?.map((row) => row.title) ?? null);
const labels = (e) => plain(e.top().items.map((item) => item.label));
const select = async (e, title) => {
  const index = rows(e).indexOf(title);
  assert.ok(index >= 0, `no row "${title}" in ${rows(e)}`);
  for (let i = 0; i < rows(e).length; i++) await e.send('scroll-up');
  for (let i = 0; i < index; i++) await e.send('scroll-down');
};
const pick = async (e, title) => { await select(e, title); await e.send('click'); await e.settle(); };
const press = async (e, control) => { nowPlaying(e).selected = control; await e.send('click'); await e.settle(); };
/** Open something from the page behind the last control. */
const open = async (e, title) => { await press(e, 'more'); await pick(e, title); };
const moreRow = (e, title) => e.top().source.rows().find((row) => row.title === title);

test('the front page has four controls with play in hand; up, down and right step along them, round the ends', () => withApp({}, async (e) => {
  const player = nowPlaying(e);
  const seen = [player.selected];
  for (let i = 0; i < 3; i++) { await e.send('scroll-down'); seen.push(player.selected); }
  assert.deepEqual(seen, ['play', 'next', 'more', 'previous']);
  await e.send('swipe-right'); assert.equal(player.selected, 'play');
  await e.send('swipe-down'); assert.equal(player.selected, 'next');
  await e.send('swipe-up', 'scroll-up'); assert.equal(player.selected, 'previous');
}));

test('left and a double-click on the front page both lead to the sidebar, signed in or out', async () => {
  for (const settings of [undefined, fakeSettings()]) {
    await withApp(settings ? { settings } : {}, async (e) => {
      for (const back of ['swipe-left', 'double-click']) {
        await e.send(back);
        assert.equal(e.where(), 'switcher:spotify', back);
        e.shell.focusWindow('spotify');
      }
    });
  }
});

test('with nothing playing, only play and more are reachable, and play puts the last song on again', () => withApp({ routes: {
  'GET /me/player': { status: 204 },
  'PUT /me/player/play': (call) => call.query.device_id ? { status: 204 } : NO_DEVICE,
} }, async (e) => {
  const player = nowPlaying(e);
  const seen = new Set();
  for (let i = 0; i < 5; i++) { seen.add(player.selected); await e.send('scroll-down'); }
  assert.deepEqual([...seen], ['play', 'more']);
  await press(e, 'play');
  const [, second] = e.requests('PUT', '/me/player/play');
  assert.equal(second.query.device_id, 'phone');
  assert.deepEqual(JSON.parse(second.body), { uris: ['spotify:track:a'] });
}));

test('everything else is one page away; opening something takes its place, switching something stays', () => withApp({}, async (e) => {
  await press(e, 'more');
  assert.deepEqual(rows(e), ['Search', 'Library', 'Play on', 'Volume', 'Like song', 'Queue', 'Shuffle', 'Repeat', 'This song', 'Account']);
  await pick(e, 'Shuffle');
  assert.equal(moreRow(e, 'Shuffle').subtitle, 'On');
  await pick(e, 'Like song');
  assert.ok(rows(e).includes('Liked'));
  assert.equal(e.top().selectedRow.title, 'Liked');
  await pick(e, 'Repeat');
  assert.equal(moreRow(e, 'Repeat').subtitle, 'All');
  await pick(e, 'Queue');
  assert.equal(e.top().source.title, 'Queue');
  await e.send('double-click');
  assert.equal(e.top(), e.app.stack.layers[0]);
}));

test('left never changes anything: it closes the volume and the jump panel like every other page', () => withApp({}, async (e) => {
  await open(e, 'Volume');
  await e.send('swipe-left'); assert.ok(e.app.stack.isAtBase());
  await open(e, 'Volume');
  await e.send('scroll-up', 'click'); assert.ok(e.app.stack.isAtBase());
  await open(e, 'This song');
  await e.send('click', 'swipe-left'); await e.settle();
  assert.ok(e.app.stack.isAtBase());
  assert.equal(e.requests('PUT', '/me/player/seek').length, 0);
}));

test('a click shows its effect before Spotify answers, and takes it back if Spotify refuses', async () => {
  let answer;
  await withApp({ routes: { 'PUT /me/player/pause': { status: 204 } } }, async (e) => {
    e.service.client.pause = () => new Promise((_resolve, reject) => { answer = reject; });
    await e.send('click');
    assert.equal(e.service.player.snapshot().playbackState, 'paused');
    answer(new Error('refused')); await e.settle();
    assert.equal(e.service.player.snapshot().playbackState, 'playing');
    assert.match(e.service.player.snapshot().notice, /refused/);
  });
});

test('next shows the queued song at once and ignores Spotify still reporting the old one', () => withApp({}, async (e) => {
  const player = e.service.player;
  nowPlaying(e).selected = 'next';
  await e.send('click');
  assert.equal(player.snapshot().title, 'Song b');
  await e.send('click'); await e.settle();
  assert.equal(player.snapshot().title, 'Song c');
  assert.equal(e.requests('POST', '/me/player/next').length, 2);
  // The settle poll still answers with song a.
  e.timers.advance(600); await e.settle();
  assert.equal(player.snapshot().title, 'Song c');
  // Spotify insisting is believed in the end.
  e.timers.advance(5_000); await e.settle();
  assert.equal(player.snapshot().title, 'Song a');
}));

test('previous right after next shows the song gone back to', () => withApp({}, async (e) => {
  const player = e.service.player;
  nowPlaying(e).selected = 'next'; await e.send('click');
  assert.equal(player.snapshot().title, 'Song b');
  nowPlaying(e).selected = 'previous'; await e.send('click'); await e.settle();
  e.timers.advance(600); await e.settle();
  assert.equal(player.snapshot().title, 'Song a');
}));

test('a reading taken before a command does not undo it', () => withApp({}, async (e) => {
  const player = e.service.player;
  const playback = e.service.client.playback.bind(e.service.client);
  let release;
  e.service.client.playback = async () => { const old = await playback(); await new Promise((resolve) => { release = resolve; }); return old; };
  const refresh = player.refresh(); await e.settle();
  e.service.client.playback = playback;
  await player.sendCustomAction('shuffle');
  release(); await refresh; await e.settle();
  assert.equal(player.modes().shuffle, true);
}));

test('play and pause can be pressed again at once, whatever Spotify last said about them', () => withApp({}, async (e) => {
  const { player, client } = e.service;
  client.pause = client.play = () => new Promise(() => {});
  const pressed = [];
  for (let i = 0; i < 3; i++) { await e.send('click'); pressed.push(player.snapshot().playbackState); }
  assert.deepEqual(pressed, ['paused', 'playing', 'paused']);
  // Spotify still reports it playing, and so that it can't be resumed.
  await player.refresh();
  assert.equal(player.snapshot().playbackState, 'paused');
  assert.equal(player.snapshot().canPlayPause, true);
}));

test('a command that fails late does not bring back what was playing before it', () => withApp({}, async (e) => {
  const { player, client } = e.service;
  let refuse;
  client.setShuffle = () => new Promise((_resolve, reject) => { refuse = reject; });
  void player.sendCustomAction('shuffle');
  const playback = client.playback.bind(client);
  client.playback = async () => ({ ...await playback(), item: { ...player.currentItem(), uri: 'spotify:track:z', name: 'Song z' } });
  await player.refresh();
  assert.equal(player.snapshot().title, 'Song z');
  refuse(new Error('refused')); await e.settle();
  assert.equal(player.snapshot().title, 'Song z');
  e.timers.advance(0); await e.settle();
  assert.equal(player.modes().shuffle, false);
}));

test('the queue says it is loading until it has been read, and gives up on a read that fails', () => withApp({}, async (e) => {
  const { client, player } = e.service;
  player.accountChanged();
  let answer;
  client.queue = () => new Promise((_resolve, reject) => { answer = reject; });
  await player.refresh();
  await open(e, 'Queue');
  assert.equal(rows(e), null);
  answer(new Error('down')); await e.settle();
  assert.deepEqual(rows(e), []);
}));

test('a song that is in a list twice does not hold the selection back', () => withApp({ routes: {
  'GET /playlists/p1/items': { body: { items: ['a', 'b', 'a', 'c'].map((id) => ({ item: detailed(id) })), next: null } },
} }, async (e) => {
  await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, 'Morning run');
  const seen = [];
  for (let i = 0; i < 5; i++) { await e.send('scroll-down'); e.app.stack.paint(); seen.push(e.top().selectedRow.title); }
  assert.deepEqual(seen, ['Shuffle', 'Song a', 'Song b', 'Song a', 'Song c']);
}));

test('a list that is open shows what was added to it, and keeps its rows until then', () => {
  const songs = ['a', 'b'], liked = ['a', 'b'];
  return withApp({ routes: {
    'GET /playlists/p1/items': () => ({ body: { items: songs.map((id) => ({ item: detailed(id) })), next: null } }),
    'POST /playlists/p1/items': () => { songs.push('b'); return { status: 201, body: {} }; },
    'GET /me/tracks': () => ({ body: { items: liked.map((id) => ({ track: detailed(id) })), next: null } }),
    'PUT /me/library': () => { liked.unshift('c'); return { status: 200 }; },
  } }, async (e) => {
    await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, 'Morning run');
    await select(e, 'Song b'); await e.send('short-then-long-press'); await pickItem(e, 'Add to playlist');
    await e.send('click');
    assert.ok(rows(e), 'not loading again');
    await e.settle();
    assert.deepEqual(rows(e), ['Play', 'Shuffle', 'Song a', 'Song b', 'Song b']);
    await e.send('double-click', 'double-click'); await pick(e, 'Liked Songs');
    await select(e, 'Song b'); await e.send('short-then-long-press'); await pickItem(e, 'Like song');
    assert.deepEqual(rows(e), ['Play', 'Shuffle', 'Song c', 'Song a', 'Song b']);
    assert.equal(e.top().selectedRow.title, 'Song b');
  });
});

test('the setup help fits this app: signing in is not optional here, and there is no voice', () => withApp({ settings: fakeSettings() }, async (e) => {
  await e.send('click'); await e.settle();
  await pickItem(e, 'Account'); await pickItem(e, 'Setup help');
  assert.match(e.top().documentText, /needs a Spotify developer app/);
  assert.doesNotMatch(e.top().documentText, /optional|voice/i);
  await e.send('double-click', 'double-click', 'double-click', 'short-then-long-press');
  const account = e.top().items.find((item) => item.label === 'Account');
  assert.doesNotMatch(account.description, /optional|voice/i);
}));

test('a playlist opens to its songs; a song plays in it, named at once, and leads back to the player', () => withApp({}, async (e) => {
  await open(e, 'Library');
  assert.deepEqual(rows(e), ['Recently played', 'Playlists', 'Liked Songs', 'Albums', 'Artists', 'Podcasts']);
  await pick(e, 'Playlists');
  await pick(e, 'Morning run');
  assert.deepEqual(rows(e), ['Play', 'Shuffle', 'Song a', 'Song b', 'Song c']);
  await pick(e, 'Song b');
  assert.equal(e.top(), e.app.stack.layers[0]);
  assert.equal(nowPlaying(e).starting.title, 'Song b');
  assert.deepEqual(JSON.parse(e.requests('PUT', '/me/player/play')[0].body), { context_uri: 'spotify:playlist:p1', offset: { uri: 'spotify:track:b' } });
}));

test('a double-click goes back one page at a time, with the selection where it was', () => withApp({}, async (e) => {
  await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, 'Morning run');
  await e.send('double-click');
  assert.equal(e.top().selectedRow.title, 'Morning run');
  await e.send('double-click');
  assert.equal(e.top().selectedRow.title, 'Playlists');
  await e.send('double-click');
  assert.equal(nowPlaying(e).selected, 'more');
}));

test('a playlist Spotify will not list plays whole; shuffle starts anywhere in the list and turns shuffle on', () => withApp({}, async (e) => {
  await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, "Today's Top Hits");
  assert.deepEqual(JSON.parse(e.requests('PUT', '/me/player/play')[0].body), { context_uri: 'spotify:playlist:p3' });
  await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, 'Morning run'); await pick(e, 'Shuffle');
  const body = JSON.parse(e.requests('PUT', '/me/player/play')[1].body);
  assert.equal(body.context_uri, 'spotify:playlist:p1');
  assert.match(body.offset.uri, /^spotify:track:[abc]$/);
  assert.equal(e.requests('PUT', '/me/player/shuffle')[0].query.state, 'true');
}));

test('a pick that fails to start says why instead of naming it as playing', () => withApp({ routes: {
  'PUT /me/player/play': { status: 403, body: { error: { status: 403, reason: 'PREMIUM_REQUIRED', message: 'x' } } },
} }, async (e) => {
  await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, 'Morning run'); await pick(e, 'Song b');
  assert.equal(nowPlaying(e).starting, null);
  assert.match(e.service.player.snapshot().notice, /Premium/);
  assert.equal(e.service.player.snapshot().title, 'Song a');
}));

test('a list that fails to load says so and a click tries again', () => {
  let broken = true;
  return withApp({ routes: { 'GET /me/albums': () => broken ? { status: 500, body: { error: { status: 500, message: 'down' } } }
    : { body: { items: [{ album: { id: 'al', name: 'Discovery', uri: 'spotify:album:al', artists: [{ name: 'Daft Punk' }] } }], next: null } } } }, async (e) => {
    await open(e, 'Library'); await pick(e, 'Albums');
    assert.equal(rows(e), null);
    assert.ok(e.top().source.error());
    broken = false;
    await e.send('click'); await e.settle();
    assert.deepEqual(rows(e), ['Discovery']);
  });
});

test('search listens at once, finds by voice, and plays a result among the others', () => withApp({}, async (e) => {
  await open(e, 'Search');
  assert.equal(e.voice.started, 1);
  e.voice.say('daft', false);
  assert.equal(e.requests('GET', '/search').length, 0);
  e.voice.say('Daft punk.'); await e.settle();
  assert.equal(e.voice.stopped, 1);
  assert.equal(e.requests('GET', '/search')[0].query.q, 'Daft punk');
  assert.deepEqual(rows(e), ['Song x', 'Song y', 'Daft Punk', 'Discovery', 'This Is Daft Punk', 'Speak again', 'Type on phone']);
  await pick(e, 'Song y');
  assert.deepEqual(JSON.parse(e.requests('PUT', '/me/player/play')[0].body), { uris: ['spotify:track:x', 'spotify:track:y'], offset: { uri: 'spotify:track:y' } });
}));

test('the search microphone closes on back, on the screen going off, and on leaving the app', () => withApp({}, async (e) => {
  await open(e, 'Search'); await e.send('double-click');
  assert.deepEqual([e.voice.started, e.voice.stopped, e.voice.transcript.size], [1, 1, 0]);
  await open(e, 'Search'); e.shell.sleep(); 
  assert.deepEqual([e.voice.started, e.voice.stopped, e.voice.transcript.size], [2, 2, 0]);
  e.shell.wake('window'); await e.settle();
  await e.send('click'); assert.equal(e.voice.started, 3);
  e.shell.focusWindow('launcher');
  assert.deepEqual([e.voice.stopped, e.voice.transcript.size], [3, 0]);
}));

test('a click before anything is heard types on the phone; a click after searches for it', () => withApp({}, async (e) => {
  await open(e, 'Search'); await e.send('click');
  assert.equal(e.typing.length, 1);
  e.settings.setStringSetting('music.spotify.searchQuery', 'discovery');
  e.typing[0].done(); await e.settle();
  assert.equal(e.requests('GET', '/search')[0].query.q, 'discovery');
  await pick(e, 'Speak again'); e.voice.say('one more', false);
  await e.send('click'); await e.settle();
  assert.equal(e.requests('GET', '/search')[1].query.q, 'one more');
  // Backing out of a new search keeps the results.
  await pick(e, 'Speak again'); await e.send('double-click');
  assert.equal(rows(e)[0], 'Song x');
}));

test('text spoken to the app is a search', () => withApp({}, async (e) => {
  e.app.window.receiveTextInput('around the world'); await e.settle();
  assert.equal(e.requests('GET', '/search')[0].query.q, 'around the world');
  assert.equal(rows(e)[0], 'Song x');
}));

test("a song's menu queues it, adds it to a playlist and opens its album and artists", () => withApp({ routes: {
  'GET /artists/ar1/albums': { body: { items: [{ id: 'al', name: 'Discovery', uri: 'spotify:album:al', artists: [{ name: 'Band' }] }], next: null } },
} }, async (e) => {
  await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, 'Morning run'); await select(e, 'Song b');
  await e.send('short-then-long-press');
  assert.deepEqual(labels(e), ['Play next', 'Like song', 'Add to playlist', 'Go to Band', 'Go to Guest', 'Go to album']);
  await e.send('click'); await e.settle();
  assert.equal(e.requests('POST', '/me/player/queue')[0].query.uri, 'spotify:track:b');
  assert.equal(e.service.player.snapshot().notice, 'Plays next');
  await e.send('short-then-long-press'); await e.send('scroll-down', 'scroll-down', 'click'); await e.settle();
  assert.deepEqual(rows(e), ['Morning run', 'Focus']);
  await pick(e, 'Focus');
  assert.deepEqual(JSON.parse(e.requests('POST', '/playlists/p2/items')[0].body), { uris: ['spotify:track:b'] });
  await e.send('short-then-long-press'); await e.send('scroll-down', 'scroll-down', 'scroll-down', 'click'); await e.settle();
  assert.equal(e.top().source.title, 'Band');
  assert.ok(rows(e).includes('Discovery'));
}));

test('jump to moves by ten seconds and only a click seeks', () => withApp({}, async (e) => {
  await open(e, 'This song');
  assert.equal(labels(e)[0], 'Jump to');
  await e.send('click', 'scroll-down', 'swipe-down', 'scroll-up', 'double-click'); await e.settle();
  assert.equal(e.requests('PUT', '/me/player/seek').length, 0);
  await open(e, 'This song'); await e.send('click', 'scroll-down', 'swipe-down', 'click'); await e.settle();
  assert.equal(e.requests('PUT', '/me/player/seek')[0].query.position_ms, '50000');
  // The settle poll still says 0:30.
  e.timers.advance(600); await e.settle();
  assert.ok(e.service.player.snapshot().positionMs >= 50_000);
}));

test('playback moves to another device, and restricted ones are not offered', () => withApp({}, async (e) => {
  await open(e, 'Play on');
  assert.deepEqual(rows(e), ["Jim's iPhone", 'MacBook']);
  await pick(e, 'MacBook');
  assert.deepEqual(JSON.parse(e.requests('PUT', '/me/player')[0].body), { device_ids: ['mac'], play: true });
}));

// ---- starting music where Spotify isn't running ----

const NOTHING_OPEN = { 'GET /me/player': { status: 204 }, 'GET /me/player/devices': { body: { devices: [] } },
  'PUT /me/player/play': (call) => call.query.device_id ? { status: 204 } : NO_DEVICE };
const opened = (name) => () => [['onOpen'], ['onText', `SPOTIFY-NAME ${name}`], ['onText', 'SPOTIFY-OPENED']];
/** Let the fake clock and the answers to it run on. */
const wait = async (e, ms, stepMs = 1_000) => { for (let i = 0; i < ms; i += stepMs) { e.timers.advance(stepMs); await e.settle(); } };
const startStatus = (e) => plain(nowPlaying(e).host.deviceStart());
const computerDevice = (id, name, extra = {}) => ({ id, name, type: 'Computer', is_active: false, ...extra });

test('with no device open, play asks where; a computer gets Spotify opened, and the last song starts there', async () => {
  let devices = [];
  await withApp({ computers: COMPUTERS, routes: { ...NOTHING_OPEN, 'GET /me/player/devices': () => ({ body: { devices } }) },
    ssh: opened("Jim's Mac mini") }, async (e) => {
    await press(e, 'play');
    assert.equal(e.top().source.title, 'Play on');
    assert.deepEqual(rows(e), ['Linux PC', 'MacBook', 'Mac mini']);
    await pick(e, 'Mac mini');
    assert.ok(e.app.stack.isAtBase());
    assert.equal(e.sshCalls.length, 1);
    assert.deepEqual([e.sshCalls[0].endpoint.host, e.sshCalls[0].endpoint.user, plain(e.sshCalls[0].endpoint.hostKeys)], ['mini.example', 'jim', ['key']]);
    assert.equal(startStatus(e).title, 'Connecting to Mac mini...');
    devices = [computerDevice('other', 'MacBook'), computerDevice('mini', 'Jim’s Mac mini')];
    await wait(e, 2_000);
    const play = e.requests('PUT', '/me/player/play').at(-1);
    assert.equal(play.query.device_id, 'mini');
    assert.deepEqual(JSON.parse(play.body), { uris: ['spotify:track:a'] });
    assert.equal(startStatus(e), null);
    // From now on it is known by the name Spotify has for it.
    await open(e, 'Play on');
    assert.deepEqual(rows(e), ['MacBook', 'Jim’s Mac mini', 'Linux PC']);
  });
});

test('a pick with nowhere to play is kept while a device is chosen and started', async () => {
  let devices = [];
  await withApp({ computers: COMPUTERS, routes: { ...NOTHING_OPEN, 'GET /me/player/devices': () => ({ body: { devices } }) }, ssh: opened('box') }, async (e) => {
    await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, 'Morning run'); await pick(e, 'Song b');
    assert.equal(e.top().source.title, 'Play "Song b" on');
    await pick(e, 'Linux PC');
    assert.equal(startStatus(e).detail, 'Song b');
    // Spotify names it otherwise, but it is the only computer to have shown up.
    devices = [computerDevice('new', 'Living room')];
    await wait(e, 36_000);
    const play = e.requests('PUT', '/me/player/play').at(-1);
    assert.equal(play.query.device_id, 'new');
    assert.deepEqual(JSON.parse(play.body), { context_uri: 'spotify:playlist:p1', offset: { uri: 'spotify:track:b' } });
  });
});

test('another computer that comes online meanwhile is not taken for the one chosen, nor remembered as it', async () => {
  const air = computerDevice('air', 'MacBook Air');
  let devices = [];
  const options = { computers: COMPUTERS, routes: { ...NOTHING_OPEN, 'GET /me/player/devices': () => ({ body: { devices } }) }, ssh: opened("Alex's Mac mini") };
  const playedOn = (e) => e.requests('PUT', '/me/player/play').map((call) => call.query.device_id).filter(Boolean);
  await withApp(options, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini');
    devices = [air];
    await wait(e, 20_000);
    assert.deepEqual(playedOn(e), []);
    devices = [air, computerDevice('mini', 'Alex’s Mac mini')];
    await wait(e, 2_000);
    assert.deepEqual(playedOn(e), ['mini']);
  });
  devices = [];
  await withApp(options, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini');
    devices = [air];
    await wait(e, 36_000);
    assert.deepEqual(playedOn(e), ['air'], 'at the last it is the best guess');
    await open(e, 'Play on');
    assert.deepEqual(rows(e), ['MacBook Air', 'Linux PC', 'MacBook', 'Mac mini'], 'but only a guess');
  });
  devices = [];
  await withApp(options, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini');
    devices = [air, computerDevice('pro', 'MacBook Pro')];
    await wait(e, 47_000);
    assert.deepEqual(playedOn(e), [], 'no guess between two');
    assert.equal(startStatus(e).failed, true);
  });
});

test('that a device did not start is said for a while, or until leaving, and then play resumes what is paused', async () => {
  const paused = playbackBody({ item: detailed('a'), is_playing: false, actions: { disallows: { pausing: true } } });
  for (const [name, pass] of [['time', (e) => wait(e, 31_000)], ['leaving', async (e) => { e.shell.focusWindow('launcher'); e.shell.focusWindow('spotify'); await e.settle(); }]]) {
    await withApp({ computers: COMPUTERS, routes: { 'GET /me/player': { body: paused } }, ssh: () => [['onText', 'SPOTIFY-MISSING']] }, async (e) => {
      await open(e, 'Play on'); await pick(e, 'Mac mini'); await e.settle();
      assert.equal(startStatus(e).failed, true);
      await pass(e);
      assert.equal(startStatus(e), null, name);
      await press(e, 'play');
      assert.ok(e.app.stack.isAtBase());
      assert.equal(e.service.player.snapshot().playbackState, 'playing');
    });
  }
});

test('a computer already running Spotify is played on without opening anything', () => withApp({ computers: COMPUTERS, routes: {
  ...NOTHING_OPEN, 'GET /me/player/devices': [{ body: { devices: [] } }, { body: { devices: [] } }, { body: { devices: [computerDevice('book', 'MacBook')] } }] } }, async (e) => {
  await press(e, 'play'); await pick(e, 'MacBook');
  assert.equal(e.sshCalls.length, 0);
  assert.equal(e.requests('PUT', '/me/player/play').at(-1).query.device_id, 'book');
}));

test('why a computer did not start is said, and play offers the devices again with the pick kept', async () => {
  const failures = [
    [[['onText', 'SPOTIFY-MISSING']], /isn't installed/],
    [[['onText', 'SPOTIFY-NO-SCREEN']], /signed in at its screen/],
    [[['onFailure', { kind: 'network', message: 'dial tcp: timeout' }]], /reached/],
    [[['onFailure', { kind: 'hostkey-unknown', message: '' }]], /in Terminal first/],
    [[['onFailure', { kind: 'auth', message: '' }]], /in Terminal first/],
    [[['onClosed', { exitStatus: 1 }]], /didn't open/],
  ];
  for (const [events, reason] of failures) {
    await withApp({ computers: COMPUTERS, routes: NOTHING_OPEN, ssh: () => events }, async (e) => {
      await press(e, 'play'); await pick(e, 'Mac mini'); await e.settle();
      assert.equal(startStatus(e).title, "Can't start Mac mini");
      assert.match(startStatus(e).detail, reason);
      assert.equal(e.sshCalls[0].closed, true);
      await press(e, 'play');
      assert.equal(e.top().source.title, 'Play on');
    });
  }
});

test('a computer that never answers, or whose Spotify never connects, is given up on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withApp({ computers: COMPUTERS, routes: NOTHING_OPEN }, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini');
    assert.equal(startStatus(e).title, 'Starting Spotify on Mac mini...');
    t.mock.timers.tick(20_000); await e.settle();
    assert.match(startStatus(e).detail, /isn't answering/);
    assert.equal(e.sshCalls[0].closed, true);
  });
  t.mock.timers.reset();
  await withApp({ computers: COMPUTERS, routes: NOTHING_OPEN, ssh: opened('Mini') }, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini'); await wait(e, 47_000);
    assert.match(startStatus(e).detail, /signed in there/);
    const asked = e.f.calls.length;
    e.shell.focusWindow('launcher'); await wait(e, 60_000);
    assert.equal(e.f.calls.length, asked);
  });
});

test('offline, rate limited or without Premium, starting a device says so', async () => {
  const limited = { status: 429, body: { error: { status: 429, message: 'slow down' } } };
  await withApp({ computers: COMPUTERS, routes: { ...NOTHING_OPEN, 'GET /me/player/devices': [{ body: { devices: [] } }, { body: { devices: [] } }, { body: { devices: [] } }, limited] },
    ssh: opened('Mini') }, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini');
    const before = e.requests('GET', '/me/player/devices').length;
    await wait(e, 50_000);
    assert.match(startStatus(e).detail, /limiting requests/);
    assert.ok(e.requests('GET', '/me/player/devices').length - before <= 5, 'asks less and less often once told to');
  });
  await withApp({ computers: COMPUTERS, ssh: opened('Mini'), routes: { ...NOTHING_OPEN,
    'GET /me/player/devices': [{ body: { devices: [] } }, { body: { devices: [] } }, { body: { devices: [computerDevice('mini', 'Mini')] } }],
    'PUT /me/player/play': (call) => call.query.device_id ? { status: 403, body: { error: { status: 403, reason: 'PREMIUM_REQUIRED', message: 'x' } } } : NO_DEVICE } }, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini'); await wait(e, 2_000);
    assert.match(startStatus(e).detail, /Premium/);
    assert.equal(e.requests('PUT', '/me/player/play').filter((call) => call.query.device_id).length, 1);
  });
  await withApp({ computers: COMPUTERS, routes: NOTHING_OPEN }, async (e) => {
    await press(e, 'play');
    e.service.client.fetchImpl = async () => { throw new Error('offline'); };
    await pick(e, 'Mac mini');
    assert.match(startStatus(e).detail, /Can't reach Spotify/);
    assert.equal(e.sshCalls.length, 0);
    await press(e, 'more'); await pick(e, 'Play on');
    assert.match(e.top().source.error(), /Can't reach Spotify/);
  });
});

test('a device that has only just appeared may turn down the first request', async () => {
  let refusals = 2;
  await withApp({ computers: COMPUTERS, ssh: opened('Mini'), routes: { ...NOTHING_OPEN,
    'GET /me/player/devices': [{ body: { devices: [] } }, { body: { devices: [] } }, { body: { devices: [computerDevice('mini', 'Mini')] } }],
    'PUT /me/player/play': (call) => !call.query.device_id ? NO_DEVICE : refusals-- > 0 ? { status: 404, body: { error: { status: 404, message: 'Device not found' } } } : { status: 204 } } }, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini'); await wait(e, 7_000);
    assert.equal(startStatus(e), null);
    assert.equal(e.requests('PUT', '/me/player/play').filter((call) => call.query.device_id).length, 3);
  });
});

test('the iPhone asks to be opened when it has to be, and plays as soon as it is', async () => {
  let devices = [], finish, cancelled = 0;
  const opener = { open: (waiting) => { waiting(); return new Promise((resolve) => { finish = resolve; }); }, cancel: () => { cancelled++; finish?.(false); } };
  await withApp({ opener, routes: { ...NOTHING_OPEN, 'GET /me/player/devices': () => ({ body: { devices } }) } }, async (e) => {
    await press(e, 'play');
    assert.deepEqual(rows(e), ['iPhone']);
    await pick(e, 'iPhone');
    assert.match(startStatus(e).title, /Open Spotify on your iPhone/);
    await wait(e, 100_000);
    assert.equal(startStatus(e).failed, false);
    devices = [{ id: 'phone', name: 'iPhone', type: 'Smartphone' }];
    await wait(e, 6_000);
    assert.equal(e.requests('PUT', '/me/player/play').at(-1).query.device_id, 'phone');
    assert.equal(startStatus(e), null);
    assert.ok(cancelled >= 1);
  });
  await withApp({ computers: COMPUTERS, opener: { open: async () => false, cancel() {} }, routes: NOTHING_OPEN }, async (e) => {
    await press(e, 'play');
    // Last, as the only one that needs a hand.
    assert.deepEqual(rows(e), ['Linux PC', 'MacBook', 'Mac mini', 'iPhone']);
    await pick(e, 'iPhone'); await e.settle();
    assert.match(startStatus(e).detail, /isn't installed/);
  });
});

test('choosing another device, signing out or closing the app drops the one that was starting', async () => {
  await withApp({ computers: COMPUTERS, routes: NOTHING_OPEN }, async (e) => {
    await press(e, 'play'); await pick(e, 'Mac mini');
    await press(e, 'play'); await pick(e, 'MacBook');
    assert.deepEqual(e.sshCalls.map((call) => call.closed), [true, false]);
    assert.equal(startStatus(e).title, 'Starting Spotify on MacBook...');
    e.service.signOut(); await e.settle();
    assert.equal(e.sshCalls[1].closed, true);
    assert.equal(startStatus(e), null);
  });
});

test('a chosen device that has gone says so and offers the others', () => withApp({ routes: {
  'PUT /me/player': { status: 404, body: { error: { status: 404, message: 'Device not found' } } } } }, async (e) => {
  await open(e, 'Play on'); await pick(e, 'MacBook');
  assert.equal(e.top().source.title, 'Play on');
  assert.equal(e.service.player.snapshot().notice, 'MacBook is no longer there.');
  assert.equal(e.service.player.snapshot().playbackState, 'playing');
}));

test('restricted devices are never offered, even alone', () => withApp({ routes: { ...NOTHING_OPEN,
  'GET /me/player/devices': { body: { devices: [{ id: 'tv', name: 'TV', type: 'CastVideo', is_restricted: true }] } } } }, async (e) => {
  await press(e, 'play');
  assert.deepEqual(rows(e), []);
  await e.send('swipe-left'); assert.ok(e.app.stack.isAtBase());
}));

// ---- speaking ----

test('holding records words for the app; "play ..." starts the best match, on the device named', async () => {
  await withApp({ computers: COMPUTERS }, async (e) => {
    assert.equal(e.app.window.longPressVoice(), 'send');
    e.app.window.receiveTextInput('Play around the world on MacBook.'); await e.settle();
    assert.equal(e.requests('GET', '/search')[0].query.q, 'around the world');
    const play = e.requests('PUT', '/me/player/play')[0];
    assert.deepEqual([play.query.device_id, JSON.parse(play.body)], ['mac', { uris: ['spotify:track:x'] }]);
    e.app.window.receiveTextInput('play Daft Punk'); await e.settle();
    assert.deepEqual(JSON.parse(e.requests('PUT', '/me/player/play')[1].body), { context_uri: 'spotify:artist:ar' });
    e.app.window.receiveTextInput('play the album discovery on my phone'); await e.settle();
    const third = e.requests('PUT', '/me/player/play')[2];
    assert.deepEqual([third.query.device_id, JSON.parse(third.body)], ['phone', { context_uri: 'spotify:album:al' }]);
    e.app.window.receiveTextInput('play music on the mac mini'); await e.settle();
    assert.equal(startStatus(e).title, 'Starting Spotify on Mac mini...');
    assert.equal(e.requests('GET', '/search').length, 3);
  });
});

test('"play ..." works in the search too, and a hold there stays out of the way', () => withApp({}, async (e) => {
  await open(e, 'Search');
  assert.equal(e.app.window.longPressVoice(), null);
  e.voice.say('Play Song x'); await e.settle();
  assert.ok(e.app.stack.isAtBase());
  assert.equal(e.requests('PUT', '/me/player/play').length, 1);
  await e.send('short-then-long-press');
  assert.equal(e.app.window.longPressVoice(), null);
}));

test('something spoken that Spotify cannot find is said, not played', () => withApp({ routes: { 'GET /search': { body: {} } } }, async (e) => {
  e.app.window.receiveTextInput('play xyzzy'); await e.settle();
  assert.match(e.service.player.snapshot().notice, /no song matching "xyzzy"/);
  assert.equal(nowPlaying(e).starting, null);
}));

test('spoken requests come apart into what, which kind and where', () => withApp({}, async (e) => {
  const { parsePlayRequest } = e.load('apps/spotify/spoken-request');
  const devices = [{ key: 'mini', names: ['Mac mini'] }, { key: 'book', names: ['MacBook'] }, { key: 'phone', names: ["Jim's iPhone", 'phone'] }];
  const parse = (text) => { const request = parsePlayRequest(text, devices); return request && [request.query, request.kind, request.deviceKey]; };
  assert.deepEqual(parse('Play Daft Punk on Mac mini'), ['Daft Punk', null, 'mini']);
  assert.deepEqual(parse('play knocking on heavens door'), ['knocking on heavens door', null, null]);
  assert.deepEqual(parse('play knocking on heavens door on my mac book'), ['knocking on heavens door', null, 'book']);
  assert.deepEqual(parse('play on my phone'), ['', null, 'phone']);
  assert.deepEqual(parse('Play some music.'), ['', null, null]);
  assert.deepEqual(parse('play'), ['', null, null]);
  assert.deepEqual(parse('play songs by the beatles on the mac mini'), ['the beatles', 'artist', 'mini']);
  assert.deepEqual(parse('play my playlist Morning run'), ['Morning run', 'playlist', null]);
  assert.equal(parse('playground love'), null);
  assert.equal(parse('daft punk'), null);
}));

test('a computer is known by its name however it is punctuated', () => withApp({}, (e) => {
  const { comparable } = e.load('apps/spotify/startable-devices');
  assert.equal(comparable("Jim's Mac-mini.local"), 'jimsmacmini');
  assert.equal(comparable(' Jim’s  Mac mini '), 'jimsmacmini');
  assert.equal(comparable('رایانهٔ من ۲'), comparable('رایانهٔ-من-۲'));
  assert.notEqual(comparable('رایانه'), '');
}));

test('the command that opens Spotify runs as written on a Mac and on Linux', () => withApp({}, (e) => {
  const { openSpotifyCommand } = e.load('apps/spotify/startable-devices');
  const command = openSpotifyCommand();
  /** Run it against stand-ins only: nothing of this computer's is on the PATH but the shell's own tools. */
  const run = (tools) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'spotify-open-'));
    const tool = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    tool('id', 'echo 501'); tool('grep', 'exec /usr/bin/grep "$@"');
    for (const [name, body] of Object.entries(tools)) tool(name, body);
    try {
      return execFileSync('/bin/sh', ['-c', command], { env: { PATH: bin, HOME: bin }, encoding: 'utf8' }).trim().split('\n');
    } finally {
      fs.rmSync(bin, { recursive: true });
    }
  };
  const mac = { uname: 'echo Darwin', scutil: 'echo "Jim Mac"' };
  assert.deepEqual(run({ ...mac, open: '[ "$*" = "-gja Spotify" ]' }), ['SPOTIFY-NAME Jim Mac', 'SPOTIFY-OPENED']);
  assert.deepEqual(run({ ...mac, open: 'echo "Unable to find application named \'Spotify\'" >&2; exit 1' }).at(-1), 'SPOTIFY-MISSING');
  assert.deepEqual(run({ ...mac, open: 'echo "The application cannot be opened" >&2; exit 1' }).at(-1), 'SPOTIFY-NO-SCREEN');
  const linux = { uname: 'echo Linux', hostname: 'echo box', spotify: 'exit 9', pgrep: 'exit 1', systemctl: 'echo WAYLAND_DISPLAY=wayland-0', 'systemd-run': 'exit 0' };
  assert.deepEqual(run(linux), ['SPOTIFY-NAME box', 'SPOTIFY-OPENED']);
  assert.equal(run({ ...linux, pgrep: 'exit 0', 'systemd-run': 'exit 1' }).at(-1), 'SPOTIFY-OPENED');
  assert.equal(run({ ...linux, systemctl: 'echo LANG=C' }).at(-1), 'SPOTIFY-NO-SCREEN');
  assert.equal(run({ ...linux, 'systemd-run': 'exit 1' }).at(-1), 'SPOTIFY-NO-SCREEN');
  const { spotify, ...without } = linux;
  assert.equal(run(without).at(-1), 'SPOTIFY-MISSING');
  assert.equal(run({ uname: 'echo FreeBSD' }).at(-1), 'SPOTIFY-MISSING');
}));

test('Spotify is asked for nothing while the app is not on screen', () => withApp({}, async (e) => {
  e.shell.focusWindow('launcher');
  const before = e.f.calls.length;
  for (let i = 0; i < 10; i++) { e.timers.advance(10_000); await e.settle(); }
  assert.equal(e.f.calls.length, before);
  e.shell.focusWindow('spotify'); await e.ready();
  assert.ok(e.f.calls.length > before);
  e.shell.sleep();
  const asleep = e.f.calls.length;
  for (let i = 0; i < 10; i++) { e.timers.advance(10_000); await e.settle(); }
  assert.equal(e.f.calls.length, asleep);
}));

test('signed out, a click signs in on the phone; without a client ID it opens the setup', async () => {
  await withApp({ settings: fakeSettings({ 'music.spotify.clientId': CLIENT_ID }) }, async (e) => {
    await e.send('scroll-down', 'click'); await e.settle();
    assert.equal(e.signIns.length, 1);
    assert.equal(e.service.signInStatus().phase, 'waiting');
    await e.send('click'); await e.settle();
    assert.equal(e.service.signInStatus().phase, 'idle');
    assert.equal(e.f.calls.length, 0);
  });
  await withApp({ settings: fakeSettings() }, async (e) => {
    await e.send('click'); await e.settle();
    assert.equal(e.signIns.length, 0);
    assert.deepEqual(labels(e), ['Account']);
  });
});

test('signing out closes what was open and forgets its lists', () => withApp({}, async (e) => {
  await open(e, 'Library'); await pick(e, 'Playlists');
  e.service.signOut(); await e.settle();
  assert.equal(e.top(), e.app.stack.layers[0]);
  assert.equal(nowPlaying(e).clickOnlyOpens, false);
  assert.deepEqual(labels({ top: () => ({ items: e.app.window.hasAppMenu() ? [{ label: 'menu' }] : [] }) }), ['menu']);
}));

test('every page paints at every window size, and long names stay inside it', async () => {
  const long = 'An Extremely Long Title That Goes On And On '.repeat(4);
  await withApp({ routes: { 'GET /me/player': { body: playbackBody({ item: { ...detailed('a'), name: long } }) } } }, async (e) => {
    for (const size of [{ width: 576, height: 480 }, { width: 576, height: 288 }, { width: 400, height: 200 }, { width: 288, height: 144 }]) {
      e.app.stack.clearToBase();
      const base = e.app.stack.getBaseSize();
      e.app.stack.setBaseSize({ ...base, ...size });
      const paint = () => { const [plane] = e.app.stack.paint(); assert.deepEqual([plane.image.width, plane.image.height], [size.width, size.height]); };
      paint();
      await press(e, 'more'); paint(); await e.send('double-click');
      for (const title of ['Library', 'Search', 'Queue', 'Volume', 'Play on', 'This song', 'Account']) {
        await open(e, title); paint(); await e.send('double-click'); paint();
      }
    }
  });
});

/** Every kind of input, from the device that sends it. */
const INPUTS = [
  ['click', 'ring'], ['double-click', 'ring'], ['scroll-up', 'ring'], ['scroll-down', 'ring'],
  ['swipe-left', 'watch'], ['swipe-right', 'watch'], ['swipe-up', 'watch'], ['swipe-down', 'watch'],
  ['long-press', 'ring'], ['short-then-long-press', 'ring'],
];
/** The front page, a search, the most pages kept over it (MAX_PAGES in pages.ts), a song's menu and one of the shell's own. */
const MAX_BACKS = 8;
const SIDEBAR = 'switcher:spotify';

/** Visit every state inputs lead to, checking that from each one either way back reaches the sidebar, a step at a time. */
async function explore(e, maxStates) {
  const input = async ([type, source]) => { await e.shell.receiveInput(e.makeInputEvent({ type, source })); await e.settle(); };
  const settings = new Map(e.settings.values);
  const describe = (layer) => {
    const list = layer.list ?? layer;
    return [layer.constructor.name, layer.phase, e.app.stack.isAtBase() ? layer.inner?.selected : '', list.source?.title, list.selectedRow?.key, layer.menu?.selectedIndex].join('/');
  };
  const state = () => [e.where(), ...e.app.stack.layers.map(describe)].join(' > ');
  const depth = () => e.app.stack.layers.length + (e.shell.hasOverlay() ? e.shell.stack.layers.length : 0);
  const leave = async (back, from) => {
    let steps = 0;
    while (e.where() !== SIDEBAR) {
      assert.ok(e.shell.isScreenOn(), `back turned the screen off from ${from}`);
      assert.ok(++steps <= MAX_BACKS, `${back[0]} is stuck in ${state()} from ${from}`);
      const before = depth();
      await input(back);
      assert.ok(depth() <= before, `${back[0]} went deeper from ${from}`);
    }
    return steps;
  };
  const restart = async (path) => {
    for (const [key, value] of settings) if (e.settings.values.get(key) !== value) e.settings.setStringSetting(key, value);
    await e.service.player.refresh();
    await e.settle();
    e.shell.focusWindow('spotify');
    nowPlaying(e).selected = 'play';
    for (const step of path) await input(step);
  };
  await leave(INPUTS[1], 'the start');
  shrink(e);
  const seen = new Map();
  const queue = [[]];
  while (queue.length && seen.size < maxStates) {
    const path = queue.shift();
    await restart(path);
    const here = state();
    if (e.shell.getFocus() === 'sidebar' || !e.shell.isScreenOn()) { e.shell.wake('window'); continue; }
    if (seen.has(here)) { await leave(INPUTS[1], here); continue; }
    seen.set(here, path);
    await leave(INPUTS[1], here);
    await restart(path);
    await leave(INPUTS[4], here);
    // The shell's own menus lead out of the app (switching, closing); that they close is enough here.
    await restart(path);
    if (!e.shell.hasOverlay()) for (const next of INPUTS) queue.push([...path, next]);
    await leave(INPUTS[1], here);
  }
  return seen;
}

const layerNames = (states) => new Set([...states.keys()].flatMap((state) => state.split(' > ').slice(1).map((layer) => layer.split('/')[0])));

/** Small windows for the long tests, as every step paints. */
const shrink = (e) => e.app.stack.setBaseSize({ ...e.app.stack.getBaseSize(), width: 288, height: 144 });

/** Ways to every page and panel there is, the deepest included. */
const PLACES = {
  'the front page': async () => {},
  'the other controls': (e) => press(e, 'more'),
  'the volume': (e) => open(e, 'Volume'),
  'the jump panel': async (e) => { await open(e, 'This song'); await e.send('click'); await e.settle(); },
  'the queue': (e) => open(e, 'Queue'),
  'the devices': (e) => open(e, 'Play on'),
  'a listening search': (e) => open(e, 'Search'),
  'the search results': async (e) => { await open(e, 'Search'); e.voice.say('daft punk'); await e.settle(); },
  'a playlist': async (e) => { await open(e, 'Library'); await pick(e, 'Playlists'); await pick(e, 'Morning run'); },
  'the account': (e) => open(e, 'Account'),
  'the menu over a song': async (e) => { await PLACES['a playlist'](e); await select(e, 'Song b'); await e.send('short-then-long-press'); await e.settle(); },
  'albums and artists opened from one another without end': async (e) => {
    await PLACES['the search results'](e);
    for (let i = 0; i < 6; i++) {
      await select(e, i ? 'Song a' : 'Song x'); await e.send('short-then-long-press'); await pickItem(e, 'Go to Band');
      await pick(e, 'Discovery');
    }
    await select(e, 'Song a'); await e.send('short-then-long-press'); await e.settle();
  },
};
const pickItem = async (e, label) => {
  const index = labels(e).indexOf(label);
  assert.ok(index >= 0, `no item "${label}" in ${labels(e)}`);
  for (let i = 0; i < index; i++) await e.send('scroll-down');
  await e.send('click'); await e.settle();
};
/** Each way of going back; the arms' double taps come at a pace that is not a run of taps. */
const BACKS = { 'ring double tap': ['double-click', 'ring'], 'watch left': ['swipe-left', 'watch'], 'arm double tap': ['double-click', 'right-arm'], 'hand left': null };
const ARM_PACE_MS = 2_000;

test('from every page and panel, each way back leads out one step at a time to the sidebar', async () => {
  const routes = { 'GET /artists/ar1/albums': { body: { items: [{ id: 'al', name: 'Discovery', uri: 'spotify:album:al', artists: [{ name: 'Band' }] }], next: null } },
    'GET /albums/al/tracks': { body: { items: [detailed('a'), detailed('b')], next: null } } };
  const counts = {};
  for (const [place, go] of Object.entries(PLACES)) for (const [name, back] of Object.entries(BACKS)) {
    await withApp({ computers: COMPUTERS, routes }, async (e) => {
      shrink(e);
      await go(e);
      let steps = 0, at = Date.now();
      while (e.where() !== SIDEBAR) {
        assert.ok(++steps <= MAX_BACKS, `${name} is stuck in ${place}`);
        const layers = e.app.stack.layers.length;
        const [type, source] = back ?? [e.shell.tiltInput('left'), 'watch'];
        assert.ok(type, `${name} does nothing in ${place}`);
        await e.shell.receiveInput({ ...e.makeInputEvent({ type, source }), timestampMs: at += ARM_PACE_MS });
        await e.settle();
        assert.ok(e.shell.isScreenOn(), `${name} turned the display off in ${place}`);
        assert.ok(e.app.stack.layers.length === layers - 1 || e.where() === SIDEBAR, `${name} did not go one step in ${place}`);
      }
      (counts[place] ??= []).push(steps);
    });
  }
  // Every way takes as many steps as any other.
  for (const [place, steps] of Object.entries(counts)) assert.equal(new Set(steps).size, 1, `${place}: ${steps}`);
  const of = (place) => counts[place][0];
  assert.deepEqual([of('the front page'), of('the other controls'), of('the volume'), of('the devices'), of('a playlist')], [1, 2, 2, 2, 4]);
});

test('from the first states inputs of every kind lead to, going back reaches the sidebar in a few steps', { timeout: 300_000 }, async () => {
  await withApp({ computers: COMPUTERS }, async (e) => {
    const layers = layerNames(await explore(e, 120));
    for (const layer of ['SpotifyListLayer', 'SpotifySearchLayer', 'SeekModalLayer', 'WindowMenuLayer']) assert.ok(layers.has(layer), layer);
  });
  await withApp({ computers: COMPUTERS, opener: { open: (waiting) => { waiting(); return new Promise(() => {}); }, cancel() {} }, routes: {
    'GET /me/player': { status: 204 }, 'GET /me/player/devices': { body: { devices: [] } }, 'PUT /me/player/play': NO_DEVICE,
  } }, async (e) => {
    await explore(e, 60);
  });
  await withApp({ settings: fakeSettings({ 'music.spotify.clientId': CLIENT_ID }) }, async (e) => {
    await explore(e, 60);
  });
});
