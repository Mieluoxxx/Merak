import {
  API_ROUTES,
  type BackupSnapshotDto,
  type InviteCodeDto,
  type InviteGrantRole,
  type RegistrationMode,
} from "@merak/shared";
import { resolveApiUrl } from "../../lib/runtime-config.js";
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
  DialogTitle,
  EmptyState,
  Field,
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
import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useIsMobile } from "../../lib/use-is-mobile.js";
import {
  createAdminBackup,
  createInviteCode,
  deleteAdminBackup,
  deleteInviteCode,
  fetchAdminBackups,
  fetchAdminSettings,
  fetchCurrentActor,
  fetchInviteCodes,
  fetchSpaces,
  formatBytes,
  shortHash,
  updateRegistrationMode,
  workspaceQueryKeys,
} from "../api/workspace-api.js";

const MOBILE_ADMIN_MEDIA = "@media (max-width: 639px)" as const;
const TINY_FORM_MEDIA = "@media (max-width: 359px)" as const;
const COARSE_POINTER_MEDIA = "@media (pointer: coarse)" as const;

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: {
      default: space.xl,
      [MOBILE_ADMIN_MEDIA]: space.lg,
    },
    maxWidth: "880px",
    width: "100%",
    marginInline: "auto",
    paddingBottom: space.lg,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    flexWrap: "wrap",
  },
  sectionBlock: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    paddingTop: {
      default: space.xl,
      [MOBILE_ADMIN_MEDIA]: space.lg,
    },
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
  headerText: {
    flex: "1 1 auto",
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: {
      default: font.sizeXl,
      [MOBILE_ADMIN_MEDIA]: font.sizeLg,
    },
    fontWeight: 600,
    letterSpacing: "-0.02em",
    textWrap: "balance",
  },
  primaryAction: {
    minHeight: "34px",
    width: "auto",
    justifyContent: "center",
    paddingInline: "12px",
    fontSize: font.sizeSm,
    borderRadius: radius.md,
    flexShrink: 0,
  },
  sectionTitleRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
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
    lineHeight: 1.55,
  },
  policySegmented: {
    width: "100%",
  },
  policyOptionLabel: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
    minWidth: 0,
  },
  policyOptionIcon: {
    display: {
      default: "inline-flex",
      [TINY_FORM_MEDIA]: "none",
    },
    alignItems: "center",
    flexShrink: 0,
  },
  revealBanner: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    paddingBlock: space.md,
    paddingInline: space.lg,
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.accent,
    backgroundColor: colors.accentSubtle,
  },
  codeBox: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    flexWrap: "wrap",
    paddingTop: space.xs,
    fontFamily: font.mono,
    fontSize: font.sizeXs,
    lineHeight: 1.5,
  },
  inviteUrlText: {
    flex: "1 1 min(220px, 100%)",
    minWidth: 0,
    overflowWrap: "anywhere",
    wordBreak: "break-word",
    color: colors.text,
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
    gap: {
      default: space.md,
      [MOBILE_ADMIN_MEDIA]: space.sm,
    },
    flexWrap: "wrap",
    paddingBlock: {
      default: space.md,
      [MOBILE_ADMIN_MEDIA]: space.sm,
    },
    paddingInline: {
      default: space.sm,
      [MOBILE_ADMIN_MEDIA]: "2px",
    },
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
    flex: "1 1 min(260px, 100%)",
  },
  rowActions: {
    width: "auto",
    flexShrink: 0,
    flexWrap: "wrap",
  },
  rowActionBtn: {
    flex: "0 0 auto",
    width: "auto",
    justifyContent: "center",
    minHeight: "32px",
    paddingInline: "10px",
    fontSize: font.sizeXs,
  },
  codeText: {
    fontFamily: font.mono,
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
    overflowWrap: "anywhere",
  },
  noteText: {
    fontSize: font.sizeSm,
    color: colors.textMuted,
    overflowWrap: "break-word",
  },
  datesText: {
    fontSize: font.sizeXs,
    lineHeight: 1.45,
    color: colors.textSubtle,
    overflowWrap: "break-word",
  },
  backupSummaryRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    flexWrap: "wrap",
    fontSize: font.sizeXs,
    color: colors.textMuted,
  },
  backupDetails: {
    paddingTop: space.xs,
  },
  backupDetailsSummary: {
    cursor: "pointer",
    fontSize: font.sizeXs,
    fontWeight: 500,
    color: colors.textSubtle,
    paddingBlock: "4px",
    userSelect: "none",
  },
  backupDetailsBody: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    marginTop: space.xs,
    paddingLeft: space.md,
    borderLeftWidth: "2px",
    borderLeftStyle: "solid",
    borderLeftColor: colors.borderSubtle,
  },
  backupMetaItem: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  backupMetaLabel: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    fontSize: "11px",
    fontWeight: 600,
    color: colors.textSubtle,
  },
  backupMetaValue: {
    fontSize: font.sizeXs,
    lineHeight: 1.45,
    color: colors.text,
    overflowWrap: "anywhere",
  },
  backupMetaMono: {
    fontFamily: font.mono,
  },
  dialogContent: {
    width: "min(440px, calc(100dvw - 24px))",
    maxWidth: "calc(100dvw - 24px)",
  },
  confirmDialogContent: {
    width: "min(420px, calc(100dvw - 24px))",
    maxWidth: "calc(100dvw - 24px)",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    marginTop: space.xs,
  },
  fieldset: {
    margin: 0,
    padding: 0,
    borderWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
  },
  legend: {
    padding: 0,
    fontSize: font.sizeSm,
    fontWeight: 500,
    color: colors.text,
  },
  radioCardStack: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  radioCard: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    paddingBlock: "10px",
    paddingInline: "12px",
    minHeight: "44px",
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": colors.textSubtle,
    },
    backgroundColor: {
      default: colors.bgSubtle,
      ":hover": colors.bgHover,
    },
    cursor: "pointer",
    transition: "background-color 140ms ease, border-color 140ms ease",
  },
  radioCardChecked: {
    borderColor: {
      default: colors.accent,
      ":hover": colors.accent,
    },
    backgroundColor: {
      default: colors.accentSubtle,
      ":hover": colors.accentSubtle,
    },
  },
  radioCardDisabled: {
    opacity: 0.5,
    cursor: "not-allowed",
  },
  nativeRadio: {
    margin: 0,
    width: "16px",
    height: "16px",
    flexShrink: 0,
    accentColor: colors.accent,
    cursor: "inherit",
  },
  radioCardBody: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.xs,
    flexWrap: "wrap",
    minWidth: 0,
    flex: "1 1 auto",
  },
  radioCardTitle: {
    fontSize: font.sizeSm,
    fontWeight: 500,
    lineHeight: 1.35,
    color: colors.text,
    overflowWrap: "break-word",
  },
  radioCardTag: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
  },
  pillGridTwo: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "6px",
  },
  expiryGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    gap: "6px",
  },
  expiryPill: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: {
      default: "38px",
      [COARSE_POINTER_MEDIA]: "44px",
    },
    paddingBlock: space.xs,
    paddingInline: space.xs,
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": colors.textSubtle,
    },
    backgroundColor: {
      default: colors.bgSubtle,
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    fontSize: font.sizeSm,
    fontWeight: 500,
    textAlign: "center",
    cursor: "pointer",
    userSelect: "none",
    transition: "background-color 140ms ease, border-color 140ms ease, color 140ms ease",
  },
  expiryPillChecked: {
    borderColor: {
      default: colors.accent,
      ":hover": colors.accent,
    },
    backgroundColor: {
      default: colors.accentSubtle,
      ":hover": colors.accentSubtle,
    },
    color: colors.text,
    fontWeight: 600,
  },
  visuallyHiddenInput: {
    position: "absolute",
    clipPath: "inset(50%)",
    overflow: "hidden",
    width: "1px",
    height: "1px",
    margin: "-1px",
    padding: 0,
    borderWidth: 0,
    whiteSpace: "nowrap",
  },
  dialogFooter: {
    marginTop: "4px",
    paddingTop: "14px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
    display: "flex",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: space.sm,
  },
  dialogFooterBtn: {
    justifyContent: "center",
    width: "auto",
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
  quietEmpty: {
    margin: 0,
    paddingBlock: space.sm,
    fontSize: font.sizeSm,
    color: colors.textSubtle,
  },
  mobileRoot: {
    display: "flex",
    flexDirection: "column",
    gap: space.xl,
    width: "100%",
    paddingInline: "6px",
    paddingTop: "2px",
    paddingBottom: space.xl,
  },
  mobileSection: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
  },
  mobileSectionDivider: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    paddingTop: space.xl,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
  mobileSectionHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
  },
  mobileEyebrow: {
    margin: 0,
    fontSize: "11px",
    fontWeight: 600,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: colors.textMuted,
  },
  mobileMutedMeta: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
  },
  mobileCompactAction: {
    minHeight: "30px",
    width: "auto",
    paddingInline: "10px",
    fontSize: font.sizeXs,
    borderRadius: radius.md,
    flexShrink: 0,
  },
  mobileBanner: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    paddingBlock: space.md,
    paddingInline: space.md,
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.accent,
    backgroundColor: colors.accentSubtle,
  },
  mobileBannerCode: {
    fontFamily: font.mono,
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
    letterSpacing: "0.02em",
  },
  mobileList: {
    display: "flex",
    flexDirection: "column",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
  mobileRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    paddingBlock: "12px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
  },
  mobileRowText: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    flex: "1 1 auto",
    minWidth: 0,
  },
  mobileRowPrimary: {
    display: "flex",
    alignItems: "baseline",
    gap: space.sm,
    minWidth: 0,
    flexWrap: "wrap",
  },
  mobileCode: {
    fontFamily: font.mono,
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
    overflowWrap: "anywhere",
  },
  mobileRowTitle: {
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
  },
  mobileRowSecondary: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
    lineHeight: 1.45,
    overflowWrap: "break-word",
  },
  mobileStatusOk: {
    fontSize: "11px",
    fontWeight: 600,
    color: colors.success,
    flexShrink: 0,
  },
  mobileStatusDanger: {
    fontSize: "11px",
    fontWeight: 600,
    color: colors.danger,
    flexShrink: 0,
  },
  mobileStatusMuted: {
    fontSize: "11px",
    fontWeight: 500,
    color: colors.textSubtle,
    flexShrink: 0,
  },
  mobileIconGroup: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
  },
  mobileIconBtn: {
    width: "36px",
    height: "36px",
    minHeight: "36px",
    paddingInline: 0,
    paddingBlock: 0,
    justifyContent: "center",
    color: colors.textMuted,
    flexShrink: 0,
  },
  mobileIconBtnDanger: {
    color: colors.danger,
  },
  mobileBackupHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
  },
  mobileBackupSummary: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    minWidth: 0,
  },
  mobileBackupValue: {
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
  },
});

const MODE_DESCRIPTIONS: Record<RegistrationMode, string> = {
  open: "Anyone can create an account.",
  invite_only: "New accounts require an invite code.",
  closed: "Public sign-up is disabled.",
};

const EXPIRY_OPTIONS: ReadonlyArray<{ label: string; value: string; hours: number | null }> = [
  { label: "24h", value: "24", hours: 24 },
  { label: "7d", value: "168", hours: 24 * 7 },
  { label: "30d", value: "720", hours: 24 * 30 },
  { label: "Never", value: "never", hours: null },
];

function formatShortTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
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

  const meQuery = useQuery({
    queryKey: workspaceQueryKeys.me(),
    queryFn: fetchCurrentActor,
  });
  const spacesQuery = useQuery({
    queryKey: workspaceQueryKeys.spaces(),
    queryFn: () => fetchSpaces(),
    enabled: meQuery.data?.isAdmin !== false,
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
  const [targetScope, setTargetScope] = useState<"personal" | "project">("personal");
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>("");
  const [grantRole, setGrantRole] = useState<InviteGrantRole>("editor");
  const [maxUses, setMaxUses] = useState("1");
  const [expiryChoice, setExpiryChoice] = useState("168");
  const [usesError, setUsesError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [latestCreated, setLatestCreated] = useState<InviteCodeDto | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InviteCodeDto | null>(null);
  const [deleteBackupTarget, setDeleteBackupTarget] = useState<BackupSnapshotDto | null>(null);
  const [mobileTab, setMobileTab] = useState<"access" | "backups">("access");

  const isMobile = useIsMobile();
  const formIdPrefix = useId();
  const maxUsesInputRef = useRef<HTMLInputElement | null>(null);

  const ownedSpaces = useMemo(
    () => (spacesQuery.data ?? []).filter((s) => s.myRole === "owner"),
    [spacesQuery.data],
  );
  const effectiveSpaceId =
    selectedSpaceId && ownedSpaces.some((s) => s.id === selectedSpaceId)
      ? selectedSpaceId
      : (ownedSpaces[0]?.id ?? "");
  const canGrantToProject = ownedSpaces.length > 0;
  const effectiveTargetScope = canGrantToProject ? targetScope : "personal";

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
      setUsesError(null);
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

  const validateMaxUses = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) return null;
    return parsed;
  };

  const handleCreateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setUsesError(null);

    const parsedUses = validateMaxUses(maxUses);
    if (parsedUses === null) {
      setUsesError("Enter a whole number between 1 and 1000.");
      maxUsesInputRef.current?.focus();
      return;
    }

    const expiryEntry = EXPIRY_OPTIONS.find((opt) => opt.value === expiryChoice);
    createMutation.mutate({
      note: note.trim() || null,
      maxUses: parsedUses,
      expiresInHours: expiryEntry?.hours ?? null,
      grantSpaceId:
        effectiveTargetScope === "project" && effectiveSpaceId ? effectiveSpaceId : null,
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
  const activeInviteCount = invites.filter((invite) => getInviteStatus(invite).active).length;

  const openCreateInviteDialog = () => {
    setFormError(null);
    setUsesError(null);
    setCreateOpen(true);
  };

  const handleRegistrationModeChange = (next: RegistrationMode | null) => {
    if (
      (next === "open" || next === "invite_only" || next === "closed") &&
      next !== currentMode &&
      !modeMutation.isPending
    ) {
      modeMutation.mutate(next);
    }
  };

  const handleDownloadSnapshot = (snapshot: BackupSnapshotDto) => {
    const anchor = document.createElement("a");
    anchor.href = resolveApiUrl(API_ROUTES.adminBackupDownload(snapshot.id));
    anchor.download = `merak-${snapshot.id}.db`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  };

  return (
    <div
      data-slot="merak-admin-access-panel"
      {...stylex.props(isMobile ? styles.mobileRoot : styles.root)}
    >
      {isMobile ? (
        <>
          <SegmentedControl<"access" | "backups">
            aria-label="Admin section"
            value={mobileTab}
            onValueChange={(next) => {
              if (next === "access" || next === "backups") {
                setMobileTab(next);
              }
            }}
            {...stylex.props(styles.policySegmented)}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="access">Access</SegmentedControlItem>
            <SegmentedControlItem value="backups">Backups</SegmentedControlItem>
          </SegmentedControl>

          {mobileTab === "access" ? (
            <>
              <section {...stylex.props(styles.mobileSection)}>
                <div {...stylex.props(styles.mobileSectionHeader)}>
                  <h3 {...stylex.props(styles.mobileEyebrow)}>Registration</h3>
                  {settings ? (
                    <span {...stylex.props(styles.mobileMutedMeta)}>
                      {settings.userCount} users
                    </span>
                  ) : null}
                </div>

                <SegmentedControl<RegistrationMode>
                  aria-label="Registration policy"
                  value={currentMode}
                  onValueChange={handleRegistrationModeChange}
                  {...stylex.props(styles.policySegmented)}
                >
                  <SegmentedControlIndicator />
                  <SegmentedControlItem value="open">Open</SegmentedControlItem>
                  <SegmentedControlItem value="invite_only">Invite Only</SegmentedControlItem>
                  <SegmentedControlItem value="closed">Closed</SegmentedControlItem>
                </SegmentedControl>

                <p {...stylex.props(styles.sectionDesc)}>{MODE_DESCRIPTIONS[currentMode]}</p>
              </section>

              <section {...stylex.props(styles.mobileSectionDivider)}>
                <div {...stylex.props(styles.mobileSectionHeader)}>
                  <h3 {...stylex.props(styles.mobileEyebrow)}>
                    Invite Codes{activeInviteCount > 0 ? ` · ${activeInviteCount}` : ""}
                  </h3>
                  <Button
                    type="button"
                    data-variant="solid"
                    data-compact-touch="true"
                    {...stylex.props(styles.mobileCompactAction)}
                    onClick={openCreateInviteDialog}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>New</span>
                  </Button>
                </div>

                {latestCreated ? (
                  <div {...stylex.props(styles.mobileBanner)}>
                    <div {...stylex.props(styles.mobileSectionHeader)}>
                      <strong>Invite Ready</strong>
                      <Button
                        type="button"
                        data-variant="ghost"
                        onClick={() => setLatestCreated(null)}
                      >
                        Dismiss
                      </Button>
                    </div>
                    <div {...stylex.props(styles.mobileBannerCode)}>{latestCreated.code}</div>
                    <Inline gap="xs" wrap>
                      <Button
                        type="button"
                        data-variant="solid"
                        data-compact-touch="true"
                        {...stylex.props(styles.rowActionBtn)}
                        onClick={() =>
                          void handleCopyText(
                            `latest-link:${latestCreated.id}`,
                            buildInviteLink(latestCreated.code),
                            "invite link",
                          )
                        }
                      >
                        {copiedId === `latest-link:${latestCreated.id}` ? (
                          <Check size={14} aria-hidden="true" />
                        ) : (
                          <Link2 size={14} aria-hidden="true" />
                        )}
                        <span>Copy Link</span>
                      </Button>
                      <Button
                        type="button"
                        data-compact-touch="true"
                        {...stylex.props(styles.rowActionBtn)}
                        onClick={() =>
                          void handleCopyText(
                            `latest-code:${latestCreated.id}`,
                            latestCreated.code,
                            "invite code",
                          )
                        }
                      >
                        {copiedId === `latest-code:${latestCreated.id}` ? (
                          <Check size={14} aria-hidden="true" />
                        ) : (
                          <Copy size={14} aria-hidden="true" />
                        )}
                        <span>Copy Code</span>
                      </Button>
                    </Inline>
                  </div>
                ) : null}

                {invitesQuery.isLoading ? (
                  <p {...stylex.props(styles.quietEmpty)}>Loading…</p>
                ) : invites.length === 0 ? (
                  <p {...stylex.props(styles.quietEmpty)}>No invite codes yet.</p>
                ) : (
                  <div {...stylex.props(styles.mobileList)}>
                    {invites.map((invite) => {
                      const status = getInviteStatus(invite);
                      const scopeText = invite.grantSpaceId
                        ? `${invite.grantSpaceName ?? "Project"} (${invite.grantRole})`
                        : "Account only";

                      return (
                        <div key={invite.id} {...stylex.props(styles.mobileRow)}>
                          <div {...stylex.props(styles.mobileRowText)}>
                            <div {...stylex.props(styles.mobileRowPrimary)}>
                              <span {...stylex.props(styles.mobileCode)}>{invite.code}</span>
                              <span
                                {...stylex.props(
                                  status.tone === "success"
                                    ? styles.mobileStatusOk
                                    : styles.mobileStatusMuted,
                                )}
                              >
                                {status.label}
                              </span>
                            </div>
                            <div {...stylex.props(styles.mobileRowSecondary)}>
                              {invite.usedCount}/{invite.maxUses} · {scopeText} · Exp{" "}
                              {formatShortTimestamp(invite.expiresAt)}
                              {invite.note ? ` · ${invite.note}` : ""}
                            </div>
                          </div>

                          <div {...stylex.props(styles.mobileIconGroup)}>
                            <Button
                              type="button"
                              data-variant="ghost"
                              data-compact-icon-touch="true"
                              aria-label={`Copy invite link for ${invite.code}`}
                              {...stylex.props(styles.mobileIconBtn)}
                              onClick={() =>
                                void handleCopyText(
                                  `link:${invite.id}`,
                                  buildInviteLink(invite.code),
                                  "invite link",
                                )
                              }
                            >
                              {copiedId === `link:${invite.id}` ? (
                                <Check size={15} aria-hidden="true" />
                              ) : (
                                <Link2 size={15} aria-hidden="true" />
                              )}
                            </Button>
                            <Button
                              type="button"
                              data-variant="ghost"
                              data-compact-icon-touch="true"
                              aria-label={`Copy invite code ${invite.code}`}
                              {...stylex.props(styles.mobileIconBtn)}
                              onClick={() =>
                                void handleCopyText(
                                  `code:${invite.id}`,
                                  invite.code,
                                  "invite code",
                                )
                              }
                            >
                              {copiedId === `code:${invite.id}` ? (
                                <Check size={15} aria-hidden="true" />
                              ) : (
                                <Copy size={15} aria-hidden="true" />
                              )}
                            </Button>
                            <Button
                              type="button"
                              data-variant="ghost"
                              data-compact-icon-touch="true"
                              aria-label={`Delete invite ${invite.code}`}
                              {...stylex.props(styles.mobileIconBtn, styles.mobileIconBtnDanger)}
                              onClick={() => setDeleteTarget(invite)}
                            >
                              <Trash2 size={15} aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          ) : (
            <section {...stylex.props(styles.mobileSection)}>
              <div {...stylex.props(styles.mobileBackupHead)}>
                <div {...stylex.props(styles.mobileBackupSummary)}>
                  <h3 {...stylex.props(styles.mobileEyebrow)}>Backups</h3>
                  {backupsQuery.data ? (
                    <>
                      <span {...stylex.props(styles.mobileBackupValue)}>
                        {backupsQuery.data.managedMode
                          ? `Managed (${backupsQuery.data.dbProvider} · ${backupsQuery.data.storageProvider})`
                          : backupsQuery.data.enabled
                            ? `Auto every ${backupsQuery.data.intervalHours}h`
                            : "Manual only"}
                      </span>
                      <span {...stylex.props(styles.mobileRowSecondary)}>
                        {backupsQuery.data.mediaArchiveFiles} media (
                        {formatBytes(backupsQuery.data.mediaArchiveBytes)})
                      </span>
                    </>
                  ) : null}
                </div>

                {!backupsQuery.data?.managedMode ? (
                  <Button
                    type="button"
                    data-variant="solid"
                    data-compact-touch="true"
                    disabled={createBackupMutation.isPending || backupsQuery.data?.running}
                    {...stylex.props(styles.mobileCompactAction)}
                    onClick={() => createBackupMutation.mutate()}
                  >
                    <DatabaseBackup size={14} aria-hidden="true" />
                    <span>
                      {createBackupMutation.isPending || backupsQuery.data?.running
                        ? "Backing up..."
                        : "Backup Now"}
                    </span>
                  </Button>
                ) : null}
              </div>

              {backupsQuery.data?.lastError ? (
                <div role="alert" {...stylex.props(styles.errorBanner)}>
                  Last backup error: {backupsQuery.data.lastError}
                </div>
              ) : null}

              {backupsQuery.isLoading ? (
                <p {...stylex.props(styles.quietEmpty)}>Loading…</p>
              ) : backupsQuery.data?.managedMode && backupsQuery.data.snapshots.length === 0 ? (
                <p {...stylex.props(styles.quietEmpty)}>
                  Backups are managed by your external {backupsQuery.data.dbProvider} database and{" "}
                  {backupsQuery.data.storageProvider} storage provider.
                </p>
              ) : !backupsQuery.data || backupsQuery.data.snapshots.length === 0 ? (
                <p {...stylex.props(styles.quietEmpty)}>No snapshots yet.</p>
              ) : (
                <div {...stylex.props(styles.mobileList)}>
                  {backupsQuery.data.snapshots.map((snapshot) => (
                    <div key={snapshot.id} {...stylex.props(styles.mobileRow)}>
                      <div {...stylex.props(styles.mobileRowText)}>
                        <div {...stylex.props(styles.mobileRowPrimary)}>
                          <span {...stylex.props(styles.mobileRowTitle)}>
                            {formatShortTimestamp(snapshot.createdAt)}
                          </span>
                          <span
                            {...stylex.props(
                              snapshot.integrityOk
                                ? styles.mobileStatusOk
                                : styles.mobileStatusDanger,
                            )}
                          >
                            {snapshot.integrityOk ? "OK" : "Failed"}
                          </span>
                        </div>
                        <div {...stylex.props(styles.mobileRowSecondary)}>
                          {snapshot.trigger} · {formatBytes(snapshot.dbBytes)} ·{" "}
                          {shortHash(snapshot.dbSha256, 8)}
                        </div>
                      </div>

                      <div {...stylex.props(styles.mobileIconGroup)}>
                        <Button
                          type="button"
                          data-variant="ghost"
                          data-compact-icon-touch="true"
                          aria-label={`Download snapshot ${snapshot.id}`}
                          {...stylex.props(styles.mobileIconBtn)}
                          onClick={() => handleDownloadSnapshot(snapshot)}
                        >
                          <Download size={15} aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          data-variant="ghost"
                          data-compact-icon-touch="true"
                          aria-label={`Delete snapshot ${snapshot.id}`}
                          {...stylex.props(styles.mobileIconBtn, styles.mobileIconBtnDanger)}
                          onClick={() => setDeleteBackupTarget(snapshot)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {backupsQuery.data ? (
                <details {...stylex.props(styles.backupDetails)}>
                  <summary {...stylex.props(styles.backupDetailsSummary)}>
                    Storage &amp; restore command
                  </summary>
                  <div {...stylex.props(styles.backupDetailsBody)}>
                    <div {...stylex.props(styles.backupMetaItem)}>
                      <span {...stylex.props(styles.backupMetaLabel)}>
                        <HardDrive size={12} aria-hidden="true" />
                        <span>Directory</span>
                      </span>
                      <span {...stylex.props(styles.backupMetaValue, styles.backupMetaMono)}>
                        {backupsQuery.data.backupDir}
                      </span>
                    </div>
                    <div {...stylex.props(styles.backupMetaItem)}>
                      <span {...stylex.props(styles.backupMetaLabel)}>Restore</span>
                      <code {...stylex.props(styles.backupMetaValue, styles.backupMetaMono)}>
                        pnpm backup:restore -- &lt;snapshot-id&gt;
                      </code>
                    </div>
                  </div>
                </details>
              ) : null}
            </section>
          )}
        </>
      ) : (
        <>
          <div {...stylex.props(styles.header)}>
            <div {...stylex.props(styles.headerText)}>
              <h2 {...stylex.props(styles.title)}>Admin &amp; Backups</h2>
            </div>

            <Button
              type="button"
              data-variant="solid"
              data-compact-touch="true"
              {...stylex.props(styles.primaryAction)}
              onClick={openCreateInviteDialog}
            >
              <Plus size={15} aria-hidden="true" />
              <span>New Invite</span>
            </Button>
          </div>

          <section {...stylex.props(styles.sectionBlock)}>
            <div {...stylex.props(styles.sectionTitleRow)}>
              <Inline gap="sm" wrap>
                <ShieldCheck size={17} aria-hidden="true" />
                <h3 {...stylex.props(styles.sectionTitle)}>Registration</h3>
              </Inline>

              {settings ? (
                <Badge tone="neutral">{settings.userCount} users</Badge>
              ) : null}
            </div>

            <SegmentedControl<RegistrationMode>
              aria-label="Registration policy"
              value={currentMode}
              onValueChange={handleRegistrationModeChange}
              {...stylex.props(styles.policySegmented)}
            >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="open">
            <span {...stylex.props(styles.policyOptionLabel)}>
              <span {...stylex.props(styles.policyOptionIcon)} aria-hidden="true">
                <Unlock size={13} />
              </span>
              <span>Open</span>
            </span>
          </SegmentedControlItem>
          <SegmentedControlItem value="invite_only">
            <span {...stylex.props(styles.policyOptionLabel)}>
              <span {...stylex.props(styles.policyOptionIcon)} aria-hidden="true">
                <Ticket size={13} />
              </span>
              <span>Invite Only</span>
            </span>
          </SegmentedControlItem>
          <SegmentedControlItem value="closed">
            <span {...stylex.props(styles.policyOptionLabel)}>
              <span {...stylex.props(styles.policyOptionIcon)} aria-hidden="true">
                <Lock size={13} />
              </span>
              <span>Closed</span>
            </span>
          </SegmentedControlItem>
        </SegmentedControl>

        <p {...stylex.props(styles.sectionDesc)}>{MODE_DESCRIPTIONS[currentMode]}</p>
      </section>

      {latestCreated ? (
        <div {...stylex.props(styles.revealBanner)}>
          <div {...stylex.props(styles.sectionTitleRow)}>
            <Inline gap="xs" wrap>
              <Ticket size={15} aria-hidden="true" />
              <strong>Invite Ready</strong>
              {latestCreated.note ? <span>· {latestCreated.note}</span> : null}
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
            <span {...stylex.props(styles.inviteUrlText)}>
              {buildInviteLink(latestCreated.code)}
            </span>
            <Inline gap="xs" wrap xstyle={styles.rowActions}>
              <Button
                type="button"
                data-compact-touch="true"
                {...stylex.props(styles.rowActionBtn)}
                onClick={() =>
                  void handleCopyText(
                    `latest-code:${latestCreated.id}`,
                    latestCreated.code,
                    "invite code",
                  )
                }
              >
                {copiedId === `latest-code:${latestCreated.id}` ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                <span>{latestCreated.code}</span>
              </Button>
              <Button
                type="button"
                data-variant="solid"
                data-compact-touch="true"
                {...stylex.props(styles.rowActionBtn)}
                onClick={() =>
                  void handleCopyText(
                    `latest-link:${latestCreated.id}`,
                    buildInviteLink(latestCreated.code),
                    "invite link",
                  )
                }
              >
                {copiedId === `latest-link:${latestCreated.id}` ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Link2 size={14} aria-hidden="true" />
                )}
                <span>Copy Link</span>
              </Button>
            </Inline>
          </div>
        </div>
      ) : null}

      <section {...stylex.props(styles.sectionBlock)}>
        <div {...stylex.props(styles.sectionTitleRow)}>
          <Inline gap="sm" wrap>
            <Ticket size={17} aria-hidden="true" />
            <h3 {...stylex.props(styles.sectionTitle)}>Invite Codes</h3>
          </Inline>
          {invites.length > 0 ? (
            <Badge tone={activeInviteCount > 0 ? "success" : "neutral"}>
              {activeInviteCount} active
            </Badge>
          ) : null}
        </div>

        {invitesQuery.isLoading ? (
          <p {...stylex.props(styles.quietEmpty)}>Loading…</p>
        ) : invites.length === 0 ? (
          <p {...stylex.props(styles.quietEmpty)}>No invite codes yet.</p>
        ) : (
          <div {...stylex.props(styles.list)}>
            {invites.map((invite) => {
              const status = getInviteStatus(invite);
              const scopeText = invite.grantSpaceId
                ? `${invite.grantSpaceName ?? "Project"} (${invite.grantRole})`
                : "Account registration only";

              return (
                <div key={invite.id} {...stylex.props(styles.row)}>
                  <div {...stylex.props(styles.rowMeta)}>
                    <Inline gap="sm" wrap>
                      <span {...stylex.props(styles.codeText)}>{invite.code}</span>
                      <Badge tone={status.tone}>{status.label}</Badge>
                      <Badge tone="neutral">
                        {invite.usedCount}/{invite.maxUses}
                      </Badge>
                    </Inline>
                    {invite.note ? (
                      <div {...stylex.props(styles.noteText)}>{invite.note}</div>
                    ) : null}
                    <div {...stylex.props(styles.datesText)}>
                      {scopeText} · Expires {formatShortTimestamp(invite.expiresAt)}
                    </div>
                  </div>

                  <Inline gap="xs" wrap xstyle={styles.rowActions}>
                    <Button
                      type="button"
                      data-compact-touch="true"
                      {...stylex.props(styles.rowActionBtn)}
                      onClick={() =>
                        void handleCopyText(
                          `code:${invite.id}`,
                          invite.code,
                          "invite code",
                        )
                      }
                    >
                      {copiedId === `code:${invite.id}` ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Copy size={14} aria-hidden="true" />
                      )}
                      <span>Code</span>
                    </Button>
                    <Button
                      type="button"
                      data-compact-touch="true"
                      {...stylex.props(styles.rowActionBtn)}
                      onClick={() =>
                        void handleCopyText(
                          `link:${invite.id}`,
                          buildInviteLink(invite.code),
                          "invite link",
                        )
                      }
                    >
                      {copiedId === `link:${invite.id}` ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Link2 size={14} aria-hidden="true" />
                      )}
                      <span>Link</span>
                    </Button>
                    <Button
                      type="button"
                      data-variant="destructive"
                      data-compact-touch="true"
                      aria-label={`Delete invite ${invite.code}`}
                      {...stylex.props(styles.rowActionBtn)}
                      onClick={() => setDeleteTarget(invite)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>Delete</span>
                    </Button>
                  </Inline>
                </div>
              );
            })}
          </div>
        )}
      </section>
        </>
      )}

      <Dialog
        open={createOpen}
        onOpenChange={(nextOpen) => {
          setCreateOpen(nextOpen);
          if (!nextOpen) {
            setUsesError(null);
            setFormError(null);
          }
        }}
      >
        <DialogBackdrop />
        <DialogContent {...stylex.props(styles.dialogContent)}>
          <DialogTitle>New Invite Code</DialogTitle>

          <form onSubmit={handleCreateSubmit} {...stylex.props(styles.form)} noValidate>
            <Stack gap="md">
              <Field name="invite-note">
                <FieldLabel>Note</FieldLabel>
                <Input
                  type="text"
                  placeholder="Optional (e.g. Alex / design review)"
                  maxLength={120}
                  enterKeyHint="next"
                  value={note}
                  onValueChange={(val) => setNote(val)}
                />
              </Field>

              <fieldset {...stylex.props(styles.fieldset)}>
                <legend {...stylex.props(styles.legend)}>Destination</legend>
                <div {...stylex.props(styles.radioCardStack)}>
                  <label
                    data-merak-radio-card="true"
                    {...stylex.props(
                      styles.radioCard,
                      effectiveTargetScope === "personal" && styles.radioCardChecked,
                    )}
                  >
                    <input
                      type="radio"
                      name={`${formIdPrefix}-destination`}
                      value="personal"
                      checked={effectiveTargetScope === "personal"}
                      onChange={() => setTargetScope("personal")}
                      {...stylex.props(styles.nativeRadio)}
                    />
                    <span {...stylex.props(styles.radioCardBody)}>
                      <span {...stylex.props(styles.radioCardTitle)}>
                        Account Registration Only
                      </span>
                    </span>
                  </label>

                  <label
                    data-merak-radio-card="true"
                    {...stylex.props(
                      styles.radioCard,
                      effectiveTargetScope === "project" && styles.radioCardChecked,
                      !canGrantToProject && styles.radioCardDisabled,
                    )}
                  >
                    <input
                      type="radio"
                      name={`${formIdPrefix}-destination`}
                      value="project"
                      checked={effectiveTargetScope === "project"}
                      disabled={!canGrantToProject}
                      onChange={() => {
                        if (canGrantToProject) setTargetScope("project");
                      }}
                      {...stylex.props(styles.nativeRadio)}
                    />
                    <span {...stylex.props(styles.radioCardBody)}>
                      <span {...stylex.props(styles.radioCardTitle)}>
                        Also Join a Project
                      </span>
                    </span>
                  </label>
                </div>
              </fieldset>

              {effectiveTargetScope === "project" && canGrantToProject ? (
                <>
                  <Field name="invite-space">
                    <FieldLabel>Project</FieldLabel>
                    <select
                      value={effectiveSpaceId}
                      onChange={(e) => setSelectedSpaceId(e.target.value)}
                      style={{
                        width: "100%",
                        height: "36px",
                        paddingInline: "10px",
                        borderRadius: "8px",
                        border: "1px solid var(--merak-border, #d4d4d8)",
                        background: "var(--merak-bg, transparent)",
                        color: "inherit",
                        fontSize: "14px",
                      }}
                    >
                      {ownedSpaces.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.visibility})
                        </option>
                      ))}
                    </select>
                  </Field>

                  <fieldset {...stylex.props(styles.fieldset)}>
                    <legend {...stylex.props(styles.legend)}>Project Role</legend>
                    <div {...stylex.props(styles.pillGridTwo)}>
                      {(
                        [
                          { value: "editor", label: "Editor" },
                          { value: "viewer", label: "Viewer" },
                        ] as const
                      ).map((opt) => {
                        const checked = grantRole === opt.value;
                        return (
                          <label
                            key={opt.value}
                            data-merak-radio-card="true"
                            {...stylex.props(
                              styles.expiryPill,
                              checked && styles.expiryPillChecked,
                            )}
                          >
                            <input
                              type="radio"
                              name={`${formIdPrefix}-role`}
                              value={opt.value}
                              checked={checked}
                              onChange={() => setGrantRole(opt.value)}
                              {...stylex.props(styles.visuallyHiddenInput)}
                            />
                            <span>{opt.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                </>
              ) : null}

              <Field name="invite-uses">
                <FieldLabel>Max Uses</FieldLabel>
                <Input
                  ref={maxUsesInputRef}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  enterKeyHint="done"
                  placeholder="1–1000"
                  aria-invalid={Boolean(usesError)}
                  aria-describedby={usesError ? `${formIdPrefix}-uses-error` : undefined}
                  value={maxUses}
                  onValueChange={(val) => {
                    setMaxUses(val);
                    if (usesError && validateMaxUses(val) !== null) {
                      setUsesError(null);
                    }
                  }}
                  onBlur={() => {
                    if (maxUses.trim().length > 0 && validateMaxUses(maxUses) === null) {
                      setUsesError("Enter a whole number between 1 and 1000.");
                    }
                  }}
                />
                {usesError ? (
                  <div
                    id={`${formIdPrefix}-uses-error`}
                    role="alert"
                    {...stylex.props(styles.errorBanner)}
                  >
                    {usesError}
                  </div>
                ) : null}
              </Field>

              <fieldset {...stylex.props(styles.fieldset)}>
                <legend {...stylex.props(styles.legend)}>Expires</legend>
                <div {...stylex.props(styles.expiryGrid)}>
                  {EXPIRY_OPTIONS.map((opt) => {
                    const checked = expiryChoice === opt.value;
                    return (
                      <label
                        key={opt.value}
                        data-merak-radio-card="true"
                        {...stylex.props(
                          styles.expiryPill,
                          checked && styles.expiryPillChecked,
                        )}
                      >
                        <input
                          type="radio"
                          name={`${formIdPrefix}-expiry`}
                          value={opt.value}
                          checked={checked}
                          onChange={() => setExpiryChoice(opt.value)}
                          {...stylex.props(styles.visuallyHiddenInput)}
                        />
                        <span>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {formError ? (
                <div role="alert" {...stylex.props(styles.errorBanner)}>
                  {formError}
                </div>
              ) : null}

              <div {...stylex.props(styles.dialogFooter)}>
                <DialogClose
                  disabled={createMutation.isPending}
                  {...stylex.props(styles.dialogFooterBtn)}
                >
                  Cancel
                </DialogClose>
                <Button
                  type="submit"
                  data-variant="solid"
                  disabled={createMutation.isPending}
                  {...stylex.props(styles.dialogFooterBtn)}
                >
                  {createMutation.isPending ? "Creating..." : "Create Invite"}
                </Button>
              </div>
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
        <AlertDialogContent {...stylex.props(styles.confirmDialogContent)}>
          <AlertDialogTitle>Delete Invite Code</AlertDialogTitle>
          <AlertDialogDescription>
            {deleteTarget
              ? `Delete "${deleteTarget.code}"? Unused links with this code will stop working.`
              : ""}
          </AlertDialogDescription>
          <div {...stylex.props(styles.dialogFooter)}>
            <AlertDialogClose
              autoFocus
              disabled={deleteMutation.isPending}
              {...stylex.props(styles.dialogFooterBtn)}
            >
              Cancel
            </AlertDialogClose>
            <Button
              type="button"
              data-variant="destructive"
              disabled={deleteMutation.isPending}
              {...stylex.props(styles.dialogFooterBtn)}
              onClick={() => {
                if (deleteTarget) {
                  deleteMutation.mutate(deleteTarget.id);
                }
              }}
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete"}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      {!isMobile ? (
        <section {...stylex.props(styles.sectionBlock)}>
          <div {...stylex.props(styles.sectionTitleRow)}>
            <Inline gap="sm" wrap>
              <DatabaseBackup size={17} aria-hidden="true" />
              <h3 {...stylex.props(styles.sectionTitle)}>Backups</h3>
              {backupsQuery.data ? (
                <Badge
                  tone={
                    backupsQuery.data.managedMode || backupsQuery.data.enabled
                      ? "success"
                      : "neutral"
                  }
                >
                  {backupsQuery.data.managedMode
                    ? `Managed (${backupsQuery.data.dbProvider} · ${backupsQuery.data.storageProvider})`
                    : backupsQuery.data.enabled
                      ? `Every ${backupsQuery.data.intervalHours}h`
                      : "Manual only"}
                </Badge>
              ) : null}
            </Inline>

            {!backupsQuery.data?.managedMode ? (
              <Button
                type="button"
                data-variant="solid"
                data-compact-touch="true"
                disabled={createBackupMutation.isPending || backupsQuery.data?.running}
                {...stylex.props(styles.primaryAction)}
                onClick={() => createBackupMutation.mutate()}
              >
                <DatabaseBackup size={14} aria-hidden="true" />
                <span>
                  {createBackupMutation.isPending || backupsQuery.data?.running
                    ? "Backing up..."
                    : "Backup Now"}
                </span>
              </Button>
            ) : null}
          </div>

          {backupsQuery.data ? (
            <div {...stylex.props(styles.backupSummaryRow)}>
              <span>
                {backupsQuery.data.managedMode
                  ? `Database: ${backupsQuery.data.dbProvider} · Storage: ${backupsQuery.data.storageProvider}`
                  : `Last backup: ${formatShortTimestamp(backupsQuery.data.lastBackupAt)}`}{" "}
                · {backupsQuery.data.mediaArchiveFiles} media files (
                {formatBytes(backupsQuery.data.mediaArchiveBytes)})
              </span>
            </div>
          ) : null}

          {backupsQuery.data?.lastError ? (
            <div role="alert" {...stylex.props(styles.errorBanner)}>
              Last backup error: {backupsQuery.data.lastError}
            </div>
          ) : null}

          {backupsQuery.isLoading ? (
            <p {...stylex.props(styles.quietEmpty)}>Loading…</p>
          ) : backupsQuery.data?.managedMode && backupsQuery.data.snapshots.length === 0 ? (
            <p {...stylex.props(styles.quietEmpty)}>
              Backups are managed by your external {backupsQuery.data.dbProvider} database and{" "}
              {backupsQuery.data.storageProvider} storage provider.
            </p>
          ) : !backupsQuery.data || backupsQuery.data.snapshots.length === 0 ? (
            <p {...stylex.props(styles.quietEmpty)}>No snapshots yet.</p>
          ) : (
            <div {...stylex.props(styles.list)}>
              {backupsQuery.data.snapshots.map((snapshot) => (
                <div key={snapshot.id} {...stylex.props(styles.row)}>
                  <div {...stylex.props(styles.rowMeta)}>
                    <Inline gap="sm" wrap>
                      <span {...stylex.props(styles.codeText)}>{snapshot.id}</span>
                      <Badge tone={snapshot.integrityOk ? "success" : "danger"}>
                        {snapshot.integrityOk ? "OK" : "Failed"}
                      </Badge>
                      <Badge tone="neutral">{formatBytes(snapshot.dbBytes)}</Badge>
                    </Inline>
                    <div {...stylex.props(styles.datesText)}>
                      {formatShortTimestamp(snapshot.createdAt)} · {snapshot.trigger} ·{" "}
                      {shortHash(snapshot.dbSha256, 8)}
                    </div>
                  </div>

                  <Inline gap="xs" wrap xstyle={styles.rowActions}>
                    <Button
                      type="button"
                      data-compact-touch="true"
                      {...stylex.props(styles.rowActionBtn)}
                      onClick={() => handleDownloadSnapshot(snapshot)}
                    >
                      <Download size={14} aria-hidden="true" />
                      <span>Download</span>
                    </Button>
                    <Button
                      type="button"
                      data-variant="destructive"
                      data-compact-touch="true"
                      aria-label={`Delete snapshot ${snapshot.id}`}
                      {...stylex.props(styles.rowActionBtn)}
                      onClick={() => setDeleteBackupTarget(snapshot)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>Delete</span>
                    </Button>
                  </Inline>
                </div>
              ))}
            </div>
          )}

          {backupsQuery.data ? (
            <details {...stylex.props(styles.backupDetails)}>
              <summary {...stylex.props(styles.backupDetailsSummary)}>
                Storage &amp; restore command
              </summary>
              <div {...stylex.props(styles.backupDetailsBody)}>
                <div {...stylex.props(styles.backupMetaItem)}>
                  <span {...stylex.props(styles.backupMetaLabel)}>
                    <HardDrive size={12} aria-hidden="true" />
                    <span>Directory</span>
                  </span>
                  <span {...stylex.props(styles.backupMetaValue, styles.backupMetaMono)}>
                    {backupsQuery.data.backupDir}
                  </span>
                </div>
                <div {...stylex.props(styles.backupMetaItem)}>
                  <span {...stylex.props(styles.backupMetaLabel)}>Restore</span>
                  <code {...stylex.props(styles.backupMetaValue, styles.backupMetaMono)}>
                    pnpm backup:restore -- &lt;snapshot-id&gt;
                  </code>
                </div>
              </div>
            </details>
          ) : null}
        </section>
      ) : null}

      <AlertDialog
        open={deleteBackupTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteBackupTarget(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent {...stylex.props(styles.confirmDialogContent)}>
          <AlertDialogTitle>Delete Snapshot</AlertDialogTitle>
          <AlertDialogDescription>
            {deleteBackupTarget
              ? `Remove snapshot "${deleteBackupTarget.id}"? Media files are kept.`
              : ""}
          </AlertDialogDescription>
          <div {...stylex.props(styles.dialogFooter)}>
            <AlertDialogClose
              autoFocus
              disabled={deleteBackupMutation.isPending}
              {...stylex.props(styles.dialogFooterBtn)}
            >
              Cancel
            </AlertDialogClose>
            <Button
              type="button"
              data-variant="destructive"
              disabled={deleteBackupMutation.isPending}
              {...stylex.props(styles.dialogFooterBtn)}
              onClick={() => {
                if (deleteBackupTarget) {
                  deleteBackupMutation.mutate(deleteBackupTarget.id);
                }
              }}
            >
              {deleteBackupMutation.isPending ? "Deleting..." : "Delete"}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
