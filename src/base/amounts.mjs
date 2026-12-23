const MICRO = 1_000_000;

/** @param {unknown} value @returns {value is number} */
export function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** May be negative: a reported cost can correct an estimate down. */
export function roundDelta(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * MICRO) / MICRO : 0;
}

export const roundSpend = (value) => Math.max(0, roundDelta(value));
