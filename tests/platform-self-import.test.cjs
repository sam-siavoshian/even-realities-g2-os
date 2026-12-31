const assert = require('node:assert/strict')
const { readdirSync, readFileSync } = require('node:fs')
const { basename, join } = require('node:path')
const test = require('node:test')
const { rgbaFromPacket } = require('../.test-build/app/native/rgba-packet.js')

// In an iOS build './x' is x.ios.ts, so x.ios.ts importing './x' gets itself and every name it wanted is undefined.
test('no platform file imports its own shared name', () => {
  const app = join(__dirname, '..', 'app')
  const bad = readdirSync(app, { recursive: true }).filter(file => {
    const name = /^(.+)\.(ios|android)\.ts$/.exec(basename(file))?.[1]
    if (!name) return false
    const source = readFileSync(join(app, file), 'utf8')
    return source.split('\n').some(line => /^\s*(import|export)\b(?!\s+type\b)/.test(line) &&
      (line.includes(`from './${name}'`) || line.includes(`from "./${name}"`)))
  })
  assert.deepEqual(bad, [])
})

test('a decoded image packet gives its size and pixels, and a short one nothing', () => {
  const image = rgbaFromPacket(Uint8Array.of(1, 0, 2, 0, 1, 2, 3, 4, 5, 6, 7, 8))
  assert.equal(image.width, 1)
  assert.equal(image.height, 2)
  assert.deepEqual([...image.rgba], [1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(rgbaFromPacket(Uint8Array.of(1, 0, 2, 0, 1, 2, 3, 4)), null)
  assert.equal(rgbaFromPacket(Uint8Array.of(1, 0)), null)
})
