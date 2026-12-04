import { AsyncLocalStorage } from "node:async_hooks";
import type { AssignableSpaceMemberRole } from "@merak/shared";

export interface SignupExecutionContext {
  isBootstrapAdmin: boolean;
  grantSpaceId: string | null;
  grantRole: AssignableSpaceMemberRole;
  inviteCodeId: string | null;
  inviteConsumed: boolean;
}

export const signupContextStorage = new AsyncLocalStorage<SignupExecutionContext>();
