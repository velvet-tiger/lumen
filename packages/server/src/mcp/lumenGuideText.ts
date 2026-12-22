import type { ExternalRefProviderDeclaration } from '../externalRefs/provider.ts'
import { KELPIE_PROVIDER_NAME } from '../externalRefs/kelpieProvider.ts'
import { wordList } from './externalRefWords.ts'

/**
 * The text `lumen_guide` answers, and the MCP resource `lumen://guide` holds
 * (VEL-564). It is the minimal guide: the references to other systems and how
 * an agent follows one. VEL-546 writes the full guide and may move this text
 * into a markdown file. It names the systems the instance has and no other
 * (VEL-763).
 */

export const LUMEN_GUIDE_URI = 'lumen://guide'

/** The guide, and how the tool and the resource describe it. */
export interface LumenGuide {
  readonly markdown: string
  readonly toolDescription: string
  readonly resourceDescription: string
}

const INTRODUCTION = `# Lumen: how to use it

Lumen is the context layer for your organisation. It holds the handbook, vendors, projects, systems and people. Agents read and change it over MCP.

`

const KELPIE_SECTIONS = `## Kelpie references

A Lumen record can point at an item in Kelpie, the CRM. This is an external reference. It holds the Kelpie object type and id, and a small snapshot of the item: its name, summary, status and link.

- record_get lists the references in external_refs. external_ref_kinds lists the kinds of reference the record's type takes.
- The snapshot may be out of date. Kelpie is the source of truth.
- A reference with gone set to true means Kelpie no longer has the item.
- Lumen keeps nothing else from Kelpie. Do not copy Kelpie details into a record. Point at the reference.

## Following a reference to Kelpie

When you also connect to Kelpie's MCP server, follow a reference with Kelpie's own tools. Lumen does not proxy them.

For a Vendor's Kelpie company:

1. Call Kelpie's companies_get with the company's id. That id is the reference's external_id.
2. Call Kelpie's people_list with company_id set to that id. The people it returns are the company's contacts.

For a Project's Kelpie deal, opportunity or partnership, call the matching Kelpie get tool, such as deals_get, with the reference's external_id.

`

/** What every reference has, whichever system it points at. */
const REFERENCE_FACTS = `- record_get lists the references in external_refs. external_ref_kinds lists the kinds of reference the record's type takes.
- The snapshot may be out of date. The other system is the source of truth.
- A reference with gone set to true means the other system no longer has the item.
- Lumen keeps nothing else from the other system. Do not copy its details into a record. Point at the reference.
`

function otherSystems(providers: readonly ExternalRefProviderDeclaration[]): string {
  const systems = providers.map(
    ({ name, displayName, objectTypes }) => `- ${displayName}: provider ${name}. Object types: ${wordList(objectTypes.map((objectType) => objectType.name), 'and')}.\n`,
  )

  return `## References to other systems

A Lumen record can point at an item in another system. This is an external reference. It holds the item's object type and id, and a small snapshot of the item: its name, summary, status and link.

The systems are:

${systems.join('')}
${REFERENCE_FACTS}- To see more than the snapshot, open the reference's link, or use that system's own tools when you have them. Lumen does not proxy them.

`
}

const NO_SYSTEMS = `## References to other systems

This Lumen points at no other system, so no reference can be added. A record may still hold one from before, in external_refs. It keeps its last snapshot. It can be removed.

`

function changing(address: string): string {
  return `## Adding and removing a reference

- external_ref_add takes record_id, provider, object_type (optional), address, expected_revision, change_summary and sources. ${address}
- external_ref_remove takes record_id, ref_id, expected_revision, change_summary and sources.
- Read the record with record_get first, for its revision. A change based on an old revision is refused as stale. The answer then holds the record as it is now, so redo your change on it.
- sources needs at least one URL, file path or ticket id that you read. Never invent a source or a fact.
`
}

const REMOVING = `## Removing a reference

- external_ref_remove takes record_id, ref_id, expected_revision, change_summary and sources.
- Read the record with record_get first, for its revision. A change based on an old revision is refused as stale. The answer then holds the record as it is now, so redo your change on it.
- sources needs at least one URL, file path or ticket id that you read. Never invent a source or a fact.
`

/** The guide for an instance with these providers. Pure. */
export function lumenGuide(providers: readonly ExternalRefProviderDeclaration[]): LumenGuide {
  const others = providers.filter((provider) => provider.name !== KELPIE_PROVIDER_NAME)
  const hasKelpie = others.length < providers.length

  if (providers.length === 0) {
    return {
      markdown: `${INTRODUCTION}${NO_SYSTEMS}${REMOVING}`,
      toolDescription: 'Explains how to use Lumen: what a reference to another system on a record is, and how to remove one. Read it before you change a record that holds a reference.',
      resourceDescription: 'How to use Lumen, starting with its references to other systems.',
    }
  }

  if (hasKelpie && others.length === 0) {
    return {
      markdown: `${INTRODUCTION}${KELPIE_SECTIONS}${changing("The address is the item's Kelpie id, or its web address.")}`,
      toolDescription:
        'Explains how to use Lumen: what a Kelpie reference on a record is, how to follow it with Kelpie’s own tools, and how to add or remove a reference. Read it before you change a record that holds a Kelpie reference.',
      resourceDescription: 'How to use Lumen, starting with its Kelpie references.',
    }
  }

  const systems = wordList(providers.map((provider) => provider.displayName), 'or')

  return {
    markdown: `${INTRODUCTION}${hasKelpie ? KELPIE_SECTIONS : ''}${otherSystems(others)}${changing("The address is the item's id in the other system, or its web address there.")}`,
    toolDescription: `Explains how to use Lumen: what a reference to an item in ${systems} is, how to follow it, and how to add or remove one. Read it before you change a record that holds a reference.`,
    resourceDescription: `How to use Lumen, starting with its references to ${systems}.`,
  }
}
