import { AsyncLocalStorage } from "node:async_hooks";

export interface SignupExecutionContext {
  isBootstrapAdmin: boolean;
  grantOrgId: string | null;
  grantRole: "member" | "admin";
  inviteCodeId: string | null;
  inviteConsumed: boolean;
}

export const signupContextStorage = new AsyncLocalStorage<SignupExecutionContext>();
