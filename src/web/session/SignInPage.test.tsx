import { act, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { fakeSessionSource, renderApp } from '../testing/renderApp.tsx'
import { signInErrorMessage } from './signInErrors.ts'

describe('the sign-in page', () => {
  it('shows when nobody is signed in, whatever path was opened', async () => {
    renderApp(fakeSessionSource({ signedOut: true }), '/w/alpha/handbook')

    expect(await screen.findByRole('heading', { name: 'Sign in to Lumen' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('starts Google sign-in once, and shows that it is on its way', async () => {
    const source = fakeSessionSource({ signedOut: true })
    const { user } = renderApp(source, '/')

    await user.dblClick(await screen.findByRole('button', { name: 'Sign in with Google' }))

    expect(source.signIn).toHaveBeenCalledTimes(1)
    const button = screen.getByRole('button', { name: 'Opening Google…' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
  })

  it('lets the person try again after coming Back from Google to a restored page', async () => {
    const source = fakeSessionSource({ signedOut: true })
    const { user } = renderApp(source, '/')

    await user.click(await screen.findByRole('button', { name: 'Sign in with Google' }))
    expect(screen.getByRole('button', { name: 'Opening Google…' })).toBeDisabled()

    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    })
    await user.click(screen.getByRole('button', { name: 'Sign in with Google' }))

    expect(source.signIn).toHaveBeenCalledTimes(2)
  })

  it('says why sign-in could not start, and lets the person try again', async () => {
    const source = fakeSessionSource({ signedOut: true })
    source.signIn.mockRejectedValueOnce(new Error('Starting sign-in failed: the server answered 500.'))
    const { user } = renderApp(source, '/')

    await user.click(await screen.findByRole('button', { name: 'Sign in with Google' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('the server answered 500')

    await user.click(screen.getByRole('button', { name: 'Sign in with Google' }))

    expect(source.signIn).toHaveBeenCalledTimes(2)
  })

  it('explains a refused sign-in from the error in the address', async () => {
    renderApp(fakeSessionSource({ signedOut: true }), '/?error=not_invited&error_description=ignored')

    expect(await screen.findByRole('alert')).toHaveTextContent('has not been invited')
  })

  it('shows the code of a refusal it does not know', async () => {
    renderApp(fakeSessionSource({ signedOut: true }), '/?error=something_new')

    expect(await screen.findByRole('alert')).toHaveTextContent('(something_new)')
  })

  it('ignores an error in the address once the person is signed in', async () => {
    const session = { account: { name: 'Test Person', email: 'test.person@example.invalid' }, workspaces: [] }
    renderApp(fakeSessionSource({ session }), '/?error=not_invited')

    expect(await screen.findByRole('heading', { name: 'You are not in any workspace yet' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('signInErrorMessage', () => {
  it('has a message for every refusal the server sends', () => {
    // The codes in src/server/auth/signInPolicy.ts SIGN_IN_REFUSALS.
    for (const code of ['provider_not_allowed', 'email_missing', 'email_unverified', 'domain_not_allowed', 'not_invited']) {
      expect(signInErrorMessage(code)).not.toMatch(/did not finish/u)
    }
  })

  it('says nothing without a code', () => {
    expect(signInErrorMessage(null)).toBeNull()
    expect(signInErrorMessage('')).toBeNull()
  })
})
