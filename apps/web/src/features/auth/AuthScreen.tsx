import type { PublicAuthConfigDto } from "@merak/shared";
import {
  Badge,
  Button,
  Card,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Inline,
  Input,
  Stack,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
} from "@merak/ui";
import { colors, font, radius, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Lock, ShieldCheck, Sparkles, Ticket } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import {
  extractAuthError,
  signInWithEmail,
  signUpWithEmail,
} from "../../lib/auth-client.js";
import { fetchPublicAuthConfig } from "../api/workspace-api.js";

export type AuthMode = "sign-in" | "sign-up";

export interface AuthScreenProps {
  defaultMode?: AuthMode;
  onAuthenticated?: () => void | Promise<void>;
}

const styles = stylex.create({
  page: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "100dvh",
    paddingTop: "max(16px, env(safe-area-inset-top, 0px))",
    paddingBottom: "max(16px, env(safe-area-inset-bottom, 0px))",
    paddingLeft: "max(16px, env(safe-area-inset-left, 0px))",
    paddingRight: "max(16px, env(safe-area-inset-right, 0px))",
    backgroundColor: colors.bgSubtle,
    color: colors.text,
    fontFamily: font.sans,
  },
  container: {
    width: "100%",
    maxWidth: "420px",
  },
  header: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    textAlign: "center",
    gap: space.xs,
    marginBottom: space.xl,
  },
  brandBadge: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "40px",
    height: "40px",
    borderRadius: radius.lg,
    backgroundColor: colors.accentSubtle,
    color: colors.accent,
    marginBottom: space.xs,
  },
  title: {
    margin: 0,
    fontSize: font.sizeXl,
    fontWeight: 600,
    letterSpacing: "-0.02em",
  },
  subtitle: {
    margin: 0,
    fontSize: font.sizeSm,
    color: colors.textMuted,
  },
  tabsRoot: {
    display: "flex",
    flexDirection: "column",
    gap: space.lg,
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
  },
  noticeBanner: {
    display: "flex",
    alignItems: "flex-start",
    gap: space.sm,
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.bgSubtle,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    color: colors.textMuted,
    fontSize: font.sizeSm,
    lineHeight: 1.45,
  },
  bootstrapBanner: {
    backgroundColor: colors.accentSubtle,
    borderColor: colors.accent,
    color: colors.text,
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
  submitButton: {
    width: "100%",
    justifyContent: "center",
  },
  footerNote: {
    margin: 0,
    fontSize: font.sizeXs,
    color: colors.textSubtle,
    textAlign: "center",
  },
  closedBox: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    textAlign: "center",
    gap: space.sm,
    paddingBlock: space.lg,
    paddingInline: space.md,
    color: colors.textMuted,
  },
  closedTitle: {
    margin: 0,
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
  },
  closedDesc: {
    margin: 0,
    fontSize: font.sizeSm,
    lineHeight: 1.5,
  },
});

function readInviteFromUrl(): string {
  if (typeof window === "undefined") return "";
  const params = new URLSearchParams(window.location.search);
  return params.get("invite")?.trim() ?? "";
}

function clearInviteFromUrl(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (url.searchParams.has("invite")) {
    url.searchParams.delete("invite");
    window.history.replaceState({}, "", url.toString());
  }
}

export function AuthScreen({ defaultMode = "sign-in", onAuthenticated }: AuthScreenProps) {
  const initialInvite = readInviteFromUrl();
  const [mode, setMode] = useState<AuthMode>(initialInvite ? "sign-up" : defaultMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState(initialInvite);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [authConfig, setAuthConfig] = useState<PublicAuthConfigDto | null>(null);

  useEffect(() => {
    let active = true;
    fetchPublicAuthConfig()
      .then((cfg) => {
        if (!active) return;
        setAuthConfig(cfg);
        if (cfg.bootstrapRequired && !initialInvite) {
          setMode("sign-up");
        }
      })
      .catch(() => {
        // Fallback gracefully if config probe fails; server still enforces policy.
      });
    return () => {
      active = false;
    };
  }, [initialInvite]);

  const registrationClosed = Boolean(
    authConfig && !authConfig.bootstrapRequired && authConfig.mode === "closed",
  );
  const inviteRequired = Boolean(
    authConfig && !authConfig.bootstrapRequired && authConfig.mode === "invite_only",
  );
  const isBootstrap = Boolean(authConfig?.bootstrapRequired);
  const showInviteField = !isBootstrap && !registrationClosed && (inviteRequired || Boolean(initialInvite));

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError("Email and password are required.");
      return;
    }

    if (mode === "sign-up") {
      if (registrationClosed) {
        setError("Registration is currently closed by the administrator.");
        return;
      }
      if (!name.trim()) {
        setError("Display name is required to create an account.");
        return;
      }
      if (password.length < 8) {
        setError("Password must be at least 8 characters long.");
        return;
      }
      if (inviteRequired && !inviteCode.trim()) {
        setError("An invite code is required to register.");
        return;
      }
    }

    setIsSubmitting(true);
    try {
      if (mode === "sign-in") {
        await signInWithEmail({ email: trimmedEmail, password });
      } else {
        await signUpWithEmail({
          name: name.trim(),
          email: trimmedEmail,
          password,
          inviteCode: inviteCode.trim() || undefined,
        });
        clearInviteFromUrl();
      }
      await onAuthenticated?.();
    } catch (err) {
      setError(extractAuthError(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div data-slot="merak-auth-screen" {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.container)}>
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.brandBadge)}>
            <Sparkles size={20} />
          </div>
          <h1 {...stylex.props(styles.title)}>Merak Workspace</h1>
          <p {...stylex.props(styles.subtitle)}>
            Human-agent collaborative knowledge base, whiteboards, and artifacts.
          </p>
        </div>

        <Card padding="lg" variant="elevated">
          <Tabs
            value={mode}
            onValueChange={(next) => {
              if (next === "sign-in" || next === "sign-up") {
                setMode(next);
                setError(null);
              }
            }}
            {...stylex.props(styles.tabsRoot)}
          >
            <TabsList>
              <TabsTab value="sign-in">Sign In</TabsTab>
              <TabsTab value="sign-up">
                <Inline gap="xs">
                  <span>Create Account</span>
                  {registrationClosed ? <Lock size={12} /> : null}
                </Inline>
              </TabsTab>
            </TabsList>

            <TabsPanel value="sign-in">
              <form onSubmit={handleSubmit} {...stylex.props(styles.form)} noValidate>
                <Stack gap="md">
                  <Field name="email">
                    <FieldLabel>Email</FieldLabel>
                    <Input
                      type="email"
                      autoComplete="email"
                      placeholder="you@company.com"
                      value={email}
                      onValueChange={(val) => setEmail(val)}
                      required
                    />
                    <FieldError />
                  </Field>

                  <Field name="password">
                    <FieldLabel>Password</FieldLabel>
                    <Input
                      type="password"
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      value={password}
                      onValueChange={(val) => setPassword(val)}
                      required
                    />
                    <FieldError />
                  </Field>

                  {error ? (
                    <div role="alert" {...stylex.props(styles.errorBanner)}>
                      {error}
                    </div>
                  ) : null}

                  <Button
                    type="submit"
                    data-variant="solid"
                    disabled={isSubmitting}
                    {...stylex.props(styles.submitButton)}
                  >
                    {isSubmitting ? "Signing in..." : "Sign In"}
                  </Button>
                </Stack>
              </form>
            </TabsPanel>

            <TabsPanel value="sign-up">
              {registrationClosed ? (
                <div {...stylex.props(styles.closedBox)}>
                  <Badge tone="neutral">
                    <Lock size={12} />
                    <span>Registration Closed</span>
                  </Badge>
                  <p {...stylex.props(styles.closedTitle)}>New sign-ups are disabled</p>
                  <p {...stylex.props(styles.closedDesc)}>
                    The administrator has closed public registration for this Merak instance.
                    Sign in with an existing account or ask the administrator to enable invite codes.
                  </p>
                  <Button type="button" onClick={() => setMode("sign-in")}>
                    Back to Sign In
                  </Button>
                </div>
              ) : (
                <form onSubmit={handleSubmit} {...stylex.props(styles.form)} noValidate>
                  <Stack gap="md">
                    {isBootstrap ? (
                      <div {...stylex.props(styles.noticeBanner, styles.bootstrapBanner)}>
                        <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: "2px" }} />
                        <span>
                          First-time setup: this account will automatically become the instance administrator.
                        </span>
                      </div>
                    ) : inviteRequired ? (
                      <div {...stylex.props(styles.noticeBanner)}>
                        <Ticket size={16} style={{ flexShrink: 0, marginTop: "2px" }} />
                        <span>
                          Invite-only mode is active. Enter an invite code from your administrator to register.
                        </span>
                      </div>
                    ) : null}

                    <Field name="name">
                      <FieldLabel>Name</FieldLabel>
                      <Input
                        type="text"
                        autoComplete="name"
                        placeholder="Ada Lovelace"
                        value={name}
                        onValueChange={(val) => setName(val)}
                        required
                      />
                      <FieldError />
                    </Field>

                    <Field name="email">
                      <FieldLabel>Email</FieldLabel>
                      <Input
                        type="email"
                        autoComplete="email"
                        placeholder="ada@merak.dev"
                        value={email}
                        onValueChange={(val) => setEmail(val)}
                        required
                      />
                      <FieldError />
                    </Field>

                    <Field name="password">
                      <FieldLabel>Password</FieldLabel>
                      <Input
                        type="password"
                        autoComplete="new-password"
                        placeholder="At least 8 characters"
                        value={password}
                        onValueChange={(val) => setPassword(val)}
                        required
                      />
                      <FieldError />
                    </Field>

                    {showInviteField ? (
                      <Field name="inviteCode">
                        <FieldLabel>
                          Invite Code{inviteRequired ? " *" : " (Optional)"}
                        </FieldLabel>
                        <Input
                          type="text"
                          placeholder="MRK-XXXX-XXXX"
                          value={inviteCode}
                          onValueChange={(val) => setInviteCode(val.toUpperCase())}
                          required={inviteRequired}
                        />
                        <FieldDescription>
                          {inviteRequired
                            ? "Ask your instance administrator for an invite code or registration link."
                            : "If you received a workspace invite code, enter it to join directly."}
                        </FieldDescription>
                        <FieldError />
                      </Field>
                    ) : null}

                    {error ? (
                      <div role="alert" {...stylex.props(styles.errorBanner)}>
                        {error}
                      </div>
                    ) : null}

                    <Button
                      type="submit"
                      data-variant="solid"
                      disabled={isSubmitting}
                      {...stylex.props(styles.submitButton)}
                    >
                      {isSubmitting ? "Creating account..." : "Create Account"}
                    </Button>

                    <Inline justify="center">
                      <p {...stylex.props(styles.footerNote)}>
                        A personal project is created automatically on sign-up.
                      </p>
                    </Inline>
                  </Stack>
                </form>
              )}
            </TabsPanel>
          </Tabs>
        </Card>
      </div>
    </div>
  );
}
