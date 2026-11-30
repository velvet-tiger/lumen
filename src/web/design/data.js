// Lumen design preview: the sample dataset every view renders from.
//
// Every figure on screen is computed from these rows. Nothing here is real:
// the people, vendors, projects, systems, pages and events are illustrative,
// and no record holds patient data, secrets, credentials or HR data.
// "Today" is fixed so the relative dates ("in 12 days", "overdue by 9 days")
// stay true however late the preview is opened.
//
// The figures that must agree are checked with console.assert at the end of
// this file. A failing assertion is a broken dataset.

const TODAY = '2026-11-30'
const LAST_VISIT = '2026-11-27' // Friday: "since Friday" counts changes from here
const REVIEW_WINDOW_DAYS = 14
const RENEWAL_WINDOW_DAYS = 30

// Each person keeps one stable hue for their initials tint. Neighbours in any
// list sit at least 60 degrees apart.
const people = [
  { id: 'priya-natarajan', name: 'Priya Natarajan', initials: 'PN', hue: 25, role: 'Operations lead', email: 'priya.natarajan@literad.example' },
  { id: 'tom-okafor', name: 'Tom Okafor', initials: 'TO', hue: 85, role: 'Engineering lead', email: 'tom.okafor@literad.example' },
  { id: 'mei-lin-chau', name: 'Mei Lin Chau', initials: 'MC', hue: 145, role: 'Platform engineer', email: 'meilin.chau@literad.example' },
  { id: 'sam-whitford', name: 'Sam Whitford', initials: 'SW', hue: 205, role: 'Systems engineer', email: 'sam.whitford@nextrad.example' },
  { id: 'aroha-ngata', name: 'Aroha Ngata', initials: 'AN', hue: 265, role: 'Office manager', email: 'aroha.ngata@literad.example' },
  { id: 'daniel-reyes', name: 'Daniel Reyes', initials: 'DR', hue: 325, role: 'Support lead', email: 'daniel.reyes@nextrad.example' },
]

// Platform accounts that are not Persons in Company.
const otherAccounts = [
  { id: 'hana-kowalski', name: 'Hana Kowalski', initials: 'HK', hue: 55, email: 'hana.kowalski@nextrad.example' },
  { id: 'joel-mbeki', name: 'Joel Mbeki', initials: 'JM', hue: 175, email: 'joel.mbeki@nextrad.example' },
  { id: 'rosa-lindqvist', name: 'Rosa Lindqvist', initials: 'RL', hue: 295, email: 'rosa.lindqvist@literad.example' },
]

const workspaces = [
  { slug: 'company', name: 'Company' },
  { slug: 'nextrad', name: 'Nextrad' },
  { slug: 'literad', name: 'Literad' },
]

// Who belongs where. Priya is the signed-in account; Literad has invited her.
const memberships = [
  { workspace: 'company', account: 'priya-natarajan', role: 'Owner' },
  { workspace: 'company', account: 'tom-okafor', role: 'Editor' },
  { workspace: 'company', account: 'mei-lin-chau', role: 'Editor' },
  { workspace: 'company', account: 'sam-whitford', role: 'Editor' },
  { workspace: 'company', account: 'aroha-ngata', role: 'Viewer' },
  { workspace: 'company', account: 'daniel-reyes', role: 'Viewer' },
  { workspace: 'nextrad', account: 'hana-kowalski', role: 'Owner' },
  { workspace: 'nextrad', account: 'priya-natarajan', role: 'Editor' },
  { workspace: 'nextrad', account: 'joel-mbeki', role: 'Editor' },
  { workspace: 'nextrad', account: 'tom-okafor', role: 'Viewer' },
  { workspace: 'literad', account: 'mei-lin-chau', role: 'Owner' },
  { workspace: 'literad', account: 'joel-mbeki', role: 'Editor' },
  { workspace: 'literad', account: 'sam-whitford', role: 'Editor' },
  { workspace: 'literad', account: 'daniel-reyes', role: 'Viewer' },
]

const signedInAccount = 'priya-natarajan'

// Invitations to join a workspace.
const workspaceInvitations = [
  { id: 'inv-literad-priya', workspace: 'literad', email: 'priya.natarajan@literad.example', role: 'Editor', invited: '2026-11-26', by: 'mei-lin-chau' },
  { id: 'inv-company-hana', workspace: 'company', email: 'hana.kowalski@nextrad.example', role: 'Editor', invited: '2026-11-26', by: 'priya-natarajan' },
]

// Addresses invited to sign in to Lumen at all (platform admin).
const signInAccess = [
  ...people.map((p, i) => ({ email: p.email, invited: ['2026-08-03', '2026-08-03', '2026-08-04', '2026-08-11', '2026-09-01', '2026-09-14'][i], revoked: null })),
  { email: 'hana.kowalski@nextrad.example', invited: '2026-08-11', revoked: null },
  { email: 'joel.mbeki@nextrad.example', invited: '2026-09-02', revoked: null },
  { email: 'rosa.lindqvist@literad.example', invited: '2026-09-02', revoked: '2026-11-27' },
]

const tags = [
  { id: 'it', name: 'IT', archived: false },
  { id: 'software', name: 'Software engineering', archived: false },
  { id: 'finance', name: 'Finance', archived: false },
  { id: 'operations', name: 'Operations', archived: false },
  { id: 'people-culture', name: 'People and culture', archived: false },
  { id: 'legacy', name: 'Legacy', archived: true },
]

// Vendors. `renewal` is an ISO date or null for an ended vendor.
const vendors = [
  { id: 'harbourline-hosting', title: 'Harbourline Hosting', category: 'Hosting', owner: 'tom-okafor', renewal: '2026-12-12', review: '2027-03-01', status: 'active', tags: ['it', 'software'], entity: 'Literad', notice: 30, revision: 7 },
  { id: 'quillmark-docs', title: 'Quillmark Docs', category: 'Documents', owner: 'priya-natarajan', renewal: '2026-12-13', review: '2027-02-10', status: 'active', tags: ['operations'], entity: 'Literad', notice: 30, revision: 4 },
  { id: 'tallow-telephony', title: 'Tallow Telephony', category: 'Telephony', owner: 'sam-whitford', renewal: '2026-12-22', review: '2026-12-20', status: 'active', tags: ['it'], entity: 'Nextrad', notice: 60, revision: 5 },
  { id: 'northgate-backup', title: 'Northgate Backup', category: 'Backup', owner: 'mei-lin-chau', renewal: '2027-02-03', review: '2027-05-01', status: 'active', tags: ['it', 'software'], entity: 'Literad', notice: 30, revision: 3 },
  { id: 'cedar-mail', title: 'Cedar Mail', category: 'Email', owner: 'sam-whitford', renewal: '2027-03-18', review: '2026-11-26', status: 'active', tags: ['it'], entity: 'Literad', notice: 30, revision: 6 },
  { id: 'fernway-analytics', title: 'Fernway Analytics', category: 'Analytics', owner: 'daniel-reyes', renewal: '2027-04-07', review: '2027-06-01', status: 'active', tags: ['software'], entity: 'Nextrad', notice: 30, revision: 2 },
  { id: 'pinecrest-design', title: 'Pinecrest Design Tools', category: 'Design', owner: 'aroha-ngata', renewal: '2027-05-19', review: '2027-08-01', status: 'active', tags: ['operations'], entity: 'Literad', notice: 14, revision: 2 },
  { id: 'kestrel-status', title: 'Kestrel Status Pages', category: 'Monitoring', owner: 'mei-lin-chau', renewal: '2027-06-30', review: '2027-09-01', status: 'active', tags: ['it', 'software'], entity: 'Literad', notice: 30, revision: 3 },
  { id: 'brightwater-domains', title: 'Brightwater Domains', category: 'Domains', owner: 'tom-okafor', renewal: '2027-07-14', review: '2027-09-15', status: 'active', tags: ['it'], entity: 'Literad', notice: 0, revision: 2 },
  { id: 'larkspur-ticketing', title: 'Larkspur Ticketing', category: 'Support', owner: 'aroha-ngata', renewal: '2027-08-02', review: '2027-10-01', status: 'active', tags: ['operations'], entity: 'Nextrad', notice: 30, revision: 3 },
  { id: 'oakmoor-code', title: 'Oakmoor Code Hosting', category: 'Source control', owner: 'sam-whitford', renewal: '2027-09-21', review: '2027-12-01', status: 'active', tags: ['software'], entity: 'Literad', notice: 30, revision: 4 },
  { id: 'riverstone-print', title: 'Riverstone Print', category: 'Print', owner: 'priya-natarajan', renewal: '2027-11-05', review: '2028-01-15', status: 'active', tags: ['finance'], entity: 'Literad', notice: 30, revision: 1 },
  { id: 'saltbush-video', title: 'Saltbush Video', category: 'Video calls', owner: 'daniel-reyes', renewal: null, review: null, status: 'ended', tags: ['it'], entity: 'Nextrad', notice: null, revision: 5 },
  { id: 'wattle-surveys', title: 'Wattle Surveys', category: 'Surveys', owner: 'mei-lin-chau', renewal: null, review: null, status: 'ended', tags: ['operations'], entity: 'Literad', notice: null, revision: 3 },
]

const projects = [
  { id: 'partner-reporting', title: 'Partner reporting', owner: 'mei-lin-chau', status: 'active', review: '2027-01-20', started: '2026-06-01', tags: ['software'], revision: 9 },
  { id: 'website-refresh', title: 'Website refresh', owner: 'tom-okafor', status: 'active', review: '2026-11-29', started: '2026-08-15', tags: ['software', 'operations'], revision: 6 },
  { id: 'handbook-migration', title: 'Handbook migration', owner: 'priya-natarajan', status: 'active', review: '2027-02-01', started: '2026-09-07', tags: ['operations'], revision: 4 },
  { id: 'nextrad-onboarding-kit', title: 'Nextrad onboarding kit', owner: 'aroha-ngata', status: 'active', review: '2027-01-12', started: '2026-10-05', tags: ['people-culture'], revision: 3 },
  { id: 'office-network-upgrade', title: 'Office network upgrade', owner: 'sam-whitford', status: 'active', review: '2027-03-03', started: '2026-10-19', tags: ['it'], revision: 2 },
  { id: 'support-playbook', title: 'Support playbook', owner: 'daniel-reyes', status: 'active', review: '2027-02-15', started: '2026-07-20', tags: ['operations'], revision: 5 },
  { id: 'backup-restore-drill', title: 'Backup restore drill', owner: 'mei-lin-chau', status: 'active', review: '2027-01-30', started: '2026-11-02', tags: ['it'], revision: 2 },
  { id: 'vendor-register-cleanup', title: 'Vendor register clean-up', owner: 'priya-natarajan', status: 'paused', review: '2027-03-31', started: '2026-05-11', tags: ['finance'], revision: 3 },
  { id: 'intranet-retirement', title: 'Intranet retirement', owner: 'tom-okafor', status: 'completed', review: '2027-04-30', started: '2026-02-02', tags: ['it'], revision: 8 },
]

const systems = [
  { id: 'lumen-api', title: 'lumen-api', owner: 'mei-lin-chau', status: 'live', review: '2026-12-09', project: 'handbook-migration', host: 'harbourline-hosting', tags: ['software'], revision: 11 },
  { id: 'reporting-worker', title: 'reporting-worker', owner: 'sam-whitford', status: 'live', review: '2027-01-18', project: 'partner-reporting', host: 'harbourline-hosting', tags: ['software'], revision: 7 },
  { id: 'partner-portal', title: 'partner-portal', owner: 'mei-lin-chau', status: 'live', review: '2027-02-22', project: 'partner-reporting', host: 'harbourline-hosting', tags: ['software'], revision: 6 },
  { id: 'marketing-site', title: 'marketing-site', owner: 'tom-okafor', status: 'live', review: '2027-03-08', project: 'website-refresh', host: 'harbourline-hosting', tags: ['software'], revision: 5 },
  { id: 'support-inbox-router', title: 'support-inbox-router', owner: 'daniel-reyes', status: 'live', review: '2027-02-02', project: 'support-playbook', host: 'larkspur-ticketing', tags: ['operations'], revision: 4 },
  { id: 'backup-runner', title: 'backup-runner', owner: 'mei-lin-chau', status: 'live', review: '2027-01-25', project: 'backup-restore-drill', host: 'northgate-backup', tags: ['it'], revision: 3 },
  { id: 'status-page', title: 'status-page', owner: 'sam-whitford', status: 'live', review: '2027-04-11', project: 'partner-reporting', host: 'kestrel-status', tags: ['it'], revision: 2 },
  { id: 'office-wifi-controller', title: 'office-wifi-controller', owner: 'sam-whitford', status: 'building', review: '2027-03-15', project: 'office-network-upgrade', host: null, tags: ['it'], revision: 2 },
  { id: 'onboarding-checklist-bot', title: 'onboarding-checklist-bot', owner: 'aroha-ngata', status: 'building', review: '2027-01-29', project: 'nextrad-onboarding-kit', host: 'harbourline-hosting', tags: ['operations'], revision: 1 },
  { id: 'handbook-importer', title: 'handbook-importer', owner: 'priya-natarajan', status: 'live', review: '2027-02-05', project: 'handbook-migration', host: 'harbourline-hosting', tags: ['software'], revision: 3 },
  { id: 'old-intranet', title: 'old-intranet', owner: 'tom-okafor', status: 'retired', review: null, project: 'intranet-retirement', host: null, tags: ['legacy'], revision: 12 },
]

// The handbook tree: [title, owner, review, draft, children]. 38 pages.
const handbookTree = [
  ['Working here', 'priya-natarajan', '2027-03-01', false, [
    ['Onboarding', 'aroha-ngata', '2027-02-01', false, []],
    ['Laptop setup', 'daniel-reyes', '2026-12-04', false, []],
    ['Travel and expenses', 'aroha-ngata', '2026-11-21', false, []],
    ['Office and remote work', 'aroha-ngata', '2027-02-15', false, []],
    ['Who to ask', 'priya-natarajan', '2027-03-10', false, []],
    ['Buying equipment', 'aroha-ngata', '2027-02-15', false, []],
  ]],
  ['Engineering', 'tom-okafor', '2027-02-20', false, [
    ['Release checklist', 'tom-okafor', '2027-02-14', false, []],
    ['Code review', 'tom-okafor', '2027-01-31', false, []],
    ['Incident response', 'mei-lin-chau', '2027-01-15', false, [
      ['Severity levels', 'mei-lin-chau', '2027-01-15', false, []],
      ['Writing an incident note', 'mei-lin-chau', '2027-01-15', false, []],
    ]],
    ['On call', 'sam-whitford', '2027-02-08', false, []],
    ['Local development', 'mei-lin-chau', '2027-03-04', false, []],
    ['Branching and commits', 'tom-okafor', '2027-02-25', false, []],
    ['Dependency updates', 'sam-whitford', '2027-03-18', true, []],
  ]],
  ['Agents and Lumen', 'priya-natarajan', '2027-02-28', false, [
    ['How agents change records', 'priya-natarajan', '2027-02-28', false, []],
    ['Writing a good change summary', 'priya-natarajan', '2027-02-28', false, []],
    ['Citing sources', 'mei-lin-chau', '2027-02-28', false, []],
  ]],
  ['Vendors and tools', 'priya-natarajan', '2027-01-22', false, [
    ['Choosing a vendor', 'priya-natarajan', '2027-01-22', false, []],
    ['Renewal process', 'priya-natarajan', '2027-01-22', false, []],
    ['Where credentials live', 'sam-whitford', '2027-02-11', false, []],
    ['Tool requests', 'aroha-ngata', '2027-02-11', false, []],
    ['Contract checklist', 'priya-natarajan', '2027-01-22', false, []],
  ]],
  ['Support', 'daniel-reyes', '2027-02-03', false, [
    ['Support hours', 'daniel-reyes', '2027-02-03', false, []],
    ['Escalation path', 'daniel-reyes', '2027-02-03', false, []],
    ['Customer handover', 'daniel-reyes', '2027-02-03', false, []],
    ['Reply templates', 'daniel-reyes', '2027-02-03', true, []],
  ]],
  ['Policies', 'priya-natarajan', '2027-04-01', false, [
    ['Information handling', 'priya-natarajan', '2027-04-01', false, []],
    ['Acceptable use', 'priya-natarajan', '2027-04-01', false, []],
    ['Device security', 'sam-whitford', '2027-04-01', false, []],
    ['Records we never keep', 'priya-natarajan', '2027-04-01', false, []],
    ['Keeping records current', 'priya-natarajan', '2027-04-01', false, []],
  ]],
]

function slugOf(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

// Flattens the tree into page records with a parent and an order.
function flattenTree(nodes, parent, out) {
  nodes.forEach(([title, owner, review, draft, children], index) => {
    const id = slugOf(title)
    out.push({ id, title, owner, review, status: draft ? 'draft' : 'published', parent, order: index, tags: ['operations'], revision: 2 + (title.length % 5) })
    flattenTree(children, id, out)
  })
  return out
}

const pages = flattenTree(handbookTree, null, [])

// Revisions since the last visit, newest first. Surface UI, API, MCP or CLI.
// An MCP revision always carries a summary and at least one source.
const recentRevisions = [
  { id: 'r-01', at: '2026-11-30T08:43', record: 'harbourline-hosting', type: 'vendor', surface: 'MCP', actor: 'agent', summary: 'Matched the renewal date to the signed order form.', change: 'Renewal date set to 12 Dec 2026', sources: ['Order form HL-2026-114, page 2', 'Harbourline renewal notice email, 28 Nov'] },
  { id: 'r-02', at: '2026-11-30T07:52', record: 'partner-reporting', type: 'project', surface: 'UI', actor: 'tom-okafor', summary: null, change: 'Owner changed to Mei Lin Chau', sources: [] },
  { id: 'r-03', at: '2026-11-30T05:40', record: 'release-checklist', type: 'page', surface: 'MCP', actor: 'agent', summary: 'Added the rollback step from the incident notes.', change: 'Added step 6, Roll back', sources: ['Incident note, 24 Nov, reporting-worker'] },
  { id: 'r-04', at: '2026-11-29T16:05', record: 'reporting-worker', type: 'system', surface: 'API', actor: 'sam-whitford', summary: null, change: 'Now Depends on Northgate Backup', sources: [] },
  { id: 'r-05', at: '2026-11-29T11:20', record: 'cedar-mail', type: 'vendor', surface: 'MCP', actor: 'agent', summary: 'Flagged that the review date has passed.', change: 'Added a note to the body', sources: ['Lumen review dates'] },
  { id: 'r-06', at: '2026-11-29T09:14', record: 'support-hours', type: 'page', surface: 'UI', actor: 'daniel-reyes', summary: null, change: 'Holiday hours added', sources: [] },
  { id: 'r-07', at: '2026-11-28T15:30', record: 'lumen-api', type: 'system', surface: 'MCP', actor: 'agent', summary: 'Recorded the new deploy region from the hosting dashboard.', change: 'Region field updated', sources: ['Harbourline dashboard, project settings'] },
  { id: 'r-08', at: '2026-11-28T10:02', record: 'tallow-telephony', type: 'vendor', surface: 'UI', actor: 'sam-whitford', summary: null, change: 'Notice period set to 60 days', sources: [] },
  { id: 'r-09', at: '2026-11-27T17:45', record: 'citing-sources', type: 'page', surface: 'MCP', actor: 'agent', summary: 'Linked the example revision from Harbourline Hosting.', change: 'Example added', sources: ['Harbourline Hosting, revision 6'] },
  { id: 'r-10', at: '2026-11-27T14:12', record: 'website-refresh', type: 'project', surface: 'API', actor: 'tom-okafor', summary: null, change: 'Status note updated', sources: [] },
  { id: 'r-11', at: '2026-11-27T09:31', record: 'backup-runner', type: 'system', surface: 'MCP', actor: 'agent', summary: 'Set the schedule from the backup provider settings.', change: 'Schedule field set to daily 02:00', sources: ['Northgate Backup console, job settings', 'On call page, section 3'] },
  { id: 'r-12', at: '2026-11-27T08:00', record: null, type: 'workspace', surface: 'CLI', actor: 'operator', summary: null, change: 'Starter tags created in Company', sources: [] },
]

// Revision counts per week in November and per month this quarter, split by
// who made them. Agents are MCP revisions; people are UI, API and CLI.
const revisionWeeks = [
  { label: '2 Nov', people: 19, agents: 9 },
  { label: '9 Nov', people: 21, agents: 10 },
  { label: '16 Nov', people: 20, agents: 10 },
  { label: '23 Nov', people: 21, agents: 16 },
]
const revisionMonths = [
  { label: 'Sep', people: 68, agents: 30 },
  { label: 'Oct', people: 74, agents: 38 },
  { label: 'Nov', people: 0, agents: 0 }, // filled from the weeks below, so the two views agree
]
revisionMonths[2].people = revisionWeeks.reduce((sum, w) => sum + w.people, 0)
revisionMonths[2].agents = revisionWeeks.reduce((sum, w) => sum + w.agents, 0)

// Harbourline Hosting's full history, newest first.
const harbourlineHistory = [
  { n: 7, at: '2026-11-30T08:43', surface: 'MCP', actor: 'agent', summary: 'Matched the renewal date to the signed order form.', sources: ['Order form HL-2026-114, page 2', 'Harbourline renewal notice email, 28 Nov'], changes: [['Renewal', '1 Dec 2026', '12 Dec 2026']] },
  { n: 6, at: '2026-11-04T10:18', surface: 'UI', actor: 'tom-okafor', summary: null, sources: [], changes: [['Notice period', '14 days', '30 days']] },
  { n: 5, at: '2026-10-21T14:02', surface: 'API', actor: 'sam-whitford', summary: null, sources: [], changes: [['Tags', 'IT', 'IT, Software engineering']] },
  { n: 4, at: '2026-09-30T09:40', surface: 'UI', actor: 'tom-okafor', summary: null, sources: [], changes: [['Body', 'Hosts the Lumen API.', 'Hosts the Lumen API and the reporting worker.']] },
]

// Audit events, newest first.
const auditEvents = [
  { id: 'ev-12', at: '2026-11-30T08:43', workspace: 'company', surface: 'MCP', actor: 'agent', event: 'record.updated', target: 'Harbourline Hosting', detail: 'Revision 7. 2 sources.' },
  { id: 'ev-11', at: '2026-11-30T07:52', workspace: 'company', surface: 'UI', actor: 'tom-okafor', event: 'record.updated', target: 'Partner reporting', detail: 'Owner changed.' },
  { id: 'ev-10', at: '2026-11-29T16:10', workspace: 'company', surface: 'UI', actor: 'priya-natarajan', event: 'member.role_changed', target: 'Sam Whitford', detail: 'Viewer to Editor.' },
  { id: 'ev-09', at: '2026-11-29T16:05', workspace: 'company', surface: 'API', actor: 'sam-whitford', event: 'link.created', target: 'reporting-worker', detail: 'Depends on Northgate Backup.' },
  { id: 'ev-08', at: '2026-11-28T15:30', workspace: 'company', surface: 'MCP', actor: 'agent', event: 'record.updated', target: 'lumen-api', detail: 'Revision 11. 1 source.' },
  { id: 'ev-07', at: '2026-11-27T11:02', workspace: null, surface: 'CLI', actor: 'operator', event: 'access.revoked', target: 'rosa.lindqvist@literad.example', detail: 'Sessions ended.' },
  { id: 'ev-06', at: '2026-11-27T08:00', workspace: 'company', surface: 'CLI', actor: 'operator', event: 'tag.created', target: 'Starter tags', detail: '5 tags.' },
  { id: 'ev-05', at: '2026-11-26T09:30', workspace: 'company', surface: 'UI', actor: 'priya-natarajan', event: 'invitation.created', target: 'hana.kowalski@nextrad.example', detail: 'Editor in Company.' },
  { id: 'ev-04', at: '2026-11-26T09:12', workspace: 'literad', surface: 'UI', actor: 'mei-lin-chau', event: 'invitation.created', target: 'priya.natarajan@literad.example', detail: 'Editor in Literad.' },
  { id: 'ev-03', at: '2026-11-25T13:44', workspace: 'company', surface: 'UI', actor: 'priya-natarajan', event: 'record.archived', target: 'Wattle Surveys', detail: 'Status ended.' },
  { id: 'ev-02', at: '2026-11-24T10:05', workspace: 'company', surface: 'MCP', actor: 'agent', event: 'record.created', target: 'Writing an incident note', detail: 'Revision 1. 1 source.' },
  { id: 'ev-01', at: '2026-11-24T09:58', workspace: 'company', surface: 'UI', actor: 'mei-lin-chau', event: 'session.created', target: 'Mei Lin Chau', detail: 'Signed in with Google.' },
]

const serviceChecks = [
  { name: 'API', ok: true, detail: 'Answering in 42 ms' },
  { name: 'Database', ok: true, detail: 'Migrations current' },
  { name: 'Job worker', ok: true, detail: 'Last job 2 min ago' },
]
const serviceCheckedAt = '08:52'

// ---------- derived figures (one variable per fact) ----------

function daysBetween(fromIso, toIso) {
  const from = Date.UTC(+fromIso.slice(0, 4), +fromIso.slice(5, 7) - 1, +fromIso.slice(8, 10))
  const to = Date.UTC(+toIso.slice(0, 4), +toIso.slice(5, 7) - 1, +toIso.slice(8, 10))
  return Math.round((to - from) / 86400000)
}

const companyRecords = [
  ...vendors.map((r) => ({ ...r, type: 'vendor' })),
  ...projects.map((r) => ({ ...r, type: 'project' })),
  ...systems.map((r) => ({ ...r, type: 'system' })),
  ...pages.map((r) => ({ ...r, type: 'page' })),
]

const renewalsSoon = vendors
  .filter((v) => v.status === 'active' && v.renewal !== null && daysBetween(TODAY, v.renewal) <= RENEWAL_WINDOW_DAYS)
  .sort((a, b) => a.renewal.localeCompare(b.renewal))

// "Before the 14th": the renewals that fall in the first fortnight.
const FORTNIGHT_END = '2026-12-14'
const renewalsBeforeFortnight = renewalsSoon.filter((v) => v.renewal < FORTNIGHT_END)

const reviewsDue = companyRecords
  .filter((r) => r.review !== null && r.status !== 'ended' && r.status !== 'retired' && daysBetween(TODAY, r.review) <= REVIEW_WINDOW_DAYS)
  .sort((a, b) => a.review.localeCompare(b.review))
const reviewsOverdue = reviewsDue.filter((r) => daysBetween(TODAY, r.review) < 0)

const revisionsMonthTotal = revisionWeeks.reduce((sum, w) => sum + w.people + w.agents, 0)
const revisionsMonthPeople = revisionWeeks.reduce((sum, w) => sum + w.people, 0)
const revisionsMonthAgents = revisionWeeks.reduce((sum, w) => sum + w.agents, 0)

window.LumenData = {
  TODAY, LAST_VISIT, FORTNIGHT_END, REVIEW_WINDOW_DAYS, RENEWAL_WINDOW_DAYS,
  people, otherAccounts, workspaces, memberships, signedInAccount, workspaceInvitations, signInAccess,
  tags, vendors, projects, systems, pages, recentRevisions, revisionWeeks, revisionMonths,
  harbourlineHistory, auditEvents, serviceChecks, serviceCheckedAt,
  companyRecords, renewalsSoon, renewalsBeforeFortnight, reviewsDue, reviewsOverdue,
  revisionsMonthTotal, revisionsMonthPeople, revisionsMonthAgents, daysBetween,
}

// ---------- checks: the figures that must agree ----------
/* oxlint-disable no-console -- the dataset checks itself in the browser console */
console.assert(people.length === 6, 'Company has 6 people')
console.assert(pages.length === 38, `38 handbook pages, got ${pages.length}`)
console.assert(pages.filter((p) => p.status === 'draft').length === 2, '2 drafts')
console.assert(vendors.length === 14 && vendors.filter((v) => v.status === 'ended').length === 2, '14 vendors, 2 ended')
console.assert(projects.length === 9 && projects.filter((p) => p.status === 'active').length === 7, '9 projects, 7 active')
console.assert(systems.length === 11 && systems.filter((s) => s.status === 'retired').length === 1, '11 systems, 1 retired')
console.assert(revisionsMonthTotal === 126 && revisionsMonthPeople === 81 && revisionsMonthAgents === 45, 'November revisions 126 = 81 + 45')
console.assert(revisionsMonthPeople + revisionsMonthAgents === revisionsMonthTotal, 'people + agents = total')
console.assert(revisionWeeks.map((w) => w.people + w.agents).join() === '28,31,30,37', 'weekly totals 28, 31, 30, 37')
console.assert(renewalsSoon.length === 3, `3 renewals in 30 days, got ${renewalsSoon.length}`)
console.assert(renewalsBeforeFortnight.length === 2, 'two renewals before the 14th')
console.assert(reviewsDue.length === 5 && reviewsOverdue.length === 3, `5 reviews due, 3 overdue, got ${reviewsDue.length} and ${reviewsOverdue.length}`)
console.assert(recentRevisions.every((r) => r.at.slice(0, 10) >= LAST_VISIT), 'every recent change is since Friday')
console.assert(recentRevisions.filter((r) => r.surface === 'MCP').every((r) => r.summary && r.sources.length > 0), 'every MCP revision has a summary and a source')
console.assert(harbourlineHistory[0].n === vendors[0].revision, 'Harbourline revision number matches its history')
console.assert(memberships.filter((m) => m.workspace === 'company').length === people.length, 'every Company person is a member')
console.assert(signInAccess.length === 9 && signInAccess.filter((a) => a.revoked).length === 1, '9 addresses, 1 revoked')
/* oxlint-enable no-console */
