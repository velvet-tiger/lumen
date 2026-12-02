/**
 * Compile-time checks, run by `make typecheck`, that each fixture module
 * exports the same values as the instance file it replaces. A value the real
 * file exports and the fixture lacks would be `undefined` in every server test.
 * The imports are type-only, so nothing here loads an adopter file.
 *
 * Exported types are not checked: a missing type fails the typecheck of the
 * test that uses it.
 */

/** `true` when the two sets of names are equal, otherwise the names that differ. */
type SameNames<Real extends PropertyKey, Fixture extends PropertyKey> = [Exclude<Real, Fixture>, Exclude<Fixture, Real>] extends [never, never]
  ? true
  : { readonly onlyInRealFile: Exclude<Real, Fixture>; readonly onlyInFixture: Exclude<Fixture, Real> }

type RealSettings = typeof import('../../../instance/server/settings.ts')
type RealRecordTypes = typeof import('../../../instance/server/recordTypes.ts')
type RealSections = typeof import('../../../instance/server/sections.ts')

export const SETTINGS_EXPORTS_MATCH: SameNames<keyof RealSettings, keyof typeof import('./settings.ts')> = true
export const RECORD_TYPES_EXPORTS_MATCH: SameNames<keyof RealRecordTypes, keyof typeof import('./recordTypes.ts')> = true
export const SECTIONS_EXPORTS_MATCH: SameNames<keyof RealSections, keyof typeof import('./sections.ts')> = true
