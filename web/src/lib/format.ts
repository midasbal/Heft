// Number and date formatting. Every figure uses a real minus sign (U+2212) and is rendered
// in tabular numerals by CSS. Nothing here knows about any specific value.

const MINUS = '−'

export function signed(value: number, digits: number, suffix = ''): string {
  const rounded = Number(value.toFixed(digits))
  const sign = rounded < 0 ? MINUS : rounded > 0 ? '+' : ''
  return `${sign}${Math.abs(rounded).toFixed(digits)}${suffix}`
}

export function plain(value: number, digits: number, suffix = ''): string {
  const rounded = Number(value.toFixed(digits))
  const sign = rounded < 0 ? MINUS : ''
  return `${sign}${Math.abs(rounded).toFixed(digits)}${suffix}`
}

export const pct = (v: number, d = 2) => signed(v, d, '%')
export const points = (v: number, d = 2) => signed(v, d)
export const bp = (v: number, d = 1) => signed(v, d, ' bp')
export const level = (v: number) => plain(v, 2)
export const integer = (v: number) => v.toLocaleString('en-GB')

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

function parts(iso: string): [number, number, number] {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return [y, m - 1, d]
}

/** 30 May 2024 */
export function dateShort(iso: string): string {
  const [y, m, d] = parts(iso)
  return `${d} ${MONTHS[m]} ${y}`
}

/** 1 January 2024 */
export function dateLong(iso: string): string {
  const [y, m, d] = parts(iso)
  return `${d} ${MONTHS_LONG[m]} ${y}`
}

/** "1 day later", "6 days later" */
export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.UTC(...parts(fromIso))
  const b = Date.UTC(...parts(toIso))
  return Math.round((b - a) / 86_400_000)
}
