import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type {
  FileEntry,
  ListDirRequest,
  ListDirResult,
  GetHomeResult,
  MakeDirRequest,
  MakeFileRequest,
  RenameRequest,
  DeleteRequest,
  OperationResult,
  ReadPreviewRequest,
  ReadPreviewResult,
  StatRequest,
} from "../shared.ts";

function decodeBytes(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}

function encodeBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function toFileEntry(dirPath: string, name: string, stat: fs.Stats, lstat: fs.Stats): FileEntry {
  const fullPath = path.join(dirPath, name);
  const hidden = name.startsWith(".");
  return {
    name: encodeBytes(name),
    path: encodeBytes(fullPath),
    isDirectory: stat.isDirectory(),
    isFile: stat.isFile(),
    isSymlink: lstat.isSymbolicLink(),
    size: stat.isFile() ? stat.size : 0,
    mtimeMs: stat.mtimeMs,
    mode: 0,
    hidden,
  };
}

export function listDir(req: ListDirRequest): ListDirResult {
  const dirPath = decodeBytes(req.path);
  const showHidden = req.showHidden;

  let names: string[];
  try {
    names = fs.readdirSync(dirPath);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw { kind: "io_error", message: msg };
  }

  const entries: FileEntry[] = [];
  for (const name of names) {
    if (!showHidden && name.startsWith(".")) continue;
    const full = path.join(dirPath, name);
    let lstat: fs.Stats;
    let stat: fs.Stats;
    try {
      lstat = fs.lstatSync(full);
      // For symlink, try to stat target; if broken, use lstat
      try {
        stat = fs.statSync(full);
      } catch {
        stat = lstat;
      }
    } catch {
      continue;
    }
    entries.push(toFileEntry(dirPath, name, stat, lstat));
    // Cap to avoid model heap blowup
    if (entries.length >= 2500) break;
  }

  // Sort by name asc by default (service side quick sort, core will re-sort if needed)
  entries.sort((a, b) => {
    const an = decodeBytes(a.name).toLowerCase();
    const bn = decodeBytes(b.name).toLowerCase();
    if (an < bn) return -1;
    if (an > bn) return 1;
    return 0;
  });

  return { entries, count: entries.length };
}

export function getHome(): GetHomeResult {
  const home = os.homedir();
  return { path: encodeBytes(home) };
}

export function statPath(req: StatRequest): FileEntry {
  const p = decodeBytes(req.path);
  let lstat: fs.Stats;
  let stat: fs.Stats;
  try {
    lstat = fs.lstatSync(p);
    try {
      stat = fs.statSync(p);
    } catch {
      stat = lstat;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw { kind: "io_error", message: msg };
  }
  const name = path.basename(p);
  const dir = path.dirname(p);
  return toFileEntry(dir, name || p, stat, lstat);
}

export function createDir(req: MakeDirRequest): OperationResult {
  const parent = decodeBytes(req.parent);
  const name = decodeBytes(req.name).trim();
  if (name.length === 0) {
    return { ok: false, reason: encodeBytes("Name cannot be empty") };
  }
  if (name.includes("/") || name.includes("\0")) {
    return { ok: false, reason: encodeBytes("Invalid folder name") };
  }
  const full = path.join(parent, name);
  try {
    fs.mkdirSync(full, { recursive: false });
    return { ok: true, reason: encodeBytes("") };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: encodeBytes(msg) };
  }
}

export function createFile(req: MakeFileRequest): OperationResult {
  const parent = decodeBytes(req.parent);
  const name = decodeBytes(req.name).trim();
  if (name.length === 0) {
    return { ok: false, reason: encodeBytes("Name cannot be empty") };
  }
  if (name.includes("/") || name.includes("\0")) {
    return { ok: false, reason: encodeBytes("Invalid file name") };
  }
  const full = path.join(parent, name);
  try {
    if (fs.existsSync(full)) {
      return { ok: false, reason: encodeBytes("File already exists") };
    }
    fs.writeFileSync(full, "");
    return { ok: true, reason: encodeBytes("") };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: encodeBytes(msg) };
  }
}

export function renamePath(req: RenameRequest): OperationResult {
  const parent = decodeBytes(req.parent);
  const oldName = decodeBytes(req.oldName);
  const newName = decodeBytes(req.newName).trim();
  if (newName.length === 0) {
    return { ok: false, reason: encodeBytes("New name cannot be empty") };
  }
  if (newName.includes("/") || newName.includes("\0")) {
    return { ok: false, reason: encodeBytes("Invalid name") };
  }
  const from = path.join(parent, oldName);
  const to = path.join(parent, newName);
  if (from === to) {
    return { ok: true, reason: encodeBytes("") };
  }
  try {
    if (fs.existsSync(to)) {
      return { ok: false, reason: encodeBytes("Destination already exists") };
    }
    fs.renameSync(from, to);
    return { ok: true, reason: encodeBytes("") };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: encodeBytes(msg) };
  }
}

export function deletePath(req: DeleteRequest): OperationResult {
  const p = decodeBytes(req.path);
  try {
    const stat = fs.lstatSync(p);
    if (stat.isDirectory()) {
      fs.rmSync(p, { recursive: true, force: false });
    } else {
      fs.unlinkSync(p);
    }
    return { ok: true, reason: encodeBytes("") };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: encodeBytes(msg) };
  }
}

export function readPreview(req: ReadPreviewRequest): ReadPreviewResult {
  const p = decodeBytes(req.path);
  const max = req.maxBytes;
  const limit = max > 0 ? max : 8192;
  const capped = limit > 65536 ? 65536 : limit;
  try {
    const stat = fs.statSync(p);
    if (stat.isDirectory()) {
      return { content: encodeBytes(""), truncated: false };
    }
    // Only preview text-like files up to limit
    const fd = fs.openSync(p, "r");
    try {
      // Plain Uint8Array, not Buffer: the app-core subset augments
      // Uint8Array with byte-wise methods, which makes Buffer's own
      // includes/indexOf overloads incompatible with readSync's view param.
      const buf = new Uint8Array(capped);
      const bytesRead = fs.readSync(fd, buf, 0, capped, 0);
      const truncated = stat.size > bytesRead;
      const content = buf.subarray(0, bytesRead);
      // Quick binary check: if contains NUL, treat as binary
      for (let i = 0; i < content.length; i++) {
        if (content[i] === 0) {
          return { content: encodeBytes("[Binary file — preview not available]"), truncated: false };
        }
      }
      return { content: new Uint8Array(content), truncated };
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw { kind: "io_error", message: msg };
  }
}

export function listPlaces(): GetHomeResult {
  // placeholder for mount enumeration; reuse getHome for now
  return getHome();
}
