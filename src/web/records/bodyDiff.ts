import { diffLines } from 'diff'

/**
 * The most lines a body diff may add and remove before it gives up, and the
 * longest it may run. A body can hold 1,000,000 characters, and an
 * unbounded diff of two very different ones would freeze the tab.
 */
export const BODY_DIFF_MAX_EDIT_LENGTH = 2_000
export const BODY_DIFF_TIMEOUT_MS = 500

/** The body's line diff, or null when it would take more than the limits allow. Pure, apart from the clock the timeout reads. */
export function bodyLineDiff(before: string, after: string): ReturnType<typeof diffLines> | null {
  // diff 9 returns undefined when it gives up on either limit.
  return diffLines(before, after, { maxEditLength: BODY_DIFF_MAX_EDIT_LENGTH, timeout: BODY_DIFF_TIMEOUT_MS }) ?? null
}
