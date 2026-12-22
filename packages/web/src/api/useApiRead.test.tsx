import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { ApiResult } from './request.ts'
import { useApiRead } from './useApiRead.ts'

/** Answers each key's read only when the test says so. */
function controlledReads() {
  const pending = new Map<string, (result: ApiResult<string>) => void>()

  return {
    load: (key: string) => () => new Promise<ApiResult<string>>((resolve) => pending.set(key, resolve)),
    answer: (key: string, value: string) => pending.get(key)?.({ kind: 'ok', status: 200, value }),
  }
}

function Reader({ id, reads }: { readonly id: string; readonly reads: ReturnType<typeof controlledReads> }) {
  const { state } = useApiRead(reads.load(id), id)

  return <p>{state.kind === 'loaded' ? state.value : state.kind}</p>
}

describe('useApiRead', () => {
  it('goes back to loading when the key changes, never showing the old value under the new key', async () => {
    const reads = controlledReads()
    const { rerender } = render(<Reader id="alpha" reads={reads} />)

    await act(async () => reads.answer('alpha', 'Alpha members'))
    expect(screen.getByText('Alpha members')).toBeInTheDocument()

    rerender(<Reader id="beta" reads={reads} />)
    expect(screen.getByText('loading')).toBeInTheDocument()

    await act(async () => reads.answer('beta', 'Beta members'))
    expect(screen.getByText('Beta members')).toBeInTheDocument()
  })
})
