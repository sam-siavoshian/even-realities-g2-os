const test = require('node:test');
const assert = require('node:assert/strict');
const { GrayImage } = require('../.test-build/app/graphics/image.js');
const { flattenPlanes, flattenPlanesWithDraws } = require('../.test-build/app/graphics/plane.js');

const WIDTH = 60, HEIGHT = 40;
function scene(seed) {
  const random = n => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0; return (seed >>> 8) % n; };
  const icon = new GrayImage(6, 5);
  icon.fillRect(1, 1, 4, 3, 90);
  return Array.from({ length: 1 + random(4) }, (_, index) => {
    const image = index ? new GrayImage(10 + random(WIDTH), 10 + random(HEIGHT)) : new GrayImage(WIDTH, HEIGHT);
    for (let n = random(4); n > 0; n--) image.fillRoundedRect(random(50) - 5, random(35) - 5, random(40), random(20), random(3) * 80, random(6));
    if (random(2)) image.drawImage(icon, random(40), random(30));
    if (random(2)) {
      const row = new GrayImage(20 + random(20), 8);
      row.fillRect(2, 2, 9, 3, 200);
      image.drawMenuSelection(row, random(40) - 6, random(36) - 4, 30, 60, 2, random(5));
    }
    return { image, x: index ? random(30) - 10 : 0, y: index ? random(20) - 8 : 0, ...(index && random(4) === 0 ? { depth: 1 + random(6) } : {}) };
  });
}
const pixel = ({ image, x, y }, col, row) =>
  col >= x && row >= y && col < x + image.width && row < y + image.height ? image.pixels[(row - y) * image.width + col - x] : 0;

test('flattened planes show the topmost ink of each pixel', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const planes = scene(seed), size = { width: WIDTH, height: HEIGHT };
    const baked = planes.map(plane => ({ ...plane, image: plane.image.withDrawsBaked() }));
    const flat = flattenPlanes(planes, size);
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
      const expected = baked.reduce((below, plane) => pixel(plane, x, y) || below, 0);
      if (flat.pixels[y * WIDTH + x] !== expected) assert.fail(`seed ${seed} at ${x},${y}: ${flat.pixels[y * WIDTH + x]} not ${expected}`);
    }
  }
});

test('a retained row is cut out exactly where a later screen-depth plane has ink', () => {
  let checked = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const planes = scene(seed);
    const { image, draws } = flattenPlanesWithDraws(planes, { width: WIDTH, height: HEIGHT });
    const owners = planes.flatMap((plane, index) => [
      ...(plane.depth && plane.image.withDrawsBaked(false).pixels.some(value => value) ? [index] : []),
      ...plane.image.draws.filter(draw => !plane.depth || draw.presentation).map(() => index)]);
    assert.equal(owners.length, draws.length, `seed ${seed}`);
    const rasters = planes.map(plane => ({ ...plane, image: plane.image.withDrawsBaked(false) }));
    draws.forEach((draw, n) => {
      if (!draw.presentation) return;
      checked++;
      const { depth, occlusions } = draw.presentation;
      const shifts = [Math.floor(depth / 2), -Math.floor((depth + 1) / 2)];
      const left = Math.max(0, draw.x + Math.min(...shifts)), right = Math.min(image.width, draw.x + draw.source.width + Math.max(...shifts));
      const cut = new Uint8Array(WIDTH * HEIGHT);
      for (const r of occlusions) for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) cut[y * WIDTH + x]++;
      for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
        const covered = x >= left && x < right && y >= draw.y && y < draw.y + draw.source.height
          && rasters.some((plane, index) => index > owners[n] && !plane.depth && pixel(plane, x, y) !== 0);
        if (cut[y * WIDTH + x] !== Number(covered)) assert.fail(`seed ${seed} draw ${n} at ${x},${y}`);
      }
    });
  }
  assert.ok(checked > 300, `${checked} rows checked`);
});
