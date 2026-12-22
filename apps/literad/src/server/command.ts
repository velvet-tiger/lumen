import { runLumenCommand } from '@velvet-tiger/lumen-server'
import { instance } from './instance.ts'

/** Every Lumen command, such as `npm run migrate`: the first argument names it. */
await runLumenCommand({ instance, argv: process.argv.slice(2) })
