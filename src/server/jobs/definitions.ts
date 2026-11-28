import type { JobDefinition } from './queue.ts'

/**
 * Every job the worker processes.
 *
 * TODO: empty until the first job lands. The plan names Kelpie reconcile
 * (LIT-57), reminders (LIT-64) and PDF text extraction (LIT-67). Add each
 * definition here and the worker picks it up.
 */
export const jobDefinitions: readonly JobDefinition<object>[] = []
