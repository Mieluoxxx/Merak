import type { CollabService } from "../collab/index.js";
import type {
  AddSpaceMemberInput,
  AdminSettingsDto,
  AssignableSpaceMemberRole,
  BackupOverviewDto,
  BackupSnapshotDto,
  BackupTrigger,
  CommentThreadDto,
  CreateCommentThreadInput,
  CreateInviteCodeInput,
  CreateMcpTokenInput,
  CreateNodeInput,
  CreateSpaceInput,
  CreateSpaceInviteCodeInput,
  InviteCodeDto,
  McpPermission,
  McpTokenDto,
  McpToolGroup,
  MediaDto,
  MediaOrphanCleanupResultDto,
  MediaWithRefsDto,
  MoveNodeInput,
  NodeDetailDto,
  NodeProperties,
  NodeRevisionDetailDto,
  NodeRevisionDto,
  NodeRevisionStatsDto,
  NodeTreeItemDto,
  NodeType,
  PaginatedMediaResponseDto,
  PatchDocInput,
  PublicAuthConfigDto,
  RedeemInviteCodeResult,
  RegistrationMode,
  ReplyCommentInput,
  SearchResultDto,
  SpaceDto,
  SpaceMemberDto,
  SpaceMemberRole,
  SpaceVisibility,
  TextEditOp,
  UpdateCommentMessageInput,
  UpdateCommentThreadInput,
  UpdateNodeInput,
  UpdateNodeRevisionInput,
  UpdateSpaceInput,
  UpdateSpaceMemberInput,
  UserSearchResultDto,
  WsServerEvent,
} from "@merak/shared";

export interface AuthContext {
  userId: string;
  isAdmin: boolean;
  userName?: string;
  userEmail?: string;
  authType: "session" | "mcp-token";
  actorType: "human" | "agent";
  tokenId?: string;
  tokenName?: string;
  tokenExpiresAt?: string | null;
  tokenScopes?: {
    spaceIds: string[] | "*";
    permission: McpPermission;
    toolGroups?: McpToolGroup[];
  };
}

export interface SpaceService {
  listSpaces(ctx: AuthContext, visibility?: SpaceVisibility): Promise<SpaceDto[]>;
  getSpace(ctx: AuthContext, spaceId: string): Promise<SpaceDto | null>;
  createSpace(ctx: AuthContext, input: CreateSpaceInput): Promise<SpaceDto>;
  updateSpace(ctx: AuthContext, spaceId: string, input: UpdateSpaceInput): Promise<SpaceDto>;
  deleteSpace(ctx: AuthContext, spaceId: string): Promise<void>;
  listMembers(ctx: AuthContext, spaceId: string): Promise<SpaceMemberDto[]>;
  addMember(
    ctx: AuthContext,
    spaceId: string,
    input: AddSpaceMemberInput,
  ): Promise<SpaceMemberDto>;
  updateMemberRole(
    ctx: AuthContext,
    spaceId: string,
    targetUserId: string,
    input: UpdateSpaceMemberInput,
  ): Promise<SpaceMemberDto>;
  removeMember(ctx: AuthContext, spaceId: string, targetUserId: string): Promise<void>;
  searchUsers(ctx: AuthContext, query: string): Promise<UserSearchResultDto[]>;
}

export interface ApplyTextEditsInput {
  edits: TextEditOp[];
  title?: string;
  icon?: string | null;
  expectedVersion?: number;
  allowedTypes?: NodeType[];
  summary?: string;
}

export interface ListRevisionsOptions {
  limit?: number;
  beforeVersion?: number;
  pinnedOnly?: boolean;
}

export interface NodeService {
  getTree(ctx: AuthContext, spaceId: string): Promise<NodeTreeItemDto[]>;
  getNode(ctx: AuthContext, nodeId: string): Promise<NodeDetailDto | null>;
  createNode(ctx: AuthContext, input: CreateNodeInput): Promise<NodeDetailDto>;
  updateNode(ctx: AuthContext, nodeId: string, input: UpdateNodeInput): Promise<NodeDetailDto>;
  patchDoc(ctx: AuthContext, nodeId: string, input: PatchDocInput): Promise<NodeDetailDto>;
  applyTextEdits(ctx: AuthContext, nodeId: string, input: ApplyTextEditsInput): Promise<NodeDetailDto>;
  moveNode(ctx: AuthContext, nodeId: string, input: MoveNodeInput): Promise<NodeDetailDto>;
  softDeleteNode(ctx: AuthContext, nodeId: string): Promise<void>;
  restoreNode(ctx: AuthContext, nodeId: string): Promise<NodeDetailDto>;
  listTrash(ctx: AuthContext, spaceId?: string): Promise<NodeDetailDto[]>;
  listRevisions(
    ctx: AuthContext,
    nodeId: string,
    limitOrOpts?: number | ListRevisionsOptions,
  ): Promise<NodeRevisionDto[]>;
  getRevision(
    ctx: AuthContext,
    nodeId: string,
    revisionIdOrVersion: string | number,
  ): Promise<NodeRevisionDetailDto | null>;
  updateRevision(
    ctx: AuthContext,
    nodeId: string,
    revisionIdOrVersion: string | number,
    input: UpdateNodeRevisionInput,
  ): Promise<NodeRevisionDto>;
  getRevisionStats(ctx: AuthContext, nodeId: string): Promise<NodeRevisionStatsDto>;
  restoreRevision(
    ctx: AuthContext,
    nodeId: string,
    revisionIdOrVersion: string | number,
  ): Promise<NodeDetailDto>;
}

export interface UploadMediaInput {
  spaceId?: string | null;
  filename: string;
  mimeType: string;
  data: Buffer;
  width?: number | null;
  height?: number | null;
}

export interface CreateUploadTicketInput {
  filename: string;
  mimeType?: string;
  spaceId?: string | null;
  maxBytes?: number;
  alt?: string;
  ref?: string;
}

export interface UploadTicketResult {
  ticket: string;
  expiresAt: string;
  maxBytes: number;
}

export interface ConsumeUploadTicketResult extends MediaDto {
  mediaId: string;
  markdown: string;
  ref?: string;
}

export interface ListMediaPageInput {
  spaceId?: string | null;
  orphansOnly?: boolean;
  page?: number;
  pageSize?: number;
}

export interface MediaReadPayload {
  meta: MediaDto;
  data: Buffer;
  contentType: string;
  etag: string;
  isThumbnail: boolean;
}

export interface MediaService {
  uploadMedia(ctx: AuthContext, input: UploadMediaInput): Promise<MediaDto>;
  createUploadTicket(ctx: AuthContext, input: CreateUploadTicketInput): Promise<UploadTicketResult>;
  consumeUploadTicket(
    ticket: string,
    payload: { data: Buffer; filename?: string; mimeType?: string },
  ): Promise<ConsumeUploadTicketResult>;
  listMedia(ctx: AuthContext, spaceId?: string | null): Promise<MediaWithRefsDto[]>;
  listMediaPage(ctx: AuthContext, input?: ListMediaPageInput): Promise<PaginatedMediaResponseDto>;
  listOrphans(ctx: AuthContext, spaceId?: string | null): Promise<MediaWithRefsDto[]>;
  getMediaMeta(ctx: AuthContext, mediaId: string): Promise<MediaDto | null>;
  findExistingMediaIds(ctx: AuthContext, mediaIds: string[]): Promise<string[]>;
  readMediaStream(ctx: AuthContext, mediaId: string): Promise<{ meta: MediaDto; data: Buffer } | null>;
  readMediaThumbnail(
    ctx: AuthContext,
    mediaId: string,
    width?: number,
  ): Promise<MediaReadPayload | null>;
  deleteMedia(ctx: AuthContext, mediaId: string): Promise<void>;
  deleteOrphans(ctx: AuthContext, spaceId?: string | null): Promise<MediaOrphanCleanupResultDto>;
  syncRefsForNode(nodeId: string, content: string): Promise<void>;
}

export interface SearchService {
  ensureReady?(): Promise<void>;
  search(
    ctx: AuthContext,
    query: string,
    opts?: { spaceId?: string; types?: NodeType[]; limit?: number },
  ): Promise<SearchResultDto[]>;
  indexNode(node: {
    id: string;
    spaceId: string;
    type: string;
    title: string;
    content: string;
    properties?: NodeProperties;
  }): Promise<void> | void;
  scheduleIndexNode?(node: {
    id: string;
    spaceId: string;
    type: string;
    title: string;
    content: string;
    properties?: NodeProperties;
  }): void;
  removeNode(nodeId: string): Promise<void> | void;
  flushPending?(): Promise<void> | void;
}

export interface McpTokenService {
  listTokens(ctx: AuthContext): Promise<McpTokenDto[]>;
  createToken(
    ctx: AuthContext,
    input: CreateMcpTokenInput,
  ): Promise<{ token: McpTokenDto; rawToken: string }>;
  deleteToken(ctx: AuthContext, tokenId: string): Promise<void>;
  verifyRawToken(rawToken: string): Promise<AuthContext | null>;
  flushLastUsed?(): Promise<void>;
}

export interface CommentService {
  listThreads(
    ctx: AuthContext,
    nodeId: string,
    opts?: { includeResolved?: boolean },
  ): Promise<CommentThreadDto[]>;
  createThread(
    ctx: AuthContext,
    nodeId: string,
    input: CreateCommentThreadInput,
  ): Promise<CommentThreadDto>;
  replyToThread(
    ctx: AuthContext,
    nodeId: string,
    threadId: string,
    input: ReplyCommentInput,
  ): Promise<CommentThreadDto>;
  updateThread(
    ctx: AuthContext,
    nodeId: string,
    threadId: string,
    input: UpdateCommentThreadInput,
  ): Promise<CommentThreadDto>;
  updateMessage(
    ctx: AuthContext,
    nodeId: string,
    threadId: string,
    messageId: string,
    input: UpdateCommentMessageInput,
  ): Promise<CommentThreadDto>;
  deleteMessage(
    ctx: AuthContext,
    nodeId: string,
    threadId: string,
    messageId: string,
  ): Promise<{ threadDeleted: boolean; thread: CommentThreadDto | null }>;
  deleteThread(ctx: AuthContext, nodeId: string, threadId: string): Promise<void>;
  reanchorOpenThreads(nodeId: string, markdown: string): Promise<void>;
  getOpenCountsBySpace(ctx: AuthContext, spaceId: string): Promise<Map<string, number>>;
}

export interface ReservedInviteGrant {
  inviteId: string;
  grantSpaceId: string | null;
  grantRole: AssignableSpaceMemberRole;
}

export interface AdminService {
  getPublicAuthConfig(): Promise<PublicAuthConfigDto>;
  getAdminSettings(ctx: AuthContext): Promise<AdminSettingsDto>;
  updateRegistrationMode(
    ctx: AuthContext,
    mode: RegistrationMode,
  ): Promise<AdminSettingsDto>;
  listInviteCodes(ctx: AuthContext): Promise<InviteCodeDto[]>;
  createInviteCode(
    ctx: AuthContext,
    input: CreateInviteCodeInput,
  ): Promise<InviteCodeDto>;
  deleteInviteCode(ctx: AuthContext, inviteId: string): Promise<void>;
  listSpaceInviteCodes(ctx: AuthContext, spaceId: string): Promise<InviteCodeDto[]>;
  createSpaceInviteCode(
    ctx: AuthContext,
    spaceId: string,
    input: CreateSpaceInviteCodeInput,
  ): Promise<InviteCodeDto>;
  deleteSpaceInviteCode(
    ctx: AuthContext,
    spaceId: string,
    inviteId: string,
  ): Promise<void>;
  redeemInviteCode(ctx: AuthContext, rawCode: string): Promise<RedeemInviteCodeResult>;
  reserveInviteCode(rawCode: string): Promise<ReservedInviteGrant | null>;
  releaseInviteCode(inviteId: string): Promise<void>;
}

export interface BackupService {
  getOverview(ctx: AuthContext): Promise<BackupOverviewDto>;
  createBackupNow(ctx: AuthContext, trigger?: BackupTrigger): Promise<BackupSnapshotDto>;
  runScheduledOrCliBackup(trigger?: BackupTrigger): Promise<BackupSnapshotDto>;
  getSnapshotDbFile(
    ctx: AuthContext,
    snapshotId: string,
  ): Promise<{ filePath: string; filename: string; sizeBytes: number; sha256: string }>;
  deleteSnapshot(ctx: AuthContext, snapshotId: string): Promise<void>;
  startScheduler(): void;
  stopScheduler(): void;
}

export interface RealtimeBroadcaster {
  publish(event: WsServerEvent, opts?: { targetUserIds?: string[] }): void;
  revokeSpaceSubscription?(userId: string, spaceId: string): void;
  updateUserSpaceRole?(userId: string, spaceId: string, role: SpaceMemberRole): void;
  revokeMcpToken?(tokenId: string): void;
  pulseAgentPresence?(nodeId: string, spaceId: string, ctx: AuthContext): void;
}

export interface RevisionGcRunResult {
  prunedRevisions: number;
  promotedBlobs: number;
  deletedBlobs: number;
  reclaimedBytes: number;
  skippedLocked: boolean;
}

export interface RevisionGcService {
  runOnce(): Promise<RevisionGcRunResult>;
  startScheduler(): void;
  stopScheduler(): void;
}

export interface AppServices {
  admin: AdminService;
  backups: BackupService;
  collab: CollabService;
  spaces: SpaceService;
  nodes: NodeService;
  comments: CommentService;
  media: MediaService;
  search: SearchService;
  mcpTokens: McpTokenService;
  realtime: RealtimeBroadcaster;
  revisionGc: RevisionGcService;
}
