import { startLumenWorker } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'

/** The background worker, for `make worker`. */
await startLumenWorker({ instance })
