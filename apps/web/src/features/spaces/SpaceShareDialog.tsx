import type {
  AssignableSpaceMemberRole,
  InviteCodeDto,
  SpaceDto,
  SpaceMemberDto,
  SpaceMemberRole,
} from "@merak/shared";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Inline,
  Input,
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
  Stack,
  toast,
} from "@merak/ui";
import { colors, font, radius, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Copy,
  Globe,
  Link2,
  Lock,
  LogOut,
  Plus,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { useSession } from "../../lib/auth-client.js";
import {
  addSpaceMember,
  createSpaceInvite,
  deleteSpaceInvite,
  fetchSpaceInvites,
  fetchSpaceMembers,
  removeSpaceMember,
  searchUsers,
  updateSpaceMemberRole,
  workspaceQueryKeys,
} from "../api/workspace-api.js";

export interface SpaceShareDialogProps {
  space: SpaceDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLeftSpace?: (spaceId: string) => void;
}

const ROLE_LABELS: Record<SpaceMemberRole, string> = {
  owner: "Owner",
  editor: "Editor",
  viewer: "Viewer",
};

function buildInviteLink(code: string): string {
  if (typeof window === "undefined") return `?invite=${encodeURIComponent(code)}`;
  const url = new URL(window.location.origin + window.location.pathname);
  url.searchParams.set("invite", code);
  return url.toString();
}

function formatExpiry(iso: string | null): string {
  if (!iso) return "Never";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function getInviteState(invite: InviteCodeDto): {
  label: string;
  tone: "success" | "neutral" | "warning";
  active: boolean;
} {
  if (invite.usedCount >= invite.maxUses) {
    return { label: "Used", tone: "neutral", active: false };
  }
  if (invite.expiresAt) {
    const exp = Date.parse(invite.expiresAt);
    if (!Number.isNaN(exp) && exp <= Date.now()) {
      return { label: "Expired", tone: "warning", active: false };
    }
  }
  return { label: "Active", tone: "success", active: true };
}

const styles = stylex.create({
  content: {
    width: "min(520px, calc(100dvw - 24px))",
    maxWidth: "calc(100dvw - 24px)",
    maxHeight: "min(84dvh, 720px)",
    overflowY: "auto",
  },
  headerRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    flexWrap: "wrap",
  },
  titleGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: space.xs,
    minWidth: 0,
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    paddingTop: space.md,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
  sectionFirst: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    paddingTop: space.sm,
  },
  sectionHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  sectionTitle: {
    margin: 0,
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
  },
  hintText: {
    margin: 0,
    fontSize: font.sizeXs,
    color: colors.textSubtle,
    lineHeight: 1.45,
  },
  addForm: {
    display: "flex",
    flexDirection: "column",
    gap: space.xs,
  },
  addRow: {
    display: "flex",
    alignItems: "center",
    gap: space.xs,
    flexWrap: "wrap",
  },
  emailInputWrap: {
    flex: "1 1 200px",
    minWidth: 0,
  },
  suggestionsBox: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "4px",
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgSubtle,
    maxHeight: "160px",
    overflowY: "auto",
  },
  suggestionBtn: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    width: "100%",
    paddingBlock: "6px",
    paddingInline: "8px",
    borderRadius: radius.sm,
    borderWidth: 0,
    borderStyle: "none",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.text,
    textAlign: "left",
    cursor: "pointer",
    fontSize: font.sizeSm,
  },
  suggestionMeta: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    overflow: "hidden",
  },
  suggestionName: {
    fontWeight: 500,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  suggestionEmail: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  memberRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    paddingBlock: "8px",
    paddingInline: "10px",
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgSubtle,
  },
  memberInfo: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    minWidth: 0,
    flex: 1,
  },
  avatar: {
    width: "28px",
    height: "28px",
    borderRadius: "999px",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accentSubtle,
    color: colors.accent,
    fontSize: "11px",
    fontWeight: 600,
    flexShrink: 0,
    overflow: "hidden",
  },
  avatarImg: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
  },
  memberText: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    overflow: "hidden",
  },
  memberNameRow: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
  },
  memberName: {
    fontSize: font.sizeSm,
    fontWeight: 500,
    color: colors.text,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  memberEmail: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  memberControls: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
  },
  inviteCreateRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    flexWrap: "wrap",
  },
  inviteRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    paddingBlock: "8px",
    paddingInline: "10px",
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgSubtle,
    flexWrap: "wrap",
  },
  inviteMeta: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
    flex: "1 1 200px",
  },
  inviteCode: {
    fontFamily: font.mono,
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
  },
  inviteDetails: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
  },
  errorBanner: {
    paddingBlock: space.xs,
    paddingInline: space.sm,
    borderRadius: radius.md,
    backgroundColor: "rgba(220, 38, 38, 0.1)",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.danger,
    color: colors.danger,
    fontSize: font.sizeXs,
  },
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    paddingTop: space.md,
    marginTop: space.sm,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
});

export function SpaceShareDialog({
  space,
  open,
  onOpenChange,
  onLeftSpace,
}: SpaceShareDialogProps) {
  const queryClient = useQueryClient();
  const session = useSession();
  const currentUserId = session.data?.user?.id ?? null;

  const spaceId = space?.id ?? "";
  const isOwner = space?.myRole === "owner";

  const [emailOrQuery, setEmailOrQuery] = useState("");
  const [addRole, setAddRole] = useState<AssignableSpaceMemberRole>("editor");
  const [inviteRole, setInviteRole] = useState<AssignableSpaceMemberRole>("editor");
  const [addError, setAddError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);

  const membersQuery = useQuery({
    queryKey: workspaceQueryKeys.spaceMembers(spaceId),
    queryFn: () => fetchSpaceMembers(spaceId),
    enabled: open && Boolean(spaceId),
  });

  const invitesQuery = useQuery({
    queryKey: workspaceQueryKeys.spaceInvites(spaceId),
    queryFn: () => fetchSpaceInvites(spaceId),
    enabled: open && Boolean(spaceId) && isOwner,
  });

  const userSearchQuery = useQuery({
    queryKey: workspaceQueryKeys.usersSearch(emailOrQuery.trim()),
    queryFn: () => searchUsers(emailOrQuery.trim()),
    enabled: open && isOwner && emailOrQuery.trim().length > 0,
    staleTime: 15_000,
  });

  const members = membersQuery.data ?? [];
  const invites = invitesQuery.data ?? [];

  const existingMemberIds = useMemo(
    () => new Set(members.map((m) => m.userId)),
    [members],
  );

  const candidateUsers = useMemo(
    () => (userSearchQuery.data ?? []).filter((u) => !existingMemberIds.has(u.id)),
    [userSearchQuery.data, existingMemberIds],
  );

  const invalidateSpaceQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.spaces() }),
      queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.spaceMembers(spaceId) }),
      queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.spaceInvites(spaceId) }),
    ]);
  };

  const addMemberMutation = useMutation({
    mutationFn: (payload: { email?: string; userId?: string; role: AssignableSpaceMemberRole }) =>
      addSpaceMember(spaceId, payload),
    onSuccess: async (added) => {
      setEmailOrQuery("");
      setAddError(null);
      await invalidateSpaceQueries();
      toast.success(`Added ${added.name || added.email} as ${ROLE_LABELS[added.role]}`);
    },
    onError: (err) => {
      setAddError(err instanceof Error ? err.message : "Failed to add collaborator");
    },
  });

  const updateRoleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: AssignableSpaceMemberRole }) =>
      updateSpaceMemberRole(spaceId, userId, { role }),
    onSuccess: async (updated) => {
      await invalidateSpaceQueries();
      toast.success(`Updated ${updated.name || updated.email} to ${ROLE_LABELS[updated.role]}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update role");
    },
  });

  const removeMemberMutation = useMutation({
    mutationFn: (targetUserId: string) => removeSpaceMember(spaceId, targetUserId),
    onSuccess: async (_data, targetUserId) => {
      await invalidateSpaceQueries();
      if (targetUserId === currentUserId) {
        setLeaveConfirmOpen(false);
        onOpenChange(false);
        onLeftSpace?.(spaceId);
        toast.success(`Left "${space?.name ?? "project"}"`);
      } else {
        toast.success("Removed collaborator from project");
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to remove collaborator");
    },
  });

  const createInviteMutation = useMutation({
    mutationFn: () =>
      createSpaceInvite(spaceId, {
        grantRole: inviteRole,
        maxUses: 10,
        expiresInHours: 24 * 7,
      }),
    onSuccess: async (created) => {
      await invalidateSpaceQueries();
      const link = buildInviteLink(created.code);
      try {
        await navigator.clipboard.writeText(link);
        setCopiedKey(`link:${created.id}`);
        window.setTimeout(() => setCopiedKey((prev) => (prev === `link:${created.id}` ? null : prev)), 2000);
        toast.success(`Created & copied invite link (${created.code})`);
      } catch {
        toast.success(`Created project invite code ${created.code}`);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to create invite link");
    },
  });

  const deleteInviteMutation = useMutation({
    mutationFn: (inviteId: string) => deleteSpaceInvite(spaceId, inviteId),
    onSuccess: async () => {
      await invalidateSpaceQueries();
      toast.success("Revoked invite link");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to revoke invite link");
    },
  });

  const handleCopy = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
      toast.success(`Copied ${label}`);
    } catch {
      toast.error("Failed to copy to clipboard");
    }
  };

  const handleAddByEmail = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAddError(null);
    const trimmed = emailOrQuery.trim();
    if (!trimmed) return;

    const exactCandidate = candidateUsers.find(
      (u) => u.email.toLowerCase() === trimmed.toLowerCase(),
    );
    if (exactCandidate) {
      addMemberMutation.mutate({ userId: exactCandidate.id, role: addRole });
      return;
    }

    if (!trimmed.includes("@")) {
      if (candidateUsers.length === 1) {
        addMemberMutation.mutate({ userId: candidateUsers[0]!.id, role: addRole });
        return;
      }
      setAddError("Select a user from suggestions or enter a full email address.");
      return;
    }

    addMemberMutation.mutate({ email: trimmed, role: addRole });
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setEmailOrQuery("");
      setAddError(null);
    }
    onOpenChange(nextOpen);
  };

  if (!space) return null;

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogBackdrop />
        <DialogContent {...stylex.props(styles.content)}>
          <div {...stylex.props(styles.headerRow)}>
            <DialogTitle>
              <span {...stylex.props(styles.titleGroup)}>
                <Users size={17} aria-hidden="true" />
                <span>Share "{space.name}"</span>
              </span>
            </DialogTitle>
            <Badge tone={space.visibility === "shared" ? "accent" : "neutral"}>
              <Inline gap="xs">
                {space.visibility === "shared" ? (
                  <Globe size={11} aria-hidden="true" />
                ) : (
                  <Lock size={11} aria-hidden="true" />
                )}
                <span>
                  {space.visibility === "shared"
                    ? `Shared · ${members.length || space.memberCount}`
                    : "Private"}
                </span>
              </Inline>
            </Badge>
          </div>
          <DialogDescription>
            {isOwner
              ? space.visibility === "private"
                ? "Add collaborators to promote this project to Shared, or generate a project invite link."
                : "Manage who can access this project. Only invited members can see its pages, media, and search results."
              : `You have ${ROLE_LABELS[space.myRole]} access to this project.`}
          </DialogDescription>

          <Stack gap="md">
            {isOwner ? (
              <section {...stylex.props(styles.sectionFirst)}>
                <h3 {...stylex.props(styles.sectionTitle)}>Add Collaborator</h3>
                <form onSubmit={handleAddByEmail} {...stylex.props(styles.addForm)} noValidate>
                  <div {...stylex.props(styles.addRow)}>
                    <div {...stylex.props(styles.emailInputWrap)}>
                      <Input
                        type="text"
                        placeholder="Search user name or email..."
                        value={emailOrQuery}
                        onValueChange={(val) => {
                          setEmailOrQuery(val);
                          if (addError) setAddError(null);
                        }}
                      />
                    </div>
                    <SegmentedControl<AssignableSpaceMemberRole>
                      value={addRole}
                      onValueChange={(next) => {
                        if (next === "editor" || next === "viewer") setAddRole(next);
                      }}
                    >
                      <SegmentedControlIndicator />
                      <SegmentedControlItem value="editor">Editor</SegmentedControlItem>
                      <SegmentedControlItem value="viewer">Viewer</SegmentedControlItem>
                    </SegmentedControl>
                    <Button
                      type="submit"
                      data-variant="solid"
                      disabled={addMemberMutation.isPending || !emailOrQuery.trim()}
                    >
                      <UserPlus size={14} />
                      <span>{addMemberMutation.isPending ? "Adding..." : "Add"}</span>
                    </Button>
                  </div>

                  {emailOrQuery.trim().length > 0 && candidateUsers.length > 0 ? (
                    <div {...stylex.props(styles.suggestionsBox)}>
                      {candidateUsers.map((candidate) => (
                        <button
                          key={candidate.id}
                          type="button"
                          onClick={() =>
                            addMemberMutation.mutate({
                              userId: candidate.id,
                              role: addRole,
                            })
                          }
                          {...stylex.props(styles.suggestionBtn)}
                        >
                          <span {...stylex.props(styles.suggestionMeta)}>
                            <span {...stylex.props(styles.suggestionName)}>{candidate.name}</span>
                            <span {...stylex.props(styles.suggestionEmail)}>{candidate.email}</span>
                          </span>
                          <Badge tone="neutral">Add as {ROLE_LABELS[addRole]}</Badge>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {addError ? (
                    <div role="alert" {...stylex.props(styles.errorBanner)}>
                      {addError}
                    </div>
                  ) : null}
                </form>
              </section>
            ) : null}

            <section {...stylex.props(isOwner ? styles.section : styles.sectionFirst)}>
              <div {...stylex.props(styles.sectionHeader)}>
                <h3 {...stylex.props(styles.sectionTitle)}>
                  Project Members ({members.length})
                </h3>
              </div>

              {membersQuery.isLoading ? (
                <p {...stylex.props(styles.hintText)}>Loading members…</p>
              ) : (
                <div {...stylex.props(styles.list)}>
                  {members.map((member: SpaceMemberDto) => {
                    const isSelf = member.userId === currentUserId;
                    const initials = (member.name || member.email).slice(0, 2).toUpperCase();
                    const canManageMember = isOwner && member.role !== "owner";

                    return (
                      <div key={member.userId} {...stylex.props(styles.memberRow)}>
                        <div {...stylex.props(styles.memberInfo)}>
                          <span {...stylex.props(styles.avatar)}>
                            {member.image ? (
                              <img
                                src={member.image}
                                alt=""
                                {...stylex.props(styles.avatarImg)}
                              />
                            ) : (
                              initials
                            )}
                          </span>
                          <div {...stylex.props(styles.memberText)}>
                            <div {...stylex.props(styles.memberNameRow)}>
                              <span {...stylex.props(styles.memberName)}>{member.name}</span>
                              {isSelf ? <Badge tone="neutral">You</Badge> : null}
                            </div>
                            <span {...stylex.props(styles.memberEmail)}>{member.email}</span>
                          </div>
                        </div>

                        <div {...stylex.props(styles.memberControls)}>
                          {canManageMember ? (
                            <>
                              <SegmentedControl<AssignableSpaceMemberRole>
                                value={member.role === "viewer" ? "viewer" : "editor"}
                                onValueChange={(next) => {
                                  if (
                                    (next === "editor" || next === "viewer") &&
                                    next !== member.role
                                  ) {
                                    updateRoleMutation.mutate({
                                      userId: member.userId,
                                      role: next,
                                    });
                                  }
                                }}
                              >
                                <SegmentedControlIndicator />
                                <SegmentedControlItem value="editor">Editor</SegmentedControlItem>
                                <SegmentedControlItem value="viewer">Viewer</SegmentedControlItem>
                              </SegmentedControl>
                              <Button
                                type="button"
                                data-variant="ghost"
                                aria-label={`Remove ${member.name}`}
                                disabled={removeMemberMutation.isPending}
                                onClick={() => removeMemberMutation.mutate(member.userId)}
                              >
                                <Trash2 size={14} />
                              </Button>
                            </>
                          ) : (
                            <Badge tone={member.role === "owner" ? "accent" : "neutral"}>
                              {ROLE_LABELS[member.role]}
                            </Badge>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {isOwner ? (
              <section {...stylex.props(styles.section)}>
                <div {...stylex.props(styles.sectionHeader)}>
                  <h3 {...stylex.props(styles.sectionTitle)}>Project Invite Links</h3>
                </div>
                <p {...stylex.props(styles.hintText)}>
                  Anyone with a link can join this project—existing accounts join immediately and new
                  users are added right after signing up.
                </p>

                <div {...stylex.props(styles.inviteCreateRow)}>
                  <SegmentedControl<AssignableSpaceMemberRole>
                    value={inviteRole}
                    onValueChange={(next) => {
                      if (next === "editor" || next === "viewer") setInviteRole(next);
                    }}
                  >
                    <SegmentedControlIndicator />
                    <SegmentedControlItem value="editor">Editor</SegmentedControlItem>
                    <SegmentedControlItem value="viewer">Viewer</SegmentedControlItem>
                  </SegmentedControl>

                  <Button
                    type="button"
                    data-variant="outline"
                    disabled={createInviteMutation.isPending}
                    onClick={() => createInviteMutation.mutate()}
                  >
                    <Plus size={14} />
                    <span>
                      {createInviteMutation.isPending
                        ? "Creating..."
                        : "Create Invite Link (7d)"}
                    </span>
                  </Button>
                </div>

                {invites.length > 0 ? (
                  <div {...stylex.props(styles.list)}>
                    {invites.map((invite) => {
                      const state = getInviteState(invite);
                      const linkKey = `link:${invite.id}`;
                      const codeKey = `code:${invite.id}`;

                      return (
                        <div key={invite.id} {...stylex.props(styles.inviteRow)}>
                          <div {...stylex.props(styles.inviteMeta)}>
                            <Inline gap="xs" wrap>
                              <span {...stylex.props(styles.inviteCode)}>{invite.code}</span>
                              <Badge tone={state.tone}>{state.label}</Badge>
                              <Badge tone="neutral">{invite.grantRole}</Badge>
                            </Inline>
                            <span {...stylex.props(styles.inviteDetails)}>
                              {invite.usedCount}/{invite.maxUses} uses · Expires{" "}
                              {formatExpiry(invite.expiresAt)}
                            </span>
                          </div>

                          <Inline gap="xs">
                            <Button
                              type="button"
                              data-variant="ghost"
                              aria-label={`Copy invite link ${invite.code}`}
                              onClick={() =>
                                void handleCopy(linkKey, buildInviteLink(invite.code), "invite link")
                              }
                            >
                              {copiedKey === linkKey ? <Check size={13} /> : <Link2 size={13} />}
                              <span>Link</span>
                            </Button>
                            <Button
                              type="button"
                              data-variant="ghost"
                              aria-label={`Copy invite code ${invite.code}`}
                              onClick={() =>
                                void handleCopy(codeKey, invite.code, "invite code")
                              }
                            >
                              {copiedKey === codeKey ? <Check size={13} /> : <Copy size={13} />}
                            </Button>
                            <Button
                              type="button"
                              data-variant="ghost"
                              aria-label={`Delete invite ${invite.code}`}
                              disabled={deleteInviteMutation.isPending}
                              onClick={() => deleteInviteMutation.mutate(invite.id)}
                            >
                              <Trash2 size={13} />
                            </Button>
                          </Inline>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            ) : null}
          </Stack>

          <div {...stylex.props(styles.footer)}>
            <div>
              {!isOwner && currentUserId ? (
                <Button
                  type="button"
                  data-variant="ghost"
                  onClick={() => setLeaveConfirmOpen(true)}
                >
                  <LogOut size={14} />
                  <span>Leave Project</span>
                </Button>
              ) : null}
            </div>
            <DialogClose>Done</DialogClose>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={leaveConfirmOpen} onOpenChange={setLeaveConfirmOpen}>
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>Leave "{space.name}"?</AlertDialogTitle>
          <AlertDialogDescription>
            You will lose access to this project until the project owner invites you again.
          </AlertDialogDescription>
          <Inline justify="end" gap="sm" xstyle={styles.footer}>
            <AlertDialogClose>Cancel</AlertDialogClose>
            <Button
              type="button"
              data-variant="solid"
              disabled={removeMemberMutation.isPending}
              onClick={() => {
                if (currentUserId) {
                  removeMemberMutation.mutate(currentUserId);
                }
              }}
            >
              Leave Project
            </Button>
          </Inline>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
