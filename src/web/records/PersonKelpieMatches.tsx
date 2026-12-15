import type { PersonKelpieMatch } from './recordApi.ts'

/**
 * A Person's Kelpie user in their own workspace's Kelpie connection
 * (VEL-561, ADR-0031). Lumen matches by work email when the page loads and
 * stores nothing. Only an owner of the Person's workspace gets the match. A
 * connection Lumen cannot read says why, in its own line, so the rest of the
 * page still shows. Nothing shows when there is no match to give.
 */
export function PersonKelpieMatches({ matches }: { readonly matches: readonly PersonKelpieMatch[] }) {
  if (matches.length === 0) {
    return null
  }

  return (
    <ul aria-label="Kelpie users" className="flex flex-col gap-1 text-sm text-ink-muted">
      {matches.map((entry) => (
        <li key={entry.workspace.slug}>{matchLine(entry)}</li>
      ))}
    </ul>
  )
}

function matchLine(entry: PersonKelpieMatch): string {
  const where = entry.kelpieWorkspaceName === null ? `Kelpie for ${entry.workspace.name}` : `Kelpie (${entry.kelpieWorkspaceName}, for ${entry.workspace.name})`

  switch (entry.match.kind) {
    case 'matched': {
      const name = entry.match.member.name === '' ? 'A user with no name' : entry.match.member.name
      const role = entry.match.member.role === null ? '' : `, ${entry.match.member.role}`

      return `${where}: ${name}${role}.`
    }
    case 'no_match':
      return `${where}: No Kelpie user with this email.`
    case 'ambiguous':
      return `${where}: More than one Kelpie user has this email, so Lumen matches none of them.`
    case 'unavailable':
      return `${where}: Lumen cannot read the Kelpie users. ${entry.match.message}`
  }
}
