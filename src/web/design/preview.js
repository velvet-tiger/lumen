// Lumen design preview: every screen of the redesign, rendered from data.js.
//
// A static, dependency-free page so the design can be reviewed without the
// API, a database or a Google sign-in. Each view is a hash route and only the
// active view is in the document, so there is one h1 at a time. Changes made
// here (saving a record, moving a page, accepting an invitation) live in
// memory only.

;(function lumenPreview() {
  const D = window.LumenData
  const NOW = '2026-11-30T08:52'
  const app = document.getElementById('app')

  // ---------- small helpers ----------
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const fmtDate = (iso) => (iso ? `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : null)
  const fmtShort = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}`
  const ordinal = (n) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`
  const days = (iso) => D.daysBetween(D.TODAY, iso)
  const dash = '<span class="dash" aria-label="None">–</span>'
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many ?? `${one}s`}`
  const weekdayOf = (iso) => WEEKDAYS[new Date(`${iso.slice(0, 10)}T12:00:00Z`).getUTCDay()]

  function whenWords(at) {
    const dayGap = D.daysBetween(at.slice(0, 10), NOW.slice(0, 10))
    if (dayGap === 0) {
      const mins = (+NOW.slice(11, 13) * 60 + +NOW.slice(14, 16)) - (+at.slice(11, 13) * 60 + +at.slice(14, 16))
      return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h`
    }
    if (dayGap === 1) return 'Yesterday'
    if (dayGap < 7) return weekdayOf(at)
    return fmtShort(at)
  }

  function reviewWords(iso) {
    if (!iso) return dash
    const d = days(iso)
    if (d < 0) return `<span class="over">Overdue by ${plural(-d, 'day')}</span>`
    if (d === 0) return 'Due today'
    if (d <= D.REVIEW_WINDOW_DAYS) return `Due on the ${ordinal(+iso.slice(8, 10))}`
    return fmtDate(iso)
  }

  const allAccounts = [...D.people, ...D.otherAccounts]
  const account = (id) => allAccounts.find((p) => p.id === id)

  // Lucide outline icons, the project's icon set, at 1.5px.
  const ICON = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
    book: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
    boxes: '<path d="M7 3h10v7H7z"/><path d="M2 14h9v7H2z"/><path d="M13 14h9v7h-9z"/>',
    kanban: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M8 10v4"/><path d="M12 10v2"/><path d="M16 10v6"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    settings: '<path d="M12 2v3"/><path d="M12 19v3"/><path d="m4.9 4.9 2.1 2.1"/><path d="m17 17 2.1 2.1"/><path d="M2 12h3"/><path d="M19 12h3"/><path d="m4.9 19.1 2.1-2.1"/><path d="m17 7 2.1-2.1"/><circle cx="12" cy="12" r="4"/>',
    scroll: '<path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    updown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
    menu: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    grip: '<circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  }
  const icon = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`
  const lumenMark = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="10" cy="10" r="4.25" fill="currentColor"/></svg>'

  // The author mark: a person's initials on their tint, an agent's outlined square, or the operator.
  function who(actor, size = '') {
    if (actor === 'agent') return `<span class="who agent ${size}" role="img" aria-label="Agent"><span aria-hidden="true">Ag</span></span>`
    if (actor === 'operator') return `<span class="who operator ${size}" role="img" aria-label="Operator">OP</span>`
    const p = account(actor)
    return `<span class="who ${size}" style="--h: ${p.hue}" role="img" aria-label="${esc(p.name)}">${esc(p.initials)}</span>`
  }
  const surfaceTag = (s) => `<span class="surface-tag" title="Changed through ${esc(s)}">${esc(s)}</span>`
  // The provenance ledger line: author mark, surface tag and revision number in fixed slots.
  const stamp = (actor, surface, n) => `<span class="stamp-row">${who(actor)}${surfaceTag(surface)}<span class="rev">${n ? `r${n}` : ''}</span></span>`

  // ---------- state (in memory only) ----------
  const state = {
    changesTab: 'all',
    openSources: new Set(),
    chartPeriod: 'month',
    list: {},
    treeOpen: new Set(['working-here', 'engineering', 'agents-and-lumen']),
    treeSelected: 'release-checklist',
    auditSurface: 'All',
    auditEvent: 'all',
    auditSelected: 'ev-12',
    auditDetail: false,
    railOpen: false,
    popover: null,
    drawer: null,
    dialog: null,
    notice: null,
    formErrors: {},
    pendingConflict: true,
    restoreFocus: null,
  }

  const TYPES = {
    vendor: { section: 'vendors', label: 'Vendor', plural: 'Vendors', rows: D.vendors, hidden: 'ended', hiddenLabel: 'ended' },
    project: { section: 'projects', label: 'Project', plural: 'Projects', rows: D.projects, hidden: null },
    system: { section: 'systems', label: 'System', plural: 'Systems', rows: D.systems, hidden: 'retired', hiddenLabel: 'retired' },
    page: { section: 'handbook', label: 'Page', plural: 'Handbook pages', rows: D.pages, hidden: null },
  }
  const typeOfSection = (s) => Object.keys(TYPES).find((k) => TYPES[k].section === s)
  const findRecord = (type, id) => TYPES[type]?.rows.find((r) => r.id === id)
  const recordHref = (r, ws = 'company') => (r.type === 'workspace' || !r ? '#' : `#/w/${ws}/${TYPES[r.type].section}/${r.id}`)
  const recordById = (id) => D.companyRecords.find((r) => r.id === id)

  const myRoleIn = (ws) => D.memberships.find((m) => m.workspace === ws && m.account === D.signedInAccount)?.role ?? null
  const myWorkspaces = () => D.workspaces.filter((w) => myRoleIn(w.slug))
  const hasData = (ws) => ws === 'company'

  // ---------- routing ----------
  function parseRoute() {
    const raw = location.hash.replace(/^#/, '') || '/w/company'
    const [path, query = ''] = raw.split('?')
    return { parts: path.split('/').filter(Boolean), query: new URLSearchParams(query) }
  }
  const go = (hash) => { location.hash = hash }

  // ---------- the shell ----------
  const NAV_MAIN = [['', 'Overview', 'home'], ['handbook', 'Handbook', 'book'], ['vendors', 'Vendors', 'boxes'], ['projects', 'Projects', 'kanban'], ['systems', 'Systems', 'server'], ['people', 'People', 'users']]

  function shell(ws, current, view, mobileAction = '') {
    const wsName = D.workspaces.find((w) => w.slug === ws)?.name ?? 'Company'
    const role = myRoleIn(ws) ?? ''
    const navLink = (href, label, ic, isCurrent, extra = '') => `<a href="${href}" ${isCurrent ? 'aria-current="page"' : ''}><span class="pill-box">${icon(ic)}${esc(label)}${extra}</span></a>`
    const waiting = D.workspaceInvitations.filter((i) => i.email === account(D.signedInAccount).email).length
    const me = account(D.signedInAccount)
    const canAudit = role === 'Owner'
    return `
    <div class="frame">
      <aside class="rail ${state.railOpen ? 'open' : ''}" aria-label="Lumen">
        <div class="brand">${lumenMark}<span>Lumen</span>
          <button class="icon-btn close-btn" data-action="rail-close" aria-label="Close navigation">${icon('x')}</button>
        </div>
        <div class="rel">
          <button class="hit switcher" id="switcher" data-action="popover" data-pop="switcher" aria-haspopup="menu" aria-expanded="${state.popover === 'switcher'}">
            <span class="box"><span class="ws-mark" aria-hidden="true">${esc(wsName[0])}</span><span class="sr-only">Workspace</span><span class="name">${esc(wsName)}</span><span class="role">${esc(role)}</span>${icon('updown', 'chev')}</span>
          </button>
          ${state.popover === 'switcher' ? `<div class="popover" role="menu" aria-label="Switch workspace" style="left:0;right:0;top:46px">
            <div class="label">Switch workspace</div>
            ${myWorkspaces().map((w) => `<button role="menuitemradio" aria-checked="${w.slug === ws}" data-action="switch-ws" data-ws="${w.slug}"><span class="ws-mark" aria-hidden="true">${esc(w.name[0])}</span>${esc(w.name)}<span class="role">${esc(myRoleIn(w.slug))}</span></button>`).join('')}
          </div>` : ''}
        </div>
        <form class="rail-search" role="search" data-form="search" data-ws="${ws}">
          ${icon('search', 'chev')}
          <label class="sr-only" for="q">Search ${esc(wsName)}</label>
          <input id="q" name="q" type="search" placeholder="Search ${esc(wsName)}" autocomplete="off" value="${esc(current === 'search' ? parseRoute().query.get('q') ?? '' : '')}">
          <kbd aria-hidden="true">/</kbd>
        </form>
        <p class="group-label" aria-hidden="true">Workspace</p>
        <nav class="nav" aria-label="${esc(wsName)} sections">
          ${NAV_MAIN.map(([slug, label, ic]) => navLink(`#/w/${slug === 'people' ? 'company' : ws}${slug ? `/${slug}` : ''}`, label, ic, current === (slug || 'home'))).join('')}
        </nav>
        <p class="group-label" aria-hidden="true">Manage</p>
        <nav class="nav" aria-label="Workspace and account">
          ${navLink(`#/w/${ws}/settings`, 'Settings', 'settings', current === 'settings')}
          ${canAudit ? navLink('#/audit', 'Audit log', 'scroll', current === 'audit') : ''}
          ${navLink('#/admin', 'Admin', 'shield', current === 'admin')}
          ${navLink('#/invitations', 'Invitations', 'mail', current === 'invitations', waiting ? `<span class="count">${waiting}</span>` : '')}
        </nav>
        <div class="rail-foot rel">
          <button class="hit account" id="account-btn" data-action="popover" data-pop="account" aria-haspopup="menu" aria-expanded="${state.popover === 'account'}" aria-label="Account menu for ${esc(me.name)}">
            ${who(me.id)}<span>${esc(me.name)}</span>
          </button>
          ${state.popover === 'account' ? `<div class="popover" role="menu" aria-label="Account" style="left:0;right:0;bottom:52px">
            <div class="label">${esc(me.email)}</div>
            <a role="menuitem" href="#/status">${icon('activity', 'chev')}Service status</a>
            <a role="menuitem" href="#/signed-out">${icon('out', 'chev')}Sign out</a>
          </div>` : ''}
        </div>
      </aside>
      <header class="topbar">
        <button class="icon-btn menu-btn" data-action="rail-open" aria-label="Open navigation" aria-expanded="${state.railOpen}">${icon('menu')}</button>
        <span class="mobile-title">${lumenMark}${esc(wsName)}</span>
        <a class="icon-btn search-icon" href="#/w/${ws}/search" aria-label="Search ${esc(wsName)}">${icon('search')}</a>
        ${mobileAction}
      </header>
      <main class="sheet" id="main"><div class="column">${view}</div></main>
    </div>
    ${overlays()}`
  }

  const sampleNote = '<p class="sample-note">Sample data. Names, dates and counts are illustrative.</p>'
  const noticeHtml = () => (state.notice ? `<div class="notice ${state.notice.tone === 'neg' ? 'neg' : ''}" role="status">${state.notice.html}</div>` : '')
  const titleRow = (title, sub, actions = '', crumbs = '') => `${crumbs}<div class="title-row"><div><h1 tabindex="-1">${title}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div>${actions ? `<div class="actions">${actions}</div>` : ''}</div>`

  // ---------- states shared by blocks ----------
  const blockState = (q) => q.get('state') // 'loading' | 'error' | null
  const skeletonRows = (n, h) => Array.from({ length: n }, () => `<span class="skel" style="height:${h}px"></span>`).join('')
  const errorLine = (what) => `<div class="err-line" role="alert">Couldn't load ${esc(what)}. Last updated 08:52.<button class="text-btn ink" data-action="retry">Retry</button></div>`

  // ---------- home ----------
  function viewHome(ws, q) {
    const st = blockState(q)
    const name = D.workspaces.find((w) => w.slug === ws).name
    const data = hasData(ws)
    const renewals = data ? D.renewalsSoon : []
    const soon = data ? D.renewalsBeforeFortnight : []
    const overdue = data ? D.reviewsOverdue : []
    const n = soon.length
    const fact = n === 0 ? 'No vendor renewals fall due this fortnight.' : `${n === 1 ? 'One vendor renewal falls' : `${['', 'One', 'Two', 'Three', 'Four'][n] ?? n} vendor renewals fall`} due before ${fmtDate(D.FORTNIGHT_END).replace(/ \d{4}$/, '')}.`
    const longDate = `${weekdayOf(D.TODAY)} ${+D.TODAY.slice(8, 10)} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+D.TODAY.slice(5, 7) - 1]}`
    const reviewFact = overdue.length ? ` ${plural(overdue.length, 'review')} overdue.` : ''
    const finding = st === 'loading' ? '<span class="skel" style="display:inline-block;width:32ch;height:14px"></span>' : st === 'error' ? `Couldn't load renewals. Last updated 08:52. <button class="text-btn" data-action="retry">Retry</button>` : n === 0 && !overdue.length ? 'No renewals or reviews fall due this fortnight.' : `${fact}${reviewFact}`

    const recs = (t) => (data ? TYPES[t].rows : [])
    const tiles = [
      ['Handbook pages', recs('page').length, `${plural(recs('page').filter((p) => p.status === 'draft').length, 'draft')}`, 'handbook'],
      ['Vendors', recs('vendor').length, `${plural(renewals.length, 'renewal')} in ${D.RENEWAL_WINDOW_DAYS} days`, 'vendors'],
      ['Projects', recs('project').length, `${recs('project').filter((p) => p.status === 'active').length} active`, 'projects'],
      ['Systems', recs('system').length, `${recs('system').filter((s) => s.status === 'retired').length} retired, hidden`, 'systems'],
    ]

    const changes = (data ? D.recentRevisions : []).filter((r) => state.changesTab === 'all' || r.surface === 'MCP')
    const changeRows = changes.slice(0, 4).map((r) => {
      const rec = r.record ? recordById(r.record) : null
      const open = state.openSources.has(r.id)
      return `<div class="rcard change" data-flip="${r.id}">
        ${stamp(r.actor, r.surface, rec?.revision)}
        <div class="what"><div class="t">${rec ? `<a href="${recordHref(rec, ws)}">${esc(rec.title)}</a> <span class="type">${esc(TYPES[rec.type].label)}</span>` : 'Company workspace'}</div>
          <div class="s">${esc(r.summary ?? r.change)}</div></div>
        ${r.sources.length ? `<button class="text-btn src-btn" data-action="sources" data-id="${r.id}" aria-expanded="${open}">${plural(r.sources.length, 'source')}</button>` : '<span></span>'}
        <span class="when">${whenWords(r.at)}</span>
        ${open ? `<ul class="sources row-fade">${r.sources.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
      </div>`
    }).join('')

    const reviews = (data ? D.reviewsDue : []).map((r) => `<a href="${recordHref(r, ws)}"><span><span class="t">${esc(r.title)}</span><span class="d ${days(r.review) < 0 ? 'over' : ''}">${TYPES[r.type].label}. ${reviewWords(r.review).replace(/<[^>]+>/g, '')}</span></span>${who(r.owner)}</a>`).join('')

    const renewalRows = renewals.map((v, i) => {
      const d = days(v.review)
      const pill = d <= D.REVIEW_WINDOW_DAYS + 30 && d <= 30 ? '<span class="pill warn">Review due</span>' : '<span class="pill pos">Active</span>'
      return `<a class="rcard renewal" href="#/w/${ws}/vendors/${v.id}"><span style="font-weight:500">${esc(v.title)}</span>${who(v.owner)}${pill}<span class="date ${i === 0 ? 'first' : ''}">${fmtDate(v.renewal)}<span class="in">in ${plural(days(v.renewal), 'day')}</span></span></a>`
    }).join('')

    const period = state.chartPeriod === 'month' ? D.revisionWeeks : D.revisionMonths
    const total = period.reduce((s, b) => s + b.people + b.agents, 0)
    const ppl = period.reduce((s, b) => s + b.people, 0)
    const ag = period.reduce((s, b) => s + b.agents, 0)

    const panelBody = (html, what, rows, h) => (st === 'loading' ? `<div class="cards">${skeletonRows(rows, h)}</div>` : st === 'error' ? errorLine(what) : html)

    return `
      <section class="title-row">
        <div><h1 tabindex="-1">Overview</h1><p class="finding">${finding}</p><p class="meta">${esc(name)}, ${longDate}</p></div>
        <div class="actions">
          <a class="btn primary" href="#/w/${ws}/vendors?sort=renewal">Review renewals</a>
          <span class="rel"><button class="btn" id="new-btn" data-action="popover" data-pop="new" aria-haspopup="menu" aria-expanded="${state.popover === 'new'}">New record</button>
          ${state.popover === 'new' ? `<div class="popover" role="menu" aria-label="New record" style="right:0;top:46px">${['page', 'vendor', 'project', 'system'].map((t) => `<a role="menuitem" href="#/w/${ws}/${TYPES[t].section}/new">${TYPES[t].label}</a>`).join('')}<a role="menuitem" href="#/w/company/people/new">Person</a></div>` : ''}</span>
        </div>
      </section>
      ${noticeHtml()}
      <section class="kstrip" aria-label="In ${esc(name)}">
        ${tiles.map(([label, value, caption, sec]) => `<a class="kcell" href="#/w/${ws}/${sec}"><span class="label">${label}</span><span class="value">${st === 'loading' ? '<span class="skel" style="display:block;width:56px;height:30px;margin:4px 0"></span>' : st === 'error' ? dash : value}</span><span class="caption">${st ? '&nbsp;' : value === 0 ? 'None yet. Add the first' : caption}</span></a>`).join('')}
      </section>
      <div class="g12" style="margin-top:var(--gap)">
        <section class="tpanel s8" aria-labelledby="h-changes">
          <header><h2 id="h-changes">Recent changes</h2><span class="chip" aria-label="${changes.length} since Friday">${changes.length}</span><span class="muted small">since Friday</span>
            <span class="end"><a class="card-link" href="#/audit">View all</a></span></header>
          <div class="utabs" role="tablist" aria-label="Who made the change">
            <button role="tab" aria-selected="${state.changesTab === 'all'}" data-action="changes-tab" data-tab="all">All</button>
            <button role="tab" aria-selected="${state.changesTab === 'agents'}" data-action="changes-tab" data-tab="agents">Agents</button>
            <span class="ink" aria-hidden="true"></span>
          </div>
          ${panelBody(changes.length ? `<div class="cards" data-flip-root>${changeRows}</div>` : '<div class="empty">No changes since Friday.</div>', 'changes', 4, 56)}
        </section>
        <section class="tpanel s4" aria-labelledby="h-reviews">
          <header><h2 id="h-reviews">Reviews due</h2><span class="chip">${data ? D.reviewsDue.length : 0}</span><span class="end"><a class="card-link" href="#/w/${ws}/handbook">View all</a></span></header>
          ${panelBody(reviews ? `<div class="mini">${reviews}</div>` : '<div class="empty">Nothing is due for review this fortnight.</div>', 'reviews', 5, 36)}
        </section>
      </div>
      <div class="g12">
        <section class="tpanel s6" aria-labelledby="h-renewals">
          <header><h2 id="h-renewals">Renewals</h2><span class="chip">${renewals.length}</span><span class="muted small">in ${D.RENEWAL_WINDOW_DAYS} days</span><span class="end"><a class="card-link" href="#/w/${ws}/vendors">View all</a></span></header>
          ${panelBody(renewals.length ? `<div class="cards">${renewalRows}</div>` : '<div class="empty">No renewals in the next 30 days.</div>', 'renewals', 3, 44)}
        </section>
        <section class="tpanel s6" aria-labelledby="h-revs">
          <header><h2 id="h-revs">Revisions</h2>
            <span class="end"><span class="segmented" role="group" aria-label="Period">
              <button aria-pressed="${state.chartPeriod === 'month'}" data-action="period" data-period="month">Month</button>
              <button aria-pressed="${state.chartPeriod === 'quarter'}" data-action="period" data-period="quarter">Quarter</button></span></span></header>
          ${st === 'loading' ? `<div class="chart-card">${skeletonRows(1, 190)}</div>` : st === 'error' ? errorLine('revisions') : `<div class="chart-card">
            <div class="chart-head"><div class="lead"><span class="value" id="rev-total">${data ? total : 0}</span><span class="muted" id="rev-split">${data ? `${ppl} by people, ${ag} by agents` : 'No revisions yet'}</span></div>
              <div class="legend"><span><i style="background:var(--chart-3)"></i>Agents</span><span><i style="background:var(--chart-2)"></i>People</span></div></div>
            ${revisionChart(data ? period : period.map((b) => ({ ...b, people: 0, agents: 0 })))}
          </div>`}
        </section>
      </div>
      ${sampleNote}`
  }

  // Stacked columns: agents in the accent on top of people in grey, square
  // corners, a 2px seam, 4 quiet gridlines, round ticks above the maximum.
  const CHART = { w: 520, h: 180, left: 34, bottom: 22, top: 8 }
  function chartScale(bins) {
    const max = Math.max(1, ...bins.map((b) => b.people + b.agents))
    const step = max <= 40 ? 10 : max <= 80 ? 20 : 50
    return Math.ceil((max + 1) / step) * step
  }
  function revisionChart(bins) {
    const top = chartScale(bins)
    const plotH = CHART.h - CHART.bottom - CHART.top
    const plotW = CHART.w - CHART.left
    const slot = plotW / bins.length
    const bw = Math.min(56, slot * 0.5)
    const y = (v) => CHART.top + plotH - (v / top) * plotH
    const step = top <= 40 ? 10 : top <= 80 ? 20 : 50
    const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step)
    return `<svg class="bars" viewBox="0 0 ${CHART.w} ${CHART.h}" role="img" aria-label="Revisions per ${state.chartPeriod === 'month' ? 'week' : 'month'}, agents and people: ${bins.map((b) => `${b.label} ${b.agents} by agents and ${b.people} by people`).join('; ')}">
      ${ticks.map((t) => `<line x1="${CHART.left}" x2="${CHART.w}" y1="${y(t)}" y2="${y(t)}" stroke="var(--grid)" stroke-width="${t === 0 ? 1.5 : 1}"/><text x="${CHART.left - 8}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('')}
      ${bins.map((b, i) => {
        const x = CHART.left + slot * i + (slot - bw) / 2
        const ph = (b.people / top) * plotH
        const ah = (b.agents / top) * plotH
        return `<rect data-bar="p${i}" x="${x}" width="${bw}" style="y:${y(b.people)}px;height:${ph}px" fill="var(--chart-2)"><title>${b.label}: ${b.people} by people</title></rect>
          <rect data-bar="a${i}" x="${x}" width="${bw}" style="y:${y(b.people) - ah - (ah ? 2 : 0)}px;height:${ah}px" fill="var(--chart-3)"><title>${b.label}: ${b.agents} by agents</title></rect>
          <text x="${x + bw / 2}" y="${CHART.h - 4}" text-anchor="middle">${b.label}</text>`
      }).join('')}
    </svg>`
  }

  // ---------- record lists ----------
  function listState(type) {
    if (!state.list[type]) state.list[type] = { status: 'all', tag: 'all', sort: type === 'vendor' ? 'renewal' : type === 'person' ? 'name' : 'review', dir: 1, showHidden: false }
    return state.list[type]
  }

  const statusPill = (r) => {
    const s = r.status
    const map = { active: 'pos', live: 'pos', ended: 'neg', retired: 'neg', paused: 'warn', building: 'warn', completed: '', draft: 'warn', published: 'pos' }
    return `<span class="pill ${map[s] ?? ''}">${esc(s[0].toUpperCase() + s.slice(1))}</span>`
  }

  function sortRows(rows, ls) {
    const key = ls.sort
    const val = (r) => (key === 'name' ? r.title ?? r.name : key === 'renewal' ? r.renewal ?? '9999' : key === 'review' ? r.review ?? '9999' : key === 'started' ? r.started : key === 'owns' ? ownedBy(r.id).length : r.title)
    return [...rows].sort((a, b) => {
      const va = val(a), vb = val(b)
      return (typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb))) * ls.dir
    })
  }

  const ownedBy = (personId) => D.companyRecords.filter((r) => r.owner === personId)

  function viewList(ws, type, q) {
    const st = blockState(q)
    const ls = listState(type)
    if (q.get('sort')) { ls.sort = q.get('sort'); ls.dir = 1 }
    const isPeople = type === 'person'
    const T = isPeople ? { plural: 'People', label: 'Person', section: 'people', hidden: null } : TYPES[type]
    const base = !hasData(ws) && !isPeople ? [] : isPeople ? D.people.map((p) => ({ ...p, title: p.name })) : T.rows
    const hiddenCount = T.hidden ? base.filter((r) => r.status === T.hidden).length : 0
    let rows = base.filter((r) => !T.hidden || ls.showHidden || ls.status === T.hidden || r.status !== T.hidden)
    if (ls.status !== 'all') rows = rows.filter((r) => r.status === ls.status)
    if (ls.tag !== 'all') rows = rows.filter((r) => r.tags?.includes(ls.tag))
    rows = sortRows(rows, ls)
    const statuses = [...new Set(base.map((r) => r.status).filter(Boolean))]
    const wsName = D.workspaces.find((w) => w.slug === ws).name

    const cols = {
      vendor: [['name', 'Name'], ['category', 'Category', 'hide-md'], ['renewal', 'Renewal', 'n'], ['review', 'Review', 'hide-sm'], ['status', 'Status']],
      project: [['name', 'Name'], ['started', 'Started', 'n'], ['review', 'Review'], ['status', 'Status']],
      system: [['name', 'Name'], ['project', 'Belongs to', 'hide-md'], ['host', 'Hosted on', 'hide-md'], ['review', 'Review'], ['status', 'Status']],
      person: [['name', 'Name'], ['role', 'Role'], ['owns', 'Owns', 'n']],
    }[type]
    const sortable = { name: 'name', renewal: 'renewal', review: 'review', started: 'started', owns: 'owns' }
    const th = ([key, label, cls = '']) => {
      const s = sortable[key]
      const aria = s && ls.sort === s ? `aria-sort="${ls.dir === 1 ? 'ascending' : 'descending'}"` : ''
      return `<th class="${cls.includes('n') && cls !== 'hide-md' ? 'n' : ''} ${cls.replace('n', '').trim()}" ${aria}>${s ? `<button data-action="sort" data-type="${type}" data-key="${s}">${label}${ls.sort === s ? (ls.dir === 1 ? ' ↑' : ' ↓') : ''}</button>` : label}</th>`
    }
    const cell = (r, key) => {
      switch (key) {
        case 'name': return `<td><a class="name" href="#/w/${isPeople ? 'company' : ws}/${T.section}/${r.id}">${isPeople ? who(r.id) : who(r.owner)}${esc(r.title)}</a></td>`
        case 'category': return `<td class="hide-md">${esc(r.category)}</td>`
        case 'renewal': return `<td class="n">${r.renewal ? `${fmtDate(r.renewal)}<span class="sub">${days(r.renewal) <= D.RENEWAL_WINDOW_DAYS ? `in ${plural(days(r.renewal), 'day')}` : '&nbsp;'}</span>` : dash}</td>`
        case 'review': return `<td class="hide-sm-x">${r.review ? reviewWords(r.review).replace('class="over"', 'style="color:var(--negative)"') : dash}</td>`
        case 'started': return `<td class="n">${fmtDate(r.started)}</td>`
        case 'project': { const p = D.projects.find((x) => x.id === r.project); return `<td class="hide-md">${p ? esc(p.title) : dash}</td>` }
        case 'host': { const v = D.vendors.find((x) => x.id === r.host); return `<td class="hide-md">${v ? esc(v.title) : dash}</td>` }
        case 'status': return `<td class="line2">${statusPill(r)}</td>`
        case 'role': return `<td class="line2">${esc(r.role)}</td>`
        case 'owns': return `<td class="n">${ownedBy(r.id).length}</td>`
        default: return '<td></td>'
      }
    }
    const shown = rows.length
    const sub = isPeople ? `${plural(base.length, 'person', 'people')} in Company. Owners are always people.` : `${shown} shown${hiddenCount && !ls.showHidden && ls.status !== T.hidden ? `, ${hiddenCount} ${T.hiddenLabel} hidden` : ''}.${type === 'vendor' && ls.sort === 'renewal' ? ' Soonest renewal first.' : ''}`
    const filterOn = ls.status !== 'all' || ls.tag !== 'all'

    let body
    if (st === 'loading') body = `<div style="display:grid;gap:12px">${skeletonRows(8, 32)}</div>`
    else if (st === 'error') body = errorLine(T.plural.toLowerCase())
    else if (base.length === 0) body = `<div class="empty">No ${T.plural.toLowerCase()} in ${esc(wsName)} yet. <a class="text-btn" href="#/w/${ws}/${T.section}/new">Add the first ${T.label.toLowerCase()}</a></div>`
    else if (shown === 0) body = `<div class="empty">No ${T.plural.toLowerCase()} match these filters. <button class="text-btn" data-action="clear-filters" data-type="${type}">Clear filters</button></div>`
    else body = `<div class="table-card table-wrap"><table class="ttable"><thead><tr>${cols.map(th).join('')}</tr></thead><tbody data-flip-root>${rows.map((r) => `<tr data-flip="${r.id}">${cols.map(([k]) => cell(r, k)).join('')}</tr>`).join('')}</tbody></table></div>`

    return `${titleRow(T.plural, sub, isPeople ? '<a class="btn primary" href="#/w/company/people/new">New person</a>' : `<a class="btn primary" href="#/w/${ws}/${T.section}/new">New ${T.label.toLowerCase()}</a>`)}
      ${noticeHtml()}
      ${isPeople ? '' : `<div class="filters">
        <label class="ctl"><span>Status</span><span class="select"><select data-action="filter" data-type="${type}" data-key="status"><option value="all">All</option>${statuses.map((s) => `<option value="${s}" ${ls.status === s ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`).join('')}</select></span></label>
        <label class="ctl"><span>Tag</span><span class="select"><select data-action="filter" data-type="${type}" data-key="tag"><option value="all">All</option>${D.tags.filter((t) => !t.archived).map((t) => `<option value="${t.id}" ${ls.tag === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></span></label>
        ${filterOn ? `<button class="text-btn ink" data-action="clear-filters" data-type="${type}">Clear</button>` : ''}
        <span class="spacer"></span>
        ${T.hidden ? `<label class="check"><input type="checkbox" data-action="show-hidden" data-type="${type}" ${ls.showHidden ? 'checked' : ''}>Show ${T.hiddenLabel}</label>` : ''}
      </div>`}
      ${body}
      ${sampleNote}`
  }

  // ---------- handbook tree ----------
  const childrenOf = (parent) => D.pages.filter((p) => p.parent === parent).sort((a, b) => a.order - b.order)
  function treeRows(parent, depth) {
    return childrenOf(parent).map((p) => {
      const kids = childrenOf(p.id)
      const open = state.treeOpen.has(p.id)
      return `<div class="node" role="treeitem" aria-level="${depth + 1}" aria-selected="${state.treeSelected === p.id}" ${kids.length ? `aria-expanded="${open}"` : ''} data-flip="${p.id}" data-page="${p.id}" draggable="true" style="--depth:${depth}">
        <span class="label">${kids.length ? `<button class="open" data-action="tree-toggle" data-id="${p.id}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(p.title)}" aria-expanded="${open}">${icon('chevron')}</button>` : '<span class="spacer"></span>'}
          <button class="title" data-action="tree-select" data-id="${p.id}">${esc(p.title)}</button>
          ${p.status === 'draft' ? '<span class="pill warn">Draft</span>' : ''}</span>
        <span class="meta hide-sm">${kids.length ? `<span>${plural(kids.length, 'page')}</span>` : ''}${who(p.owner)}</span>
      </div>${kids.length && open ? treeRows(p.id, depth + 1) : ''}`
    }).join('')
  }
  function breadcrumbOf(id) {
    const chain = []
    let cur = D.pages.find((p) => p.id === id)
    while (cur) { chain.unshift(cur); cur = D.pages.find((p) => p.id === cur.parent) }
    return chain
  }
  function viewHandbook(ws, q) {
    if (!hasData(ws)) return `${titleRow('Handbook', '0 pages.', `<a class="btn primary" href="#/w/${ws}/handbook/new">New page</a>`)}<div class="empty">No pages yet. <a class="text-btn" href="#/w/${ws}/handbook/new">Write the first page</a></div>${sampleNote}`
    const st = blockState(q)
    const sel = D.pages.find((p) => p.id === state.treeSelected)
    const siblings = childrenOf(sel.parent)
    const idx = siblings.indexOf(sel)
    const drafts = D.pages.filter((p) => p.status === 'draft').length
    const lastChange = D.recentRevisions.find((r) => r.record === sel.id)
    return `${titleRow('Handbook', `${D.pages.length} pages, ${plural(drafts, 'draft')} seen only by editors.`, `<a class="btn primary" href="#/w/${ws}/handbook/new">New page</a>`)}
      ${noticeHtml()}
      <div class="g12" style="align-items:start">
        <section class="tpanel s8" aria-label="Page tree">
          ${st === 'loading' ? `<div style="display:grid;gap:8px">${skeletonRows(10, 28)}</div>` : st === 'error' ? errorLine('the handbook') : `<div class="tree" role="tree" aria-label="Handbook pages" data-flip-root>${treeRows(null, 0)}</div>`}
        </section>
        <aside class="tpanel s4" aria-labelledby="h-sel">
          <nav class="crumbs" aria-label="Breadcrumb">${breadcrumbOf(sel.id).map((p, i, a) => (i < a.length - 1 ? `<a href="#" data-action="tree-select" data-id="${p.id}">${esc(p.title)}</a><span aria-hidden="true">/</span>` : '')).join('')}<span>Handbook</span></nav>
          <header><h2 id="h-sel">${esc(sel.title)}</h2></header>
          <dl class="kv">
            <dt>Owner</dt><dd>${who(sel.owner)}${esc(account(sel.owner).name)}</dd>
            <dt>Review</dt><dd>${reviewWords(sel.review).replace('class="over"', 'style="color:var(--negative)"')}</dd>
            <dt>Status</dt><dd>${statusPill(sel)}</dd>
            <dt>Last change</dt><dd>${lastChange ? `${stamp(lastChange.actor, lastChange.surface, sel.revision)}<span class="when">${whenWords(lastChange.at)}</span>` : `<span class="mono">r${sel.revision}</span>`}</dd>
          </dl>
          <div class="actions" style="margin-top:12px" aria-label="Move ${esc(sel.title)}">
            <button class="btn" data-action="move" data-dir="up" ${idx <= 0 ? 'disabled' : ''} aria-label="Move ${esc(sel.title)} up">Up</button>
            <button class="btn" data-action="move" data-dir="down" ${idx >= siblings.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(sel.title)} down">Down</button>
            <button class="btn" data-action="move" data-dir="into" ${idx <= 0 ? 'disabled' : ''} aria-label="Move ${esc(sel.title)} into ${idx > 0 ? esc(siblings[idx - 1].title) : 'the page above'}">Into above</button>
            <button class="btn" data-action="move" data-dir="out" ${sel.parent === null ? 'disabled' : ''} aria-label="Move ${esc(sel.title)} out one level">Out</button>
          </div>
          <div class="foot" style="padding-top:16px"><a class="card-link" href="#/w/${ws}/handbook/${sel.id}">Open page</a></div>
        </aside>
      </div>
      ${sampleNote}`
  }

  function movePage(id, dir) {
    const p = D.pages.find((x) => x.id === id)
    const sibs = childrenOf(p.parent)
    const i = sibs.indexOf(p)
    const renumber = (list) => list.forEach((x, n) => { x.order = n })
    if (dir === 'up' && i > 0) { sibs.splice(i, 1); sibs.splice(i - 1, 0, p); renumber(sibs) }
    else if (dir === 'down' && i < sibs.length - 1) { sibs.splice(i, 1); sibs.splice(i + 1, 0, p); renumber(sibs) }
    else if (dir === 'into' && i > 0) { const target = sibs[i - 1]; sibs.splice(i, 1); renumber(sibs); p.parent = target.id; p.order = childrenOf(target.id).length; state.treeOpen.add(target.id) }
    else if (dir === 'out' && p.parent !== null) { const parent = D.pages.find((x) => x.id === p.parent); sibs.splice(i, 1); renumber(sibs); const outer = childrenOf(parent.parent); outer.splice(outer.indexOf(parent) + 1, 0, p); p.parent = parent.parent; renumber(outer) }
    else return false
    p.revision += 1
    return true
  }
  function dropBefore(dragId, targetId) {
    if (dragId === targetId) return false
    let cur = D.pages.find((x) => x.id === targetId)
    while (cur) { if (cur.id === dragId) return false; cur = D.pages.find((x) => x.id === cur.parent) }
    const p = D.pages.find((x) => x.id === dragId)
    const target = D.pages.find((x) => x.id === targetId)
    const old = childrenOf(p.parent).filter((x) => x !== p)
    old.forEach((x, n) => { x.order = n })
    p.parent = target.parent
    const sibs = childrenOf(target.parent).filter((x) => x !== p)
    sibs.splice(sibs.indexOf(target), 0, p)
    sibs.forEach((x, n) => { x.order = n })
    p.revision += 1
    return true
  }

  // ---------- one record ----------
  function historyOf(rec) {
    if (rec.id === 'harbourline-hosting') return D.harbourlineHistory
    const fromRecent = D.recentRevisions.filter((r) => r.record === rec.id).map((r, i) => ({ n: rec.revision - i, at: r.at, surface: r.surface, actor: r.actor, summary: r.summary, sources: r.sources, changes: [[r.change, '', '']] }))
    const first = { n: 1, at: `${(rec.started ?? '2026-08-03')}T09:00`, surface: 'UI', actor: rec.owner, summary: null, sources: [], changes: [['Created', '', '']] }
    return [...fromRecent, ...(rec.revision > fromRecent.length + 1 ? [first] : [])]
  }

  function linksOf(rec) {
    if (rec.type === 'vendor') {
      const hosts = D.systems.filter((s) => s.host === rec.id)
      const groups = []
      if (hosts.length) groups.push(['Hosts', hosts.map((s) => ({ ...s, type: 'system' }))])
      const projs = [...new Set(hosts.map((s) => s.project))].map((id) => ({ ...D.projects.find((p) => p.id === id), type: 'project' }))
      if (projs.length) groups.push(['Used by', projs])
      if (rec.id === 'harbourline-hosting') groups.push(['Hosts', [{ restricted: true, ws: 'Nextrad', type: 'system' }]])
      return groups
    }
    if (rec.type === 'system') {
      const g = []
      const p = D.projects.find((x) => x.id === rec.project)
      if (p) g.push(['Belongs to', [{ ...p, type: 'project' }]])
      const v = D.vendors.find((x) => x.id === rec.host)
      if (v) g.push(['Hosted on', [{ ...v, type: 'vendor' }]])
      if (rec.id === 'reporting-worker') g.push(['Depends on', [{ ...D.vendors.find((x) => x.id === 'northgate-backup'), type: 'vendor' }]])
      return g
    }
    if (rec.type === 'project') {
      const sys = D.systems.filter((s) => s.project === rec.id).map((s) => ({ ...s, type: 'system' }))
      return sys.length ? [['Has systems', sys]] : []
    }
    return []
  }

  const BODY = {
    'harbourline-hosting': '<p>Hosts the Lumen API, the reporting worker and the partner portal for Literad.</p><p>The billing contact and the login live in the Harbourline dashboard, under the Literad organisation. Lumen does not keep either.</p><ul><li>Renewal is annual. Notice must reach them 30 days before the renewal date.</li><li>Support requests go through their status page first.</li></ul>',
  }
  const bodyOf = (rec) => BODY[rec.id] ?? (rec.type === 'page' ? `<p>${esc(rec.title)} is part of the Company handbook. Its owner keeps it current and reviews it by the review date.</p><p>Ask the owner before you change the steps here. Agents may correct facts, and each change shows its sources in History.</p>` : `<p>${esc(rec.title)} is a ${TYPES[rec.type].label.toLowerCase()} in Company, owned by ${esc(account(rec.owner).name)}.</p>`)

  function fieldsOf(rec) {
    if (rec.type === 'vendor') return [['Category', esc(rec.category)], ['Contracting entity', esc(rec.entity)], ['Renewal', rec.renewal ? fmtDate(rec.renewal) : dash], ['Notice period', rec.notice === null ? dash : rec.notice === 0 ? 'None' : `${rec.notice} days`], ['Annual cost', dash]]
    if (rec.type === 'project') return [['Started', fmtDate(rec.started)], ['Status', statusPill(rec)]]
    if (rec.type === 'system') return [['Status', statusPill(rec)], ['Belongs to', esc(D.projects.find((p) => p.id === rec.project)?.title ?? '–')], ['Hosted on', rec.host ? esc(D.vendors.find((v) => v.id === rec.host).title) : dash]]
    return [['Status', statusPill(rec)]]
  }

  function viewRecord(ws, type, id) {
    const rec0 = findRecord(type, id)
    if (!rec0 || !hasData(ws)) return viewNotFound('This record does not exist or is not in a workspace you can reach.')
    const rec = { ...rec0, type }
    const T = TYPES[type]
    const hist = historyOf(rec)
    const last = hist[0]
    const links = linksOf(rec)
    const tagNames = (rec.tags ?? []).map((t) => D.tags.find((x) => x.id === t)?.name).filter(Boolean)
    const crumbs = type === 'page' ? `<nav class="crumbs" aria-label="Breadcrumb"><a href="#/w/${ws}/handbook">Handbook</a>${breadcrumbOf(rec.id).slice(0, -1).map((p) => `<span aria-hidden="true">/</span><a href="#/w/${ws}/handbook/${p.id}">${esc(p.title)}</a>`).join('')}</nav>` : `<nav class="crumbs" aria-label="Breadcrumb"><a href="#/w/${ws}/${T.section}">${T.plural}</a><span aria-hidden="true">/</span><span>${esc(rec.title)}</span></nav>`
    return `${titleRow(esc(rec.title), '', `<a class="btn primary" href="#/w/${ws}/${T.section}/${rec.id}/edit">Edit</a><button class="btn" data-action="archive" data-type="${type}" data-id="${rec.id}">${rec.status === 'ended' || rec.status === 'retired' ? 'Restore' : 'Archive'}</button>`, crumbs)}
      <div class="envelope">
        <span class="ownr">${who(rec.owner)}${esc(account(rec.owner).name)}</span>
        ${statusPill(rec)}
        ${tagNames.map((t) => `<span class="pill">${esc(t)}</span>`).join('')}
        <span>Review by ${rec.review ? fmtDate(rec.review) : '–'}</span>
        ${last ? `${stamp(last.actor, last.surface, last.n)}<span class="when">${whenWords(last.at)}</span>` : ''}
      </div>
      ${noticeHtml()}
      <div class="g12" style="align-items:start">
        <div class="s8" style="display:grid;gap:var(--gap)">
          <article class="body-text">${bodyOf(rec)}</article>
          <section class="tpanel" aria-labelledby="h-fields"><header><h2 id="h-fields">${T.label} fields</h2></header>
            <dl class="kv">${fieldsOf(rec).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></section>
        </div>
        <div class="s4" style="display:grid;gap:var(--gap)">
          <section class="tpanel" aria-labelledby="h-links"><header><h2 id="h-links">Links</h2><span class="chip">${links.reduce((s, g) => s + g[1].length, 0)}</span></header>
            ${links.length ? links.map(([label, items]) => `<div class="link-group"><h3>${label}</h3>${items.map((it) => (it.restricted ? `<div class="link-row restricted">${icon('lock')}Restricted record in ${it.ws}<span class="type">${TYPES[it.type].label}</span></div>` : `<div class="link-row"><a href="#/w/${ws}/${TYPES[it.type].section}/${it.id}">${esc(it.title)}</a><span class="type">${TYPES[it.type].label}</span></div>`)).join('')}</div>`).join('') : '<div class="empty">No links yet.</div>'}
          </section>
          <section class="tpanel" aria-labelledby="h-hist"><header><h2 id="h-hist">History</h2><span class="chip">${hist.length}</span></header>
            <ol class="hist">${hist.map((h, i) => `<li>
              ${stamp(h.actor, h.surface, h.n)}
              <div><div>${esc(h.summary ?? h.changes[0][0])}</div>${h.sources.length ? `<button class="text-btn" data-action="sources" data-id="hist-${rec.id}-${h.n}" aria-expanded="${state.openSources.has(`hist-${rec.id}-${h.n}`)}">${plural(h.sources.length, 'source')}</button>${state.openSources.has(`hist-${rec.id}-${h.n}`) ? `<ul class="small muted">${h.sources.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}` : ''}</div>
              <span class="when">${whenWords(h.at)}</span>
              ${i < hist.length - 1 ? `<div class="acts"><button class="text-btn" id="cmp-${h.n}" data-action="compare" data-rec="${rec.id}" data-type="${type}" data-n="${h.n}">Compare with r${hist[i + 1].n}</button>${i > 0 ? `<button class="text-btn ink" data-action="revert" data-rec="${rec.id}" data-type="${type}" data-n="${h.n}">Revert to r${h.n}</button>` : ''}</div>` : ''}
            </li>`).join('')}</ol>
          </section>
        </div>
      </div>
      ${sampleNote}`
  }

  // ---------- create and edit ----------
  function viewForm(ws, type, id) {
    const T = TYPES[type]
    const rec = id ? findRecord(type, id) : null
    if (id && !rec) return viewNotFound('This record does not exist or is not in a workspace you can reach.')
    const e = state.formErrors
    const owners = D.people
    const val = (k, d = '') => esc(rec?.[k] ?? d)
    const tagSel = new Set(rec?.tags ?? [])
    const typeFields = type === 'vendor' ? `
        <div class="field"><label for="f-category">Category</label><input id="f-category" name="category" value="${val('category')}"></div>
        <div class="field"><label for="f-renewal">Renewal date</label><input id="f-renewal" name="renewal" type="date" value="${val('renewal')}"></div>
        <div class="field"><label for="f-notice">Notice period, days</label><input id="f-notice" name="notice" inputmode="numeric" value="${val('notice')}"></div>` : type === 'system' ? `
        <div class="field"><label for="f-project">Belongs to</label><span class="select" style="display:flex"><select id="f-project" name="project">${D.projects.map((p) => `<option value="${p.id}" ${rec?.project === p.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}</select></span></div>` : ''
    return `${titleRow(rec ? `Edit ${esc(rec.title)}` : `New ${T.label.toLowerCase()}`, rec ? `Revision ${rec.revision}. Saving makes revision ${rec.revision + 1}.` : `A new ${T.label.toLowerCase()} in ${esc(D.workspaces.find((w) => w.slug === ws).name)}.`)}
      ${noticeHtml()}
      <form id="record-form" data-form="record" data-type="${type}" data-id="${rec?.id ?? ''}" data-ws="${ws}" novalidate>
        <div class="set-row"><div class="lab"><h2>Envelope</h2><p>What every record has: a title, an owner, a review date and tags.</p><p class="summary">The owner must be a current person in Company.</p></div>
          <div class="set-panel">
            <div class="field"><label for="f-title">Title</label><input id="f-title" name="title" value="${val('title')}" ${e.title ? `aria-invalid="true" aria-describedby="f-title-err"` : ''}>${e.title ? `<span class="err" id="f-title-err">${esc(e.title)}</span>` : ''}</div>
            <div class="field"><label for="f-owner">Owner</label><span class="select" style="display:flex"><select id="f-owner" name="owner">${owners.map((p) => `<option value="${p.id}" ${(rec?.owner ?? D.signedInAccount) === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></span></div>
            <div class="field"><label for="f-review">Review date</label><input id="f-review" name="review" type="date" value="${val('review')}"></div>
            <div class="field"><span id="tags-label" style="font-weight:500">Tags</span><div class="picker" role="group" aria-labelledby="tags-label">${D.tags.filter((t) => !t.archived).map((t) => `<button type="button" data-action="tag-toggle" data-tag="${t.id}" aria-pressed="${tagSel.has(t.id)}"><span class="pill">${esc(t.name)}</span></button>`).join('')}</div></div>
          </div></div>
        <div class="set-row"><div class="lab"><h2>Body</h2><p>Markdown. Links and lists work. Raw HTML is never shown.</p></div>
          <div class="set-panel"><div class="field"><label for="f-body">Body</label><textarea id="f-body" name="body">${rec ? esc(bodyOf({ ...rec, type }).replace(/<li>/g, '- ').replace(/<\/p>/g, '\n\n').replace(/<[^>]+>/g, '').trim()) : ''}</textarea></div></div></div>
        ${typeFields ? `<div class="set-row"><div class="lab"><h2>${T.label} fields</h2><p>Fields this type declares.</p></div><div class="set-panel">${typeFields}</div></div>` : ''}
        <div class="form-actions"><a class="btn" href="${rec ? `#/w/${ws}/${T.section}/${rec.id}` : `#/w/${ws}/${T.section}`}">Cancel</a><button class="btn primary" type="submit">Save</button></div>
      </form>`
  }

  // ---------- person ----------
  function viewPerson(id) {
    const p = D.people.find((x) => x.id === id)
    if (!p) return viewNotFound('This person is not in Company.')
    const owned = ownedBy(p.id)
    const overdue = owned.filter((r) => r.review && days(r.review) < 0)
    const byType = ['vendor', 'project', 'system', 'page'].map((t) => [t, owned.filter((r) => r.type === t)]).filter(([, rs]) => rs.length)
    const theirs = D.recentRevisions.filter((r) => r.actor === p.id).slice(0, 5)
    return `<nav class="crumbs" aria-label="Breadcrumb"><a href="#/w/company/people">People</a><span aria-hidden="true">/</span><span>${esc(p.name)}</span></nav>
      <div class="title-row" style="align-items:center"><div style="display:flex;align-items:center;gap:14px">${who(p.id, 'lg')}<div><h1 tabindex="-1">${esc(p.name)}</h1><p class="sub">${esc(p.role)}. Owns ${plural(owned.length, 'record')}${overdue.length ? `, ${overdue.length} review overdue` : ''}.</p></div></div>
        <div class="actions"><a class="btn primary" href="#/w/company/people/${p.id}/edit">Edit person</a></div></div>
      <div class="g12" style="align-items:start">
        <section class="tpanel s8" aria-labelledby="h-owns"><header><h2 id="h-owns">Owns</h2><span class="chip">${owned.length}</span></header>
          ${byType.map(([t, rs]) => `<div class="link-group"><h3>${TYPES[t].plural}</h3>${rs.map((r) => `<div class="link-row"><a href="${recordHref(r)}">${esc(r.title)}</a><span class="type">${reviewWords(r.review).replace('class="over"', 'style="color:var(--negative)"')}</span></div>`).join('')}</div>`).join('') || '<div class="empty">Owns no records yet.</div>'}
        </section>
        <div class="s4" style="display:grid;gap:var(--gap)">
          <section class="tpanel" aria-labelledby="h-det"><header><h2 id="h-det">Details</h2></header>
            <dl class="kv"><dt>Role</dt><dd>${esc(p.role)}</dd><dt>Workspace</dt><dd>Company</dd><dt>Email</dt><dd class="small">${esc(p.email)}</dd><dt>Status</dt><dd><span class="pill pos">Current</span></dd></dl></section>
          <section class="tpanel" aria-labelledby="h-their"><header><h2 id="h-their">Recent changes</h2></header>
            ${theirs.length ? `<ol class="hist">${theirs.map((r) => `<li>${stamp(r.actor, r.surface, recordById(r.record)?.revision)}<div>${esc(recordById(r.record)?.title ?? 'Company')}<div class="small muted">${esc(r.change)}</div></div><span class="when">${whenWords(r.at)}</span></li>`).join('')}</ol>` : '<div class="empty">No changes since Friday.</div>'}
          </section>
        </div>
      </div>${sampleNote}`
  }

  // ---------- settings ----------
  function viewSettings(ws, tab) {
    tab = tab ?? 'members'
    const wsName = D.workspaces.find((w) => w.slug === ws).name
    const members = D.memberships.filter((m) => m.workspace === ws)
    const owners = members.filter((m) => m.role === 'Owner')
    const invites = D.workspaceInvitations.filter((i) => i.workspace === ws)
    const tabs = [['members', 'Members'], ['invitations', 'Invitations'], ['tags', 'Tags']]
    const canManage = myRoleIn(ws) === 'Owner'
    let body = ''
    if (tab === 'members') {
      body = `<div class="set-row"><div class="lab"><h2>Members</h2><p>Who can open ${esc(wsName)}, and what they can change.</p><p class="summary">${plural(members.length, 'member')}, ${plural(owners.length, 'owner')}. ${esc(wsName)} always keeps an owner.</p></div>
        <div class="set-panel">${members.map((m) => {
          const a = account(m.account)
          const lastOwner = m.role === 'Owner' && owners.length === 1
          return `<div class="member" data-flip="${m.account}">${who(a.id)}<span class="who-name">${esc(a.name)}<span class="e">${esc(a.email)}</span></span>
            <span class="select"><label class="sr-only" for="role-${a.id}">Role for ${esc(a.name)}</label><select id="role-${a.id}" data-action="role" data-ws="${ws}" data-account="${a.id}" ${lastOwner || !canManage ? 'disabled' : ''} ${lastOwner ? 'title="The last owner keeps the Owner role"' : ''}>${['Owner', 'Editor', 'Viewer'].map((r) => `<option ${m.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></span>
            <button class="text-btn neg remove" data-action="remove-member" data-ws="${ws}" data-account="${a.id}" ${lastOwner || !canManage ? 'disabled style="opacity:.4;cursor:not-allowed"' : ''}>Remove</button></div>`
        }).join('')}</div></div>`
    } else if (tab === 'invitations') {
      body = `<div class="set-row"><div class="lab"><h2>Invite to ${esc(wsName)}</h2><p>The address must already be allowed to sign in to Lumen.</p></div>
        <div class="set-panel"><form data-form="invite" data-ws="${ws}" novalidate>
          <div class="field"><label for="inv-email">Email address</label><input id="inv-email" name="email" type="email" placeholder="name@literad.example" ${state.formErrors.email ? 'aria-invalid="true" aria-describedby="inv-err"' : ''}>${state.formErrors.email ? `<span class="err" id="inv-err">${esc(state.formErrors.email)}</span>` : ''}</div>
          <div class="field"><label for="inv-role">Role</label><span class="select" style="display:flex"><select id="inv-role" name="role"><option>Editor</option><option>Viewer</option><option>Owner</option></select></span></div>
          <div class="form-actions"><button class="btn primary" type="submit">Invite</button></div></form></div></div>
        <div class="set-row"><div class="lab"><h2>Waiting</h2><p>Invitations not yet accepted.</p><p class="summary">${plural(invites.length, 'invitation')} waiting.</p></div>
          <div class="set-panel">${invites.length ? invites.map((i) => `<div class="member" style="grid-template-columns:minmax(0,1fr) auto auto"><span class="who-name">${esc(i.email)}<span class="e">${esc(i.role)}. Invited ${fmtShort(i.invited)} by ${esc(account(i.by).name)}</span></span><span class="pill warn">Pending</span><button class="text-btn neg" data-action="revoke-invite" data-id="${i.id}">Revoke</button></div>`).join('') : '<div class="empty">No invitations waiting.</div>'}</div></div>`
    } else {
      const inUse = (t) => (hasData(ws) ? D.companyRecords.filter((r) => r.tags?.includes(t.id)).length : 0)
      body = `<div class="set-row"><div class="lab"><h2>Tags</h2><p>Areas of the business. Each workspace keeps its own list.</p><p class="summary">${plural(D.tags.filter((t) => !t.archived).length, 'tag')} in use, ${D.tags.filter((t) => t.archived).length} archived. A tag in use is archived, not deleted.</p></div>
        <div class="set-panel">${D.tags.map((t) => `<div class="member" style="grid-template-columns:minmax(0,1fr) auto auto"><span class="who-name">${esc(t.name)}<span class="e">${plural(inUse(t), 'record')}</span></span>${t.archived ? '<span class="pill">Archived</span>' : '<span></span>'}
          <button class="text-btn ${t.archived ? '' : 'ink'}" data-action="tag-archive" data-id="${t.id}">${t.archived ? 'Restore' : inUse(t) ? 'Archive' : 'Delete'}</button></div>`).join('')}
          <form data-form="tag" class="form-actions" style="justify-content:flex-start;align-items:flex-end;gap:12px" novalidate><div class="field" style="flex:1"><label for="tag-name">New tag</label><input id="tag-name" name="name" placeholder="Security"></div><button class="btn" type="submit">Add tag</button></form>
        </div></div>`
    }
    return `${titleRow(`${esc(wsName)} settings`, `You are ${myRoleIn(ws) === 'Owner' ? 'an owner' : `${myRoleIn(ws)?.toLowerCase() === 'editor' ? 'an editor' : 'a viewer'}`} here.${canManage ? '' : ' Only owners change members.'}`)}
      <div class="utabs" role="tablist" aria-label="Settings areas">${tabs.map(([k, l]) => `<a role="tab" href="#/w/${ws}/settings/${k}" aria-selected="${tab === k}" style="display:inline-flex;align-items:center">${l}</a>`).join('')}<span class="ink" aria-hidden="true"></span></div>
      ${noticeHtml()}${body}${sampleNote}`
  }

  // ---------- invitations ----------
  function viewInvitations() {
    const me = account(D.signedInAccount)
    const mine = D.workspaceInvitations.filter((i) => i.email === me.email)
    return `${titleRow('Invitations', mine.length ? `${plural(mine.length, 'workspace')} invited you.` : 'Nothing waiting.')}
      ${noticeHtml()}
      <div class="g12"><div class="s6" style="grid-column:4 / span 6"><section class="tpanel"><header><h2>Waiting for you</h2><span class="chip">${mine.length}</span></header>
        ${mine.length ? `<div class="cards">${mine.map((i) => { const w = D.workspaces.find((x) => x.slug === i.workspace); return `<div class="rcard" style="grid-template-columns:28px minmax(0,1fr) auto"><span class="ws-mark" aria-hidden="true">${esc(w.name[0])}</span><span><span style="font-weight:500">${esc(w.name)}</span><span class="d small muted" style="display:block">${esc(i.role)}. Invited ${fmtShort(i.invited)} by ${esc(account(i.by).name)}</span></span><span class="actions"><button class="btn" data-action="decline" data-id="${i.id}">Decline</button><button class="btn primary" data-action="accept" data-id="${i.id}">Accept</button></span></div>` }).join('')}</div>` : '<div class="empty">No invitations waiting.</div>'}
      </section></div></div>${sampleNote}`
  }

  // ---------- audit log ----------
  function viewAudit() {
    let evs = D.auditEvents
    if (state.auditSurface !== 'All') evs = evs.filter((e) => e.surface === state.auditSurface)
    if (state.auditEvent !== 'all') evs = evs.filter((e) => e.event.startsWith(state.auditEvent))
    const sel = evs.find((e) => e.id === state.auditSelected) ?? evs[0]
    const kinds = [...new Set(D.auditEvents.map((e) => e.event.split('.')[0]))]
    const actorName = (a) => (a === 'agent' ? 'An agent' : a === 'operator' ? 'Operator' : account(a).name)
    return `${titleRow('Audit log', `${plural(evs.length, 'event')} in the last 7 days${state.auditSurface !== 'All' ? ` through ${state.auditSurface}` : ''}. The log is append-only.`)}
      <div class="filters">
        <span class="segmented" role="group" aria-label="Surface">${['All', 'UI', 'API', 'MCP', 'CLI'].map((s) => `<button aria-pressed="${state.auditSurface === s}" data-action="audit-surface" data-s="${s}">${s}</button>`).join('')}</span>
        <label class="ctl"><span>Event</span><span class="select"><select data-action="audit-event"><option value="all">All events</option>${kinds.map((k) => `<option value="${k}" ${state.auditEvent === k ? 'selected' : ''}>${k[0].toUpperCase() + k.slice(1)}</option>`).join('')}</select></span></label>
      </div>
      ${evs.length ? `<div class="triage ${state.auditDetail ? 'detail-open' : ''}">
        <div class="events-col"><div class="events" role="listbox" aria-label="Events" data-flip-root>${evs.map((e) => `<button role="option" data-flip="${e.id}" aria-selected="${sel && e.id === sel.id}" data-action="audit-select" data-id="${e.id}">
          ${stamp(e.actor, e.surface)}<span class="tgt">${esc(e.target)}</span><span class="when">${whenWords(e.at)}</span>
          <span class="ev">${esc(e.event)}. ${esc(e.detail)}</span></button>`).join('')}</div></div>
        <section class="detail-col tpanel" aria-labelledby="h-ev">
          <button class="text-btn ink hide-md-up" data-action="audit-back" style="display:${state.auditDetail ? 'inline-flex' : 'none'}">Back to events</button>
          <header><h2 id="h-ev">${esc(sel.event)}</h2></header>
          <dl class="kv"><dt>When</dt><dd class="num">${fmtDate(sel.at)} ${sel.at.slice(11)}</dd><dt>Actor</dt><dd>${who(sel.actor)}${esc(actorName(sel.actor))}</dd><dt>Surface</dt><dd>${surfaceTag(sel.surface)}</dd><dt>Workspace</dt><dd>${sel.workspace ? esc(D.workspaces.find((w) => w.slug === sel.workspace).name) : 'Platform'}</dd><dt>Target</dt><dd>${esc(sel.target)}</dd><dt>Detail</dt><dd>${esc(sel.detail)}</dd><dt>Entry id</dt><dd class="mono">${esc(sel.id)}</dd></dl>
        </section></div>` : `<div class="empty">No events match ${esc(state.auditSurface)} in this range. <button class="text-btn" data-action="audit-surface" data-s="All">Show all</button></div>`}
      ${sampleNote}`
  }

  // ---------- admin ----------
  function viewAdmin() {
    return `${titleRow('Admin', `${plural(D.workspaces.length, 'workspace')}. ${plural(D.signInAccess.length, 'address', 'addresses')} may sign in, ${D.signInAccess.filter((a) => a.revoked).length} revoked.`, '<button class="btn primary" data-action="new-workspace">New workspace</button>')}
      ${noticeHtml()}
      <div class="g12" style="align-items:start">
        <section class="tpanel s6" aria-labelledby="h-ws"><header><h2 id="h-ws">Workspaces</h2><span class="chip">${D.workspaces.length}</span></header>
          <div class="cards">${D.workspaces.map((w) => `<a class="rcard" href="#/admin/workspaces/${w.slug}" style="grid-template-columns:28px minmax(0,1fr) auto auto"><span class="ws-mark" aria-hidden="true">${esc(w.name[0])}</span><span style="font-weight:500">${esc(w.name)} <span class="mono muted">${w.slug}</span></span><span class="num muted">${plural(D.memberships.filter((m) => m.workspace === w.slug).length, 'member')}</span>${icon('chevron', 'chev')}</a>`).join('')}</div>
        </section>
        <section class="tpanel s6" aria-labelledby="h-access"><header><h2 id="h-access">Sign-in access</h2><span class="chip">${D.signInAccess.length}</span></header>
          <form data-form="signin-invite" class="form-actions" style="justify-content:flex-start;align-items:flex-end;gap:12px;margin:0 0 12px" novalidate><div class="field" style="flex:1"><label for="si-email">Invite to sign in</label><input id="si-email" name="email" type="email" placeholder="name@nextrad.example" ${state.formErrors.si ? 'aria-invalid="true" aria-describedby="si-err"' : ''}>${state.formErrors.si ? `<span class="err" id="si-err">${esc(state.formErrors.si)}</span>` : ''}</div><button class="btn" type="submit">Invite</button></form>
          ${D.signInAccess.map((a) => `<div class="member" style="grid-template-columns:minmax(0,1fr) auto auto"><span class="who-name">${esc(a.email)}<span class="e">Invited ${fmtShort(a.invited)}${a.revoked ? `. Revoked ${fmtShort(a.revoked)}` : ''}</span></span>${a.revoked ? '<span class="pill neg">Revoked</span>' : '<span class="pill pos">Active</span>'}<button class="text-btn ${a.revoked ? 'ink' : 'neg'}" data-action="${a.revoked ? 'reinstate' : 'revoke'}" data-email="${esc(a.email)}">${a.revoked ? 'Reinstate' : 'Revoke'}</button></div>`).join('')}
        </section>
      </div>${sampleNote}`
  }
  function viewAdminWorkspace(slug) {
    const w = D.workspaces.find((x) => x.slug === slug)
    if (!w) return viewNotFound('This workspace does not exist.')
    const members = D.memberships.filter((m) => m.workspace === slug)
    return `${titleRow(esc(w.name), `${plural(members.length, 'member')}. Slug <span class="mono">${w.slug}</span>.`, `<button class="btn" data-action="rename-ws" data-ws="${slug}">Rename</button>`, `<nav class="crumbs" aria-label="Breadcrumb"><a href="#/admin">Admin</a><span aria-hidden="true">/</span><span>${esc(w.name)}</span></nav>`)}
      ${noticeHtml()}
      <div class="set-row"><div class="lab"><h2>Members and roles</h2><p>As a platform admin you can give any account a role here.</p></div><div class="set-panel">
        ${members.map((m) => { const a = account(m.account); return `<div class="member" style="grid-template-columns:28px minmax(0,1fr) auto">${who(a.id)}<span class="who-name">${esc(a.name)}<span class="e">${esc(a.email)}</span></span><span class="select"><label class="sr-only" for="ar-${a.id}">Role for ${esc(a.name)}</label><select id="ar-${a.id}" data-action="role" data-ws="${slug}" data-account="${a.id}" ${m.role === 'Owner' && members.filter((x) => x.role === 'Owner').length === 1 ? 'disabled' : ''}>${['Owner', 'Editor', 'Viewer'].map((r) => `<option ${m.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></span></div>` }).join('')}
      </div></div>${sampleNote}`
  }

  // ---------- search ----------
  function viewSearch(ws, q) {
    const term = (q.get('q') ?? '').trim().toLowerCase()
    const pool = hasData(ws) ? D.companyRecords : []
    const hits = term ? pool.filter((r) => r.title.toLowerCase().includes(term) || (r.category ?? '').toLowerCase().includes(term)) : []
    const grouped = ['page', 'vendor', 'project', 'system'].map((t) => [t, hits.filter((h) => h.type === t)]).filter(([, h]) => h.length)
    return `${titleRow('Search', term ? `${plural(hits.length, 'result')} for “${esc(q.get('q'))}”.` : 'Type in the search box to find pages, vendors, projects and systems.')}
      ${term && !hits.length ? `<div class="empty">Nothing matches “${esc(q.get('q'))}”.</div>` : ''}
      ${grouped.map(([t, h]) => `<section class="tpanel" style="margin-bottom:var(--gap)"><header><h2>${TYPES[t].plural}</h2><span class="chip">${h.length}</span></header>${h.map((r) => `<div class="link-row"><a href="${recordHref(r, ws)}">${esc(r.title)}</a><span class="type">${who(r.owner)}</span></div>`).join('')}</section>`).join('')}
      ${sampleNote}`
  }

  // ---------- system states ----------
  function viewNotFound(msg = 'This page does not exist.') {
    return `${titleRow('Not found', esc(msg), '<a class="btn primary" href="#/w/company">Go to Company</a>')}`
  }
  function statePage(title, text, action) {
    return `<main class="state-page" id="main"><div class="state-card"><div class="brand" style="height:auto;padding:0">${lumenMark}<span>Lumen</span></div><h1 tabindex="-1">${title}</h1><p>${text}</p>${action}</div></main>`
  }
  function viewStatus() {
    return `${titleRow('Service status', `Checked at ${D.serviceCheckedAt}.`, '<button class="btn" data-action="retry">Refresh</button>')}
      <section class="tpanel" style="max-width:542px"><header><h2>Checks</h2><span class="chip">${D.serviceChecks.filter((c) => c.ok).length}/${D.serviceChecks.length}</span></header>
        ${D.serviceChecks.map((c) => `<div class="link-row"><span style="font-weight:500">${esc(c.name)}</span><span class="muted small">${esc(c.detail)}</span><span class="type">${c.ok ? '<span class="pill pos">Up</span>' : '<span class="pill neg">Down</span>'}</span></div>`).join('')}
      </section>${sampleNote}`
  }

  // ---------- overlays ----------
  function overlays() {
    let html = ''
    if (state.drawer) {
      const { rec, n } = state.drawer
      const hist = historyOf(rec)
      const i = hist.findIndex((h) => h.n === n)
      const h = hist[i]
      html += `<div class="scrim" data-action="close-overlay"></div><aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-h">
        <header><h2 id="drawer-h">Compare r${hist[i + 1].n} and r${h.n}</h2><button class="icon-btn" data-action="close-overlay" aria-label="Close compare">${icon('x')}</button></header>
        <p class="muted" style="margin-bottom:12px">${stamp(h.actor, h.surface, h.n)}</p>
        <p style="margin-bottom:16px">${esc(h.summary ?? 'No summary. Made through the UI.')}</p>
        <table class="diff ttable"><thead><tr><th>Field</th><th>r${hist[i + 1].n}</th><th>r${h.n}</th></tr></thead><tbody>${h.changes.map(([f, a, b]) => `<tr><td>${esc(f)}</td><td>${a ? `<span class="before">${esc(a)}</span>` : dash}</td><td>${b ? `<span class="after">${esc(b)}</span>` : dash}</td></tr>`).join('')}</tbody></table>
        ${h.sources.length ? `<h3 class="small muted" style="margin-top:20px;font-weight:400">Sources</h3><ul>${h.sources.map((s) => `<li class="link-row">${esc(s)}</li>`).join('')}</ul>` : ''}
      </aside>`
    }
    if (state.dialog) {
      const d = state.dialog
      html += `<div class="scrim" data-action="close-overlay"></div><div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-h" aria-describedby="dlg-p">
        <h2 id="dlg-h">${esc(d.title)}</h2><p id="dlg-p">${esc(d.text)}</p>
        ${d.input ? `<div class="field" style="margin-top:16px"><label for="dlg-in">${esc(d.input.label)}</label><input id="dlg-in" value="${esc(d.input.value)}"></div>` : ''}
        <div class="actions"><button class="btn" data-action="close-overlay">Cancel</button><button class="btn ${d.danger ? 'danger' : 'primary'}" data-action="confirm">${esc(d.confirm)}</button></div></div>`
    }
    return html
  }
  const openDialog = (d) => { state.restoreFocus = document.activeElement?.id || null; state.dialog = d; render(false) }

  // ---------- render ----------
  function route() {
    const { parts, query } = parseRoute()
    if (parts[0] === 'sign-in') return { page: statePage('Sign in to Lumen', 'Use your Literad or Nextrad Google account. Only invited addresses can sign in.', '<a class="btn primary" href="#/w/company">Continue with Google</a>') }
    if (parts[0] === 'signed-out') return { page: statePage('You have signed out', 'Your session has ended on this device.', '<a class="btn primary" href="#/sign-in">Sign in again</a>') }
    if (parts[0] === 'audit') return { ws: 'company', current: 'audit', view: viewAudit() }
    if (parts[0] === 'admin') return parts[1] === 'workspaces' ? { ws: 'company', current: 'admin', view: viewAdminWorkspace(parts[2]) } : { ws: 'company', current: 'admin', view: viewAdmin() }
    if (parts[0] === 'invitations') return { ws: 'company', current: 'invitations', view: viewInvitations() }
    if (parts[0] === 'status') return { ws: 'company', current: 'status', view: viewStatus() }
    if (parts[0] !== 'w') return { ws: 'company', current: '', view: viewNotFound() }
    const ws = parts[1]
    if (!myRoleIn(ws)) return { ws: 'company', current: '', view: viewNotFound('This workspace does not exist or you are not a member.') }
    const sec = parts[2]
    if (!sec) return { ws, current: 'home', view: viewHome(ws, query) }
    if (sec === 'settings') return { ws, current: 'settings', view: viewSettings(ws, parts[3]) }
    if (sec === 'search') return { ws, current: 'search', view: viewSearch(ws, query) }
    if (sec === 'people') {
      if (!parts[3]) return { ws: 'company', current: 'people', view: viewList('company', 'person', query) }
      if (parts[3] === 'new' || parts[4] === 'edit') return { ws: 'company', current: 'people', view: viewNotFound('People are edited in the Company workspace by its owners.') }
      return { ws: 'company', current: 'people', view: viewPerson(parts[3]) }
    }
    const type = typeOfSection(sec)
    if (!type) return { ws, current: '', view: viewNotFound() }
    if (!parts[3]) return { ws, current: sec, view: type === 'page' ? viewHandbook(ws, query) : viewList(ws, type, query) }
    if (parts[3] === 'new') return { ws, current: sec, view: viewForm(ws, type, null) }
    if (parts[4] === 'edit') return { ws, current: sec, view: viewForm(ws, type, parts[3]) }
    return { ws, current: sec, view: viewRecord(ws, type, parts[3]) }
  }

  // FLIP: rows that stay slide to their new place; new rows fade in.
  function captureRects() {
    const map = new Map()
    document.querySelectorAll('[data-flip-root] [data-flip]').forEach((el) => map.set(el.dataset.flip, el.getBoundingClientRect().top))
    return map
  }
  function playFlip(before) {
    if (!before.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    document.querySelectorAll('[data-flip-root] [data-flip]').forEach((el) => {
      const old = before.get(el.dataset.flip)
      if (old === undefined) { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }); return }
      const dy = old - el.getBoundingClientRect().top
      if (Math.abs(dy) > 0.5) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' })
    })
  }

  // Places a tab strip's underline under its selected tab. It slides because
  // the previous position is kept across renders.
  const inkPositions = new Map()
  function placeInk() {
    document.querySelectorAll('.utabs').forEach((strip, i) => {
      const ink = strip.querySelector('.ink')
      const sel = strip.querySelector('[aria-selected="true"]')
      if (!ink || !sel) return
      const key = strip.getAttribute('aria-label') ?? i
      const prev = inkPositions.get(key)
      const next = { left: sel.offsetLeft, width: sel.offsetWidth }
      if (prev) { ink.style.transition = 'none'; ink.style.left = `${prev.left}px`; ink.style.width = `${prev.width}px`; ink.getBoundingClientRect(); ink.style.transition = '' }
      ink.style.left = `${next.left}px`; ink.style.width = `${next.width}px`
      inkPositions.set(key, next)
    })
  }

  let lastHash = null
  function render(navigated = true) {
    const r = route()
    const before = navigated ? new Map() : captureRects()
    const scrollY = window.scrollY
    app.innerHTML = r.page ?? shell(r.ws, r.current, r.view)
    document.title = `${(app.querySelector('h1')?.textContent ?? 'Lumen').trim()} · Lumen`
    placeInk()
    if (navigated) {
      if (lastHash !== null) app.querySelector('h1')?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    } else {
      window.scrollTo(0, scrollY)
      playFlip(before)
    }
    lastHash = location.hash
    if (state.dialog) app.querySelector('.dialog input, .dialog .btn')?.focus()
    else if (state.drawer) app.querySelector('.drawer .icon-btn')?.focus()
  }

  function closeOverlays() {
    const had = state.drawer || state.dialog || state.popover
    const back = state.restoreFocus
    state.drawer = null; state.dialog = null; state.popover = null
    if (had) render(false)
    if (back) document.getElementById(back)?.focus()
    state.restoreFocus = null
  }

  function flash(html, tone) { state.notice = { html, tone } }

  // ---------- events ----------
  window.addEventListener('hashchange', () => { state.notice = state.keepNotice ? state.notice : null; state.keepNotice = false; state.popover = null; state.railOpen = false; state.drawer = null; state.dialog = null; state.formErrors = {}; render(true) })

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]')
    if (!el) {
      if (state.popover && !ev.target.closest('.popover')) { state.popover = null; render(false) }
      return
    }
    const a = el.dataset.action
    const rerender = () => render(false)
    switch (a) {
      case 'popover': { const p = el.dataset.pop; state.restoreFocus = el.id; state.popover = state.popover === p ? null : p; rerender(); if (state.popover) app.querySelector('.popover [role^="menuitem"]')?.focus(); break }
      case 'switch-ws': { const ws = el.dataset.ws; const { parts } = parseRoute(); state.popover = null; go(parts[0] === 'w' && parts[2] && parts[2] !== 'people' ? `#/w/${ws}/${parts[2]}` : `#/w/${ws}`); break }
      case 'rail-open': state.railOpen = true; rerender(); app.querySelector('.rail .close-btn')?.focus(); break
      case 'rail-close': state.railOpen = false; rerender(); app.querySelector('.menu-btn')?.focus(); break
      case 'changes-tab': state.changesTab = el.dataset.tab; rerender(); break
      case 'sources': { const id = el.dataset.id; if (state.openSources.has(id)) state.openSources.delete(id); else state.openSources.add(id); rerender(); document.querySelector(`[data-action="sources"][data-id="${id}"]`)?.focus(); break }
      case 'period': updatePeriod(el.dataset.period); break
      case 'sort': { const ls = listState(el.dataset.type); const k = el.dataset.key; ls.dir = ls.sort === k ? -ls.dir : 1; ls.sort = k; rerender(); document.querySelector(`[data-action="sort"][data-key="${k}"]`)?.focus(); break }
      case 'clear-filters': { const ls = listState(el.dataset.type); ls.status = 'all'; ls.tag = 'all'; rerender(); break }
      case 'tree-toggle': { const id = el.dataset.id; if (state.treeOpen.has(id)) state.treeOpen.delete(id); else state.treeOpen.add(id); rerender(); document.querySelector(`[data-action="tree-toggle"][data-id="${id}"]`)?.focus(); break }
      case 'tree-select': ev.preventDefault(); state.treeSelected = el.dataset.id; rerender(); document.querySelector(`.title[data-id="${el.dataset.id}"]`)?.focus(); break
      case 'move': { if (movePage(state.treeSelected, el.dataset.dir)) { const p = D.pages.find((x) => x.id === state.treeSelected); flash(`Moved “${esc(p.title)}”. Saved as revision ${p.revision}.`) } rerender(); document.querySelector(`[data-action="move"][data-dir="${el.dataset.dir}"]:not([disabled])`)?.focus(); break }
      case 'compare': { const rec = { ...findRecord(el.dataset.type, el.dataset.rec), type: el.dataset.type }; state.restoreFocus = el.id; state.drawer = { rec, n: +el.dataset.n }; rerender(); break }
      case 'revert': { const rec = findRecord(el.dataset.type, el.dataset.rec); const n = +el.dataset.n; openDialog({ title: `Revert ${rec.title} to revision ${n}?`, text: `This saves the content of revision ${n} as revision ${rec.revision + 1}. Links, archive state and tree place stay as they are.`, confirm: `Revert to r${n}`, run: () => { rec.revision += 1; flash(`Reverted to revision ${n}. Saved as revision ${rec.revision}.`) } }); break }
      case 'archive': { const rec = findRecord(el.dataset.type, el.dataset.id); const ending = rec.status !== 'ended' && rec.status !== 'retired'; openDialog({ title: `${ending ? 'Archive' : 'Restore'} ${rec.title}?`, text: ending ? 'It leaves the list but keeps its history and links. You can restore it later.' : 'It returns to the list with its history and links.', confirm: ending ? 'Archive' : 'Restore', danger: ending, run: () => { rec.status = ending ? (el.dataset.type === 'system' ? 'retired' : el.dataset.type === 'vendor' ? 'ended' : rec.status) : 'active'; rec.revision += 1; flash(`${ending ? 'Archived' : 'Restored'} ${esc(rec.title)}.`) } }); break }
      case 'close-overlay': closeOverlays(); break
      case 'confirm': { const d = state.dialog; const val = app.querySelector('#dlg-in')?.value; state.dialog = null; d.run(val); render(false); if (state.restoreFocus) document.getElementById(state.restoreFocus)?.focus(); state.restoreFocus = null; break }
      case 'retry': { const { parts } = parseRoute(); go(`#/${parts.join('/')}`); break }
      case 'tag-toggle': el.setAttribute('aria-pressed', el.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'); break
      case 'remove-member': { const m = D.memberships.find((x) => x.workspace === el.dataset.ws && x.account === el.dataset.account); const acc = account(m.account); openDialog({ title: `Remove ${acc.name} from ${D.workspaces.find((w) => w.slug === m.workspace).name}?`, text: 'They lose access to its records at once. Their past revisions stay in History.', confirm: 'Remove', danger: true, run: () => { D.memberships.splice(D.memberships.indexOf(m), 1); flash(`Removed ${esc(acc.name)}.`) } }); break }
      case 'revoke-invite': { const i = D.workspaceInvitations.find((x) => x.id === el.dataset.id); openDialog({ title: `Revoke the invitation to ${i.email}?`, text: 'The link in their email stops working.', confirm: 'Revoke', danger: true, run: () => { D.workspaceInvitations.splice(D.workspaceInvitations.indexOf(i), 1); flash('Invitation revoked.') } }); break }
      case 'tag-archive': { const t = D.tags.find((x) => x.id === el.dataset.id); const used = D.companyRecords.some((r) => r.tags?.includes(t.id)); if (t.archived) { t.archived = false; flash(`Restored ${esc(t.name)}.`); rerender() } else openDialog({ title: `${used ? 'Archive' : 'Delete'} the tag ${t.name}?`, text: used ? 'Records keep it, but it can no longer be added.' : 'No record uses it, so it is deleted.', confirm: used ? 'Archive' : 'Delete', danger: true, run: () => { if (used) t.archived = true; else D.tags.splice(D.tags.indexOf(t), 1); flash(`${used ? 'Archived' : 'Deleted'} ${esc(t.name)}.`) } }); break }
      case 'accept': case 'decline': { const i = D.workspaceInvitations.find((x) => x.id === el.dataset.id); D.workspaceInvitations.splice(D.workspaceInvitations.indexOf(i), 1); if (a === 'accept') { D.memberships.push({ workspace: i.workspace, account: D.signedInAccount, role: i.role }); flash(`You joined ${esc(D.workspaces.find((w) => w.slug === i.workspace).name)} as ${esc(i.role.toLowerCase())}. <a class="card-link" href="#/w/${i.workspace}">Open it</a>`) } else flash('Invitation declined.'); rerender(); break }
      case 'audit-surface': state.auditSurface = el.dataset.s; rerender(); break
      case 'audit-select': state.auditSelected = el.dataset.id; state.auditDetail = true; rerender(); document.querySelector(`[data-action="audit-select"][data-id="${el.dataset.id}"]`)?.focus(); break
      case 'audit-back': state.auditDetail = false; rerender(); break
      case 'revoke': { const e = el.dataset.email; openDialog({ title: `Revoke sign-in for ${e}?`, text: 'Their sessions end now. They cannot sign in again until you reinstate them.', confirm: 'Revoke', danger: true, run: () => { D.signInAccess.find((x) => x.email === e).revoked = D.TODAY; flash(`Revoked ${esc(e)}. Sessions ended.`) } }); break }
      case 'reinstate': { const acc = D.signInAccess.find((x) => x.email === el.dataset.email); acc.revoked = null; flash(`Reinstated ${esc(acc.email)}. Their workspace roles are back.`); rerender(); break }
      case 'rename-ws': { const w = D.workspaces.find((x) => x.slug === el.dataset.ws); openDialog({ title: `Rename ${w.name}`, text: 'The slug stays the same, so links keep working.', input: { label: 'Name', value: w.name }, confirm: 'Rename', run: (v) => { if (v && v.trim()) { w.name = v.trim(); flash(`Renamed to ${esc(w.name)}.`) } } }); break }
      case 'new-workspace': openDialog({ title: 'New workspace', text: 'You become its first owner. Records start empty.', input: { label: 'Name', value: '' }, confirm: 'Create', run: (v) => { if (v && v.trim()) { const slug = v.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-'); if (!D.workspaces.some((w) => w.slug === slug)) { D.workspaces.push({ slug, name: v.trim() }); D.memberships.push({ workspace: slug, account: D.signedInAccount, role: 'Owner' }); flash(`Created ${esc(v.trim())}.`) } else flash(`A workspace called ${esc(v.trim())} already exists.`, 'neg') } } }); break
      default: break
    }
  })

  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-action]')
    if (!el) return
    const a = el.dataset.action
    if (a === 'filter') { listState(el.dataset.type)[el.dataset.key] = el.value; render(false); document.querySelector(`[data-action="filter"][data-key="${el.dataset.key}"]`)?.focus() }
    if (a === 'show-hidden') { listState(el.dataset.type).showHidden = el.checked; render(false); document.querySelector('[data-action="show-hidden"]')?.focus() }
    if (a === 'audit-event') { state.auditEvent = el.value; render(false); document.querySelector('[data-action="audit-event"]')?.focus() }
    if (a === 'role') {
      const m = D.memberships.find((x) => x.workspace === el.dataset.ws && x.account === el.dataset.account)
      const owners = D.memberships.filter((x) => x.workspace === m.workspace && x.role === 'Owner')
      if (m.role === 'Owner' && owners.length === 1) { flash(`${esc(D.workspaces.find((w) => w.slug === m.workspace).name)} always keeps an owner.`, 'neg') } else { m.role = el.value; flash(`${esc(account(m.account).name)} is now ${esc(el.value.toLowerCase())}.`) }
      render(false)
      document.getElementById(el.id)?.focus()
    }
  })

  document.addEventListener('submit', (ev) => {
    const f = ev.target
    const kind = f.dataset.form
    if (!kind) return
    ev.preventDefault()
    const fd = new FormData(f)
    if (kind === 'search') { go(`#/w/${f.dataset.ws}/search?q=${encodeURIComponent(fd.get('q'))}`); return }
    if (kind === 'record') return saveRecord(f, fd)
    if (kind === 'invite') {
      const email = String(fd.get('email')).trim()
      state.formErrors = {}
      if (!/^[^@\s]+@(literad|nextrad)\.example$/.test(email)) { state.formErrors.email = 'Use a Literad or Nextrad address.'; render(false); app.querySelector('#inv-email')?.focus(); return }
      D.workspaceInvitations.push({ id: `inv-${Date.now()}`, workspace: f.dataset.ws, email, role: String(fd.get('role')), invited: D.TODAY, by: D.signedInAccount })
      flash(`Invited ${esc(email)}.`); render(false); return
    }
    if (kind === 'tag') {
      const name = String(fd.get('name')).trim()
      if (!name) return
      if (D.tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) { flash(`A tag called ${esc(name)} already exists.`, 'neg') } else { D.tags.push({ id: slugify(name), name, archived: false }); flash(`Added ${esc(name)}.`) }
      render(false); return
    }
    if (kind === 'signin-invite') {
      const email = String(fd.get('email')).trim()
      state.formErrors = {}
      if (!/^[^@\s]+@(literad|nextrad)\.example$/.test(email)) { state.formErrors.si = 'Only Literad and Nextrad addresses can sign in.'; render(false); app.querySelector('#si-email')?.focus(); return }
      if (!D.signInAccess.some((x) => x.email === email)) D.signInAccess.push({ email, invited: D.TODAY, revoked: null })
      flash(`${esc(email)} can now sign in. Inviting again changes nothing.`); render(false)
    }
  })

  const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
  // Zero-width and other hidden characters Lumen refuses in titles.
  const HIDDEN_CHARS = /[\u200B-\u200F\u2028-\u202E\u2060-\u2064\uFEFF]/

  function saveRecord(f, fd) {
    const type = f.dataset.type
    const T = TYPES[type]
    const ws = f.dataset.ws
    const title = String(fd.get('title'))
    state.formErrors = {}
    state.notice = null
    if (!title.trim()) state.formErrors.title = 'Give it a title.'
    else if (HIDDEN_CHARS.test(title)) { state.formErrors.title = 'The title has a hidden character. Remove it and save again.'; flash('Refused: the title has a hidden character.', 'neg') }
    if (state.formErrors.title) { render(false); app.querySelector('#f-title')?.focus(); return }
    const tagsOn = [...f.querySelectorAll('[data-action="tag-toggle"][aria-pressed="true"]')].map((b) => b.dataset.tag)
    const values = { title: title.trim(), owner: String(fd.get('owner')), review: String(fd.get('review') || '') || null, tags: tagsOn }
    if (type === 'vendor') Object.assign(values, { category: String(fd.get('category')), renewal: String(fd.get('renewal') || '') || null, notice: fd.get('notice') === '' ? null : Number(fd.get('notice')) })
    const id = f.dataset.id
    if (id) {
      const rec = findRecord(type, id)
      // The first save of Harbourline Hosting meets an agent's newer revision: the 409 path.
      if (id === 'harbourline-hosting' && state.pendingConflict) {
        state.pendingConflict = false
        rec.revision += 1
        flash(`Someone saved this record while you were editing. An agent made revision ${rec.revision} through MCP. Your changes are kept below. <button class="text-btn ink" type="submit" form="record-form">Save over r${rec.revision}</button>`, 'neg')
        render(false)
        app.querySelector('.notice')?.focus()
        return
      }
      Object.assign(rec, values)
      rec.revision += 1
      flash(`Saved as revision ${rec.revision}.`)
      state.keepNotice = true
      go(`#/w/${ws}/${T.section}/${id}`)
    } else {
      const rec = { id: slugify(values.title), status: type === 'page' ? 'draft' : type === 'system' ? 'building' : 'active', revision: 1, ...values }
      if (type === 'page') { rec.parent = null; rec.order = childrenOf(null).length }
      if (type === 'project') rec.started = D.TODAY
      T.rows.push(rec)
      D.companyRecords.push({ ...rec, type })
      flash(`Created ${esc(rec.title)}.`)
      state.keepNotice = true
      go(`#/w/${ws}/${T.section}/${rec.id}`)
    }
  }

  // The revisions chart changes period in place, so its bars grow or shrink
  // instead of being redrawn.
  function updatePeriod(period) {
    if (state.chartPeriod === period) return
    state.chartPeriod = period
    const bins = period === 'month' ? D.revisionWeeks : D.revisionMonths
    const svg = app.querySelector('svg.bars')
    if (!svg || bins.length !== svg.querySelectorAll('rect[data-bar^="p"]').length) { render(false); return }
    const fresh = document.createElement('div')
    fresh.innerHTML = revisionChart(bins)
    const next = fresh.querySelector('svg')
    svg.querySelectorAll('rect').forEach((r) => { const n = next.querySelector(`rect[data-bar="${r.dataset.bar}"]`); r.style.y = n.style.y; r.style.height = n.style.height; r.innerHTML = n.innerHTML })
    svg.querySelectorAll('text').forEach((t, i) => { t.textContent = next.querySelectorAll('text')[i].textContent })
    svg.setAttribute('aria-label', next.getAttribute('aria-label'))
    const total = bins.reduce((s, b) => s + b.people + b.agents, 0)
    app.querySelector('#rev-total').textContent = total
    app.querySelector('#rev-split').textContent = `${bins.reduce((s, b) => s + b.people, 0)} by people, ${bins.reduce((s, b) => s + b.agents, 0)} by agents`
    app.querySelectorAll('[data-action="period"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.period === period)))
  }

  // Drag and drop in the handbook tree: drop a page before another page.
  let dragId = null
  document.addEventListener('dragstart', (ev) => { const n = ev.target.closest?.('[data-page]'); if (n) { dragId = n.dataset.page; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', dragId) } })
  document.addEventListener('dragover', (ev) => { const n = ev.target.closest?.('[data-page]'); if (n && dragId) { ev.preventDefault(); document.querySelectorAll('.drop-before').forEach((x) => x !== n && x.classList.remove('drop-before')); n.classList.add('drop-before') } })
  document.addEventListener('dragleave', (ev) => { ev.target.closest?.('[data-page]')?.classList.remove('drop-before') })
  document.addEventListener('drop', (ev) => {
    const n = ev.target.closest?.('[data-page]')
    if (!n || !dragId) return
    ev.preventDefault()
    if (dropBefore(dragId, n.dataset.page)) { const p = D.pages.find((x) => x.id === dragId); state.treeSelected = dragId; flash(`Moved “${esc(p.title)}”. Saved as revision ${p.revision}.`) }
    dragId = null
    render(false)
  })

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (state.dialog || state.drawer || state.popover) { ev.preventDefault(); closeOverlays(); return }
      if (state.railOpen) { state.railOpen = false; render(false); app.querySelector('.menu-btn')?.focus(); return }
    }
    if (ev.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '')) { const q = app.querySelector('#q'); if (q && q.offsetParent) { ev.preventDefault(); q.focus() } }
    if (state.popover && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      const items = [...app.querySelectorAll('.popover [role^="menuitem"]')]
      const i = items.indexOf(document.activeElement)
      items[(i + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      ev.preventDefault()
    }
    // Keep Tab inside an open dialog or drawer.
    if (ev.key === 'Tab' && (state.dialog || state.drawer)) {
      const box = app.querySelector('.dialog, .drawer')
      const f = [...box.querySelectorAll('button, input, a[href]')]
      if (ev.shiftKey && document.activeElement === f[0]) { f[f.length - 1].focus(); ev.preventDefault() } else if (!ev.shiftKey && document.activeElement === f[f.length - 1]) { f[0].focus(); ev.preventDefault() }
    }
  })

  window.addEventListener('resize', placeInk)
  document.fonts.ready.then(() => { placeInk(); document.documentElement.dataset.fontsReady = 'true' })
  render(true)
})()
