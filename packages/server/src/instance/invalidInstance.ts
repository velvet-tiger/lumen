/**
 * An instance's declared values that core refuses. Reported at start-up as a
 * message rather than a stack, like a configuration problem, because the
 * person who sees it is the one who wrote the values.
 */
export class InvalidInstanceError extends Error {
  override readonly name = 'InvalidInstanceError'
}
