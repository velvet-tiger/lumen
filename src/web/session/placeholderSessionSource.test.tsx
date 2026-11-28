import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderApp } from '../testing/renderApp.tsx'
import { createPlaceholderSessionSource } from './placeholderSessionSource.ts'
import { sessionSchema } from './session.ts'

describe('the placeholder session source', () => {
  it('returns a session that matches the schema', async () => {
    const session = await createPlaceholderSessionSource().getSession(new AbortController().signal)

    expect(sessionSchema.safeParse(session).success).toBe(true)
    expect(session.workspaces.map((workspace) => workspace.slug)).toEqual(['company', 'nextrad', 'literad'])
  })

  it('marks itself as a placeholder, and the UI shows it', async () => {
    const source = createPlaceholderSessionSource()

    expect(source.isPlaceholder).toBe(true)

    renderApp(source, '/w/nextrad/handbook')

    expect(await screen.findAllByText('Placeholder session')).not.toHaveLength(0)
  })
})
