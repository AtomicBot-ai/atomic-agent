/**
 * Rows the splash's suggestion block spends: a "Try in …" header, one row
 * per suggestion, and a blank row before the slash tips.
 */
export const SUGGESTION_BLOCK_EXTRA_ROWS = 2;
/** Rows always left to the mark and tips under the block. */
export const SUGGESTION_MIN_REST_ROWS = 3;

export interface SuggestionFit {
  /** How many suggestions to draw. */
  shown: number;
  /** Rows the block takes, to be held back from the logo and tip fit. */
  rows: number;
}

/**
 * How much of the suggestion list a splash of `rows` can carry (ATO-4566).
 * The concrete tasks rank above the slash tips and the bigger marks, so
 * the block is reserved first; it shrinks only when fewer than
 * {@link SUGGESTION_MIN_REST_ROWS} would be left for everything else.
 */
export function fitStarterSuggestions(rows: number, count: number): SuggestionFit {
  const room = Math.max(0, rows) - SUGGESTION_BLOCK_EXTRA_ROWS - SUGGESTION_MIN_REST_ROWS;
  const shown = Math.max(0, Math.min(count, room));
  return { shown, rows: shown > 0 ? shown + SUGGESTION_BLOCK_EXTRA_ROWS : 0 };
}
