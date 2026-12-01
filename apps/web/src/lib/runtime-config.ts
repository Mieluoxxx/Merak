function normalizeBaseUrl(rawValue: string | undefined): string {
  const trimmed = rawValue?.trim() ?? "";
  return trimmed.replace(/\/+$/, "");
}

function normalizeWsUrlString(rawValue: string, defaultPath: string): string {
  const withWsProtocol = rawValue.replace(/^http(s?):\/\//i, "ws$1://");
  try {
    const parsed = new URL(withWsProtocol);
    if (!parsed.pathname || parsed.pathname === "/") {
      parsed.pathname = defaultPath.startsWith("/") ? defaultPath : `/${defaultPath}`;
    } else if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    }
    return parsed.toString();
  } catch {
    return withWsProtocol.replace(/\/+$/, "");
  }
}

const env = import.meta.env as Record<string, string | undefined> | undefined;

export const API_BASE_URL = normalizeBaseUrl(env?.VITE_API_BASE_URL);
export const EXPLICIT_WS_URL = normalizeBaseUrl(env?.VITE_WS_URL);

export function getApiOrigin(): string {
  if (API_BASE_URL) {
    try {
      return new URL(API_BASE_URL).origin;
    } catch {
      return API_BASE_URL;
    }
  }
  if (typeof window !== "undefined") {
    return window.location.origin;
  }
  return "http://localhost:3000";
}

export function resolveApiUrl(path: string): string {
  if (!path) return path;
  if (/^(https?:|ws:|wss:|data:|blob:|mailto:|tel:|#)/i.test(path) || path.startsWith("//")) {
    return path;
  }
  if (!API_BASE_URL) {
    return path;
  }
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export function resolveWsBaseUrl(
  pathOrUrl: string = "/ws",
  serverWsUrl?: string | null,
): string {
  if (/^(wss?:|https?:)\/\//i.test(pathOrUrl)) {
    return normalizeWsUrlString(pathOrUrl, "/ws");
  }

  const normalizedPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;

  if (serverWsUrl && /^(wss?:|https?:)\/\//i.test(serverWsUrl.trim())) {
    return normalizeWsUrlString(serverWsUrl.trim(), normalizedPath);
  }

  if (EXPLICIT_WS_URL) {
    return normalizeWsUrlString(EXPLICIT_WS_URL, normalizedPath);
  }

  if (API_BASE_URL) {
    const wsBase = API_BASE_URL.replace(/^http(s?):\/\//i, "ws$1://");
    return `${wsBase}${normalizedPath}`;
  }

  if (typeof window !== "undefined") {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}${normalizedPath}`;
  }

  return `ws://localhost:3000${normalizedPath}`;
}
