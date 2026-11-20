import { bp as fmtBp, plain as fmtPlain } from './format'

export const bp = fmtBp
export const plain = fmtPlain
/** "+178.8 bp" for a value already in basis points. */
export const toBpLabel = (v: number): string => fmtBp(v, 1)
