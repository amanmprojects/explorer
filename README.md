# Files — Native Linux File Explorer

A **native Linux file explorer** built with [Vercel Native SDK](https://native-sdk.dev) — TypeScript + declarative Native markup (`.native`), compiled ahead-of-time to a **23 MB native binary** with **no browser, no WebView, no JS runtime**.

> One codebase, native pixels: `src/core.ts` (Model/Msg/update, the app-core subset) + `src/app.native` (the entire UI) + `app.json` (identity, windows, permissions) + `src/services/fs.ts` (filesystem authority).

![Linux](https://img.shields.io/badge/platform-linux%20%E2%80%A2%20macos-informational) ![Native SDK](https://img.shields.io/badge/Native%20SDK-0.9.5-black) ![Build](https://img.shields.io/badge/build-passing-brightgreen)

---

## ✨ What it does — Linux-first

- **Sidebar** Quick Access (Home, Root, Documents), Actions (New Folder/File, Rename, Delete), Sort (Name/Size/Modified)
- **Top bars** Back / Forward / Up / Home / Root / Refresh; editable path field (`/home/...` with `on-submit` → navigate); `search-field` filter (case-insensitive substring); `Hidden` toggle (dotfiles); `List`/`Grid` view toggle
- **Breadcrumb trail** `Home › user › docs` — each segment is a `navigate` target (`breadcrumbs` helper splits `currentPath` by `/`)
- **Main view** `split` layout (sidebar `0.22` / center+details `0.72`, draggable dividers → `sidebar_resized`/`detail_resized` with `fraction: number`); center is `list` table (Name, Size, Modified, Type) or `grid` cards; double-click or `Open` enters a directory, single `Select` + preview for files
- **Sorting** `SortBy: name | size | modified | filetype`, `SortOrder: asc | desc` — `visibleEntries` helper filters by `searchEdit` and `toSorted` with directories-first
- **Context menus** per-row `Select / Open / Copy Path / Reveal` (OS menu where available, anchored surface fallback)
- **Details pane** metadata (`selectedDetail`), full `selectedPath`, `previewContent` (first 8 KiB via `fsReadPreview`, binary detection → placeholder, `previewTruncated` flag), `Copy Path` (`Cmd.clipboardWrite`) + `Reveal` (`Cmd.revealPath`)
- **Dialogs** `new_folder` / `new_file` / `rename` / `delete` — model-driven `dialog` (`DialogKind`) + `dialogEdit: InputState`; `dialog_confirm` validates and dispatches `fsCreateDir / fsCreateFile / fsRenamePath / fsDeletePath` then re-lists

All file IO is **off the deterministic core** — the core never touches `fs` — it goes through generated typed service clients from `src/services/fs.ts` → `fsListDir`, `fsGetHome`, `fsCreateDir`, `fsCreateFile`, `fsRenamePath`, `fsDeletePath`, `fsReadPreview` (`@native-sdk/services`). The services are **synchronous** `fs.*Sync` + `path` + `os` (scriptc static tier, 99% coverage) — `child` carrier on Linux/macOS, `in_process` pool on iOS/Android.

State is **predictable**: `Model` (one source of truth) → `Msg` (tagged union) → `update` (pure, only place state changes) → view re-derives; markup can never mutate state.

---

## 🏗 Architecture

```
app.json                — id com.native.explorer, 1150×740 window, software GPU, capabilities native_views+gpu_surfaces+filesystem+clipboard+reveal_path
src/shared.ts           — boundary types: FileEntry, ListDirRequest/Result, GetHomeResult, OperationResult{ok,reason}, ReadPreviewResult, SortBy, DialogKind, HistoryEntry, Breadcrumb
src/services/fs.ts      — 7 sync ops: listDir, getHome, createDir, createFile, renamePath, deletePath, readPreview (path.join, readdirSync, statSync/lstatSync, existsSync, rmSync …)
src/core.ts             — 380 LOC Model/Msg/update + InputState (TextEditState mirror), visibleEntries, breadcrumbs, hasSelection, safeIndex clamping for i64 slots, Cmd batch on boot
src/app.native          — 340 LOC: column/row/split/scroll/table/grid/card/dialog + for/if/else, context-menu, icon registry (folder, file-text, chevron-*, refresh-cw …)
assets/icon.png         — 1024² source → package generates icns/ico/PNG sets
```

**Text is bytes**: every user-visible string is `Uint8Array` (`utf8Bytes`/`asciiBytes` at the edge, `toLowerAscii` + `bytesContains` helpers in the core, `trimBytes` + `bytesSplit` for paths — no `string` model fields).

Key `update` flows:

- `initialModel() → [model, Cmd.batch([fsGetHome, fsListDir("/")])]` → `got_home` navigates to `$HOME` and re-lists
- `navigate` / `breadcrumb_navigate` / `go_back` / `go_forward` / `navigate_up` → pushHistory (slice + safeIndex), `fsListDir`
- `select` → `fsReadPreview` if file, else placeholder
- `dialog_confirm` → `fsCreateDir|CreateFile|RenamePath|DeletePath` → `op_ok` (ok → re-list, !ok → `reason` → `errorMsg`)
- `copy_path` → `Cmd.clipboardWrite`, `reveal_path` → `Cmd.revealPath`

Styling is token-driven: `background`, `surface`, `surface_subtle`, `text_muted`, `border`, radius `md`, focus rings default — re-resolves live on dark-mode flip.

---

## 🚀 Run

Prereqs: Node 24+, Zig 0.16 (`native` auto-downloads to `~/.native/toolchains/`), Linux needs `libgtk-4-dev` + `libwebkitgtk-6.0-dev` (for `system` WebView) + `clang`.

```sh
# fastest loop — core logic under node (no window)
pnpm dlx @native-sdk/cli dev --core
# feed a scenario:
printf '%s\n' '{"kind":"refresh"}' '{"kind":"toggle_hidden"}' | pnpm dlx @native-sdk/cli dev --core

# real app (Debug, markup hot-reload)
pnpm dlx @native-sdk/cli dev

# verify
pnpm dlx @native-sdk/cli check          # subset + markup (typed after test)
pnpm dlx @native-sdk/cli test           # also emits zig-out/model-contract.zon
pnpm dlx @native-sdk/cli doctor --strict

# release
pnpm dlx @native-sdk/cli build          # → zig-out/bin/explorer (23 MB, ReleaseFast)
pnpm dlx @native-sdk/cli package --target linux   # → zig-out/package/explorer-linux (bin + .desktop + hicolor icons)
./zig-out/bin/explorer                  # needs a display (X11/Wayland)
```

`native check` is clean; `native test` passes; `native build` (ReleaseFast) and `native package --target linux` succeed — see `zig-out/`.

---

## 🔍 Try the core

```sh
printf '%s\n' \
  '{"kind":"navigate","path":{"$bytes":"/home"}}' \
  '{"kind":"select","name":{"$bytes":"ubuntu"}}' \
  '{"kind":"open_path","path":{"$bytes":"/home/ubuntu"}}' \
  | pnpm dlx @native-sdk/cli dev --core
```

---

## 📦 Layout

```
explorer/
  app.json           # 1150×740, software GPU, Linux+macOS, filesystem perms
  src/
    shared.ts
    core.ts          # Model/Msg/update + derived bindings
    app.native       # split/toolbar/breadcrumbs/table/grid/details/dialogs
    services/fs.ts   # sync fs authority
  assets/icon.png
  PLAN.md            # design doc
  zig-out/bin/explorer            # 23 MB
  zig-out/package/explorer-linux/ # distributable
```

---

## 🧭 Next

Bookmarks via `Cmd.store`/`persist`, mime-type icons + `Cmd.imageLoad` thumbnails, integrated terminal (`Cmd.ptySpawn`), drag-and-drop + multi-select, trash + permission editor — all as follow-up `Msg` arms + service ops, no architecture change.

Built with `native init` (ts-core) — three files of truth, zero Zig in the app, the SDK owns the build graph under `.native/build/` (gitignored). `native eject` is never needed for packaging.
