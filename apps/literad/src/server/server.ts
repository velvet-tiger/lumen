import { fileURLToPath } from 'node:url'

import { startLumenServer } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'

/** The web service, for `npm start` and `make dev`. `npm run build` puts the UI in `apps/literad/dist/web`. */
await startLumenServer({ instance, webDirectory: fileURLToPath(new URL('../../dist/web', import.meta.url)) })
