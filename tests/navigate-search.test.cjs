const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

const APP = 'app/apps/navigate/';
const { latinQuery, savedNameFor } = loader({ String })(APP + 'farsi-query.ts');
const { mergeResults, searchQueries } = loader()(APP + 'place-search.ts');

test('Farsi destinations are looked up in Latin spelling, English ones as they are', () => {
  for (const [said, query] of [['گلدن گیت پارک', 'golden gate park'], ['پارک گلدن گیت', 'golden gate park'], ['فرودگاه سان فرانسیسکو', 'san francisco airport'],
    ['استارباکس', 'starbucks'], ['نزدیک‌ترین پمپ بنزین', 'gas station'], ['۲۰۰ مارکت استریت', '200 market street'], ['قهوه', 'coffee'], ['ولگرینز', 'vlgrinz'],
    ['Costco', 'Costco'], ['Café Réveille', 'Café Réveille']]) assert.equal(latinQuery(said), query);
  assert.equal(JSON.stringify(searchQueries('پارک')), '["park","پارک"]');
  assert.equal(JSON.stringify(searchQueries(' Park ')), '["Park"]');
});

test('home and work are understood in Farsi', () => {
  for (const said of ['خانه', 'خونه', 'برو خونه', 'home', 'Home']) assert.equal(savedNameFor(said), 'home');
  for (const said of ['سر کار', 'محل کار', 'Work']) assert.equal(savedNameFor(said), 'work');
});

test('results merge without doubles, in the order of the service, and nearest first when that is asked', () => {
  const place = (name, distanceMeters) => ({ name, address: '', longitude: 0, latitude: 0, distanceMeters });
  const names = (places) => places.map((p) => `${p.name}${p.distanceMeters}`).join();
  assert.equal(names(mergeResults([[place('A', 900), place('B', 9e6)], [place('A', 910), place('A', 5000)]])), 'A900,B9000000,A5000');
  assert.equal(names(mergeResults([[place('A', 9e6)]])), 'A9000000');
  assert.equal(names(mergeResults([[place('A', 900), place('B', 100)]], true)), 'B100,A900');
  assert.equal(names(mergeResults([[place('Cafe', 9e6), place('Cafe', 200)]], true)), 'Cafe200', 'nearby means nearby');
});

test('the best way there comes first', () => {
  const store = {};
  const { rankModes, rememberMode, lastMode } = loader({}, { '../../native/settings-store': {
    getStringSetting: (key, fallback) => store[key] ?? fallback, setStringSetting: (key, value) => { store[key] = value; } } })(APP + 'mode-choice.ts');
  const minutes = (times) => Object.fromEntries(Object.entries(times).map(([mode, min]) => [mode, min * 60]));
  const best = (times, habit = null) => rankModes(minutes(times), habit).join();
  assert.equal(best({ walk: 9, bike: 4, drive: 3, transit: 8 }), 'walk,bike,drive,transit', 'nobody drives around the corner');
  assert.equal(best({ walk: 120, bike: 40, drive: 20, transit: 45 }), 'drive,bike,transit,walk');
  assert.equal(best({ walk: 120, bike: 25, drive: 20, transit: 45 }, 'bike'), 'bike,drive,transit,walk');
  assert.equal(best({}), 'walk,transit,drive,bike');
  assert.equal(lastMode(), null); rememberMode('transit'); assert.equal(lastMode(), 'transit');
});
