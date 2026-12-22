#!/usr/bin/env node
/*
 * The `lumen` command. Plain JavaScript and checked in, because npm links a
 * bin when it installs, which in Lumen's own repository is before any build.
 *
 * `#cli` is in package.json's `imports`: the build in `dist/`, or the source
 * for a process that asks for the `lumen-source` condition.
 */
import { runCli } from '#cli'

await runCli({ folder: process.cwd(), argv: process.argv.slice(2) })
