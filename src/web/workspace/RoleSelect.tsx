import { ROLES } from '../api/workspaceApi.ts'
import type { Role } from '../api/workspaceApi.ts'
import { Select } from '../components/ui/select.tsx'
import { roleLabel } from './labels.ts'

/** A member's role, as a picker. Owner Settings and the admin workspace page share it. */
export function RoleSelect({
  label,
  value,
  disabled,
  busy,
  onChange,
}: {
  readonly label: string
  readonly value: Role
  /** True while any change on the screen is in flight, so a second one is never silently dropped. */
  readonly disabled: boolean
  /** True while this member's own change is in flight. */
  readonly busy: boolean
  readonly onChange: (role: Role) => void
}) {
  return (
    <Select
      aria-label={label}
      className="w-32"
      value={value}
      disabled={disabled}
      aria-busy={busy}
      onChange={(event) => {
        const role = ROLES.find((candidate) => candidate === event.target.value)

        if (role !== undefined) {
          onChange(role)
        }
      }}
    >
      {ROLES.map((role) => (
        <option key={role} value={role}>
          {roleLabel(role)}
        </option>
      ))}
    </Select>
  )
}
