import { KELPIE_PROVIDER_DECLARATION } from './kelpieProvider.ts'
import type { ExternalRefProviderDeclaration } from './provider.ts'

/**
 * Every external reference provider Lumen has (ADR-0026). Kelpie is the only
 * one. The type registry checks each type's declared references against this
 * list; the server builds a working provider for each (`server.ts`).
 */
export const EXTERNAL_REF_PROVIDER_DECLARATIONS: readonly ExternalRefProviderDeclaration[] = [KELPIE_PROVIDER_DECLARATION]
