import type { NodeDetailDto, NodeSummaryDto, NodeTreeItemDto } from "@merak/shared";
import type { AppServices, AuthContext } from "../../services/types.js";
import { McpNotFoundError, McpValidationError } from "../errors.js";
import { assertSpaceAccess } from "../scopes.js";

const INLINE_BASE64_DATA_URI_REGEX =
  /data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,[A-Za-z0-9+/=\s]{256,}/gi;
const EXTERNAL_ASSET_TAG_REGEX =
  /<(?:script|link)\b[^>]*(?:src|href)\s*=\s*["']https?:\/\/[^"']+["'][^>]*>/gi;

export function toNodeReceiptSummary(
  node: NodeDetailDto | NodeSummaryDto,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    id: node.id,
    spaceId: node.spaceId,
    parentId: node.parentId,
    type: node.type,
    title: node.title,
    version: node.version,
    updatedAt: node.updatedAt,
    previewUrl: `/spaces/${node.spaceId}/nodes/${node.id}`,
    ...extra,
  };
}

export function parseJsonDocument(
  raw: string | Record<string, unknown>,
  label: string,
): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new McpValidationError(`${label} must be a JSON object.`);
      }
      return parsed as Record<string, unknown>;
    } catch (err) {
      if (err instanceof McpValidationError) throw err;
      throw new McpValidationError(
        `${label} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return raw;
}

export function detectHtmlWarnings(html: string): string[] {
  const warnings: string[] = [];
  const base64Matches = html.match(INLINE_BASE64_DATA_URI_REGEX);
  if (base64Matches && base64Matches.length > 0) {
    warnings.push(
      `Detected ${base64Matches.length} inline base64 data URI(s). Prefer uploading assets via create_upload_ticket/upload_media and referencing "/api/media/<id>".`,
    );
  }
  if (/\b(localStorage|sessionStorage|document\.cookie)\b/.test(html)) {
    warnings.push(
      'Detected browser storage API usage (localStorage/sessionStorage/document.cookie). Merak renders HTML Artifacts inside sandbox="allow-scripts" without allow-same-origin, so persistent storage APIs will throw SecurityError.',
    );
  }
  const externalTags = html.match(EXTERNAL_ASSET_TAG_REGEX);
  if (externalTags && externalTags.length > 0) {
    warnings.push(
      `Detected ${externalTags.length} external http(s) <script>/<link> tag(s). Prefer self-contained vanilla code and /ui-sdk/* stylesheets.`,
    );
  }
  return warnings;
}

export function detectExcalidrawWarnings(files: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  let inlineBase64Files = 0;
  for (const entry of Object.values(files)) {
    if (entry && typeof entry === "object" && "dataURL" in entry) {
      const dataUrl = (entry as { dataURL?: unknown }).dataURL;
      if (typeof dataUrl === "string" && /^data:[^;]+;base64,/i.test(dataUrl) && dataUrl.length > 256) {
        inlineBase64Files++;
      }
    }
  }
  if (inlineBase64Files > 0) {
    warnings.push(
      `Detected ${inlineBase64Files} inline base64 file(s) in Excalidraw "files". Prefer uploading images via upload_media and referencing "/api/media/<id>".`,
    );
  }
  return warnings;
}

export async function verifyParentNode(
  services: AppServices,
  ctx: AuthContext,
  spaceId: string,
  parentId: string | null | undefined,
  toolName: string,
): Promise<void> {
  if (!parentId) return;
  const parent = await services.nodes.getNode(ctx, parentId);
  if (!parent) {
    throw new McpNotFoundError(`Parent node "${parentId}" not found.`);
  }
  assertSpaceAccess(ctx, parent.spaceId, toolName);
  if (parent.spaceId !== spaceId) {
    throw new McpValidationError(
      `Parent node "${parentId}" belongs to space "${parent.spaceId}", not "${spaceId}".`,
    );
  }
}

export async function upsertTypedNode(
  services: AppServices,
  ctx: AuthContext,
  toolName: string,
  expectedType: "excalidraw" | "html" | "canvas",
  args: {
    nodeId?: string;
    spaceId?: string;
    parentId?: string | null;
    title?: string;
    icon?: string | null;
    expectedVersion?: number;
  },
  content: string,
): Promise<NodeDetailDto> {
  if (args.nodeId) {
    const existing = await services.nodes.getNode(ctx, args.nodeId);
    if (!existing) {
      throw new McpNotFoundError(`Node "${args.nodeId}" not found.`);
    }
    assertSpaceAccess(ctx, existing.spaceId, toolName);
    if (existing.type !== expectedType) {
      throw new McpValidationError(
        `Node "${args.nodeId}" has type "${existing.type}", expected "${expectedType}".`,
      );
    }
    return services.nodes.updateNode(ctx, args.nodeId, {
      title: args.title,
      icon: args.icon,
      content,
      expectedVersion: args.expectedVersion,
    });
  }

  if (!args.spaceId) {
    throw new McpValidationError(
      `Either "nodeId" (to update an existing node) or "spaceId" + "title" (to create a new node) must be provided.`,
    );
  }
  if (!args.title) {
    throw new McpValidationError(`"title" is required when creating a new "${expectedType}" node.`);
  }

  assertSpaceAccess(ctx, args.spaceId, toolName);
  await verifyParentNode(services, ctx, args.spaceId, args.parentId, toolName);

  return services.nodes.createNode(ctx, {
    spaceId: args.spaceId,
    parentId: args.parentId ?? null,
    type: expectedType,
    title: args.title,
    icon: args.icon ?? null,
    content,
  });
}

export function compareSortOrder(a: NodeTreeItemDto, b: NodeTreeItemDto): number {
  if (a.sortOrder < b.sortOrder) return -1;
  if (a.sortOrder > b.sortOrder) return 1;
  return a.id.localeCompare(b.id);
}

export function findNodeInTree(tree: NodeTreeItemDto[], targetId: string): NodeTreeItemDto | null {
  for (const item of tree) {
    if (item.id === targetId) return item;
    if (item.children.length > 0) {
      const found = findNodeInTree(item.children, targetId);
      if (found) return found;
    }
  }
  return null;
}

export function isDescendantInTree(node: NodeTreeItemDto, possibleDescendantId: string): boolean {
  for (const child of node.children) {
    if (child.id === possibleDescendantId) return true;
    if (isDescendantInTree(child, possibleDescendantId)) return true;
  }
  return false;
}

export function getSiblingsForParent(
  tree: NodeTreeItemDto[],
  parentId: string | null,
  excludeNodeId: string,
): NodeTreeItemDto[] {
  if (parentId === null) {
    return tree.filter((item) => item.id !== excludeNodeId).sort(compareSortOrder);
  }
  const parent = findNodeInTree(tree, parentId);
  if (!parent) {
    return [];
  }
  return parent.children.filter((item) => item.id !== excludeNodeId).sort(compareSortOrder);
}
