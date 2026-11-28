// RFC 8785 canonical JSON, the form heft's value fingerprint hashes (the Python side is
// src/heft/fingerprint.py). RFC 8785 writes numbers and strings the way ECMAScript does, so here
// String(number) and JSON.stringify(string) ARE the rule; only the key order and the layout are ours.

export function jcs(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('NaN and infinity have no JSON form')
    return String(value) // -0 prints as "0", as the standard requires
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(jcs).join(',')}]`
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>
    // the default sort compares UTF-16 code units, which is the order the standard asks for
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${jcs(o[k])}`).join(',')}}`
  }
  throw new Error(`no canonical form for ${typeof value}`)
}
