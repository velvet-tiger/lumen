/**
 * What an instance uses from the web UI (ADR-0032). This is the public
 * surface: an instance's files import from here and from nowhere else in core.
 */

export { mountLumen } from './mountLumen.tsx'
export type { MountLumenOptions } from './mountLumen.tsx'
export { parseBrand } from './brand/brand.ts'
export type { Brand } from './brand/brand.ts'
