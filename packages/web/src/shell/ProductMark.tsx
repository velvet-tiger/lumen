import { useBrand } from '../brand/brandContext.ts'

/**
 * The instance's mark, wrapped so it is hidden from assistive technology. The
 * wrapper has `display: contents`, so the mark's own box stays the flex item
 * it was before the mark moved into the instance.
 */
export function ProductMark() {
  const { Mark } = useBrand()

  return (
    <span aria-hidden="true" className="contents">
      <Mark />
    </span>
  )
}
