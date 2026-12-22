import { z } from 'zod'

import { RECORD_CLASSIFICATIONS } from '../db/schema/records.ts'

/**
 * The one classification scale (plan §5.6). The database refuses any other
 * value too (`record_classification_check`). This schema gives the caller a
 * clear answer before that.
 */
export { RECORD_CLASSIFICATIONS as CLASSIFICATIONS }

export const classificationSchema = z.enum(RECORD_CLASSIFICATIONS)

export type Classification = z.infer<typeof classificationSchema>
