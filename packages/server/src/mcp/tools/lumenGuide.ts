import type { LumenGuide } from '../lumenGuideText.ts'
import { defineMcpTool } from '../mcpServer.ts'
import type { McpTool } from '../mcpServer.ts'

/**
 * `lumen_guide`: how to use Lumen, starting with its references to other
 * systems (VEL-564). It reads no record and needs no workspace. The same text
 * is the MCP resource `lumen://guide`.
 */
export function lumenGuideTool(guide: LumenGuide): McpTool {
  return defineMcpTool({
    name: 'lumen_guide',
    scope: 'global',
    title: 'How to use Lumen',
    description: guide.toolDescription,
    inputShape: {},
    readOnly: true,
    run: () => Promise.resolve({ kind: 'ok', value: { guide: guide.markdown } }),
  })
}
