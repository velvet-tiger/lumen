import { z } from 'zod'

/*
 * The status page sits outside the shell, so its "Back to Lumen" link needs
 * to know where the person came from. The account menu passes that path in
 * router location state.
 */

// Only paths inside a workspace are accepted, so the link can never point
// anywhere but a Lumen screen.
const statusPageStateSchema = z.object({
  from: z.string().startsWith('/w/'),
})

export type StatusPageState = z.infer<typeof statusPageStateSchema>

/** The location state to send with a link to the status page. */
export function statusPageState(from: string): StatusPageState {
  return { from }
}

/**
 * Where "Back to Lumen" should go. Location state is whatever the last
 * navigation carried, so it is parsed. Without a usable path the link goes
 * to `/`, which opens the first workspace.
 */
export function returnPathFrom(locationState: unknown): string {
  const parsed = statusPageStateSchema.safeParse(locationState)

  return parsed.success ? parsed.data.from : '/'
}
