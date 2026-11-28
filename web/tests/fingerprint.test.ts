// The TypeScript side of the value fingerprint's canonical form, against the same ground truth the Python
// side is tested on (Node's own serialiser, which is what RFC 8785 prescribes).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { jcs } from '../src/verify/jcs'

const vectors = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/jcs_vectors.json'), 'utf8')) as {
  numbers: [string, string][]
  strings: [string, string][]
}
const fromBits = (hex: string): number => {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setBigUint64(0, BigInt(`0x${hex}`))
  return dv.getFloat64(0)
}

describe('RFC 8785 canonical JSON', () => {
  it('writes 3,000 numbers and the tricky strings exactly as the shared vectors say', () => {
    expect(vectors.numbers).toHaveLength(3000)
    for (const [bits, want] of vectors.numbers) expect(jcs(fromBits(bits)), bits).toBe(want)
    for (const [text, want] of vectors.strings) expect(jcs(text)).toBe(want)
  })

  it('keeps missing apart from zero, orders keys, and refuses what JSON cannot say', () => {
    expect(jcs([null])).toBe('[null]')
    expect(jcs([null])).not.toBe(jcs([0]))
    expect(jcs([100, 100.0, -0])).toBe('[100,100,0]')
    expect(jcs({ b: 1, a: [true, false], é: 'x' })).toBe('{"a":[true,false],"b":1,"é":"x"}')
    for (const bad of [Number.NaN, Infinity, undefined]) expect(() => jcs(bad)).toThrow()
  })
})
