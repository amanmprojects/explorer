export interface FileEntry {
  readonly name: Uint8Array;
  readonly path: Uint8Array;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
  readonly isSymlink: boolean;
  readonly size: number;
  readonly mtimeMs: number;
  readonly mode: number;
  readonly hidden: boolean;
}

export interface ListDirRequest {
  readonly path: Uint8Array;
  readonly showHidden: boolean;
}

export interface ListDirResult {
  readonly entries: readonly FileEntry[];
  readonly count: number;
}

export interface GetHomeResult {
  readonly path: Uint8Array;
}

export interface MakeDirRequest {
  readonly parent: Uint8Array;
  readonly name: Uint8Array;
}

export interface MakeFileRequest {
  readonly parent: Uint8Array;
  readonly name: Uint8Array;
}

export interface RenameRequest {
  readonly parent: Uint8Array;
  readonly oldName: Uint8Array;
  readonly newName: Uint8Array;
}

export interface DeleteRequest {
  readonly path: Uint8Array;
}

export interface OperationResult {
  readonly ok: boolean;
  readonly reason: Uint8Array;
}

export interface ReadPreviewRequest {
  readonly path: Uint8Array;
  readonly maxBytes: number;
}

export interface ReadPreviewResult {
  readonly content: Uint8Array;
  readonly truncated: boolean;
}

export interface StatRequest {
  readonly path: Uint8Array;
}

export type SortBy = "name" | "size" | "modified" | "filetype";
export type SortOrder = "asc" | "desc";
export type ViewMode = "list" | "grid";
export type DialogKind = "none" | "new_folder" | "new_file" | "rename" | "delete";

// Helpers for history wrapper
export interface HistoryEntry {
  readonly path: Uint8Array;
}

// Breadcrumb segment for display
export interface Breadcrumb {
  readonly name: Uint8Array;
  readonly path: Uint8Array;
  readonly index: number;
}

export interface QuickItem {
  readonly label: Uint8Array;
  readonly path: Uint8Array;
  readonly icon: string;
}
