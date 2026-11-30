import {
  API_ROUTES,
  type BackupSnapshotDto,
  type InviteCodeDto,
  type InviteGrantRole,
  type RegistrationMode,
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
  Card,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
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
  DatabaseBackup,
  Download,
  HardDrive,
  Link2,
  Lock,
  Plus,
  ShieldCheck,
  Ticket,
  Trash2,
  Unlock,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { useActiveOrganization } from "../../lib/auth-client.js";
import {
  createAdminBackup,
  createInviteCode,
  deleteAdminBackup,
  deleteInviteCode,
  fetchAdminBackups,
  fetchAdminSettings,
  fetchCurrentActor,
  fetchInviteCodes,
  formatBytes,
  shortHash,
  updateRegistrationMode,
  workspaceQueryKeys,
} from "../api/workspace-api.js";

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: space.xl,
    maxWidth: "880px",
    width: "100%",
    marginInline: "auto",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
    paddingBottom: space.lg,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
  },
  headerText: {
    flex: "1 1 min(320px, 100%)",
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: font.sizeXl,
    fontWeight: 600,
    letterSpacing: "-0.02em",
  },
  subtitle: {
    margin: "4px 0 0",
    fontSize: font.sizeSm,
    color: colors.textMuted,
  },
  primaryAction: {
    height: "34px",
    paddingInline: "14px",
    fontSize: font.sizeSm,
    borderRadius: radius.md,
    flexShrink: 0,
  },
  sectionTitleRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
  },
  sectionTitle: {
    margin: 0,
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
  },
  sectionDesc: {
    margin: 0,
    fontSize: font.sizeSm,
    color: colors.textMuted,
    lineHeight: 1.5,
  },
  revealCard: {
    borderColor: colors.accent,
    backgroundColor: colors.accentSubtle,
  },
  codeBox: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.bg,
    fontFamily: font.mono,
    fontSize: font.sizeSm,
    wordBreak: "break-all",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
    paddingBlock: space.md,
    paddingInline: space.sm,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgSubtle,
    },
    transition: "background-color 140ms ease",
  },
  rowMeta: {
    display: "flex",
    flexDirection: "column",
    gap: space.xs,
    minWidth: 0,
    flex: "1 1 min(300px, 100%)",
  },
  codeText: {
    fontFamily: font.mono,
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
  },
  noteText: {
    fontSize: font.sizeSm,
    color: colors.textMuted,
  },
  datesText: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
  },
  dialogContent: {
    width: "100%",
    maxWidth: "480px",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    marginTop: space.md,
  },
  dialogFooter: {
    marginTop: "4px",
    paddingTop: "14px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
    gap: "10px",
  },
  errorBanner: {
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderRadius: radius.md,
    backgroundColor: "rgba(220, 38, 38, 0.1)",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.danger,
    color: colors.danger,
    fontSize: font.sizeSm,
  },
});

const MODE_DESCRIPTIONS: Record<RegistrationMode, string> = {
  open: "Anyone on the internet can create an account. Not recommended on public networks.",
  invite_only:
    "New accounts require a valid invite code or invite link issued by an administrator.",
  closed: "All public registration is disabled. Only existing accounts can sign in.",
};

const EXPIRY_OPTIONS: ReadonlyArray<{ label: string; value: string; hours: number | null }> = [
  { label: "24 Hours", value: "24", hours: 24 },
  { label: "7 Days", value: "168", hours: 24 * 7 },
  { label: "30 Days", value: "720", hours: 24 * 30 },
  { label: "Never", value: "never", hours: null },
];

function formatTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function buildInviteLink(code: string): string {
  if (typeof window === "undefined") return `?invite=${encodeURIComponent(code)}`;
  const url = new URL(window.location.origin);
  url.searchParams.set("invite", code);
  return url.toString();
}

function getInviteStatus(invite: InviteCodeDto): {
  label: string;
  tone: "success" | "warning" | "neutral";
  active: boolean;
} {
  if (invite.usedCount >= invite.maxUses) {
    return { label: "Exhausted", tone: "neutral", active: false };
  }
  if (invite.expiresAt) {
    const expMs = Date.parse(invite.expiresAt);
    if (Number.isNaN(expMs) || expMs <= Date.now()) {
      return { label: "Expired", tone: "warning", active: false };
    }
  }
  return { label: "Active", tone: "success", active: true };
}

export function AdminAccessPanel() {
  const queryClient = useQueryClient();
  const activeOrg = useActiveOrganization();

  const meQuery = useQuery({
    queryKey: workspaceQueryKeys.me(),
    queryFn: fetchCurrentActor,
  });
  const settingsQuery = useQuery({
    queryKey: workspaceQueryKeys.adminSettings(),
    queryFn: fetchAdminSettings,
    enabled: meQuery.data?.isAdmin !== false,
  });
  const invitesQuery = useQuery({
    queryKey: workspaceQueryKeys.adminInviteCodes(),
    queryFn: fetchInviteCodes,
    enabled: meQuery.data?.isAdmin !== false,
  });
  const backupsQuery = useQuery({
    queryKey: workspaceQueryKeys.adminBackups(),
    queryFn: fetchAdminBackups,
    enabled: meQuery.data?.isAdmin !== false,
  });

  const [createOpen, setCreateOpen] = useState(false);
  const [note, setNote] = useState("");
  const [targetScope, setTargetScope] = useState<"personal" | "active_org">("active_org");
  const [grantRole, setGrantRole] = useState<InviteGrantRole>("member");
  const [maxUses, setMaxUses] = useState("1");
  const [expiryChoice, setExpiryChoice] = useState("168");
  const [formError, setFormError] = useState<string | null>(null);
  const [latestCreated, setLatestCreated] = useState<InviteCodeDto | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InviteCodeDto | null>(null);
  const [deleteBackupTarget, setDeleteBackupTarget] = useState<BackupSnapshotDto | null>(null);

  const canInviteToOrg =
    meQuery.data?.role === "owner" || meQuery.data?.role === "admin";
  const effectiveTargetScope = canInviteToOrg ? targetScope : "personal";

  const modeMutation = useMutation({
    mutationFn: updateRegistrationMode,
    onSuccess: async (updated) => {
      queryClient.setQueryData(workspaceQueryKeys.adminSettings(), updated);
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.authConfig() });
      const labels: Record<RegistrationMode, string> = {
        open: "Open registration enabled",
        invite_only: "Switched to invite-only registration",
        closed: "Public registration closed",
      };
      toast.success(labels[updated.registrationMode]);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update registration mode");
    },
  });

  const createMutation = useMutation({
    mutationFn: createInviteCode,
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.adminInviteCodes(),
      });
      setLatestCreated(created);
      setCreateOpen(false);
      setNote("");
      setMaxUses("1");
      setExpiryChoice("168");
      setFormError(null);
      toast.success(`Created invite code ${created.code}`);
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Failed to create invite code");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteInviteCode,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.adminInviteCodes(),
      });
      setDeleteTarget(null);
      toast.success("Invite code deleted");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete invite code");
    },
  });

  const createBackupMutation = useMutation({
    mutationFn: createAdminBackup,
    onSuccess: async (snapshot) => {
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.adminBackups(),
      });
      toast.success(`Backup ${snapshot.id} verified & saved`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Backup failed");
    },
  });

  const deleteBackupMutation = useMutation({
    mutationFn: deleteAdminBackup,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.adminBackups(),
      });
      setDeleteBackupTarget(null);
      toast.success("Backup snapshot deleted");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete snapshot");
    },
  });

  const handleCopyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      toast.success(`Copied ${label}`);
      setTimeout(() => {
        setCopiedId((current) => (current === key ? null : current));
      }, 1500);
    } catch {
      toast.error(`Failed to copy ${label}`);
    }
  };

  const handleCreateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const parsedUses = Number(maxUses);
    if (!Number.isInteger(parsedUses) || parsedUses < 1 || parsedUses > 1000) {
      setFormError("Max uses must be an integer between 1 and 1000.");
      return;
    }

    const expiryEntry = EXPIRY_OPTIONS.find((opt) => opt.value === expiryChoice);
    createMutation.mutate({
      note: note.trim() || null,
      maxUses: parsedUses,
      expiresInHours: expiryEntry?.hours ?? null,
      grantToActiveOrg: effectiveTargetScope === "active_org",
      grantRole,
    });
  };

  if (meQuery.isSuccess && !meQuery.data.isAdmin) {
    return (
      <div data-slot="merak-admin-access-panel" {...stylex.props(styles.root)}>
        <EmptyState
          icon={<Lock size={22} />}
          title="Administrator access required"
          description="Only the instance administrator can change registration settings or manage invite codes."
        />
      </div>
    );
  }

  const settings = settingsQuery.data;
  const currentMode = settings?.registrationMode ?? "open";
  const invites = invitesQuery.data ?? [];

  return (
    <div data-slot="merak-admin-access-panel" {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.headerText)}>
          <h2 {...stylex.props(styles.title)}>Admin &amp; Backups</h2>
          <p {...stylex.props(styles.subtitle)}>
            Control registration access, issue invite codes, and manage verified database backups.
          </p>
        </div>

        <Button
          type="button"
          data-variant="solid"
          {...stylex.props(styles.primaryAction)}
          onClick={() => {
            setFormError(null);
            setCreateOpen(true);
          }}
        >
          <Plus size={15} />
          <span>New Invite Code</span>
        </Button>
      </div>

      <Card padding="lg" variant="bordered">
        <Stack gap="md">
          <div {...stylex.props(styles.sectionTitleRow)}>
            <Inline gap="sm">
              <ShieldCheck size={18} />
              <h3 {...stylex.props(styles.sectionTitle)}>Registration Policy</h3>
              <Badge
                tone={
                  currentMode === "open"
                    ? "warning"
                    : currentMode === "invite_only"
                      ? "success"
                      : "neutral"
                }
              >
                {currentMode === "open"
                  ? "Open"
                  : currentMode === "invite_only"
                    ? "Invite Only"
                    : "Closed"}
              </Badge>
            </Inline>

            {settings ? (
              <Badge tone="neutral">{settings.userCount} users registered</Badge>
            ) : null}
          </div>

          <SegmentedControl<RegistrationMode>
            value={currentMode}
            onValueChange={(next) => {
              if (
                (next === "open" || next === "invite_only" || next === "closed") &&
                next !== currentMode &&
                !modeMutation.isPending
              ) {
                modeMutation.mutate(next);
              }
            }}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="open">
              <Inline gap="xs">
                <Unlock size={13} />
                <span>Open</span>
              </Inline>
            </SegmentedControlItem>
            <SegmentedControlItem value="invite_only">
              <Inline gap="xs">
                <Ticket size={13} />
                <span>Invite Only</span>
              </Inline>
            </SegmentedControlItem>
            <SegmentedControlItem value="closed">
              <Inline gap="xs">
                <Lock size={13} />
                <span>Closed</span>
              </Inline>
            </SegmentedControlItem>
          </SegmentedControl>

          <p {...stylex.props(styles.sectionDesc)}>{MODE_DESCRIPTIONS[currentMode]}</p>
        </Stack>
      </Card>

      {latestCreated ? (
        <Card padding="md" variant="bordered" {...stylex.props(styles.revealCard)}>
          <Stack gap="sm">
            <div {...stylex.props(styles.sectionTitleRow)}>
              <Inline gap="xs">
                <Ticket size={16} />
                <strong>Invite Ready to Share</strong>
                {latestCreated.note ? <span>({latestCreated.note})</span> : null}
              </Inline>
              <Button
                type="button"
                data-variant="ghost"
                onClick={() => setLatestCreated(null)}
              >
                Dismiss
              </Button>
            </div>

            <div {...stylex.props(styles.codeBox)}>
              <span>{buildInviteLink(latestCreated.code)}</span>
              <Inline gap="xs">
                <Button
                  type="button"
                  onClick={() =>
                    void handleCopyText(
                      `latest-code:${latestCreated.id}`,
                      latestCreated.code,
                      "invite code",
                    )
                  }
                >
                  {copiedId === `latest-code:${latestCreated.id}` ? (
                    <Check size={14} />
                  ) : (
                    <Copy size={14} />
                  )}
                  <span>{latestCreated.code}</span>
                </Button>
                <Button
                  type="button"
                  data-variant="solid"
                  onClick={() =>
                    void handleCopyText(
                      `latest-link:${latestCreated.id}`,
                      buildInviteLink(latestCreated.code),
                      "invite link",
                    )
                  }
                >
                  {copiedId === `latest-link:${latestCreated.id}` ? (
                    <Check size={14} />
                  ) : (
                    <Link2 size={14} />
                  )}
                  <span>Copy Link</span>
                </Button>
              </Inline>
            </div>
          </Stack>
        </Card>
      ) : null}

      {invitesQuery.isLoading ? (
        <div>Loading invite codes...</div>
      ) : invites.length === 0 ? (
        <EmptyState
          icon={<Ticket size={22} />}
          title="No invite codes yet"
          description="Generate single-use or multi-use invite codes to onboard trusted collaborators."
          action={
            <Button
              type="button"
              data-variant="solid"
              onClick={() => {
                setFormError(null);
                setCreateOpen(true);
              }}
            >
              <Plus size={14} />
              <span>Create Invite Code</span>
            </Button>
          }
        />
      ) : (
        <div {...stylex.props(styles.list)}>
          {invites.map((invite) => {
            const status = getInviteStatus(invite);
            const scopeLabel = invite.grantOrgId
              ? `Joins ${invite.grantOrgName ?? "Workspace"} (${invite.grantRole})`
              : "Creates personal workspace";

            return (
              <div key={invite.id} {...stylex.props(styles.row)}>
                <div {...stylex.props(styles.rowMeta)}>
                  <Inline gap="sm" wrap>
                    <span {...stylex.props(styles.codeText)}>{invite.code}</span>
                    <Badge tone={status.tone}>{status.label}</Badge>
                    <Badge tone="neutral">
                      {invite.usedCount}/{invite.maxUses} used
                    </Badge>
                    <Badge tone="neutral">{scopeLabel}</Badge>
                  </Inline>
                  {invite.note ? (
                    <div {...stylex.props(styles.noteText)}>{invite.note}</div>
                  ) : null}
                  <div {...stylex.props(styles.datesText)}>
                    Created: {formatTimestamp(invite.createdAt)} · Expires:{" "}
                    {formatTimestamp(invite.expiresAt)}
                  </div>
                </div>

                <Inline gap="xs">
                  <Button
                    type="button"
                    onClick={() =>
                      void handleCopyText(
                        `code:${invite.id}`,
                        invite.code,
                        "invite code",
                      )
                    }
                  >
                    {copiedId === `code:${invite.id}` ? (
                      <Check size={14} />
                    ) : (
                      <Copy size={14} />
                    )}
                    <span>Code</span>
                  </Button>
                  <Button
                    type="button"
                    onClick={() =>
                      void handleCopyText(
                        `link:${invite.id}`,
                        buildInviteLink(invite.code),
                        "invite link",
                      )
                    }
                  >
                    {copiedId === `link:${invite.id}` ? (
                      <Check size={14} />
                    ) : (
                      <Link2 size={14} />
                    )}
                    <span>Link</span>
                  </Button>
                  <Button
                    type="button"
                    data-variant="destructive"
                    aria-label={`Delete invite ${invite.code}`}
                    onClick={() => setDeleteTarget(invite)}
                  >
                    <Trash2 size={14} />
                    <span>Delete</span>
                  </Button>
                </Inline>
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={(nextOpen) => setCreateOpen(nextOpen)}>
        <DialogBackdrop />
        <DialogContent {...stylex.props(styles.dialogContent)}>
          <DialogTitle>New Invite Code</DialogTitle>

          <form onSubmit={handleCreateSubmit} {...stylex.props(styles.form)} noValidate>
            <Stack gap="md">
              <Field name="invite-note">
                <FieldLabel>Note (Optional)</FieldLabel>
                <Input
                  type="text"
                  placeholder="e.g. For Alex / design review"
                  value={note}
                  onValueChange={(val) => setNote(val)}
                />
              </Field>

              <Field name="invite-destination">
                <FieldLabel>Destination</FieldLabel>
                <SegmentedControl<"active_org" | "personal">
                  value={effectiveTargetScope}
                  onValueChange={(val) => {
                    if (val === "active_org" && canInviteToOrg) {
                      setTargetScope("active_org");
                    } else if (val === "personal") {
                      setTargetScope("personal");
                    }
                  }}
                >
                  <SegmentedControlIndicator />
                  <SegmentedControlItem value="active_org" disabled={!canInviteToOrg}>
                    Join {activeOrg.data?.name ?? "Active Workspace"}
                  </SegmentedControlItem>
                  <SegmentedControlItem value="personal">
                    New Personal Workspace
                  </SegmentedControlItem>
                </SegmentedControl>
                <FieldDescription>
                  {effectiveTargetScope === "active_org"
                    ? "Invitee joins this workspace directly with access to its Shared projects."
                    : "Invitee receives their own isolated personal workspace."}
                </FieldDescription>
              </Field>

              {effectiveTargetScope === "active_org" ? (
                <Field name="invite-role">
                  <FieldLabel>Workspace Role</FieldLabel>
                  <SegmentedControl<InviteGrantRole>
                    value={grantRole}
                    onValueChange={(val) => {
                      if (val === "member" || val === "admin") setGrantRole(val);
                    }}
                  >
                    <SegmentedControlIndicator />
                    <SegmentedControlItem value="member">Member</SegmentedControlItem>
                    <SegmentedControlItem value="admin">Admin</SegmentedControlItem>
                  </SegmentedControl>
                </Field>
              ) : null}

              <Field name="invite-uses">
                <FieldLabel>Max Uses</FieldLabel>
                <Input
                  type="number"
                  min={1}
                  max={1000}
                  value={maxUses}
                  onValueChange={(val) => setMaxUses(val)}
                />
                <FieldDescription>
                  Set to 1 for a single-use invite code, or higher for a team batch.
                </FieldDescription>
              </Field>

              <Field name="invite-expiry">
                <FieldLabel>Expiration</FieldLabel>
                <SegmentedControl<string>
                  value={expiryChoice}
                  onValueChange={(val) => {
                    if (val !== null && EXPIRY_OPTIONS.some((opt) => opt.value === val)) {
                      setExpiryChoice(val);
                    }
                  }}
                >
                  <SegmentedControlIndicator />
                  {EXPIRY_OPTIONS.map((opt) => (
                    <SegmentedControlItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </Field>

              {formError ? (
                <div role="alert" {...stylex.props(styles.errorBanner)}>
                  {formError}
                </div>
              ) : null}

              <Inline justify="end" gap="sm" {...stylex.props(styles.dialogFooter)}>
                <DialogClose>
                  <Button type="button">Cancel</Button>
                </DialogClose>
                <Button
                  type="submit"
                  data-variant="solid"
                  disabled={createMutation.isPending}
                >
                  {createMutation.isPending ? "Creating..." : "Create Invite"}
                </Button>
              </Inline>
            </Stack>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>Delete Invite Code</AlertDialogTitle>
          <AlertDialogDescription>
            {deleteTarget
              ? `Delete "${deleteTarget.code}"? Anyone who has not registered with it yet will no longer be able to use it.`
              : ""}
          </AlertDialogDescription>
          <Inline justify="end" gap="sm">
            <AlertDialogClose>
              <Button type="button">Cancel</Button>
            </AlertDialogClose>
            <Button
              type="button"
              data-variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget) {
                  deleteMutation.mutate(deleteTarget.id);
                }
              }}
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete"}
            </Button>
          </Inline>
        </AlertDialogContent>
      </AlertDialog>

      <Card padding="lg" variant="bordered">
        <Stack gap="md">
          <div {...stylex.props(styles.sectionTitleRow)}>
            <Inline gap="sm" wrap>
              <DatabaseBackup size={18} />
              <h3 {...stylex.props(styles.sectionTitle)}>Backups &amp; Recovery</h3>
              {backupsQuery.data ? (
                <Badge tone={backupsQuery.data.enabled ? "success" : "neutral"}>
                  {backupsQuery.data.enabled
                    ? `Auto every ${backupsQuery.data.intervalHours}h · keep ${backupsQuery.data.retentionCount}`
                    : "Scheduler disabled"}
                </Badge>
              ) : null}
            </Inline>

            <Button
              type="button"
              data-variant="solid"
              disabled={createBackupMutation.isPending || backupsQuery.data?.running}
              onClick={() => createBackupMutation.mutate()}
            >
              <DatabaseBackup size={14} />
              <span>
                {createBackupMutation.isPending || backupsQuery.data?.running
                  ? "Backing up..."
                  : "Backup Now"}
              </span>
            </Button>
          </div>

          {backupsQuery.data ? (
            <Inline gap="sm" wrap>
              <Badge tone="neutral">
                <HardDrive size={12} />
                <span>{backupsQuery.data.backupDir}</span>
              </Badge>
              <Badge tone="neutral">
                Media archive: {backupsQuery.data.mediaArchiveFiles} files (
                {formatBytes(backupsQuery.data.mediaArchiveBytes)})
              </Badge>
              <Badge tone="neutral">
                Last backup: {formatTimestamp(backupsQuery.data.lastBackupAt)}
              </Badge>
            </Inline>
          ) : null}

          {backupsQuery.data?.lastError ? (
            <div role="alert" {...stylex.props(styles.errorBanner)}>
              Last scheduled backup error: {backupsQuery.data.lastError}
            </div>
          ) : null}

          <p {...stylex.props(styles.sectionDesc)}>
            SQLite snapshots are captured online via SQLite&apos;s backup API and verified with{" "}
            <code>PRAGMA integrity_check</code> alongside an incremental media archive. To restore
            a snapshot, stop the server and run <code>pnpm backup:restore -- &lt;snapshot-id&gt;</code>.
          </p>

          {backupsQuery.isLoading ? (
            <div>Loading backup snapshots...</div>
          ) : !backupsQuery.data || backupsQuery.data.snapshots.length === 0 ? (
            <EmptyState
              icon={<DatabaseBackup size={22} />}
              title="No backup snapshots yet"
              description="Run a backup now or wait for the automatic scheduler to capture the first verified snapshot."
            />
          ) : (
            <div {...stylex.props(styles.list)}>
              {backupsQuery.data.snapshots.map((snapshot) => (
                <div key={snapshot.id} {...stylex.props(styles.row)}>
                  <div {...stylex.props(styles.rowMeta)}>
                    <Inline gap="sm" wrap>
                      <span {...stylex.props(styles.codeText)}>{snapshot.id}</span>
                      <Badge tone={snapshot.integrityOk ? "success" : "danger"}>
                        {snapshot.integrityOk ? "Integrity OK" : "Check Failed"}
                      </Badge>
                      <Badge tone="neutral">{snapshot.trigger}</Badge>
                      <Badge tone="neutral">{formatBytes(snapshot.dbBytes)}</Badge>
                    </Inline>
                    <div {...stylex.props(styles.datesText)}>
                      Created: {formatTimestamp(snapshot.createdAt)} · SHA-256:{" "}
                      {shortHash(snapshot.dbSha256, 12)} · Media synced:{" "}
                      {snapshot.mediaSyncedFiles} / {snapshot.mediaTotalFiles}
                    </div>
                  </div>

                  <Inline gap="xs">
                    <Button
                      type="button"
                      onClick={() => {
                        const anchor = document.createElement("a");
                        anchor.href = API_ROUTES.adminBackupDownload(snapshot.id);
                        anchor.download = `merak-${snapshot.id}.db`;
                        document.body.append(anchor);
                        anchor.click();
                        anchor.remove();
                      }}
                    >
                      <Download size={14} />
                      <span>Download .db</span>
                    </Button>
                    <Button
                      type="button"
                      data-variant="destructive"
                      aria-label={`Delete snapshot ${snapshot.id}`}
                      onClick={() => setDeleteBackupTarget(snapshot)}
                    >
                      <Trash2 size={14} />
                      <span>Delete</span>
                    </Button>
                  </Inline>
                </div>
              ))}
            </div>
          )}
        </Stack>
      </Card>

      <AlertDialog
        open={deleteBackupTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteBackupTarget(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>Delete Backup Snapshot</AlertDialogTitle>
          <AlertDialogDescription>
            {deleteBackupTarget
              ? `Delete snapshot "${deleteBackupTarget.id}"? The incremental media archive is preserved, but this point-in-time database snapshot will be removed.`
              : ""}
          </AlertDialogDescription>
          <Inline justify="end" gap="sm">
            <AlertDialogClose>
              <Button type="button">Cancel</Button>
            </AlertDialogClose>
            <Button
              type="button"
              data-variant="destructive"
              disabled={deleteBackupMutation.isPending}
              onClick={() => {
                if (deleteBackupTarget) {
                  deleteBackupMutation.mutate(deleteBackupTarget.id);
                }
              }}
            >
              {deleteBackupMutation.isPending ? "Deleting..." : "Delete"}
            </Button>
          </Inline>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
