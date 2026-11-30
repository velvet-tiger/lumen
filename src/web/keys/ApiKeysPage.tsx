import { useState } from 'react'

import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { AccountScreen } from '../pages/AccountScreen.tsx'
import { ApiKeysPanel } from './ApiKeysPanel.tsx'

export const API_KEYS_PAGE_PATH = '/account/api-keys'

/**
 * `/account/api-keys`: the signed-in person's own API keys, reached from the
 * account menu. A key acts for them in every workspace they are in. The server
 * decides each change.
 */
export function ApiKeysPage() {
  const [notice, setNotice] = useState<NoticeValue | null>(null)

  return (
    <AccountScreen>
      <div className="flex flex-col gap-6">
        <div>
          {/* Focusable from script only: the shell moves focus here after navigation. */}
          <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
            API keys
          </h1>
          <p className="mt-2 text-ink-muted">Keys you have made, for scripts, CI jobs and scheduled agents that act for you.</p>
        </div>
        <Notice notice={notice} />
        <ApiKeysPanel onChanged={(text) => setNotice({ tone: 'success', text })} onFailed={(text) => setNotice({ tone: 'error', text })} />
      </div>
    </AccountScreen>
  )
}
