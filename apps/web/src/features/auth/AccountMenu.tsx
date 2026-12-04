import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
  toast,
} from "@merak/ui";
import { colors } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, LogOut, ShieldCheck } from "lucide-react";
import {
  extractAuthError,
  signOut,
  useSession,
} from "../../lib/auth-client.js";

export interface AccountMenuProps {
  isAdmin?: boolean;
  onOpenAdmin?: () => void;
  onSignedOut?: () => void;
}

const styles = stylex.create({
  trigger: {
    width: "100%",
    height: "32px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    paddingBlock: "4px",
    paddingInline: "8px",
    borderRadius: "7px",
    borderWidth: 0,
    borderStyle: "none",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.text,
    fontSize: "13.5px",
    fontWeight: 500,
    cursor: "pointer",
    transition: "background-color 150ms ease",
  },
  identity: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    minWidth: 0,
    overflow: "hidden",
  },
  avatar: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "22px",
    height: "22px",
    borderRadius: "5px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.accentSubtle,
    backgroundColor: colors.accentSubtle,
    color: colors.accent,
    fontSize: "10.5px",
    fontWeight: 600,
    letterSpacing: "0.02em",
    flexShrink: 0,
    overflow: "hidden",
  },
  avatarImg: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
  },
  userName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
    fontSize: "13.5px",
    fontWeight: 500,
    letterSpacing: "-0.01em",
    lineHeight: 1.3,
    color: colors.text,
  },
  triggerChevron: {
    color: colors.textSubtle,
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
  },
  menuAccountHeader: {
    paddingBlock: "6px",
    paddingInline: "10px",
    fontSize: "11.5px",
    lineHeight: 1.3,
    color: colors.textSubtle,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  menuContent: {
    minWidth: "min(228px, calc(100dvw - 32px))",
  },
});

export function AccountMenu({
  isAdmin = false,
  onOpenAdmin,
  onSignedOut,
}: AccountMenuProps) {
  const queryClient = useQueryClient();
  const session = useSession();

  const user = session.data?.user;
  const displayName = user?.name?.trim() || user?.email?.split("@")[0] || "Account";
  const initials = displayName.trim().slice(0, 2).toUpperCase() || "MK";

  const handleSignOut = async () => {
    try {
      await signOut();
      queryClient.clear();
      onSignedOut?.();
    } catch (err) {
      toast.error(extractAuthError(err, "Failed to sign out"));
    }
  };

  return (
    <Menu>
      <MenuTrigger aria-label="Account menu" {...stylex.props(styles.trigger)}>
        <span {...stylex.props(styles.identity)}>
          <span {...stylex.props(styles.avatar)}>
            {user?.image ? (
              <img src={user.image} alt="" {...stylex.props(styles.avatarImg)} />
            ) : (
              initials
            )}
          </span>
          <span {...stylex.props(styles.userName)}>{displayName}</span>
        </span>
        <span {...stylex.props(styles.triggerChevron)}>
          <ChevronDown size={14} />
        </span>
      </MenuTrigger>

      <MenuContent side="top" align="start" sideOffset={8} {...stylex.props(styles.menuContent)}>
        {user?.email ? (
          <>
            <div {...stylex.props(styles.menuAccountHeader)}>{user.email}</div>
            <MenuSeparator />
          </>
        ) : null}

        {isAdmin && onOpenAdmin ? (
          <MenuItem value="action:admin-access" onSelect={() => onOpenAdmin()}>
            <MenuItemIcon>
              <ShieldCheck size={14} />
            </MenuItemIcon>
            <span>Admin &amp; Backups</span>
          </MenuItem>
        ) : null}

        {user ? (
          <>
            {isAdmin && onOpenAdmin ? <MenuSeparator /> : null}
            <MenuItem
              value="action:sign-out"
              destructive
              onSelect={() => {
                void handleSignOut();
              }}
            >
              <MenuItemIcon>
                <LogOut size={14} />
              </MenuItemIcon>
              <span>Sign Out</span>
            </MenuItem>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}
