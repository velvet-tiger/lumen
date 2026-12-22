import { runLumenCommand } from '../../runLumenCommand.ts'
import { fixtureInstance } from './instance.ts'

/** The commands with the fixture instance, for tests that run one in its own process as a person would. */
await runLumenCommand({ instance: fixtureInstance, argv: process.argv.slice(2) })
