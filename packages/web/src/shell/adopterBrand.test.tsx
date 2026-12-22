import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { Brand } from '../brand/brand.ts'
import type { Session } from '../session/session.ts'
import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { fakeSectionsSource, testRail } from '../testing/sections.ts'

// Another instance's brand, passed in as `mountLumen` passes one. Core code must show these values with no edit.
const acme: Brand = {
  name: 'Acme Notes',
  colours: { accent: '#123456', accentHover: '#0b2a4d', accentFg: '#ffffff' },
  Mark: () => <svg data-testid="acme-mark" aria-hidden="true" />,
}

// Deliberately not the decided workspaces, so a test cannot pass by accident.
const session: Session = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' }],
  canViewAuditLog: false,
  platformAdmin: false,
}

describe('an instance with its own brand', () => {
  it('shows its name and mark in the shell', async () => {
    renderApp(fakeSessionSource({ session }), '/w/alpha/handbook', undefined, fakeSectionsSource({ rail: testRail }), acme)

    expect(await screen.findByRole('navigation', { name: 'Alpha sections' })).toBeInTheDocument()
    expect(within(screen.getByText('Acme Notes')).getByTestId('acme-mark')).toBeInTheDocument()
  })

  it('uses its name in the links that return to the app', async () => {
    renderApp(fakeSessionSource({ session }), '/no/such/page', undefined, fakeSectionsSource({ rail: testRail }), acme)

    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to Acme Notes' })).toHaveAttribute('href', '/')
  })
})
