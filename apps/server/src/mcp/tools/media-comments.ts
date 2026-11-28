import { API_ROUTES } from "@merak/shared";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { safeFetchBuffer } from "../../media/ssrf.js";
import type { AppServices, AuthContext } from "../../services/types.js";
import {
  McpNotFoundError,
  McpScopeError,
  McpValidationError,
  ToolReceipt,
  runTool,
} from "../errors.js";
import {
  assertSpaceAccess,
  assertWritePermission,
  filterBySpaceScope,
  isToolGroupAllowed,
  isWriteAllowed,
} from "../scopes.js";

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const MIME_TYPE_REGEX = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const DATA_URI_BASE64_REGEX = /^data:([^;,]+);base64,([\s\S]+)$/i;
const BASE64_PAYLOAD_REGEX = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeBase64Payload(
  rawInput: string,
  explicitMimeType?: string,
): { buffer: Buffer; mimeType: string } {
  let payload = rawInput.trim();
  let inferredMimeType: string | undefined;

  const dataUriMatch = DATA_URI_BASE64_REGEX.exec(payload);
  if (dataUriMatch) {
    inferredMimeType = dataUriMatch[1]?.trim();
    payload = dataUriMatch[2] ?? "";
  }

  const cleanBase64 = payload.replace(/\s+/g, "");
  if (
    cleanBase64.length === 0 ||
    cleanBase64.length % 4 !== 0 ||
    !BASE64_PAYLOAD_REGEX.test(cleanBase64)
  ) {
    throw new McpValidationError("Invalid base64Data payload.");
  }

  const buffer = Buffer.from(cleanBase64, "base64");
  if (buffer.length === 0) {
    throw new McpValidationError("Decoded media payload is empty.");
  }
  if (buffer.length > MAX_MEDIA_BYTES) {
    throw new McpValidationError(
      `Media payload exceeds maximum allowed size of ${MAX_MEDIA_BYTES} bytes.`,
    );
  }

  const mimeType = (explicitMimeType ?? inferredMimeType ?? "").trim();
  if (!mimeType || !MIME_TYPE_REGEX.test(mimeType)) {
    throw new McpValidationError(
      `Valid "mimeType" is required (e.g. "image/png"), received "${mimeType || "(empty)"}".`,
    );
  }

  return { buffer, mimeType };
}

export function registerMediaAndCommentTools(
  server: McpServer,
  services: AppServices,
  ctx: AuthContext,
  opts?: { baseUrl?: string },
): void {
  const writeAllowed = isWriteAllowed(ctx);

  if (isToolGroupAllowed(ctx, "media")) {
    server.registerTool(
      "list_media",
      {
        title: "List Media Gallery",
        description:
          "List uploaded media assets with reference counts, dimensions, and /api/media/<id> URLs. Set onlyOrphans=true to find unreferenced assets.",
        inputSchema: {
          spaceId: z.string().min(1).optional().describe("Optional space ID filter."),
          onlyOrphans: z.boolean().optional().describe("Return only unreferenced orphan media."),
          limit: z.number().int().min(1).max(200).optional().describe("Max items to return."),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      async ({ spaceId, onlyOrphans, limit }) =>
        runTool(async () => {
          if (spaceId) {
            assertSpaceAccess(ctx, spaceId, "list_media");
          }
          const raw = onlyOrphans
            ? await services.media.listOrphans(ctx)
            : await services.media.listMedia(ctx, spaceId);
          let media = filterBySpaceScope(ctx, raw, { allowNullSpace: true });
          if (spaceId && onlyOrphans) {
            media = media.filter((m) => m.spaceId === spaceId);
          }
          if (limit !== undefined) {
            media = media.slice(0, limit);
          }
          return new ToolReceipt({ count: media.length, media }, { media });
        }),
    );

    if (writeAllowed) {
      server.registerTool(
        "upload_media",
        {
          title: "Upload Media to Gallery",
          description:
            "Upload an image or binary file from base64Data or a public http(s) sourceUrl. Automatically detects image width/height and deduplicates by SHA-256. For large local files, prefer create_upload_ticket to avoid base64 token overhead.",
          inputSchema: {
            filename: z.string().trim().min(1).max(255),
            mimeType: z.string().trim().min(1).max(128).optional(),
            spaceId: z.string().min(1).nullable().optional(),
            width: z.number().int().positive().nullable().optional(),
            height: z.number().int().positive().nullable().optional(),
            base64Data: z.string().min(1).optional(),
            sourceUrl: z.string().url().optional(),
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
          },
        },
        async ({ filename, mimeType, spaceId, width, height, base64Data, sourceUrl }) =>
          runTool(async () => {
            assertWritePermission(ctx, "upload_media");
            if (spaceId) {
              assertSpaceAccess(ctx, spaceId, "upload_media");
            }

            const hasBase64 = typeof base64Data === "string" && base64Data.length > 0;
            const hasSourceUrl = typeof sourceUrl === "string" && sourceUrl.length > 0;
            if (hasBase64 === hasSourceUrl) {
              throw new McpValidationError(
                'Provide exactly one of "base64Data" or "sourceUrl" when calling upload_media.',
              );
            }

            let buffer: Buffer;
            let resolvedMime: string;
            if (hasBase64) {
              const decoded = decodeBase64Payload(base64Data!, mimeType);
              buffer = decoded.buffer;
              resolvedMime = decoded.mimeType;
            } else {
              const fetched = await safeFetchBuffer(sourceUrl!, MAX_MEDIA_BYTES);
              buffer = fetched.buffer;
              resolvedMime = (mimeType ?? fetched.contentType ?? "").trim();
              if (!resolvedMime || !MIME_TYPE_REGEX.test(resolvedMime)) {
                throw new McpValidationError(
                  `Could not determine a valid MIME type for sourceUrl "${sourceUrl}". Provide "mimeType" explicitly.`,
                );
              }
            }

            const media = await services.media.uploadMedia(ctx, {
              spaceId: spaceId ?? null,
              filename,
              mimeType: resolvedMime,
              data: buffer,
              width: width ?? null,
              height: height ?? null,
            });

            const receipt = {
              id: media.id,
              url: API_ROUTES.mediaById(media.id),
              mimeType: media.mimeType,
              sizeBytes: media.sizeBytes,
              width: media.width,
              height: media.height,
            };
            return new ToolReceipt(receipt, { media, url: receipt.url });
          }),
      );

      server.registerTool(
        "create_upload_ticket",
        {
          title: "Create Zero-Token Upload Ticket",
          description:
            "Generate a single-use, 5-minute upload URL so an agent with shell access can stream local files via curl without burning LLM tokens on base64.",
          inputSchema: {
            filename: z.string().trim().min(1).max(255),
            mimeType: z.string().trim().min(1).max(128).optional(),
            spaceId: z.string().min(1).nullable().optional(),
            maxBytes: z.number().int().min(1024).max(25 * 1024 * 1024).optional(),
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
          },
        },
        async ({ filename, mimeType, spaceId, maxBytes }) =>
          runTool(async () => {
            assertWritePermission(ctx, "create_upload_ticket");
            if (spaceId) {
              assertSpaceAccess(ctx, spaceId, "create_upload_ticket");
            }
            const result = await services.media.createUploadTicket(ctx, {
              filename,
              mimeType,
              spaceId,
              maxBytes,
            });
            const uploadPath = API_ROUTES.uploadTicket(result.ticket);
            const uploadUrl = opts?.baseUrl ? `${opts.baseUrl}${uploadPath}` : uploadPath;
            const receipt = {
              ticket: result.ticket,
              uploadPath,
              uploadUrl,
              expiresAt: result.expiresAt,
              maxBytes: result.maxBytes,
              curlExample: `curl -sf -F "file=@/path/to/${filename}" "${uploadUrl}"`,
            };
            return new ToolReceipt(receipt, receipt);
          }),
      );

      server.registerTool(
        "delete_media",
        {
          title: "Delete Media Asset",
          description: "Permanently delete a media asset by mediaId.",
          inputSchema: {
            mediaId: z.string().min(1).describe("Media ID (med_...) to delete."),
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
          },
        },
        async ({ mediaId }) =>
          runTool(async () => {
            assertWritePermission(ctx, "delete_media");
            await services.media.deleteMedia(ctx, mediaId);
            return new ToolReceipt({ action: "deleted", mediaId });
          }),
      );
    }
  }

  if (isToolGroupAllowed(ctx, "comments")) {
    server.registerTool(
      "manage_comments",
      {
        title: "Read & Resolve Block Comments",
        description: writeAllowed
          ? "Collaborate via block-level comments on a doc: list open/resolved threads, create a new thread, reply, resolve/reopen, or delete a thread."
          : "List block-level comment threads on a doc (read-only).",
        inputSchema: {
          action: writeAllowed
            ? z.enum(["list", "create", "reply", "resolve", "reopen", "delete"])
            : z.enum(["list"]),
          nodeId: z.string().min(1).describe("Target doc node ID."),
          includeResolved: z.boolean().optional().describe("For action='list': include resolved threads."),
          threadId: z.string().min(1).optional().describe("Target thread ID (for reply/resolve/reopen/delete)."),
          blockIndex: z.number().int().min(0).optional().describe("0-based block index for action='create'."),
          blockType: z.string().min(1).max(64).optional().describe('Block type for action="create" (default "paragraph").'),
          quote: z.string().max(400).optional().describe("Quoted text excerpt for action='create'."),
          body: z.string().trim().min(1).max(4000).optional().describe("Comment body (for create/reply)."),
        },
        annotations: {
          readOnlyHint: !writeAllowed,
          destructiveHint: false,
        },
      },
      async ({ action, nodeId, includeResolved, threadId, blockIndex, blockType, quote, body }) =>
        runTool(async () => {
          const node = await services.nodes.getNode(ctx, nodeId);
          if (!node) {
            throw new McpNotFoundError(`Node "${nodeId}" not found.`);
          }
          assertSpaceAccess(ctx, node.spaceId, "manage_comments");

          if (action === "list") {
            const threads = await services.comments.listThreads(ctx, nodeId, { includeResolved });
            return new ToolReceipt({ nodeId, count: threads.length, threads }, { nodeId, threads });
          }

          if (!writeAllowed) {
            throw new McpScopeError(`Comment action "${action}" requires "write" permission.`);
          }

          if (action === "create") {
            if (!body) throw new McpValidationError('"body" is required when action="create".');
            const thread = await services.comments.createThread(ctx, nodeId, {
              blockIndex: blockIndex ?? 0,
              blockType: blockType ?? "paragraph",
              quote: quote ?? "",
              body,
            });
            return new ToolReceipt({ action: "created", thread }, { thread });
          }

          if (!threadId) {
            throw new McpValidationError(`"threadId" is required when action="${action}".`);
          }

          if (action === "reply") {
            if (!body) throw new McpValidationError('"body" is required when action="reply".');
            const thread = await services.comments.replyToThread(ctx, nodeId, threadId, { body });
            return new ToolReceipt({ action: "replied", thread }, { thread });
          }

          if (action === "resolve" || action === "reopen") {
            const status = action === "resolve" ? "resolved" : "open";
            const thread = await services.comments.updateThread(ctx, nodeId, threadId, { status });
            return new ToolReceipt({ action: status, threadId: thread.id, status: thread.status }, { thread });
          }

          await services.comments.deleteThread(ctx, nodeId, threadId);
          return new ToolReceipt({ action: "deleted", threadId });
        }),
    );
  }
}
