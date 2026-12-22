import type { ExternalObjectTypeDeclaration, ExternalRefProviderDeclaration } from '../externalRefs/provider.ts'

/**
 * How the tools and the guide name the outside systems this instance has
 * (VEL-763). Every name comes from a provider's declaration, so an agent is
 * never told about a system it cannot use. Pure.
 */

/** "a, b or c". */
export function wordList(words: readonly string[], joiner: 'and' | 'or'): string {
  const last = words.at(-1) ?? ''

  return words.length < 2 ? last : `${words.slice(0, -1).join(', ')} ${joiner} ${last}`
}

/** "a Kelpie" or "an Asana". By the first letter, which is close enough for a system's name. */
function withArticle(name: string): string {
  return `${/^[aeiou]/iu.test(name) ? 'an' : 'a'} ${name}`
}

function itemsOf(provider: ExternalRefProviderDeclaration, objectTypes: readonly ExternalObjectTypeDeclaration[]): string {
  return `${withArticle(provider.displayName)} ${wordList(objectTypes.map((objectType) => objectType.displayName.toLowerCase()), 'or')}`
}

/** ", such as a Kelpie company, deal or partnership, or a Desk ticket". Empty when the instance has no provider. */
export function everyItemExample(providers: readonly ExternalRefProviderDeclaration[]): string {
  return providers.length === 0 ? '' : `, such as ${providers.map((provider) => itemsOf(provider, provider.objectTypes)).join(', or ')}`
}

/** ", such as a Kelpie company". Empty when the instance has no provider. */
export function oneItemExample([provider]: readonly ExternalRefProviderDeclaration[]): string {
  return provider === undefined ? '' : `, such as ${itemsOf(provider, provider.objectTypes.slice(0, 1))}`
}

/** ", such as kelpie", for an argument that takes a stored name. Empty when there is none to give. */
export function nameExample(declared: { readonly name: string } | undefined): string {
  return declared === undefined ? '' : `, such as ${declared.name}`
}
