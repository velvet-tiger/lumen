import { useApiRead } from '../api/useApiRead.ts'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { fetchHandbook } from './handbookApi.ts'
import { ancestorsOf } from './treeMoves.ts'

/**
 * Where a new page goes in the handbook: under one of the workspace's current
 * pages, or at the top. Shown on create only; a page moves in the tree after
 * that. The new page goes last among its siblings.
 */
export function ParentPicker({
  workspaceSlug,
  value,
  onChange,
}: {
  readonly workspaceSlug: string
  /** The parent's id, or the empty string for the top. */
  readonly value: string
  readonly onChange: (parentId: string) => void
}) {
  const tree = useApiRead((signal) => fetchHandbook(workspaceSlug, { tagId: null, includeArchived: false }, signal), `${workspaceSlug}:parent-picker`)

  if (tree.state.kind !== 'loaded') {
    return <ReadStatus state={tree.state} what="the handbook’s pages" />
  }

  const pages = tree.state.value.pages

  return (
    <Label>
      Parent page
      <Select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">None: at the top of the handbook</option>
        {/* A parent named in the address that is not a current page here still shows, so the server can say why. */}
        {value !== '' && !pages.some((page) => page.id === value) ? <option value={value}>A page you cannot choose</option> : null}
        {pages.map((page) => (
          <option key={page.id} value={page.id}>
            {`${'— '.repeat(ancestorsOf(pages, page.id).length)}${page.title}`}
          </option>
        ))}
      </Select>
      <span className="text-sm font-normal text-ink-muted">The page goes last under its parent. Move it in the handbook afterwards.</span>
    </Label>
  )
}
