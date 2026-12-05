import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import { useMemo } from 'react'
import type { ReactNode } from 'react'

import { cn } from '../lib/cn.ts'
import { isAttachmentImageSource } from './attachmentMarkdown.ts'
import type { ShownRecord } from './attachmentMarkdown.ts'
import { isInternalHref } from './markdownLinks.ts'

/**
 * Renders a record's markdown body.
 *
 * Raw HTML in the markdown is never rendered: react-markdown shows it as
 * text, and no rehype-raw is added. Link and image addresses go through
 * react-markdown's default URL check, which drops `javascript:` and other
 * unsafe schemes. Links to other sites open in a new tab without access to
 * this one. Only the shown record's own attachments load as images: see `img` below.
 */

function SafeLink({ href, children }: { readonly href: string | undefined; readonly children: ReactNode }) {
  if (href === undefined || href === '') {
    return <span>{children}</span>
  }

  return isInternalHref(href) ? (
    <a href={href}>{children}</a>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

/** The renderers, for a body whose own attachments may load as images. Null: no image loads. */
function componentsFor(shown: ShownRecord | null): Components {
  return {
    a: ({ href, children }) => <SafeLink href={href}>{children}</SafeLink>,
    // An image from another site would load in every reader's browser, which
    // tells that site who read the record and when. So only the shown
    // record's own attachments load, from Lumen with its permissions
    // (VEL-530, ADR-0023). Every other image is shown as text naming its address.
    img: ({ src, alt }) => {
      const address = typeof src === 'string' && src !== '' ? src : null
      const label = alt === undefined || alt === '' ? 'Image' : `Image: ${alt}`

      if (address !== null && shown !== null && isAttachmentImageSource(address, shown)) {
        return <img src={address} alt={alt ?? ''} loading="lazy" referrerPolicy="no-referrer" className="max-w-full rounded-md" />
      }

      // Text only, never a link: an image is often inside a link, and a link may not hold another.
      return <span className="text-ink-muted">{address === null ? label : `${label} (${address})`}</span>
    },
  }
}

/** A markdown body. `shown` is the record it belongs to, whose attachments may load as images; null for none. */
export function Markdown({ source, shown, className }: { readonly source: string; readonly shown: ShownRecord | null; readonly className?: string }) {
  // Keyed on the two ids, so a new object for the same record keeps the renderers.
  const workspaceSlug = shown?.workspaceSlug ?? null
  const recordId = shown?.recordId ?? null
  const components = useMemo(() => componentsFor(workspaceSlug === null || recordId === null ? null : { workspaceSlug, recordId }), [workspaceSlug, recordId])

  return (
    <div className={cn('markdown', className)}>
      <ReactMarkdown components={components}>{source}</ReactMarkdown>
    </div>
  )
}
