import { createExtension } from "@blocknote/core";
import { ySyncPluginKey } from "y-prosemirror";

/**
 * Minimal structural typing for ProseMirror objects accessed through BlockNote.
 * Avoids taking direct package dependencies on transitive `prosemirror-*` modules.
 */
interface PmFragmentLike {
  size: number;
  findDiffStart(other: PmFragmentLike): number | null;
  findDiffEnd(other: PmFragmentLike): { a: number; b: number } | null;
}

interface PmDocLike {
  content: PmFragmentLike;
  slice(from: number, to?: number): unknown;
  eq(other: PmDocLike): boolean;
}

interface PmSelectionLike {
  toJSON(): unknown;
  constructor: {
    fromJSON?: (doc: PmDocLike, json: unknown) => PmSelectionLike;
  };
}

interface PmTransactionLike {
  doc: PmDocLike;
  docChanged: boolean;
  steps: readonly unknown[];
  selection: PmSelectionLike;
  scrolledIntoView: boolean;
  getMeta(key: unknown): unknown;
  setMeta(key: unknown, value: unknown): PmTransactionLike;
  replace(from: number, to: number, slice: unknown): PmTransactionLike;
  setSelection(selection: PmSelectionLike): PmTransactionLike;
  scrollIntoView(): PmTransactionLike;
}

interface PmPluginLike {
  key?: string;
  spec?: {
    state?: {
      init?: (config: Record<string, unknown>, instance: PmStateLike) => unknown;
    };
  };
}

interface PmStateLike {
  doc: PmDocLike;
  tr: PmTransactionLike;
  plugins: readonly PmPluginLike[];
}

interface PmViewLike {
  state: PmStateLike;
  dispatch: (tr: PmTransactionLike) => void;
  domObserver?: {
    flush?: () => void;
  };
}

export interface HistoryCapableEditor {
  prosemirrorState: unknown;
  prosemirrorView?: unknown;
  transact: <T>(fn: (tr: { setMeta: (key: string, value: unknown) => unknown }) => T) => T;
}

const activeHistoryDispatchViews = new WeakSet<object>();

/**
 * Returns true while ProseMirror `history` is actively dispatching an undo/redo transaction.
 * Used to suppress auto-conversion hooks (e.g. `$...$` -> inline equation) during undo/redo.
 */
export function isHistoryTransactionActive(editor: HistoryCapableEditor): boolean {
  try {
    const view = editor.prosemirrorView as object | undefined;
    return Boolean(view && activeHistoryDispatchViews.has(view));
  } catch {
    return false;
  }
}

/**
 * Closes the current `prosemirror-history` grouping window so subsequent edits
 * form a separate undo step (equivalent to AppFlowy's `skipHistoryDebounce`).
 */
export function closeHistoryGroup(editor: HistoryCapableEditor): void {
  try {
    editor.transact((tr) => {
      tr.setMeta("closeHistory$", true);
    });
  } catch {
    // Ignore if the editor is unmounted or headless.
  }
}

/**
 * Clears both undo and redo stacks in `prosemirror-history` by re-initializing
 * the plugin's own HistoryState via `spec.state.init`.
 */
export function clearEditorHistory(editor: HistoryCapableEditor): void {
  try {
    const state = editor.prosemirrorState as PmStateLike | undefined;
    if (!state?.plugins) return;
    const historyPlugin = state.plugins.find((plugin) => plugin.key === "history$");
    const initHistory = historyPlugin?.spec?.state?.init;
    if (typeof initHistory !== "function") return;
    const emptyHistoryState = initHistory({}, state);
    editor.transact((tr) => {
      tr.setMeta("history$", { redo: false, historyState: emptyHistoryState });
    });
  } catch {
    // Ignore if the editor is unmounted or history plugin is unavailable.
  }
}

/**
 * Executes an editor mutation without recording it in undo/redo history
 * (equivalent to AppFlowy's `ApplyOptions(recordUndo: false)`).
 * Useful for async metadata patches such as swapping blob: preview URLs to uploaded URLs.
 */
export function runWithoutHistory<T>(editor: HistoryCapableEditor, fn: () => T): T {
  return editor.transact((tr) => {
    tr.setMeta("addToHistory", false);
    return fn();
  });
}

/**
 * Flushes any pending DOM mutations observed by ProseMirror before running undo/redo.
 */
export function flushEditorDomObserver(editor: HistoryCapableEditor): void {
  try {
    const view = editor.prosemirrorView as PmViewLike | undefined;
    view?.domObserver?.flush?.();
  } catch {
    // Ignore if view is unavailable.
  }
}

function minimizeRemoteYjsTransaction(
  state: PmStateLike,
  tr: PmTransactionLike,
): PmTransactionLike {
  const syncMeta = tr.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined;
  if (!syncMeta?.isChangeOrigin || !tr.docChanged || tr.steps.length !== 1) {
    return tr;
  }

  const oldDoc = state.doc;
  const newDoc = tr.doc;
  const diffStart = oldDoc.content.findDiffStart(newDoc.content);

  if (diffStart === null) {
    // Identical document content — avoid pushing a redundant full-doc replace StepMap.
    let noopTr = state.tr.setMeta("addToHistory", false).setMeta(ySyncPluginKey, syncMeta);
    try {
      const fromJSON = tr.selection.constructor?.fromJSON;
      if (typeof fromJSON === "function") {
        noopTr = noopTr.setSelection(fromJSON(noopTr.doc, tr.selection.toJSON()));
      }
    } catch {
      // Keep current selection if reconstruction fails.
    }
    if (tr.scrolledIntoView) {
      noopTr = noopTr.scrollIntoView();
    }
    return noopTr;
  }

  const diffEnd = oldDoc.content.findDiffEnd(newDoc.content);
  if (!diffEnd) {
    return tr;
  }

  let toA = diffEnd.a;
  let toB = diffEnd.b;
  const overlap = diffStart - Math.min(toA, toB);
  if (overlap > 0) {
    toA += overlap;
    toB += overlap;
  }

  try {
    let minTr = state.tr
      .setMeta("addToHistory", false)
      .replace(diffStart, toA, newDoc.slice(diffStart, toB));

    // Safety guarantee: only substitute the minimal transaction if the resulting doc is bit-for-bit equal.
    if (!minTr.doc.eq(newDoc)) {
      return tr;
    }

    minTr = minTr.setMeta(ySyncPluginKey, syncMeta);
    try {
      const fromJSON = tr.selection.constructor?.fromJSON;
      if (typeof fromJSON === "function") {
        minTr = minTr.setSelection(fromJSON(minTr.doc, tr.selection.toJSON()));
      }
    } catch {
      // Preserve mapped selection if JSON reconstruction fails.
    }
    if (tr.scrolledIntoView) {
      minTr = minTr.scrollIntoView();
    }
    return minTr;
  } catch {
    return tr;
  }
}

/**
 * BlockNote extension that:
 * 1. Converts `y-prosemirror`'s full-document remote sync replace transactions into
 *    minimal ProseMirror slice diffs so remote edits in other paragraphs never
 *    invalidate local `prosemirror-history` steps or remount untouched NodeViews.
 * 2. Marks active `history$` undo/redo dispatches so auto-formatters never re-trigger.
 */
export const MerakHistorySyncBridgeExtension = createExtension(({ editor }) => ({
  key: "merakHistorySyncBridge",
  mount() {
    let view: PmViewLike | undefined;
    try {
      view = editor.prosemirrorView as unknown as PmViewLike | undefined;
    } catch {
      return undefined;
    }
    if (!view || typeof view.dispatch !== "function") {
      return undefined;
    }

    const originalDispatch = view.dispatch.bind(view);
    const wrappedDispatch = (tr: PmTransactionLike) => {
      const isHistoryOp = Boolean(tr.getMeta("history$"));
      const nextTr = isHistoryOp ? tr : minimizeRemoteYjsTransaction(view.state, tr);

      if (isHistoryOp) {
        activeHistoryDispatchViews.add(view);
      }
      try {
        originalDispatch(nextTr);
      } finally {
        if (isHistoryOp) {
          activeHistoryDispatchViews.delete(view);
        }
      }
    };

    view.dispatch = wrappedDispatch;

    return () => {
      if (view && view.dispatch === wrappedDispatch) {
        view.dispatch = originalDispatch;
      }
    };
  },
}));

export interface PhysicalShiftTracker {
  isShiftPressed: (event: Pick<KeyboardEvent, "key" | "shiftKey" | "getModifierState">) => boolean;
  destroy: () => void;
}

/**
 * Tracks physical ShiftLeft/ShiftRight key state in the capture phase (inspired by Anytype)
 * to prevent a stale browser `event.shiftKey` after Alt+Tab / Cmd+Tab from turning
 * `Cmd+Z` into `Cmd+Shift+Z` (Redo), while self-healing if the user returns to the window
 * already holding physical Shift (evidenced by an uppercase shifted character with CapsLock off).
 */
export function createPhysicalShiftTracker(): PhysicalShiftTracker {
  const pressedShiftCodes = new Set<string>();
  let sawAnyShiftEvent = false;

  const isSelfHealingPhysicalShift = (
    event: Pick<KeyboardEvent, "key" | "shiftKey" | "getModifierState">,
  ): boolean => {
    if (!event.shiftKey) return false;
    const key = event.key || "";
    return (
      key.length === 1 &&
      key !== key.toLowerCase() &&
      !event.getModifierState?.("CapsLock")
    );
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.code === "ShiftLeft" || event.code === "ShiftRight" || event.key === "Shift") {
      sawAnyShiftEvent = true;
      pressedShiftCodes.add(event.code || "Shift");
    } else if (!event.shiftKey) {
      pressedShiftCodes.clear();
    } else if (isSelfHealingPhysicalShift(event)) {
      sawAnyShiftEvent = true;
      pressedShiftCodes.add("Shift");
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.code === "ShiftLeft" || event.code === "ShiftRight" || event.key === "Shift") {
      pressedShiftCodes.delete(event.code || "Shift");
      if (!event.shiftKey) {
        pressedShiftCodes.clear();
      }
    }
  };

  const onBlurOrHide = () => {
    pressedShiftCodes.clear();
  };

  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlurOrHide);
    document.addEventListener("visibilitychange", onBlurOrHide);
  }

  return {
    isShiftPressed(event): boolean {
      if (!event.shiftKey) return false;
      if (isSelfHealingPhysicalShift(event)) return true;
      if (!sawAnyShiftEvent) return event.shiftKey;
      return pressedShiftCodes.size > 0;
    },
    destroy() {
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("keyup", onKeyUp, true);
        window.removeEventListener("blur", onBlurOrHide);
        document.removeEventListener("visibilitychange", onBlurOrHide);
      }
      pressedShiftCodes.clear();
    },
  };
}
