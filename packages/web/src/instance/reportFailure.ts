/**
 * Writes a failure of the instance's own screens or panels to the browser's
 * console, for whoever builds the app (ADR-0034). The page tells the person
 * using it.
 */
export function reportFailure(message: string, ...details: readonly unknown[]): void {
  // oxlint-disable-next-line no-console -- the console is where an app's author looks, and the UI has no other log.
  console.error(message, ...details)
}
