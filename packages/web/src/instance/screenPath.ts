/** The segments of `/w/:workspaceSlug/:sectionSlug` itself. */
const SECTION_SEGMENTS = 3

/** A segment as written. One that is not valid percent-encoding stays as it is, as the router does with its own parameters. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch (error: unknown) {
    if (!(error instanceof URIError)) {
      throw error
    }

    return segment
  }
}

/** The decoded segments of an address after its section. Pure. */
export function screenPath(pathname: string): readonly string[] {
  return pathname
    .split('/')
    .filter((segment) => segment !== '')
    .slice(SECTION_SEGMENTS)
    .map(decodeSegment)
}
