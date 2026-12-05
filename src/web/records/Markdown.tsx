import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import type { ReactNode } from 'react'

import { cn } from '../lib/cn.ts'
import { isAttachmentImageSource } from './attachmentMarkdown.ts'
import { isInternalHref } from './markdownLinks.ts'

/**
 * Renders a record's markdown body.
 *
 * Raw HTML in the markdown is never rendered: react-markdown shows it as
 * text, and no rehype-raw is added. Link and image addresses go through
 * react-markdown's default URL check, which drops `javascript:` and other
 * unsafe schemes. Links to other sites open in a new tab without access to
 * this one. Only images stored as attachments are loaded: see `img` below.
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

const components: Components = {
  a: ({ href, children }) => <SafeLink href={href}>{children}</SafeLink>,
  // An image from another site would load in every reader's browser, which
  // tells that site who read the record and when. So only an attachment's
  // own path loads, from Lumen with the record's permissions (VEL-530,
  // ADR-0023). Every other image is shown as text naming its address.
  img: ({ src, alt }) => {
    const address = typeof src === 'string' && src !== '' ? src : null
    const label = alt === undefined || alt === '' ? 'Image' : `Image: ${alt}`

    if (address !== null && isAttachmentImageSource(address)) {
      return <img src={address} alt={alt ?? ''} loading="lazy" referrerPolicy="no-referrer" className="max-w-full rounded-md" />
    }

    // Text only, never a link: an image is often inside a link, and a link may not hold another.
    return <span className="text-ink-muted">{address === null ? label : `${label} (${address})`}</span>
  },
}

export function Markdown({ source, className }: { readonly source: string; readonly className?: string }) {
  return (
    <div className={cn('markdown', className)}>
      <ReactMarkdown components={components}>{source}</ReactMarkdown>
    </div>
  )
}
