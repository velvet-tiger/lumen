import { startLumenWorker } from '../../server/index.ts'
import { instance } from './instance.ts'

/** The background worker, for `make worker`. */
await startLumenWorker({ instance })
