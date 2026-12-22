import type { Caller } from '../actor.ts'
import { InvalidInstanceError } from '../instance/invalidInstance.ts'
import type { Logger } from '../logger.ts'
import type { CreateLinkInput, LinkOutcome, LinkService, LinkView, RemoveLinkInput } from '../services/links.ts'
import type { CreateRecordInput, RecordOutcome, RecordService, RecordView, RecordWriteOutcome, RevisionInput, UpdateRecordInput } from '../services/records.ts'
import type { SearchService } from '../services/search.ts'
import type { WriteOptions } from '../services/writeCancellation.ts'

/**
 * The part of core an extension's services may call (VEL-762, ADR-0033). The
 * services are the ones core's own routes use, so records keep their scope,
 * roles, revisions and audit entries.
 *
 * Each write also stops when its request is cancelled. Core passes the signal,
 * so an extension cannot forget it.
 */
export interface ExtensionCore {
  readonly records: {
    readonly get: RecordService['get']
    readonly list: RecordService['list']
    readonly create: (caller: Caller, workspaceSlug: string, input: CreateRecordInput) => Promise<RecordOutcome<RecordView>>
    readonly update: (caller: Caller, workspaceSlug: string, recordId: string, input: UpdateRecordInput) => Promise<RecordWriteOutcome<RecordView>>
    readonly archive: (caller: Caller, workspaceSlug: string, recordId: string, input: RevisionInput) => Promise<RecordWriteOutcome<RecordView>>
  }
  readonly links: {
    readonly listForRecord: LinkService['listForRecord']
    readonly create: (caller: Caller, workspaceSlug: string, sourceId: string, input: CreateLinkInput) => Promise<LinkOutcome<LinkView>>
    readonly remove: (caller: Caller, workspaceSlug: string, sourceId: string, linkId: string, input?: RemoveLinkInput) => Promise<LinkOutcome<null>>
  }
  readonly search: Pick<SearchService, 'search'>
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

export interface CallerPermit {
  readonly access: 'read' | 'write'
  readonly signal: AbortSignal
}

export interface ExtensionCoreHandle {
  readonly core: ExtensionCore
  /** Connects the services. Once per handle. */
  readonly start: (services: ExtensionCoreServices) => void
  /**
   * Runs `work` with a caller the core services accept until it ends. They
   * refuse any other, so an extension cannot make one up, and an operation
   * declared `read`, whose GET skips the Origin check, cannot write a record.
   */
  readonly permit: <Value>(caller: Caller, permit: CallerPermit, work: (caller: Caller) => Promise<Value>) => Promise<Value>
}

interface ServiceAccess {
  readonly services: () => ExtensionCoreServices
  /** The services, for a read by a permitted caller. */
  readonly reads: (caller: Caller) => ExtensionCoreServices
  /** The services, for a write by a permitted caller, with the options every write takes. */
  readonly writes: (caller: Caller) => ExtensionCoreServices & { readonly options: WriteOptions }
}

function coreOver({ services, reads, writes }: ServiceAccess): ExtensionCore {
  // Each method is async, so a refused caller rejects like any other failure of the call.
  return {
    records: {
      get: async (caller, ...rest) => reads(caller).records.get(caller, ...rest),
      list: async (caller, ...rest) => reads(caller).records.list(caller, ...rest),
      create: async (caller, slug, input) => {
        const { records, options } = writes(caller)

        return records.create(caller, slug, input, options)
      },
      update: async (caller, slug, recordId, input) => {
        const { records, options } = writes(caller)

        return records.update(caller, slug, recordId, input, options)
      },
      archive: async (caller, slug, recordId, input) => {
        const { records, options } = writes(caller)

        return records.archive(caller, slug, recordId, input, options)
      },
    },
    links: {
      listForRecord: async (caller, ...rest) => reads(caller).links.listForRecord(caller, ...rest),
      create: async (caller, slug, sourceId, input) => {
        const { links, options } = writes(caller)

        return links.create(caller, slug, sourceId, input, options)
      },
      remove: async (caller, slug, sourceId, linkId, input) => {
        const { links, options } = writes(caller)

        return links.remove(caller, slug, sourceId, linkId, input, options)
      },
    },
    search: { search: async (caller, input) => reads(caller).search.search(caller, input) },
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
  const permits = new WeakMap<Caller, CallerPermit>()

  const services = (): ExtensionCoreServices => {
    if (started === null) {
      throw new InvalidInstanceError("it used core's services before the server started. Keep them in createServices, and call them in an operation")
    }

    return started
  }

  const permitFor = (caller: Caller, access: CallerPermit['access']): CallerPermit => {
    const permit = permits.get(caller)

    if (permit === undefined) {
      throw new Error("An extension called a core service with a caller that is not its operation's context.caller")
    }

    if (access === 'write' && permit.access !== 'write') {
      throw new Error("An extension called a core service that writes in an operation declared 'read'")
    }

    return permit
  }

  const reads = (caller: Caller): ExtensionCoreServices => {
    permitFor(caller, 'read')

    return services()
  }

  const writes = (caller: Caller): ExtensionCoreServices & { readonly options: WriteOptions } => {
    const { signal } = permitFor(caller, 'write')

    return { ...services(), options: { signal } }
  }

  const core = coreOver({ services, reads, writes })

  return {
    core,
    start: (given) => {
      if (started !== null) {
        throw new Error('This extension has already started')
      }

      started = given
    },
    permit: async (caller, permit, work) => {
      // A copy, so the permit covers this one operation and not the request's own caller.
      const permitted: Caller = { actor: caller.actor, surface: caller.surface }
      permits.set(permitted, permit)

      try {
        return await work(permitted)
      } finally {
        permits.delete(permitted)
      }
    },
  }
}
