/**
 * Literad's mark for Lumen: a teal disc inside a thin teal ring, a light and
 * its glow. It takes its colour from the accent token, so it follows the
 * instance's colours. Decorative: the name beside it carries the meaning.
 */
export function BrandMark() {
  return (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0 text-accent" aria-hidden="true" focusable="false">
      <circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="10" cy="10" r="4.25" fill="currentColor" />
    </svg>
  )
}
