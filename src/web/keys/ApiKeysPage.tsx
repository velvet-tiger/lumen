import { useState } from 'react'
import { Link, useLocation } from 'react-router'

import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { buttonVariants } from '../components/ui/button-variants.ts'
import { returnPathFrom } from '../pages/statusPageState.ts'
import { ApiKeysPanel } from './ApiKeysPanel.tsx'

export const API_KEYS_PAGE_PATH = '/api-keys'

/**
 * `/api-keys`: the signed-in person's own API keys, reached from the account
 * menu. A key acts for them in every workspace they are in. The server decides
 * each change.
 */
export function ApiKeysPage() {
  const returnPath = returnPathFrom(useLocation().state)
  const [notice, setNotice] = useState<NoticeValue | null>(null)

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 p-4 sm:p-8">
      <div>
        <p className="text-sm font-semibold tracking-wide text-accent">Lumen</p>
        <h1 className="mt-2 text-2xl font-medium text-ink">API keys</h1>
        <p className="mt-2 text-ink-muted">Keys you have made, for scripts, CI jobs and scheduled agents that act for you.</p>
      </div>
      <Notice notice={notice} />
      <ApiKeysPanel onChanged={(text) => setNotice({ tone: 'success', text })} onFailed={(text) => setNotice({ tone: 'error', text })} />
      <div>
        <Link className={buttonVariants({ variant: 'secondary' })} to={returnPath}>
          Back to Lumen
        </Link>
      </div>
    </main>
  )
}
