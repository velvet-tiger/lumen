import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Caller } from '../actor.ts'
import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { findRecord } from '../db/recordReads.ts'
import { listLinkEnds, listOwnedEnds } from '../db/linkReads.ts'
import { loadAccountWorkspaceScope } from '../db/workspaceScope.ts'
import { editorOnlyStatusesOf } from '../records/recordTypes.ts'
import { testApiKeyService, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { okValue, recordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { createHandbookService } from './handbook.ts'
import type { HandbookService } from './handbook.ts'
import { createLinkService } from './links.ts'
import type { LinkService } from './links.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService, RecordView } from './records.ts'
import { createTagService } from './tags.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

/**
 * Draft pages are seen by editors and owners only (VEL-533, ADR-0011). To a
 * viewer of the page's workspace, a draft is out of reach on every read
 * path, exactly like a record in a workspace they cannot reach. Each check
 * looks at the serialised output, so a draft's title or id cannot slip out
 * through any field.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const DRAFT_TITLE = 'Draft redundancy plan'
const DRAFT_NOTE = 'Draft link note'

function records(): RecordService {
  return createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

function links(): LinkService {
  return createLinkService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

function handbook(): HandbookService {
  return createHandbookService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

async function member(workspace: TestWorkspace, label: string, role: WorkspaceRole): Promise<AccountRecordCaller> {
  const caller = await recordCaller(database.db, label)

  await addMembership(database.db, workspace.id, caller.actor.account.id, role)
  return caller
}

interface DraftWorld {
  readonly workspace: TestWorkspace
  readonly editor: AccountRecordCaller
  /** A viewer here, so they can open the Person's page. */
  readonly viewer: AccountRecordCaller
  /** A viewer here who is also a platform admin. */
  readonly adminViewer: AccountRecordCaller
  readonly person: RecordView
  readonly draft: RecordView
  /** Published, under the draft. */
  readonly child: RecordView
  /** Published, linked to the draft as a related page. */
  readonly published: RecordView
  /** A project the draft is about. */
  readonly project: RecordView
}

function page(w: { readonly person: RecordView }, title: string, overrides: Partial<CreateRecordInput> = {}): CreateRecordInput {
  return { type: 'page', title, status: 'published', ownerId: w.person.id, body: `# ${title}`, fields: {}, classification: 'internal', ...overrides }
}

async function world(label: string): Promise<DraftWorld> {
  const workspace = await createTestWorkspace(database.db, `${label}-ws`)
  // The owner writes the Person, which must sit in the same workspace as the records it owns (ADR-0031).
  const owner = await member(workspace, `${label}-owner`, 'owner')
  const editor = await member(workspace, `${label}-editor`, 'editor')
  const viewer = await member(workspace, `${label}-viewer`, 'viewer')
  const adminViewer = await member(workspace, `${label}-admin-viewer`, 'viewer')
  await grantPlatformAdmin(database.db, adminViewer.actor.account.id)
  const person = okValue(
    await records().create(owner, workspace.slug, {
      type: 'person',
      title: 'Sam Author',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-person`) },
      classification: 'personal_information',
    }),
  )
  const base = { person }
  const draft = okValue(await records().create(editor, workspace.slug, page(base, DRAFT_TITLE, { status: 'draft' })))
  const child = okValue(await records().create(editor, workspace.slug, page(base, 'Published child', { parentId: draft.id })))
  const published = okValue(await records().create(editor, workspace.slug, page(base, 'Published page')))
  const project = okValue(
    await records().create(editor, workspace.slug, { type: 'project', title: 'Lumen', status: 'active', ownerId: person.id, body: '', fields: {} }),
  )
  okValue(await links().create(editor, workspace.slug, draft.id, { targetId: project.id, kind: 'about', note: DRAFT_NOTE }))
  okValue(await links().create(editor, workspace.slug, published.id, { targetId: draft.id, kind: 'related' }))

  return { workspace, editor, viewer, adminViewer, person, draft, child, published, project }
}

/** True when the serialised value names the draft by title, id or note. */
function mentionsDraft(w: DraftWorld, value: unknown): boolean {
  const text = JSON.stringify(value)

  return text.includes(DRAFT_TITLE) || text.includes(w.draft.id) || text.includes(DRAFT_NOTE)
}

describe('a draft page, read by a viewer of its workspace', () => {
  it('is not found, while an editor reads it; a platform admin who is a viewer gets no other view', async () => {
    const w = await world('draft-get')

    expect(await records().get(w.viewer, w.workspace.slug, w.draft.id)).toEqual({ kind: 'refused', refusal: 'not_found', issues: [] })
    expect(await records().get(w.adminViewer, w.workspace.slug, w.draft.id)).toEqual({ kind: 'refused', refusal: 'not_found', issues: [] })
    expect(okValue(await records().get(w.editor, w.workspace.slug, w.draft.id)).title).toBe(DRAFT_TITLE)
  })

  it('is left out of lists, even when the list asks for drafts', async () => {
    const w = await world('draft-list')
    const list = (caller: AccountRecordCaller, status?: string) =>
      records().list(caller, w.workspace.slug, { type: 'page', ...(status === undefined ? {} : { status }) })

    const all = okValue(await list(w.viewer))
    expect(all.records.map((r) => r.title).sort()).toEqual(['Published child', 'Published page'])
    expect(mentionsDraft(w, all)).toBe(false)
    expect(okValue(await list(w.viewer, 'draft')).records).toEqual([])
    expect(mentionsDraft(w, okValue(await records().list(w.viewer, w.workspace.slug, {})))).toBe(false)
    expect(okValue(await list(w.editor, 'draft')).records.map((r) => r.id)).toEqual([w.draft.id])
  })

  it('is left out of every link list, either way, in the viewer’s own workspace', async () => {
    const w = await world('draft-links')

    const onProject = okValue(await links().listForRecord(w.viewer, w.workspace.slug, w.project.id))
    expect(onProject.incoming.filter((link) => !link.derived)).toEqual([])
    expect(mentionsDraft(w, onProject)).toBe(false)

    const onPublished = okValue(await links().listForRecord(w.viewer, w.workspace.slug, w.published.id))
    expect(onPublished.outgoing.filter((link) => !link.derived)).toEqual([])
    expect(mentionsDraft(w, onPublished)).toBe(false)

    expect((await links().listForRecord(w.viewer, w.workspace.slug, w.draft.id)).kind).toBe('refused')

    const editorView = okValue(await links().listForRecord(w.editor, w.workspace.slug, w.project.id))
    expect(editorView.incoming.filter((link) => !link.derived).map((link) => [link.far.restricted, link.note])).toEqual([[false, DRAFT_NOTE]])
  })

  it('is left out of link history, either way, in the viewer’s own workspace (VEL-581)', async () => {
    const w = await world('draft-link-history')

    const onProject = okValue(await links().listChanges(w.viewer, w.workspace.slug, w.project.id))
    expect(onProject.changes).toEqual([])
    expect(mentionsDraft(w, onProject)).toBe(false)

    const onPublished = okValue(await links().listChanges(w.viewer, w.workspace.slug, w.published.id))
    expect(onPublished.changes).toEqual([])
    expect(mentionsDraft(w, onPublished)).toBe(false)

    expect((await links().listChanges(w.viewer, w.workspace.slug, w.draft.id)).kind).toBe('refused')

    const editorView = okValue(await links().listChanges(w.editor, w.workspace.slug, w.project.id))
    expect(editorView.changes.map((change) => [change.action, change.direction, change.far.deleted ? null : change.far.restricted])).toEqual([['created', 'incoming', false]])
  })

  it('is left out of a viewer’s link history once it is hard-deleted, and shows as deleted to an editor everywhere (VEL-581)', async () => {
    const w = await world('draft-link-history-deleted')
    // An editor here and nowhere else: editor or owner in every workspace they reach.
    const onlyEditor = await member(w.workspace, 'draft-link-history-deleted-only-editor', 'editor')
    const lone = okValue(await records().create(w.editor, w.workspace.slug, page(w, 'Lone draft page', { status: 'draft' })))
    okValue(await links().create(w.editor, w.workspace.slug, w.published.id, { targetId: lone.id, kind: 'related' }))
    okValue(await records().archive(w.editor, w.workspace.slug, lone.id, { expectedRevision: lone.revision }))
    okValue(await records().hardDelete(w.adminViewer, lone.id, { expectedRevision: lone.revision + 1 }))

    // A deleted record keeps no status, so the viewer never learns a draft was there.
    const forViewer = okValue(await links().listChanges(w.viewer, w.workspace.slug, w.published.id))
    expect(forViewer.changes).toEqual([])
    expect(JSON.stringify(forViewer)).not.toContain('Lone draft page')

    const forEditor = okValue(await links().listChanges(onlyEditor, w.workspace.slug, w.published.id))
    expect(forEditor.changes.filter((change) => change.far.deleted).map((change) => change.action).sort()).toEqual(['created', 'deleted'])

    // This editor is a viewer nowhere, so a deleted far end is shown to them too (`linkChangeFarEndShown`).
    const forWorkspaceEditor = okValue(await links().listChanges(w.editor, w.workspace.slug, w.published.id))
    expect(forWorkspaceEditor.changes.filter((change) => change.far.deleted).map((change) => change.action).sort()).toEqual(['created', 'deleted'])
  })

  it('leaves a hard-deleted draft in another workspace out for an editor here who is a viewer there, and for a viewer-level key (VEL-581)', async () => {
    const label = 'draft-link-history-cross'
    const w = await world(label)
    const home = await createTestWorkspace(database.db, `${label}-home`)
    const homeOwner = await member(home, `${label}-home-owner`, 'owner')
    // The home workspace needs its own Person to own the page written there (ADR-0031).
    const homePerson = okValue(
      await records().create(homeOwner, home.slug, {
        type: 'person',
        title: 'Home Person',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail(`${label}-home-person`) },
        classification: 'personal_information',
      }),
    )
    // Bob edits both workspaces. Alice edits home and only views the draft's workspace.
    const bob = await member(home, `${label}-bob`, 'editor')
    await addMembership(database.db, w.workspace.id, bob.actor.account.id, 'editor')
    const alice = await member(home, `${label}-alice`, 'editor')
    await addMembership(database.db, w.workspace.id, alice.actor.account.id, 'viewer')
    const system = okValue(await records().create(bob, home.slug, page({ person: homePerson }, 'Home page')))
    const draft = okValue(await records().create(w.editor, w.workspace.slug, page(w, 'Cross draft page', { status: 'draft' })))
    const reason = { summary: 'Bob’s reason for the link', sources: ['https://example.com/bob-reason'] }
    okValue(await links().create(bob, home.slug, system.id, { targetId: draft.id, kind: 'related', ...reason }))

    // While the draft exists, it is hidden from Alice in its own workspace.
    expect(okValue(await links().listChanges(alice, home.slug, system.id)).changes).toEqual([])

    okValue(await records().archive(w.editor, w.workspace.slug, draft.id, { expectedRevision: draft.revision }))
    okValue(await records().hardDelete(w.adminViewer, draft.id, { expectedRevision: draft.revision + 1 }))

    const forAlice = okValue(await links().listChanges(alice, home.slug, system.id))
    expect(forAlice.changes).toEqual([])
    expect(JSON.stringify(forAlice)).not.toContain(reason.summary)

    const forBob = okValue(await links().listChanges(bob, home.slug, system.id))
    expect(forBob.changes.map((change) => [change.action, change.far.deleted]).sort()).toEqual([
      ['created', true],
      ['deleted', true],
    ])
    expect(forBob.changes.find((change) => change.action === 'created')?.provenance?.summary).toBe(reason.summary)

    // Bob's own viewer-level key acts as a viewer in both workspaces, so it sees none of it.
    const created = okValue(await testApiKeyService(database.db).createMine(bob, { name: 'Read-only agent', role: 'viewer' }))
    const viewerKey: Caller = { actor: { kind: 'api_key', key: { keyId: created.key.id, accountId: bob.actor.account.id, role: 'viewer' } }, surface: 'mcp' }
    expect(okValue(await links().listChanges(viewerKey, home.slug, system.id)).changes).toEqual([])
  })

  it('shows a viewer, once the page is published, the link changes made while it was a draft, with their provenance (decision 91)', async () => {
    const w = await world('draft-link-history-era')
    const reason = { summary: 'Draft-era reason', sources: ['https://example.com/draft-era'] }
    okValue(await links().create(w.editor, w.workspace.slug, w.draft.id, { targetId: w.published.id, kind: 'related', ...reason }))
    // All three links were made while the page was a draft: two out from it, one in from the published page.
    expect(okValue(await links().listChanges(w.editor, w.workspace.slug, w.draft.id)).changes).toHaveLength(3)
    okValue(await records().update(w.editor, w.workspace.slug, w.draft.id, { expectedRevision: w.draft.revision, changes: { status: 'published' } }))

    const forViewer = okValue(await links().listChanges(w.viewer, w.workspace.slug, w.draft.id))
    expect(forViewer.changes.map((change) => [change.action, change.direction, change.far.deleted ? null : change.far.restricted]).sort()).toEqual([
      ['created', 'incoming', false],
      ['created', 'outgoing', false],
      ['created', 'outgoing', false],
    ])
    // The exposure decision 91 accepts: the draft-era reason and sources.
    const withReason = forViewer.changes.find((change) => change.provenance?.summary === reason.summary)
    expect(withReason?.provenance?.sources).toEqual(reason.sources)
  })

  it('is left out by the link reads themselves, so a list’s limit counts only the ends shown', async () => {
    const w = await world('draft-link-reads')
    const scope = await loadAccountWorkspaceScope(database.db, w.viewer.actor.account.id, editorOnlyStatusesOf(FIXTURE_RECORD_TYPES))
    const project = await findRecord(database.db, scope, w.workspace.id, w.project.id)
    const person = await findRecord(database.db, scope, w.workspace.id, w.person.id)

    expect(project).not.toBeNull()
    expect(person).not.toBeNull()
    expect(project === null ? [] : await listLinkEnds(database.db, scope, project, 'incoming', 10)).toEqual([])
    expect((person === null ? [] : await listOwnedEnds(database.db, scope, person, 10)).map((end) => end.id)).not.toContain(w.draft.id)
  })

  it('is left out of what its owner owns on the Person’s links, and an owner from another workspace is refused', async () => {
    const w = await world('draft-owns')

    const owns = okValue(await links().listForRecord(w.viewer, w.workspace.slug, w.person.id)).incoming.filter((link) => link.derived)
    expect(mentionsDraft(w, owns)).toBe(false)
    expect(owns.map((link) => (link.far.restricted ? null : link.far.title)).sort()).toEqual(['Lumen', 'Published child', 'Published page'])

    // An owner must be a Person in the record's own workspace, so this Person cannot own a record elsewhere (ADR-0031).
    const elsewhere = await createTestWorkspace(database.db, 'draft-owns-elsewhere')
    const elsewhereEditor = await member(elsewhere, 'draft-owns-elsewhere-editor', 'owner')
    const elsewherePerson = okValue(
      await records().create(elsewhereEditor, elsewhere.slug, {
        type: 'person',
        title: 'Elsewhere Person',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('draft-owns-elsewhere-person') },
        classification: 'personal_information',
      }),
    )
    expect(await records().create(elsewhereEditor, elsewhere.slug, page({ person: w.person }, 'Out of reach'))).toMatchObject({ refusal: 'invalid_owner' })
    expect(okValue(await records().create(elsewhereEditor, elsewhere.slug, page({ person: elsewherePerson }, 'Out of reach'))).ownerId).toBe(elsewherePerson.id)

    const editorOwns = okValue(await links().listForRecord(w.editor, w.workspace.slug, w.person.id)).incoming.filter((link) => link.derived)
    expect(editorOwns.some((link) => !link.far.restricted && link.far.id === w.draft.id)).toBe(true)
  })

  // That a viewer is never offered a draft as a link target is checked on search suggestions, which the Links panel uses (services/search.test.ts).
  it('cannot be a viewer’s link target: a link to it is refused as not found', async () => {
    const w = await world('draft-targets')
    // An editor in another workspace who is only a viewer here.
    const elsewhere = await createTestWorkspace(database.db, 'draft-targets-elsewhere')
    await addMembership(database.db, elsewhere.id, w.viewer.actor.account.id, 'owner')
    const theirPerson = okValue(
      await records().create(w.viewer, elsewhere.slug, {
        type: 'person',
        title: 'Their Person',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('draft-targets-their-person') },
        classification: 'personal_information',
      }),
    )
    const theirs = okValue(await records().create(w.viewer, elsewhere.slug, page({ person: theirPerson }, 'Their page')))

    expect(await links().create(w.viewer, elsewhere.slug, theirs.id, { targetId: w.draft.id, kind: 'related' })).toEqual({
      kind: 'refused',
      refusal: 'not_found',
      issues: [],
    })
  })

  it('is left out of the owner’s Person page', async () => {
    const w = await world('draft-person')

    const seen = okValue(await records().getPerson(w.viewer, w.person.id))
    expect(mentionsDraft(w, seen)).toBe(false)
    expect(seen.owned.map((owned) => owned.title)).toContain('Published page')
    expect(okValue(await records().getPerson(w.editor, w.person.id)).owned.map((owned) => owned.id)).toContain(w.draft.id)
  })

  it('is left out of the tree, and its published child sits at the top with no parent shown', async () => {
    const w = await world('draft-tree')

    const seen = okValue(await handbook().readTree(w.viewer, w.workspace.slug, {}))
    expect(mentionsDraft(w, seen)).toBe(false)
    expect(seen.pages.find((p) => p.id === w.child.id)).toMatchObject({ parentId: null, detached: false })
    expect(mentionsDraft(w, okValue(await handbook().readTree(w.viewer, w.workspace.slug, { includeArchived: true })))).toBe(false)

    const editorTree = okValue(await handbook().readTree(w.editor, w.workspace.slug, {}))
    expect(editorTree.pages.find((p) => p.id === w.child.id)?.parentId).toBe(w.draft.id)
    expect(editorTree.pages.find((p) => p.id === w.draft.id)?.status).toBe('draft')
  })

  it('appears to the viewer once it is published, and goes again when it returns to draft', async () => {
    const w = await world('draft-publish')
    const published = okValue(
      await records().update(w.editor, w.workspace.slug, w.draft.id, { expectedRevision: w.draft.revision, changes: { status: 'published' } }),
    )

    expect(okValue(await records().get(w.viewer, w.workspace.slug, w.draft.id)).title).toBe(DRAFT_TITLE)
    okValue(await records().update(w.editor, w.workspace.slug, w.draft.id, { expectedRevision: published.revision, changes: { status: 'draft' } }))
    expect((await records().get(w.viewer, w.workspace.slug, w.draft.id)).kind).toBe('refused')
  })

  it('is left out of a tag’s count of records, while the check before a delete still counts it', async () => {
    const w = await world('draft-tag-count')
    const tags = createTagService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
    const hq = okValue(await tags.create(w.editor, w.workspace.slug, { name: 'HQ' }))
    okValue(await records().update(w.editor, w.workspace.slug, w.draft.id, { expectedRevision: w.draft.revision, changes: { tagIds: [hq.id] } }))
    okValue(await records().update(w.editor, w.workspace.slug, w.published.id, { expectedRevision: w.published.revision, changes: { tagIds: [hq.id] } }))
    const count = async (caller: AccountRecordCaller) => okValue(await tags.list(caller, w.workspace.slug, {})).find((t) => t.id === hq.id)?.records

    expect(await count(w.viewer)).toBe(1)
    expect(await count(w.editor)).toBe(2)
    okValue(await records().update(w.editor, w.workspace.slug, w.published.id, { expectedRevision: w.published.revision + 1, changes: { tagIds: [] } }))
    // Only the draft carries it now, which a viewer cannot see. The delete still refuses.
    expect(await count(w.viewer)).toBe(0)
    expect(await tags.remove(w.editor, w.workspace.slug, hq.id)).toEqual({ kind: 'refused', refusal: 'tag_in_use', issues: [] })
  })
})
