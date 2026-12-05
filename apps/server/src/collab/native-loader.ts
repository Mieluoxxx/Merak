import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getNativeCollabAddon,
  registerNativeCollabAddon,
  type NativeCollabAddon,
} from "./yjs-codec.js";

export type CollabEngineMode = "auto" | "native" | "js";

export interface NativeCollabInitResult {
  engine: "native" | "js";
  info: string;
  path?: string;
}

const require = createRequire(import.meta.url);
let initializedResult: NativeCollabInitResult | null = null;

function resolveCandidateAddonPaths(): string[] {
  const filename = `merak-native-collab.${process.platform}-${process.arch}.node`;
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return [
    // Monorepo dev / built layout: apps/server/(src|dist)/collab -> repoRoot/native/collab/
    path.resolve(currentDir, "../../../../native/collab", filename),
    // Working-directory layout (Docker /app or repo root)
    path.resolve(process.cwd(), "native/collab", filename),
    // Server-local fallback
    path.resolve(currentDir, "../../native", filename),
  ];
}

/**
 * Initializes the optional Rust yrs N-API collab accelerator controlled by MERAK_COLLAB_ENGINE
 * (`auto` | `native` | `js`, default `auto`). Falls back transparently to pure JS when unavailable.
 */
export function initNativeCollabEngine(): NativeCollabInitResult {
  if (initializedResult && getNativeCollabAddon() !== null) {
    return initializedResult;
  }

  const rawMode = (process.env.MERAK_COLLAB_ENGINE ?? "auto").trim().toLowerCase();
  const mode: CollabEngineMode =
    rawMode === "js" || rawMode === "native" || rawMode === "auto" ? rawMode : "auto";

  if (mode === "js") {
    registerNativeCollabAddon(null);
    initializedResult = { engine: "js", info: "pure-js (MERAK_COLLAB_ENGINE=js)" };
    return initializedResult;
  }

  const candidates = resolveCandidateAddonPaths();
  let lastError: unknown = null;

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const loaded = require(candidate) as NativeCollabAddon & {
        nativeEngineInfo?: () => string;
      };
      if (
        typeof loaded?.validateUpdateV1 === "function" &&
        typeof loaded?.mergeUpdatesV1 === "function" &&
        typeof loaded?.compactSnapshotV2 === "function" &&
        typeof loaded?.projectYjsUpdateToMarkdown === "function"
      ) {
        registerNativeCollabAddon(loaded);
        const info =
          typeof loaded.nativeEngineInfo === "function"
            ? loaded.nativeEngineInfo()
            : `merak-native-collab (${process.platform}-${process.arch})`;
        initializedResult = { engine: "native", info, path: candidate };
        return initializedResult;
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (mode === "native") {
    const detail = lastError instanceof Error ? lastError.message : "addon binary not found";
    throw new Error(
      `MERAK_COLLAB_ENGINE=native requested, but native collab addon failed to load: ${detail}`,
    );
  }

  registerNativeCollabAddon(null);
  initializedResult = { engine: "js", info: "pure-js (native addon not built for this target)" };
  return initializedResult;
}
