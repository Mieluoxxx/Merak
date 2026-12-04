import { API_ROUTES } from "@merak/shared";
import { createAuthClient } from "better-auth/react";
import { API_BASE_URL } from "./runtime-config";

const baseURL = API_BASE_URL || (typeof window !== "undefined" ? window.location.origin : undefined);

export const authClient = createAuthClient({
  baseURL,
  basePath: API_ROUTES.authBase,
});

export type AuthSessionData = typeof authClient.$Infer.Session;

export const useSession = authClient.useSession;

export interface SignInEmailParams {
  email: string;
  password: string;
  rememberMe?: boolean;
}

export interface SignUpEmailParams {
  name: string;
  email: string;
  password: string;
  inviteCode?: string;
}

export function extractAuthError(error: unknown, fallback = "Authentication failed"): string {
  if (!error) return fallback;
  if (typeof error === "string") return error;
  if (typeof error === "object" && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return fallback;
}

export async function signInWithEmail(params: SignInEmailParams) {
  const result = await authClient.signIn.email({
    email: params.email,
    password: params.password,
    rememberMe: params.rememberMe ?? true,
  });
  if (result.error) {
    throw new Error(extractAuthError(result.error, "Failed to sign in"));
  }
  return result.data;
}

export async function signUpWithEmail(params: SignUpEmailParams) {
  const trimmedInvite = params.inviteCode?.trim();
  const result = await authClient.signUp.email(
    {
      name: params.name,
      email: params.email,
      password: params.password,
    },
    trimmedInvite
      ? {
          headers: {
            "X-Merak-Invite-Code": trimmedInvite,
          },
        }
      : undefined,
  );
  if (result.error) {
    throw new Error(extractAuthError(result.error, "Failed to create account"));
  }
  return result.data;
}

export async function signOut() {
  const result = await authClient.signOut();
  if (result.error) {
    throw new Error(extractAuthError(result.error, "Failed to sign out"));
  }
  return result.data;
}
