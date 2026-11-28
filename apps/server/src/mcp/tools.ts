import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppServices, AuthContext } from "../services/types.js";
import { isToolGroupAllowed } from "./scopes.js";
import { registerEditorTools } from "./tools/editors.js";
import { registerMediaAndCommentTools } from "./tools/media-comments.js";
import { registerNodeTools } from "./tools/nodes.js";
import { registerWorkspaceTools } from "./tools/workspace.js";

/**
 * Registers Merak MCP v2 tools on the given McpServer, dynamically trimmed by
 * the caller's token permission ("read" vs "write") and optional toolGroups scope.
 */
export function registerMcpTools(
  server: McpServer,
  services: AppServices,
  ctx: AuthContext,
  opts?: { baseUrl?: string },
): void {
  if (isToolGroupAllowed(ctx, "workspace")) {
    registerWorkspaceTools(server, services, ctx);
    registerNodeTools(server, services, ctx);
  }
  registerEditorTools(server, services, ctx);
  registerMediaAndCommentTools(server, services, ctx, opts);
}
