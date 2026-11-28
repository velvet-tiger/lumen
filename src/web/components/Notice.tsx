import { cn } from '../lib/cn.ts'

/** A message about the last change: an error, or a confirmation. */
export type NoticeValue = { readonly tone: 'error' | 'success'; readonly text: string }

/** Shows a notice, or nothing. Errors are announced at once; confirmations politely. */
export function Notice({ notice, className }: { readonly notice: NoticeValue | null; readonly className?: string }) {
  if (notice === null) {
    return null
  }

  return (
    <p
      role={notice.tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'rounded-md p-3 text-sm',
        notice.tone === 'error' ? 'bg-danger-soft text-danger' : 'bg-success-soft text-success',
        className,
      )}
    >
      {notice.text}
    </p>
  )
}
