import { screen, within } from '@testing-library/react'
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

    expect(within(await screen.findByRole('banner')).getByText('Placeholder session')).toBeInTheDocument()
  })

  it('shows one badge on a phone with the drawer open, in the top bar', async () => {
    const { user } = renderApp(createPlaceholderSessionSource(), '/w/nextrad/handbook')

    await user.click(await screen.findByRole('button', { name: 'Open navigation' }))
    const drawer = await screen.findByRole('dialog', { name: 'Lumen' })

    expect(within(drawer).queryByText('Placeholder session')).not.toBeInTheDocument()
    expect(within(screen.getByRole('banner', { hidden: true })).getByText('Placeholder session')).toBeInTheDocument()
  })
})
