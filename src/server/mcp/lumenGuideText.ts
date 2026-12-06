/**
 * The text `lumen_guide` answers, and the MCP resource `lumen://guide` holds
 * (VEL-564). It is the minimal guide: the Kelpie references and how an agent
 * follows one. VEL-546 writes the full guide and may move this text into a
 * markdown file. No imports, so the server and the tool both read it.
 */

export const LUMEN_GUIDE_URI = 'lumen://guide'

export const LUMEN_GUIDE_MARKDOWN = `# Lumen: how to use it

Lumen is the context layer for Literad and Nextrad. It holds the handbook, vendors, projects, systems and people. Agents read and change it over MCP.

## Kelpie references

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

## Adding and removing a reference

- external_ref_add takes record_id, provider, object_type (optional), address, expected_revision, change_summary and sources. The address is the item's Kelpie id, or its web address.
- external_ref_remove takes record_id, ref_id, expected_revision, change_summary and sources.
- Read the record with record_get first, for its revision. A change based on an old revision is refused as stale. The answer then holds the record as it is now, so redo your change on it.
- sources needs at least one URL, file path or ticket id that you read. Never invent a source or a fact.
`
