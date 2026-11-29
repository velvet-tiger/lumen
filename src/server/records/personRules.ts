/**
 * The Person rules that need no database (plan §5.3). The service reads what
 * they need and calls these. Pure.
 */

/**
 * Whether the chain of managers from `start` reaches `target`. `managers` maps
 * each Person to their manager's id, or null for none. A chain that loops
 * without reaching `target` ends, so the walk always stops.
 */
export function managerChainReaches(managers: ReadonlyMap<string, string | null>, start: string, target: string): boolean {
  const seen = new Set<string>()
  let current: string | null = start

  while (current !== null && !seen.has(current)) {
    if (current === target) {
      return true
    }

    seen.add(current)
    current = managers.get(current) ?? null
  }

  return false
}
