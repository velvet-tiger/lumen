import type { Logger } from './logger.ts'

/**
 * Runs `close` once on SIGINT or SIGTERM, then exits. A second signal while
 * closing exits at once, so a hung shutdown can still be interrupted.
 */
export function onShutdown(logger: Logger, close: () => Promise<void>): void {
  let closing = false

  const handle = (signal: NodeJS.Signals): void => {
    if (closing) {
      process.exit(1)
    }

    closing = true
    logger.info('shutting down', { signal })

    close().then(
      () => process.exit(0),
      (error: unknown) => {
        logger.error('shutdown failed', { error: error instanceof Error ? error.message : String(error) })
        process.exit(1)
      },
    )
  }

  process.on('SIGINT', handle)
  process.on('SIGTERM', handle)
}
