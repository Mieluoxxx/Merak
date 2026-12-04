import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppServices, AuthContext } from "../services/types.js";
import { registerMcpResources } from "./resources.js";
import { registerMcpTools } from "./tools.js";

export const MERAK_MCP_SERVER_INFO = {
  name: "merak-mcp",
  version: "0.2.1",
} as const;

export const MERAK_MCP_INSTRUCTIONS = [
  "Merak is a collaborative workspace of spaces and hierarchical nodes (doc, excalidraw, html, canvas, folder).",
  "1. Start with get_workspace (compact tree; [locked] marks read-only pages) or search_workspace (FTS across titles, structured properties, and content).",
  '2. Read large nodes incrementally via read_node(mode: "outline" | "slice") instead of fetching full bodies upfront.',
  "3. Call get_authoring_guide before authoring HTML artifacts, Excalidraw/Canvas boards, or Merak Markdown directives.",
  '4. Store metadata (tags, status, category, date, url) in structured properties via create_nodes or manage_node(action: "set_properties"); never leave YAML frontmatter in Markdown bodies.',
  "5. For local images/files, prefer create_upload_ticket (supports batch files[]) and upload via curl; upload responses return { mediaId, url, markdown, width, height, ref } ready to embed.",
  "6. Always pass expectedVersion on writes; if an edit returns NODE_LOCKED, ask a workspace member to unlock the page in Merak instead of retrying.",
].join("\n");

/**
 * Instantiates a fresh McpServer bound to the authenticated caller's AuthContext
 * and registers scoped Merak MCP v2 tools and resources.
 */
export function createMerakMcpServer(
  services: AppServices,
  ctx: AuthContext,
  opts?: { baseUrl?: string },
): McpServer {
  const server = new McpServer(MERAK_MCP_SERVER_INFO, {
    capabilities: {
      tools: {},
      resources: {},
    },
    instructions: MERAK_MCP_INSTRUCTIONS,
  });

  registerMcpResources(server);
  registerMcpTools(server, services, ctx, opts);

  return server;
}
