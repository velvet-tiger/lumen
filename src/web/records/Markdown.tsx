import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'

import { cn } from '../lib/cn.ts'

/**
 * Renders a record's markdown body.
 *
 * Raw HTML in the markdown is never rendered: react-markdown shows it as
 * text, and no rehype-raw is added. Link and image addresses go through
 * react-markdown's default URL check, which drops `javascript:` and other
 * unsafe schemes. Links to other sites open in a new tab without access to
 * this one.
 */

/** True for an address on another site. Relative links stay in Lumen. */
function isExternal(href: string | undefined): boolean {
  return href !== undefined && /^[a-z][a-z0-9+.-]*:/iu.test(href)
}

const components: Components = {
  a: ({ node: _node, href, children, ...props }) =>
    isExternal(href) ? (
      <a {...props} href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <a {...props} href={href}>
        {children}
      </a>
    ),
}

export function Markdown({ source, className }: { readonly source: string; readonly className?: string }) {
  return (
    <div className={cn('markdown', className)}>
      <ReactMarkdown components={components}>{source}</ReactMarkdown>
    </div>
  )
}
