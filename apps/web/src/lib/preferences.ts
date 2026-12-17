import type { ThemeMode } from "@merak/ui";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { WorkbenchView } from "../features/agent/bridge.js";

export const THEME_STORAGE_KEY = "merak:theme";
export const WORKSPACE_STATE_STORAGE_KEY = "merak:workspace-state";

const THEME_COLOR_OVERRIDE_ID = "merak-theme-color-override";
const THEME_COLOR_LIGHT = "#ffffff";
const THEME_COLOR_DARK = "#191919";

const VALID_WORKBENCH_VIEWS: ReadonlySet<WorkbenchView> = new Set<WorkbenchView>([
  "workspace",
  "gallery",
  "mcp-tokens",
  "admin",
]);

export interface PersistedWorkspaceState {
  activeView: WorkbenchView;
  activeSpaceId: string | null;
  selectedNodeId: string | null;
}

const DEFAULT_WORKSPACE_STATE: PersistedWorkspaceState = {
  activeView: "workspace",
  activeSpaceId: null,
  selectedNodeId: null,
};

export function parseThemeMode(raw: string | null | undefined): ThemeMode {
  if (raw === "light" || raw === "dark") {
    return raw;
  }
  return "system";
}

export function readStoredTheme(): ThemeMode {
  if (typeof window === "undefined") return "system";
  try {
    return parseThemeMode(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function writeStoredTheme(mode: ThemeMode): void {
  if (typeof window === "undefined") return;
  try {
    if (mode === "system") {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

function splitClasses(className?: string): string[] {
  return className ? className.split(/\s+/).filter(Boolean) : [];
}

export function applyDocumentTheme(
  mode: ThemeMode,
  themeClasses?: { light?: string; dark?: string },
): void {
  if (typeof document === "undefined") return;

  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute("content", mode === "system" ? "light dark" : mode);
  }

  const existingThemeColor = document.getElementById(THEME_COLOR_OVERRIDE_ID);
  if (mode === "system") {
    existingThemeColor?.remove();
  } else {
    const tc =
      existingThemeColor instanceof HTMLMetaElement
        ? existingThemeColor
        : document.createElement("meta");
    tc.name = "theme-color";
    tc.id = THEME_COLOR_OVERRIDE_ID;
    tc.content = mode === "dark" ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
    if (!tc.isConnected) {
      document.head.appendChild(tc);
    }
  }

  const root = document.documentElement;
  if (mode === "system") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = mode;
  }

  if (themeClasses) {
    const lightClasses = splitClasses(themeClasses.light);
    const darkClasses = splitClasses(themeClasses.dark);
    if (lightClasses.length > 0) {
      root.classList.remove(...lightClasses);
    }
    if (darkClasses.length > 0) {
      root.classList.remove(...darkClasses);
    }
    if (mode === "light" && lightClasses.length > 0) {
      root.classList.add(...lightClasses);
    } else if (mode === "dark" && darkClasses.length > 0) {
      root.classList.add(...darkClasses);
    }
  }
}

function parseWorkbenchView(raw: unknown): WorkbenchView {
  if (typeof raw === "string" && VALID_WORKBENCH_VIEWS.has(raw as WorkbenchView)) {
    return raw as WorkbenchView;
  }
  return "workspace";
}

function parseNullableId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isModifiedClick(event: MouseEvent | ReactMouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

export function buildWorkspaceHref(state: Partial<PersistedWorkspaceState>): string {
  const params = new URLSearchParams();
  if (state.activeView && state.activeView !== "workspace") {
    params.set("view", state.activeView);
  }
  if (state.activeSpaceId) {
    params.set("space", state.activeSpaceId);
  }
  if (state.selectedNodeId) {
    params.set("node", state.selectedNodeId);
  }
  const query = params.toString();
  const basePath =
    typeof window !== "undefined" && window.location.pathname ? window.location.pathname : "/";
  return query ? `${basePath}?${query}` : basePath;
}

export function readWorkspaceStateFromUrl(): PersistedWorkspaceState {
  if (typeof window === "undefined") return DEFAULT_WORKSPACE_STATE;
  const params = new URLSearchParams(window.location.search);
  return {
    activeView: parseWorkbenchView(params.get("view")),
    activeSpaceId: parseNullableId(params.get("space")),
    selectedNodeId: parseNullableId(params.get("node")),
  };
}

export function readInitialWorkspaceState(): PersistedWorkspaceState {
  if (typeof window === "undefined") return DEFAULT_WORKSPACE_STATE;

  const params = new URLSearchParams(window.location.search);
  const hasUrlState = params.has("view") || params.has("space") || params.has("node");
  if (hasUrlState) {
    return readWorkspaceStateFromUrl();
  }

  try {
    const raw = window.localStorage.getItem(WORKSPACE_STATE_STORAGE_KEY);
    if (!raw) return DEFAULT_WORKSPACE_STATE;
    const parsed = JSON.parse(raw) as Partial<Record<keyof PersistedWorkspaceState, unknown>>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_WORKSPACE_STATE;
    return {
      activeView: parseWorkbenchView(parsed.activeView),
      activeSpaceId: parseNullableId(parsed.activeSpaceId),
      selectedNodeId: parseNullableId(parsed.selectedNodeId),
    };
  } catch {
    return DEFAULT_WORKSPACE_STATE;
  }
}

export function writeStoredWorkspaceState(state: PersistedWorkspaceState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WORKSPACE_STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

export function clearStoredWorkspaceState(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WORKSPACE_STATE_STORAGE_KEY);
  } catch {
    // Ignore storage access errors.
  }
}

export function syncWorkspaceStateToUrl(
  state: PersistedWorkspaceState,
  mode: "replace" | "push" = "replace",
): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);

  if (state.activeView !== "workspace") {
    url.searchParams.set("view", state.activeView);
  } else {
    url.searchParams.delete("view");
  }

  if (state.activeSpaceId) {
    url.searchParams.set("space", state.activeSpaceId);
  } else {
    url.searchParams.delete("space");
  }

  if (state.selectedNodeId) {
    url.searchParams.set("node", state.selectedNodeId);
  } else {
    url.searchParams.delete("node");
  }

  const nextUrl = url.toString();
  if (nextUrl !== window.location.href) {
    if (mode === "push") {
      window.history.pushState(null, "", nextUrl);
    } else {
      window.history.replaceState(null, "", nextUrl);
    }
  }
}

export function clearWorkspaceStateFromUrl(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of ["view", "space", "node"]) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (changed) {
    window.history.replaceState(null, "", url.toString());
  }
}
