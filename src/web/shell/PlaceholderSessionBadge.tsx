import { Badge } from '../components/ui/badge.tsx'

/**
 * Warns that the session is made up. TODO(LIT-12, LIT-15): remove with the
 * placeholder session source.
 */
export function PlaceholderSessionBadge() {
  return (
    <Badge tone="warning" title="Sign-in and workspaces are not built yet. This account and these workspaces are made up.">
      Placeholder session
    </Badge>
  )
}
