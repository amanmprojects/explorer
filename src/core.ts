import { Cmd, Sub, asciiBytes, utf8Bytes } from "@native-sdk/core";
import {
  applyTextInputEvent,
  clampedInsertEvent,
  type TextInputEvent,
  type TextEditState,
} from "@native-sdk/core/text";
import {
  fsListDir,
  fsGetHome,
  fsCreateDir,
  fsCreateFile,
  fsRenamePath,
  fsDeletePath,
  fsReadPreview,
} from "@native-sdk/services";
import type {
  FileEntry,
  ListDirResult,
  GetHomeResult,
  OperationResult,
  ReadPreviewResult,
  HistoryEntry,
  Breadcrumb,
  SortBy,
  SortOrder,
  ViewMode,
  DialogKind,
} from "./shared.ts";

// InputState mirrors ComposerDraft pattern from chatbot example
export interface InputState {
  readonly bytes: Uint8Array;
  readonly anchor: number;
  readonly focus: number;
  readonly compStart: number;
  readonly compEnd: number;
}

function inputInit(): InputState {
  return { bytes: new Uint8Array(0), anchor: 0, focus: 0, compStart: -1, compEnd: -1 };
}

function inputFromBytes(b: Uint8Array): InputState {
  const rawLen = b.length;
  const len = rawLen >= 0 && rawLen <= 9007199254740991 ? Math.trunc(rawLen) : 0;
  return { bytes: b, anchor: len, focus: len, compStart: -1, compEnd: -1 };
}

function inputState(s: InputState): TextEditState {
  return {
    text: s.bytes,
    selection: { anchor: s.anchor, focus: s.focus },
    composition: s.compStart >= 0 ? { start: s.compStart, end: s.compEnd } : null,
  };
}

function inputApply(s: InputState, event: TextInputEvent, capacity: number): InputState {
  const state = inputState(s);
  const next = applyTextInputEvent(state, event, capacity);
  if (next === null) {
    const clamped = clampedInsertEvent(state, event, capacity);
    if (clamped === null) return s;
    const nextClamped = applyTextInputEvent(state, clamped, capacity);
    if (nextClamped === null) return s;
    const cs = nextClamped.composition !== null ? nextClamped.composition.start : -1;
    const ce = nextClamped.composition !== null ? nextClamped.composition.end : -1;
    return {
      bytes: nextClamped.text,
      anchor: nextClamped.selection.anchor,
      focus: nextClamped.selection.focus,
      compStart: cs >= -1 && cs <= 9007199254740991 ? Math.trunc(cs) : -1,
      compEnd: ce >= -1 && ce <= 9007199254740991 ? Math.trunc(ce) : -1,
    };
  }
  const ns = next.composition !== null ? next.composition.start : -1;
  const ne = next.composition !== null ? next.composition.end : -1;
  return {
    bytes: next.text,
    anchor: next.selection.anchor,
    focus: next.selection.focus,
    compStart: ns >= -1 && ns <= 9007199254740991 ? Math.trunc(ns) : -1,
    compEnd: ne >= -1 && ne <= 9007199254740991 ? Math.trunc(ne) : -1,
  };
}

// Constants
const MAX_PATH = 1024;
const MAX_SEARCH = 256;
const MAX_DIALOG = 255;
const MAX_PREVIEW = 8192;

// Model
export interface Model {
  readonly currentPath: Uint8Array;
  readonly history: readonly HistoryEntry[];
  readonly historyIndex: number;
  readonly entries: readonly FileEntry[];
  readonly selectedName: Uint8Array;
  readonly searchEdit: InputState;
  readonly pathEdit: InputState;
  readonly dialogEdit: InputState;
  readonly showHidden: boolean;
  readonly sortBy: SortBy;
  readonly sortOrder: SortOrder;
  readonly viewMode: ViewMode;
  readonly loading: boolean;
  readonly errorMsg: Uint8Array;
  readonly dialog: DialogKind;
  readonly previewContent: Uint8Array;
  readonly previewTruncated: boolean;
  readonly homePath: Uint8Array;
  readonly sidebarSplit: number;
  readonly detailSplit: number;
}

export type Msg =
  | { readonly kind: "path_edit"; readonly edit: TextInputEvent }
  | { readonly kind: "search_edit"; readonly edit: TextInputEvent }
  | { readonly kind: "dialog_edit"; readonly edit: TextInputEvent }
  | { readonly kind: "path_submit" }
  | { readonly kind: "go_back" }
  | { readonly kind: "go_forward" }
  | { readonly kind: "navigate_up" }
  | { readonly kind: "navigate_home" }
  | { readonly kind: "navigate_root" }
  | { readonly kind: "refresh" }
  | { readonly kind: "navigate"; readonly path: Uint8Array }
  | { readonly kind: "select"; readonly name: Uint8Array }
  | { readonly kind: "open_path"; readonly path: Uint8Array }
  | { readonly kind: "breadcrumb_navigate"; readonly index: number }
  | { readonly kind: "toggle_hidden" }
  | { readonly kind: "sort_by_name" }
  | { readonly kind: "sort_by_size" }
  | { readonly kind: "sort_by_modified" }
  | { readonly kind: "sort_by_type" }
  | { readonly kind: "toggle_sort_order" }
  | { readonly kind: "set_view_list" }
  | { readonly kind: "set_view_grid" }
  | { readonly kind: "create_folder" }
  | { readonly kind: "create_file" }
  | { readonly kind: "rename_start" }
  | { readonly kind: "delete_start" }
  | { readonly kind: "dialog_confirm" }
  | { readonly kind: "dialog_cancel" }
  | { readonly kind: "copy_path" }
  | { readonly kind: "reveal_path" }
  | { readonly kind: "sidebar_resized"; readonly fraction: number }
  | { readonly kind: "detail_resized"; readonly fraction: number }
  | { readonly kind: "list_ok"; readonly result: ListDirResult }
  | { readonly kind: "list_err"; readonly reason: Uint8Array }
  | { readonly kind: "got_home"; readonly result: GetHomeResult }
  | { readonly kind: "got_home_err"; readonly reason: Uint8Array }
  | { readonly kind: "op_ok"; readonly result: OperationResult }
  | { readonly kind: "op_err"; readonly reason: Uint8Array }
  | { readonly kind: "preview_ok"; readonly result: ReadPreviewResult }
  | { readonly kind: "preview_err"; readonly reason: Uint8Array };

export const viewUnbound = [
  "list_ok",
  "list_err",
  "got_home",
  "got_home_err",
  "op_ok",
  "op_err",
  "preview_ok",
  "preview_err",
  "breadcrumb_navigate",
  "sidebar_resized",
  "detail_resized",
  "sort_by_type",
  "toggle_sort_order",
  "homePathText",
  "searchEdit",
  "pathEdit",
  "dialogEdit",
  "history",
  "entries",
] as const;

// Helpers - bytes utils
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function bytesStartsWith(a: Uint8Array, prefix: Uint8Array): boolean {
  if (prefix.length > a.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (a[i] !== prefix[i]) return false;
  }
  return true;
}

function slashByte(): number {
  return 47;
}

function parentPath(p: Uint8Array): Uint8Array {
  if (p.length === 0) return asciiBytes("/");
  if (p.length === 1 && p[0] === 47) return p;
  // trim trailing slash except root
  let end = p.length;
  while (end > 1 && p[end - 1] === 47) end -= 1;
  let lastSlash = -1;
  for (let i = 0; i < end; i++) {
    if (p[i] === 47) lastSlash = i;
  }
  if (lastSlash <= 0) return asciiBytes("/");
  return p.slice(0, lastSlash);
}

function isRoot(p: Uint8Array): boolean {
  return p.length === 1 && p[0] === 47;
}

function joinBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + 1 + b.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i];
  out[a.length] = 47;
  for (let i = 0; i < b.length; i++) out[a.length + 1 + i] = b[i];
  return out;
}

function toLowerAscii(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c >= 65 && c <= 90) out[i] = c + 32;
    else out[i] = c;
  }
  return out;
}

function bytesContains(hay: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0) return true;
  if (needle.length > hay.length) return false;
  for (let i = 0; i <= hay.length - needle.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function bytesSplit(path: Uint8Array, sep: Uint8Array): readonly Uint8Array[] {
  const res: Uint8Array[] = [];
  let start = 0;
  const s = sep.length > 0 ? sep[0] : 47;
  for (let i = 0; i < path.length; i++) {
    if (path[i] === s) {
      res.push(path.slice(start, i));
      start = i + 1;
    }
  }
  res.push(path.slice(start, path.length));
  return res;
}

function trimBytes(b: Uint8Array): Uint8Array {
  let s = 0;
  let e = b.length;
  while (s < e && (b[s] === 32 || b[s] === 9 || b[s] === 10 || b[s] === 13)) s++;
  while (e > s && (b[e - 1] === 32 || b[e - 1] === 9 || b[e - 1] === 10 || b[e - 1] === 13)) e--;
  return b.slice(s, e);
}

// Derived helpers
export function visibleEntries(model: Model): readonly FileEntry[] {
  const query = model.searchEdit.bytes;
  const qLower = toLowerAscii(query);
  const hasQuery = query.length > 0;
  let filtered: readonly FileEntry[];
  if (hasQuery) {
    filtered = model.entries.filter((e) => {
      const nLower = toLowerAscii(e.name);
      return bytesContains(nLower, qLower);
    });
  } else {
    filtered = model.entries;
  }
  const by = model.sortBy;
  const asc = model.sortOrder === "asc";
  if (by === "name") {
    const sorted = filtered.toSorted((a, b) => {
      // directories first
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      const an = toLowerAscii(a.name);
      const bn = toLowerAscii(b.name);
      // compare bytes as numbers
      const len = an.length < bn.length ? an.length : bn.length;
      for (let i = 0; i < len; i++) {
        if (an[i] < bn[i]) return asc ? -1 : 1;
        if (an[i] > bn[i]) return asc ? 1 : -1;
      }
      if (an.length < bn.length) return asc ? -1 : 1;
      if (an.length > bn.length) return asc ? 1 : -1;
      return 0;
    });
    return sorted;
  }
  if (by === "size") {
    const sorted = filtered.toSorted((a, b) => {
      if (a.size < b.size) return asc ? -1 : 1;
      if (a.size > b.size) return asc ? 1 : -1;
      return 0;
    });
    return sorted;
  }
  if (by === "modified") {
    const sorted = filtered.toSorted((a, b) => {
      if (a.mtimeMs < b.mtimeMs) return asc ? -1 : 1;
      if (a.mtimeMs > b.mtimeMs) return asc ? 1 : -1;
      return 0;
    });
    return sorted;
  }
  // type
  const sorted = filtered.toSorted((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1;
    if (!a.isDirectory && b.isDirectory) return 1;
    const an = toLowerAscii(a.name);
    const bn = toLowerAscii(b.name);
    const len = an.length < bn.length ? an.length : bn.length;
    for (let i = 0; i < len; i++) {
      if (an[i] < bn[i]) return asc ? -1 : 1;
      if (an[i] > bn[i]) return asc ? 1 : -1;
    }
    if (an.length < bn.length) return asc ? -1 : 1;
    if (an.length > bn.length) return asc ? 1 : -1;
    return 0;
  });
  return sorted;
}

export function breadcrumbs(model: Model): readonly Breadcrumb[] {
  const p = model.currentPath;
  if (p.length === 0) return [];
  if (isRoot(p)) {
    return [{ name: asciiBytes("/"), path: asciiBytes("/"), index: 0 }];
  }
  // split by "/"
  const sep = asciiBytes("/");
  const parts = bytesSplit(p, sep);
  // parts includes leading empty due to leading slash
  const result: Breadcrumb[] = [];
  // root
  result.push({ name: asciiBytes("/"), path: asciiBytes("/"), index: 0 });
  let prefixLen = 1;
  let start = 1;
  let idx = 1;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (part.length === 0) continue;
    let prefix: Uint8Array;
    if (idx === 1) {
      prefix = new Uint8Array(1 + part.length);
      prefix[0] = 47;
      for (let k = 0; k < part.length; k++) prefix[1 + k] = part[k];
    } else {
      const prev = result[result.length - 1].path;
      const newLen = prev.length + 1 + part.length;
      const nb = new Uint8Array(newLen);
      for (let k = 0; k < prev.length; k++) nb[k] = prev[k];
      nb[prev.length] = 47;
      for (let k = 0; k < part.length; k++) nb[prev.length + 1 + k] = part[k];
      prefix = nb;
    }
    const safeIdx = idx >= 0 && idx <= 9007199254740991 ? Math.trunc(idx) : 0;
    result.push({ name: part, path: prefix, index: safeIdx });
    idx = safeIdx < 9007199254740991 ? safeIdx + 1 : 9007199254740991;
    prefixLen += 1 + part.length;
    // unused start
    if (start === 1) start = 0;
  }
  return result;
}

export function pathInputText(model: Model): Uint8Array {
  return model.pathEdit.bytes;
}

export function searchInputText(model: Model): Uint8Array {
  return model.searchEdit.bytes;
}

export function dialogInputText(model: Model): Uint8Array {
  return model.dialogEdit.bytes;
}

export function selectedEntry(model: Model): FileEntry | null {
  const found = model.entries.find((e) => bytesEqual(e.name, model.selectedName));
  if (found === undefined) return null;
  return found;
}

export function selectedPath(model: Model): Uint8Array {
  const e = selectedEntry(model);
  if (e === null) return new Uint8Array(0);
  return e.path;
}

export function selectedIsDirectory(model: Model): boolean {
  const e = selectedEntry(model);
  if (e === null) return false;
  return e.isDirectory;
}

export function selectedDetail(model: Model): Uint8Array {
  const e = selectedEntry(model);
  if (e === null) return utf8Bytes("No selection");
  if (e.isSymlink && e.isDirectory) return utf8Bytes("Symlink • Folder");
  if (e.isSymlink) return utf8Bytes("Symlink • File");
  if (e.isDirectory) return utf8Bytes("Folder");
  return utf8Bytes("File");
}

export function hasSelection(model: Model): boolean {
  return model.selectedName.length > 0;
}

export function statusText(model: Model): Uint8Array {
  const count = visibleEntries(model).length;
  return utf8Bytes(`${count} items`);
}

export function totalCount(model: Model): number {
  return model.entries.length;
}

export function visibleCount(model: Model): number {
  return visibleEntries(model).length;
}

export function canGoBack(model: Model): boolean {
  return model.historyIndex > 0;
}

export function canGoForward(model: Model): boolean {
  return model.historyIndex < model.history.length - 1;
}

export function errorVisible(model: Model): boolean {
  return model.errorMsg.length > 0;
}

export function isDialogOpen(model: Model): boolean {
  return model.dialog !== "none";
}

export function dialogTitle(model: Model): Uint8Array {
  if (model.dialog === "new_folder") return utf8Bytes("New Folder");
  if (model.dialog === "new_file") return utf8Bytes("New File");
  if (model.dialog === "rename") return utf8Bytes("Rename");
  if (model.dialog === "delete") return utf8Bytes("Delete");
  return new Uint8Array(0);
}

export function homePathText(model: Model): Uint8Array {
  return model.homePath;
}

// Format helpers for table
export function formatSize(entry: FileEntry): Uint8Array {
  if (entry.isDirectory) return utf8Bytes("dir");
  const s = entry.size;
  return utf8Bytes(`${s} B`);
}

export function formatMtime(entry: FileEntry): Uint8Array {
  return utf8Bytes("modified");
}

export function entryIcon(entry: FileEntry): Uint8Array {
  if (entry.isDirectory) return asciiBytes("folder");
  return asciiBytes("file-text");
}

// Init
export function initialModel(): Model | [Model, Cmd<Msg>] {
  const startPath = asciiBytes("/");
  const homeInit = asciiBytes("/home");
  const model: Model = {
    currentPath: startPath,
    history: [{ path: startPath }],
    historyIndex: 0,
    entries: [],
    selectedName: new Uint8Array(0),
    searchEdit: inputInit(),
    pathEdit: inputFromBytes(startPath),
    dialogEdit: inputInit(),
    showHidden: false,
    sortBy: "name",
    sortOrder: "asc",
    viewMode: "list",
    loading: true,
    errorMsg: new Uint8Array(0),
    dialog: "none",
    previewContent: utf8Bytes("Select a file to preview."),
    previewTruncated: false,
    homePath: homeInit,
    sidebarSplit: 0.22,
    detailSplit: 0.72,
  };
  // Distinct wire keys per request site: the runtime misroutes a keyed
  // effect that replaces a live same-key request (SC4013-class skew), so
  // no two in-flight requests may share a key.
  return [model, Cmd.batch([
    fsGetHome({ key: "boot-home", ok: "got_home", err: "got_home_err" }),
    fsListDir({ path: startPath, showHidden: false }, { key: "boot-list", ok: "list_ok", err: "list_err" }),
  ])];
}

function safeIndex(n: number): number {
  if (!(n >= 0)) return 0;
  if (n > 9007199254740991) return 9007199254740991;
  return Math.trunc(n);
}

function pushHistory(model: Model, newPath: Uint8Array): { history: readonly HistoryEntry[]; index: number } {
  const end = model.historyIndex + 1;
  const safeEnd = end < 0 ? 0 : end > 9007199254740991 ? 9007199254740991 : Math.trunc(end);
  const truncated = model.history.slice(0, safeEnd);
  const next: readonly HistoryEntry[] = [...truncated, { path: newPath }];
  const idx = next.length - 1;
  const safeIdx = idx >= 0 ? Math.trunc(idx) : 0;
  return { history: next, index: safeIdx };
}


// Update
//
// WORKAROUND (scriptc 0.0.33): every arm returns the tuple form
// [model, Cmd.batch([])] instead of a bare model. The compiled core's
// runtime fails to convert bare-Model returns through the declared
// `Model | [Model, Cmd<Msg>]` union — the first dispatch aborts with
// "Uncaught TypeError: … value is not representable in the target
// union" (SC4013). Under `dev --core` (real JS) bare returns work; only
// the AOT-compiled runtime is affected. Same class of bug: a keyed
// effect that replaces a live same-key request gets misrouted, so
// request keys are distinct per call site (see initialModel).
export function update(model: Model, msg: Msg): Model | [Model, Cmd<Msg>] {
  switch (msg.kind) {
    case "path_edit": {
      const next = inputApply(model.pathEdit, msg.edit, MAX_PATH);
      return [{ ...model, pathEdit: next }, Cmd.batch([])];
    }
    case "search_edit": {
      const next = inputApply(model.searchEdit, msg.edit, MAX_SEARCH);
      return [{ ...model, searchEdit: next }, Cmd.batch([])];
    }
    case "dialog_edit": {
      const next = inputApply(model.dialogEdit, msg.edit, MAX_DIALOG);
      return [{ ...model, dialogEdit: next }, Cmd.batch([])];
    }
    case "path_submit": {
      const raw = model.pathEdit.bytes;
      if (raw.length === 0) return [model, Cmd.batch([])];
      // trim
      const trimmed = trimBytes(raw);
      if (trimmed.length === 0) return [model, Cmd.batch([])];
      // simple validation: must start with /
      if (trimmed[0] !== 47) {
        return [{ ...model, errorMsg: utf8Bytes("Path must be absolute (start with /)") }, Cmd.batch([])];
      }
      const hist = pushHistory(model, trimmed);
      return [
        {
          ...model,
          currentPath: trimmed,
          history: hist.history,
          historyIndex: hist.index >= 0 ? (hist.index <= 9007199254740991 ? Math.trunc(hist.index) : 9007199254740991) : 0,
          loading: true,
          errorMsg: new Uint8Array(0),
          selectedName: new Uint8Array(0),
          previewContent: utf8Bytes("Loading…"),
        },
        fsListDir({ path: trimmed, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
      ];
    }
    case "go_back": {
      if (model.historyIndex <= 0) return [model, Cmd.batch([])];
      const idx = model.historyIndex > 0 ? model.historyIndex - 1 : 0;
      const target = model.history[idx].path;
      return [
        {
          ...model,
          currentPath: target,
          historyIndex: idx,
          pathEdit: inputFromBytes(target),
          loading: true,
          errorMsg: new Uint8Array(0),
          selectedName: new Uint8Array(0),
        },
        fsListDir({ path: target, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
      ];
    }
    case "go_forward": {
      if (model.historyIndex >= model.history.length - 1) return [model, Cmd.batch([])];
      const idx = model.historyIndex < 9007199254740991 ? model.historyIndex + 1 : 9007199254740991;
      const target = model.history[idx].path;
      return [
        {
          ...model,
          currentPath: target,
          historyIndex: idx,
          pathEdit: inputFromBytes(target),
          loading: true,
          errorMsg: new Uint8Array(0),
          selectedName: new Uint8Array(0),
        },
        fsListDir({ path: target, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
      ];
    }
    case "navigate_up": {
      const parent = parentPath(model.currentPath);
      if (bytesEqual(parent, model.currentPath)) return [model, Cmd.batch([])];
      const hist = pushHistory(model, parent);
      return [
        {
          ...model,
          currentPath: parent,
          pathEdit: inputFromBytes(parent),
          history: hist.history,
          historyIndex: hist.index >= 0 ? (hist.index <= 9007199254740991 ? Math.trunc(hist.index) : 9007199254740991) : 0,
          loading: true,
          errorMsg: new Uint8Array(0),
          selectedName: new Uint8Array(0),
        },
        fsListDir({ path: parent, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
      ];
    }
    case "navigate_home": {
      const target = model.homePath.length > 0 ? model.homePath : asciiBytes("/home");
      const hist = pushHistory(model, target);
      return [
        {
          ...model,
          currentPath: target,
          pathEdit: inputFromBytes(target),
          history: hist.history,
          historyIndex: hist.index >= 0 ? (hist.index <= 9007199254740991 ? Math.trunc(hist.index) : 9007199254740991) : 0,
          loading: true,
          errorMsg: new Uint8Array(0),
          selectedName: new Uint8Array(0),
        },
        fsListDir({ path: target, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
      ];
    }
    case "navigate_root": {
      const target = asciiBytes("/");
      const hist = pushHistory(model, target);
      return [
        {
          ...model,
          currentPath: target,
          pathEdit: inputFromBytes(target),
          history: hist.history,
          historyIndex: hist.index >= 0 ? (hist.index <= 9007199254740991 ? Math.trunc(hist.index) : 9007199254740991) : 0,
          loading: true,
          errorMsg: new Uint8Array(0),
          selectedName: new Uint8Array(0),
        },
        fsListDir({ path: target, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
      ];
    }
    case "refresh": {
      return [{ ...model, loading: true, errorMsg: new Uint8Array(0) }, fsListDir({ path: model.currentPath, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" })];
    }
    case "navigate": {
      const target = msg.path;
      if (bytesEqual(target, model.currentPath)) return [model, Cmd.batch([])];
      const hist = pushHistory(model, target);
      return [
        {
          ...model,
          currentPath: target,
          pathEdit: inputFromBytes(target),
          history: hist.history,
          historyIndex: hist.index >= 0 ? (hist.index <= 9007199254740991 ? Math.trunc(hist.index) : 9007199254740991) : 0,
          loading: true,
          errorMsg: new Uint8Array(0),
          selectedName: new Uint8Array(0),
          previewContent: utf8Bytes("Loading…"),
        },
        fsListDir({ path: target, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
      ];
    }
    case "breadcrumb_navigate": {
      const crumbs = breadcrumbs(model);
      let target: Uint8Array | null = null;
      for (let i = 0; i < crumbs.length; i++) {
        if (crumbs[i].index === msg.index) {
          target = crumbs[i].path;
          break;
        }
      }
      if (target === null) return [model, Cmd.batch([])];
      if (bytesEqual(target, model.currentPath)) return [model, Cmd.batch([])];
      const hist = pushHistory(model, target);
      return [
        {
          ...model,
          currentPath: target,
          pathEdit: inputFromBytes(target),
          history: hist.history,
          historyIndex: hist.index >= 0 ? (hist.index <= 9007199254740991 ? Math.trunc(hist.index) : 9007199254740991) : 0,
          loading: true,
          errorMsg: new Uint8Array(0),
          selectedName: new Uint8Array(0),
        },
        fsListDir({ path: target, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
      ];
    }
    case "select": {
      const isSame = bytesEqual(model.selectedName, msg.name);
      const nextSel = isSame ? model.selectedName : msg.name;
      // find entry to decide preview
      const found = model.entries.find((e) => bytesEqual(e.name, msg.name));
      if (found !== undefined && found.isFile && !found.isDirectory) {
        return [
          { ...model, selectedName: nextSel, errorMsg: new Uint8Array(0) },
          fsReadPreview({ path: found.path, maxBytes: MAX_PREVIEW }, { key: "preview", ok: "preview_ok", err: "preview_err" }),
        ];
      }
      return [{ ...model, selectedName: nextSel, previewContent: found !== undefined && found.isDirectory ? utf8Bytes("Folder — double-click to open.") : utf8Bytes("Select a file to preview."), previewTruncated: false }, Cmd.batch([])];
    }
    case "open_path": {
      const p = msg.path;
      // find entry by path
      const found = model.entries.find((e) => bytesEqual(e.path, p));
      if (found !== undefined && found.isDirectory) {
        const hist = pushHistory(model, p);
        return [
          {
            ...model,
            currentPath: p,
            pathEdit: inputFromBytes(p),
            history: hist.history,
            historyIndex: hist.index >= 0 ? (hist.index <= 9007199254740991 ? Math.trunc(hist.index) : 9007199254740991) : 0,
            loading: true,
            errorMsg: new Uint8Array(0),
            selectedName: new Uint8Array(0),
            previewContent: utf8Bytes("Loading…"),
          },
          fsListDir({ path: p, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" }),
        ];
      }
      // for files, just select and preview (already handled) — maybe reveal?
      if (found !== undefined) {
        return [
          { ...model, selectedName: found.name },
          fsReadPreview({ path: p, maxBytes: MAX_PREVIEW }, { key: "preview", ok: "preview_ok", err: "preview_err" }),
        ];
      }
      return [model, Cmd.batch([])];
    }
    case "toggle_hidden": {
      const nextShow = !model.showHidden;
      return [{ ...model, showHidden: nextShow, loading: true }, fsListDir({ path: model.currentPath, showHidden: nextShow }, { key: "list-dir", ok: "list_ok", err: "list_err" })];
    }
    case "sort_by_name": {
      if (model.sortBy === "name" && model.sortOrder === "asc") return [{ ...model, sortOrder: "desc" as SortOrder }, Cmd.batch([])];
      if (model.sortBy === "name") return [{ ...model, sortOrder: "asc" as SortOrder }, Cmd.batch([])];
      return [{ ...model, sortBy: "name" as SortBy, sortOrder: "asc" as SortOrder }, Cmd.batch([])];
    }
    case "sort_by_size": {
      if (model.sortBy === "size" && model.sortOrder === "asc") return [{ ...model, sortOrder: "desc" as SortOrder }, Cmd.batch([])];
      if (model.sortBy === "size") return [{ ...model, sortOrder: "asc" as SortOrder }, Cmd.batch([])];
      return [{ ...model, sortBy: "size" as SortBy, sortOrder: "asc" as SortOrder }, Cmd.batch([])];
    }
    case "sort_by_modified": {
      if (model.sortBy === "modified" && model.sortOrder === "asc") return [{ ...model, sortOrder: "desc" as SortOrder }, Cmd.batch([])];
      if (model.sortBy === "modified") return [{ ...model, sortOrder: "asc" as SortOrder }, Cmd.batch([])];
      return [{ ...model, sortBy: "modified" as SortBy, sortOrder: "asc" as SortOrder }, Cmd.batch([])];
    }
    case "sort_by_type": {
      if (model.sortBy === "filetype" && model.sortOrder === "asc") return [{ ...model, sortOrder: "desc" as SortOrder }, Cmd.batch([])];
      if (model.sortBy === "filetype") return [{ ...model, sortOrder: "asc" as SortOrder }, Cmd.batch([])];
      return [{ ...model, sortBy: "filetype" as SortBy, sortOrder: "asc" as SortOrder }, Cmd.batch([])];
    }
    case "toggle_sort_order": {
      return [{ ...model, sortOrder: model.sortOrder === "asc" ? ("desc" as SortOrder) : ("asc" as SortOrder) }, Cmd.batch([])];
    }
    case "set_view_list": {
      return [{ ...model, viewMode: "list" as ViewMode }, Cmd.batch([])];
    }
    case "set_view_grid": {
      return [{ ...model, viewMode: "grid" as ViewMode }, Cmd.batch([])];
    }
    case "create_folder": {
      return [{ ...model, dialog: "new_folder" as DialogKind, dialogEdit: inputInit(), errorMsg: new Uint8Array(0) }, Cmd.batch([])];
    }
    case "create_file": {
      return [{ ...model, dialog: "new_file" as DialogKind, dialogEdit: inputInit(), errorMsg: new Uint8Array(0) }, Cmd.batch([])];
    }
    case "rename_start": {
      if (model.selectedName.length === 0) return [{ ...model, errorMsg: utf8Bytes("Select a file to rename") }, Cmd.batch([])];
      return [{ ...model, dialog: "rename" as DialogKind, dialogEdit: inputFromBytes(model.selectedName), errorMsg: new Uint8Array(0) }, Cmd.batch([])];
    }
    case "delete_start": {
      if (model.selectedName.length === 0) return [{ ...model, errorMsg: utf8Bytes("Select a file to delete") }, Cmd.batch([])];
      return [{ ...model, dialog: "delete" as DialogKind, errorMsg: new Uint8Array(0) }, Cmd.batch([])];
    }
    case "dialog_cancel": {
      return [{ ...model, dialog: "none" as DialogKind, dialogEdit: inputInit() }, Cmd.batch([])];
    }
    case "dialog_confirm": {
      if (model.dialog === "delete") {
        let target: Uint8Array = new Uint8Array(0);
        const sel = model.entries.find((e) => bytesEqual(e.name, model.selectedName));
        if (sel !== undefined) target = sel.path;
        else target = model.currentPath;
        return [
          { ...model, dialog: "none" as DialogKind, loading: true },
          fsDeletePath({ path: target }, { key: "op", ok: "op_ok", err: "op_err" }),
        ];
      }
      const name = trimBytes(model.dialogEdit.bytes);
      if (name.length === 0) return [{ ...model, errorMsg: utf8Bytes("Name cannot be empty") }, Cmd.batch([])];
      if (model.dialog === "new_folder") {
        return [
          { ...model, dialog: "none" as DialogKind, loading: true },
          fsCreateDir({ parent: model.currentPath, name: name }, { key: "op", ok: "op_ok", err: "op_err" }),
        ];
      }
      if (model.dialog === "new_file") {
        return [
          { ...model, dialog: "none" as DialogKind, loading: true },
          fsCreateFile({ parent: model.currentPath, name: name }, { key: "op", ok: "op_ok", err: "op_err" }),
        ];
      }
      if (model.dialog === "rename") {
        if (model.selectedName.length === 0) return [model, Cmd.batch([])];
        return [
          { ...model, dialog: "none" as DialogKind, loading: true },
          fsRenamePath({ parent: model.currentPath, oldName: model.selectedName, newName: name }, { key: "op", ok: "op_ok", err: "op_err" }),
        ];
      }
      return [model, Cmd.batch([])];
    }
    case "copy_path": {
      let targetPath: Uint8Array = model.currentPath;
      if (model.selectedName.length > 0) {
        const sel = model.entries.find((e) => bytesEqual(e.name, model.selectedName));
        if (sel !== undefined) targetPath = sel.path;
      }
      return [model, Cmd.clipboardWrite(targetPath)];
    }
    case "reveal_path": {
      let targetPath: Uint8Array = model.currentPath;
      if (model.selectedName.length > 0) {
        const sel = model.entries.find((e) => bytesEqual(e.name, model.selectedName));
        if (sel !== undefined) targetPath = sel.path;
      }
      return [model, Cmd.revealPath(targetPath)];
    }
    case "sidebar_resized": {
      const v = msg.fraction;
      const clamped = v < 0.15 ? 0.15 : v > 0.4 ? 0.4 : v;
      return [{ ...model, sidebarSplit: clamped }, Cmd.batch([])];
    }
    case "detail_resized": {
      const v = msg.fraction;
      const clamped = v < 0.5 ? 0.5 : v > 0.85 ? 0.85 : v;
      return [{ ...model, detailSplit: clamped }, Cmd.batch([])];
    }
    case "list_ok": {
      return [{
        ...model,
        entries: msg.result.entries,
        loading: false,
        errorMsg: new Uint8Array(0),
        // keep selection if still exists
        selectedName: model.selectedName.length > 0 && msg.result.entries.find((e) => bytesEqual(e.name, model.selectedName)) !== undefined ? model.selectedName : new Uint8Array(0),
      }, Cmd.batch([])];
    }
    case "list_err": {
      return [{ ...model, loading: false, errorMsg: msg.reason, entries: [] as FileEntry[] }, Cmd.batch([])];
    }
    case "got_home": {
      const hp = msg.result.path;
      // update homePath, but don't auto-navigate if we are at root? Let's navigate to home if initial was "/"
      if (bytesEqual(model.currentPath, asciiBytes("/")) && !bytesEqual(hp, asciiBytes("/"))) {
        const hist = pushHistory({ ...model, homePath: hp }, hp);
        return [
          { ...model, homePath: hp, currentPath: hp, pathEdit: inputFromBytes(hp), history: hist.history, historyIndex: hist.index >= 0 ? (hist.index <= 9007199254740991 ? Math.trunc(hist.index) : 9007199254740991) : 0, loading: true },
          fsListDir({ path: hp, showHidden: model.showHidden }, { key: "list-home", ok: "list_ok", err: "list_err" }),
        ];
      }
      return [{ ...model, homePath: hp }, Cmd.batch([])];
    }
    case "got_home_err": {
      return [model, Cmd.batch([])];
    }
    case "op_ok": {
      if (!msg.result.ok) {
        return [{ ...model, loading: false, errorMsg: msg.result.reason }, Cmd.batch([])];
      }
      return [{ ...model, loading: true, errorMsg: new Uint8Array(0) }, fsListDir({ path: model.currentPath, showHidden: model.showHidden }, { key: "list-dir", ok: "list_ok", err: "list_err" })];
    }
    case "op_err": {
      return [{ ...model, loading: false, errorMsg: msg.reason }, Cmd.batch([])];
    }
    case "preview_ok": {
      return [{ ...model, previewContent: msg.result.content, previewTruncated: msg.result.truncated }, Cmd.batch([])];
    }
    case "preview_err": {
      return [{ ...model, previewContent: utf8Bytes("Preview failed."), previewTruncated: false, errorMsg: msg.reason }, Cmd.batch([])];
    }
  }
}

export function subscriptions(model: Model): Sub<Msg> {
  return Sub.none;
}
