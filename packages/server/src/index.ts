/**
 * What an instance uses from the server (ADR-0032). This is public API: every
 * export stays stable, so add one only when an instance needs it.
 *
 * An instance's server files import from `@velvet-tiger/lumen-server`, its tables from `/schema`,
 * its tests from `/testing`, and from nowhere else in core.
 */

export { startLumenServer } from './server.ts'
export type { LumenServerOptions } from './server.ts'
export { startLumenWorker } from './worker.ts'
export type { LumenWorkerOptions } from './worker.ts'
export { runLumenCommand } from './runLumenCommand.ts'
export type { LumenCommandOptions } from './runLumenCommand.ts'

export { checkServerInstance } from './instance/serverInstance.ts'
export type { CheckedServerInstance, ServerInstance } from './instance/serverInstance.ts'
export { InvalidInstanceError } from './instance/invalidInstance.ts'
export type { SeedWorkspace, ServerInstanceSettings, StarterContractingEntity } from './instance/settings.ts'
export type { InstanceGroup, InstanceRailEntry, InstanceRecordsSection, InstanceSection, InstanceSections, SectionIconName } from './instance/sections.ts'

export { CONTRACT_TYPE } from './records/contractType.ts'
export { CONTROL_TYPE } from './records/controlType.ts'
export { EVIDENCE_TYPE } from './records/evidenceType.ts'
export { FRAMEWORK_TYPE } from './records/frameworkType.ts'
export { OBLIGATION_TYPE } from './records/obligationType.ts'
export { PAGE_TYPE } from './records/pageType.ts'
export { PERSON_TYPE } from './records/personType.ts'
export { PROJECT_TYPE } from './records/projectType.ts'
export { SYSTEM_TYPE } from './records/systemType.ts'
export { VENDOR_TYPE } from './records/vendorType.ts'

// What an instance's own record type is made of.
export type { RecordExternalRefDefinition, RecordLinkDefinition, RecordTypeDefinition, RecordUnderCheck } from './records/recordTypes.ts'
export type { RecordIssue } from './records/recordRules.ts'
export type { RecordLayout } from './records/recordLayout.ts'
export { MULTILINE, PERSON_PICKER } from './records/fieldWidgets.ts'
export { multilineText, storableDateSchema, visibleText } from './records/textRules.ts'
export { webAddressSchema } from './records/webAddress.ts'
export { contractingEntityKeyField, contractingEntityKeysSchema } from './records/contractingEntityKeys.ts'
export { fieldSort } from './records/recordSorts.ts'
export { KELPIE_PROVIDER_NAME } from './externalRefs/kelpieProvider.ts'

// The outside systems a record may point at (ADR-0026).
export { defineExternalRefProvider, KELPIE_PROVIDER } from './externalRefs/instanceProvider.ts'
export type { ExternalRefProviderCore, InstanceProvider, InstanceProviderMethods } from './externalRefs/instanceProvider.ts'
export type { ExternalRefProviderDeclaration } from './externalRefs/provider.ts'

// What an instance's own routes and tools are made of (ADR-0033).
export { defineExtension, defineOperation } from './extensions/extension.ts'
export type {
  Extension,
  ExtensionContext,
  ExtensionInsert,
  ExtensionOperation,
  ExtensionOutcome,
  ExtensionReads,
  ExtensionRow,
  ExtensionTransaction,
  ExtensionUpdate,
  ExtensionWriteContext,
} from './extensions/extension.ts'
export type { ExtensionCore } from './extensions/extensionCore.ts'
export type { ExtensionCaller } from './extensions/operationLife.ts'
