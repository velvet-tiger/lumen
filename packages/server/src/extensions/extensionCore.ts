import { InvalidInstanceError } from '../instance/invalidInstance.ts'
import type { Logger } from '../logger.ts'
import type { CreateLinkInput, LinkOutcome, LinkService, LinkView, RecordLinks, RemoveLinkInput } from '../services/links.ts'
import type {
  CreateRecordInput,
  ListRecordsInput,
  RecordOutcome,
  RecordPage,
  RecordService,
  RecordView,
  RecordWriteOutcome,
  RevisionInput,
  UpdateRecordInput,
} from '../services/records.ts'
import type { SearchInput, SearchOutcome, SearchPage, SearchService } from '../services/search.ts'
import { ExtensionCaller, handled } from './operationLife.ts'
import type { OperationLife } from './operationLife.ts'

/**
 * The part of core an extension's services may call (VEL-762, ADR-0033). The
 * services are the ones core's own routes use, so records keep their scope,
 * roles, revisions and audit entries.
 *
 * Every call works in the operation's own workspace. `caller` is the
 * operation's `context.caller`, and nothing else is accepted. A write also
 * stops when its request is cancelled.
 */
export interface ExtensionCore {
  readonly records: {
    readonly get: (caller: ExtensionCaller, recordId: string) => Promise<RecordOutcome<RecordView>>
    readonly list: (caller: ExtensionCaller, input: ListRecordsInput) => Promise<RecordOutcome<RecordPage>>
    readonly create: (caller: ExtensionCaller, input: CreateRecordInput) => Promise<RecordOutcome<RecordView>>
    readonly update: (caller: ExtensionCaller, recordId: string, input: UpdateRecordInput) => Promise<RecordWriteOutcome<RecordView>>
    readonly archive: (caller: ExtensionCaller, recordId: string, input: RevisionInput) => Promise<RecordWriteOutcome<RecordView>>
  }
  readonly links: {
    readonly listForRecord: (caller: ExtensionCaller, recordId: string) => Promise<LinkOutcome<RecordLinks>>
    /** The target may be in any workspace the caller reaches, as in core. */
    readonly create: (caller: ExtensionCaller, sourceId: string, input: CreateLinkInput) => Promise<LinkOutcome<LinkView>>
    readonly remove: (caller: ExtensionCaller, sourceId: string, linkId: string, input?: RemoveLinkInput) => Promise<LinkOutcome<null>>
  }
  readonly search: {
    readonly search: (caller: ExtensionCaller, input: Omit<SearchInput, 'workspace'>) => Promise<SearchOutcome<SearchPage>>
  }
  /** Log ids only, never names or text. */
  readonly logger: Logger
  readonly now: () => Date
}

/** The services behind an `ExtensionCore`. */
export interface ExtensionCoreServices {
  readonly records: RecordService
  readonly links: LinkService
  readonly search: SearchService
  readonly logger: Logger
  readonly now: () => Date
}

export interface ExtensionCoreHandle {
  readonly core: ExtensionCore
  /** Connects the services. Once per handle. */
  readonly start: (services: ExtensionCoreServices) => void
}

/** One call on core's services, as the operation behind `caller` may make it. */
function callAs<Value>(caller: ExtensionCaller, access: 'read' | 'write', work: (life: OperationLife) => Promise<Value>): Promise<Value> {
  const life = ExtensionCaller.lifeOf(caller)

  return life === null
    ? handled(Promise.reject(new Error("An extension called a core service with a caller that is not its operation's context.caller")))
    : life.call(access, () => work(life))
}

/** Refuses a workspace the types already leave out, so an extension without types is told rather than ignored. */
function withoutWorkspace(input: Omit<SearchInput, 'workspace'>): Omit<SearchInput, 'workspace'> {
  if ('workspace' in input) {
    throw new Error("An extension's search is always in its operation's workspace. Leave workspace out")
  }

  return input
}

function coreOver(services: () => ExtensionCoreServices): ExtensionCore {
  return {
    records: {
      get: (as, recordId) => callAs(as, 'read', ({ caller, workspace }) => services().records.get(caller, workspace.slug, recordId)),
      list: (as, input) => callAs(as, 'read', ({ caller, workspace }) => services().records.list(caller, workspace.slug, input)),
      create: (as, input) => callAs(as, 'write', ({ caller, workspace, signal }) => services().records.create(caller, workspace.slug, input, { signal })),
      update: (as, recordId, input) => callAs(as, 'write', ({ caller, workspace, signal }) => services().records.update(caller, workspace.slug, recordId, input, { signal })),
      archive: (as, recordId, input) => callAs(as, 'write', ({ caller, workspace, signal }) => services().records.archive(caller, workspace.slug, recordId, input, { signal })),
    },
    links: {
      listForRecord: (as, recordId) => callAs(as, 'read', ({ caller, workspace }) => services().links.listForRecord(caller, workspace.slug, recordId)),
      create: (as, sourceId, input) => callAs(as, 'write', ({ caller, workspace, signal }) => services().links.create(caller, workspace.slug, sourceId, input, { signal })),
      remove: (as, sourceId, linkId, input) =>
        callAs(as, 'write', ({ caller, workspace, signal }) => services().links.remove(caller, workspace.slug, sourceId, linkId, input, { signal })),
    },
    search: {
      search: (as, input) => callAs(as, 'read', async ({ caller, workspace }) => services().search.search(caller, { ...withoutWorkspace(input), workspace: workspace.slug })),
    },
    logger: {
      debug: (message, fields) => services().logger.debug(message, fields),
      info: (message, fields) => services().logger.info(message, fields),
      warn: (message, fields) => services().logger.warn(message, fields),
      error: (message, fields) => services().logger.error(message, fields),
    },
    now: () => services().now(),
  }
}

/**
 * An `ExtensionCore` that exists before the services do. An extension's
 * operations are checked with the rest of the instance, before the server
 * connects to anything, and are built from its services.
 */
export function createExtensionCoreHandle(): ExtensionCoreHandle {
  let started: ExtensionCoreServices | null = null

  const services = (): ExtensionCoreServices => {
    if (started === null) {
      throw new InvalidInstanceError("it used core's services before the server started. Keep them in createServices, and call them in an operation")
    }

    return started
  }

  return {
    core: coreOver(services),
    start: (given) => {
      if (started !== null) {
        throw new Error('This extension has already started')
      }

      started = given
    },
  }
}
