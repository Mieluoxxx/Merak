export const API_ROUTES = {
  health: "/api/health",
  authBase: "/api/auth",
  spaces: "/api/spaces",
  spaceById: (spaceId: string) => `/api/spaces/${spaceId}`,
  spaceTree: (spaceId: string) => `/api/spaces/${spaceId}/tree`,
  nodes: "/api/nodes",
  nodeById: (nodeId: string) => `/api/nodes/${nodeId}`,
  nodePatch: (nodeId: string) => `/api/nodes/${nodeId}/patch`,
  nodeMove: (nodeId: string) => `/api/nodes/${nodeId}/move`,
  nodeRestore: (nodeId: string) => `/api/nodes/${nodeId}/restore`,
  nodeRevisions: (nodeId: string) => `/api/nodes/${nodeId}/revisions`,
  nodeRevisionById: (nodeId: string, revisionKey: string | number) =>
    `/api/nodes/${nodeId}/revisions/${revisionKey}`,
  nodeRevisionRestore: (nodeId: string, revisionKey: string | number) =>
    `/api/nodes/${nodeId}/revisions/${revisionKey}/restore`,
  nodeComments: (nodeId: string) => `/api/nodes/${nodeId}/comments`,
  nodeCommentThread: (nodeId: string, threadId: string) =>
    `/api/nodes/${nodeId}/comments/${threadId}`,
  nodeCommentReplies: (nodeId: string, threadId: string) =>
    `/api/nodes/${nodeId}/comments/${threadId}/messages`,
  nodeCommentMessage: (nodeId: string, threadId: string, messageId: string) =>
    `/api/nodes/${nodeId}/comments/${threadId}/messages/${messageId}`,
  media: "/api/media",
  mediaById: (mediaId: string) => `/api/media/${mediaId}`,
  mediaOrphans: "/api/media/orphans",
  uploadTicket: (ticket: string) => `/api/upload-tickets/${ticket}`,
  search: "/api/search",
  mcpTokens: "/api/mcp-tokens",
  mcpTokenById: (tokenId: string) => `/api/mcp-tokens/${tokenId}`,
  uiSdkWebCss: "/ui-sdk/web.css",
  uiSdkCss: "/ui-sdk/merak-ui.css",
  uiSdkJs: "/ui-sdk/merak-artifact.js",
  uiSdkManifest: "/ui-sdk/manifest.json",
  ws: "/ws",
  mcp: "/mcp",
} as const;
