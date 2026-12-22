import { LUMEN_GUIDE_MARKDOWN } from '../lumenGuideText.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'

/**
 * `lumen_guide`: how to use Lumen, starting with its Kelpie references
 * (VEL-564). It reads no record and needs no workspace. The same text is the
 * MCP resource `lumen://guide`.
 */
export function lumenGuideTool(): McpTool {
  return defineMcpTool({
    name: 'lumen_guide',
    scope: 'global',
    title: 'How to use Lumen',
    description:
      'Explains how to use Lumen: what a Kelpie reference on a record is, how to follow it with Kelpie’s own tools, and how to add or remove a reference. Read it before you change a record that holds a Kelpie reference.',
    inputShape: {},
    readOnly: true,
    run: () => Promise.resolve({ kind: 'ok', value: { guide: LUMEN_GUIDE_MARKDOWN } }),
  })
}
