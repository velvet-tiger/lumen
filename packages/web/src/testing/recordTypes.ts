/**
 * A type description for UI tests, with the layout the server gives a type
 * that declares none (VEL-649): one column of every item in the record
 * page's order, worked out from the description's own fields. A test that
 * changes a type's fields or references gets a layout that places them.
 */

interface DescribedForTest {
  readonly type: {
    readonly name: string
    readonly hasClassification: boolean
    readonly externalRefs: readonly unknown[]
    readonly fieldsSchema: { readonly properties?: Readonly<Record<string, unknown>> }
  }
}

/**
 * The default layout's items for a test type, as the server's `layoutItems`
 * gives them. `packages/server/src/records/recordLayout.test.ts` checks the two match.
 */
export function defaultItems(type: DescribedForTest['type']): readonly string[] {
  return [
    'status',
    'owner',
    'tags',
    'reviewBy',
    ...(type.hasClassification ? ['classification'] : []),
    ...Object.keys(type.fieldsSchema.properties ?? {}).map((key) => `field:${key}`),
    'updated',
    'body',
    ...(type.name === 'person' ? ['ownedRecords'] : []),
    'links',
    ...(type.externalRefs.length > 0 ? ['externalRefs'] : []),
    'attachments',
    'history',
  ]
}

/** The description as the types route sends it: with the default layout added, unless the test gave one. */
export function withDefaultLayout<T extends DescribedForTest>(described: T): T & { readonly type: { readonly layout: unknown } } {
  const layout = 'layout' in described.type ? described.type.layout : { sections: [{ columns: [defaultItems(described.type)] }] }

  return { ...described, type: { ...described.type, layout } }
}
