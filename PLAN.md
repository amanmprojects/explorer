# Linux File Explorer — Native SDK Build Plan

> Target: **Linux desktop file explorer** built with **Vercel Native SDK** (TypeScript + Native markup, compiled to native binary, no JS runtime).
> Platform: Linux (primary), macOS for dev fallback. Engine: `system` WebView, native_views + gpu_surfaces, filesystem access via `src/services/` (scriptc static tier).

---

## 1. Vision & Principles

- **Native from the start**: draw with Native SDK engine into real OS windows (no browser/WebView for primary UI).
- **Predictable state**: `Model` / `Msg` / `update` loop; views are pure functions of Model.
- **Beautiful by default**: Geist typography, token-driven color/radius, card/panel surfaces.
- **Linux-first**: uses Linux filesystem layout (`/home`, `/`, `XDG`), permissions (`rwx`), hidden dotfiles.

---

## 2. Feature Scope (v1)

### Core Navigation
- Current path display + breadcrumbs (clickable segments)
- Back / Forward history (stack + index), Up to parent, Home (`$HOME`), Root (`/`)
- Refresh, hidden-files toggle (`showHidden`)
- Search / filter by name (client-side over current directory)

### Sidebar (left pane)
- **Quick Access**: Home, Desktop, Documents, Downloads, Pictures, Videos, Music, Trash, Root
- **Bookmarks**: user-pinned folders (persist in Model)
- **Drives**: list of mount points (`/`, `/home`, `/media/*` via service `listMounts`)
- Tree-style navigation (select dispatches `navigate:{path}`)

### Main Content
- **View modes**: `list` (detailed table) | `grid` (icon grid) | `compact`
- **Table columns**: Icon + Name, Size, Type, Modified, Permissions
- Sorting by name/size/modified/type (asc/desc)
- Double-click / Enter to enter directory, single click to select
- Multi-select + context menu (Open, Rename, Delete, Copy Path, Properties, Open Terminal Here)

### File Operations
- New Folder (`mkdir`), New File (`writeFile`), Rename (`rename`), Delete (`rm`), Copy Path (clipboard), Reveal in file manager (`Cmd.revealPath`)
- Open file: for directories → navigate; for files → `Cmd.openExternalUrl` or `Cmd.spawn(xdg-open)` via service? Use `Cmd.spawn` or `openFile` service wrapper.
- Error banner + status bar feedback

### Details / Preview Pane (right, resizable via `split`)
- Selected file metadata: path, size, modified, permissions, kind (dir/file/symlink)
- Text preview (first 8KB) for text files via `readFilePreview` service
- Image placeholder (future: runtime ImageId)

### Toolbar & Status
- Buttons: Back, Forward, Up, Home, Refresh, New Folder, New File
- Path input (editable `text-field` with `on-submit` → navigate)
- Search field (filters `visibleEntries`)
- View toggle (`toggle-group` with `list`/`grid`)
- Status bar: `"{filteredCount} items • {selectedName} • {currentPath}"`, free space hint

### Dialogs
- `dialog` for New Folder/File name, Rename, Delete confirmation (model-driven visibility)

---

## 3. Architecture

```
app.json  ──>  id: com.native.explorer, platforms: [linux, macos], permissions: [filesystem, clipboard], capabilities: [native_views, gpu_surfaces]
src/
  shared.ts       -- boundary types: FileEntry, ListDirRequest/Result, StatResult, MountInfo, etc. (imported by core + services)
  core.ts         -- Model, Msg, update, derived helpers (visibleEntries, sortedEntries, breadcrumbs, history)
  app.native      -- declarative UI (split, tree, table, dialogs, context menus)
  services/
    fs.ts         -- sync fs operations (readdirSync, statSync, mkdirSync, etc.) exposed as typed operations
```

### 3.1 app.json Responsibilities
- Identity, icons (`assets/icon.png`), platforms, permissions, capabilities
- `shell.windows[0]` with `gpu_surface` view labelled `main-canvas`
- `security.navigation.allowed_origins: [zero://app]`, external_links deny, system web_engine

### 3.2 shared.ts — Boundary Records (single source of truth)
```ts
export interface FileEntry { readonly name: Bytes; readonly path: Bytes; readonly isDirectory: boolean; readonly isFile: boolean; readonly isSymlink: boolean; readonly size: number; readonly mtimeMs: number; readonly mode: number; readonly hidden: boolean; }
export interface ListDirRequest { readonly path: Bytes; readonly showHidden: boolean; }
export interface ListDirResult { readonly entries: readonly FileEntry[]; readonly freeBytes: number; readonly totalBytes: number; }
export interface StatRequest { readonly path: Bytes; }
export interface MkdirRequest { readonly path: Bytes; }
export interface RenameRequest { readonly from: Bytes; readonly to: Bytes; }
export interface DeleteRequest { readonly path: Bytes; readonly recursive: boolean; }
export interface ReadPreviewRequest { readonly path: Bytes; readonly maxBytes: number; }
export interface MountInfo { readonly mount: Bytes; readonly label: Bytes; }
```

### 3.3 Services Layer (`src/services/fs.ts`)
- **Why sync?** Service ops must be synchronous (NS1065 rule). Use `fs.*Sync` from `node:fs`, `path`, `os`.
- Operations (each exported sync function becomes `fs.<name>` via `@native-sdk/services`):
  - `listDir(req: ListDirRequest): ListDirResult` — readdir, stat each, filter hidden, sort by name; also statfs for free space (via `fs.statfsSync` if available else dummy).
  - `listMounts(): readonly MountInfo[]` — return `[/, /home, XDG dirs, /media/*]` discovered via `fs.readdirSync("/media")`.
  - `statPath(req: StatRequest): FileEntry` — single stat
  - `createDir(req: MkdirRequest): { ok: boolean }` — `mkdirSync({recursive:true})`
  - `createFile(path: Bytes): { ok: boolean }` — `writeFileSync(path, "", {flag:"wx"})`
  - `renamePath(req: RenameRequest): { ok: boolean }`
  - `deletePath(req: DeleteRequest): { ok: boolean }` — `rmSync`
  - `readPreview(req: ReadPreviewRequest): Bytes` — read first N bytes, return raw
  - `getHome(): Bytes` and `getDrives()` helpers

 Error shape: throw `{kind:"io", message:"reason"}` → JSON bytes on err arm.

### 3.4 Core Model (`src/core.ts`)
```ts
Model {
  currentPath: Uint8Array
  history: readonly Uint8Array[]   // bytes paths
  historyIndex: number
  entries: readonly FileEntry[]
  filteredEntries: derived? or computed via helper
  selectedName: Uint8Array // empty = none
  searchQuery: Uint8Array
  showHidden: boolean
  sortBy: "name"|"size"|"modified"|"type"
  sortOrder: "asc"|"desc"
  viewMode: "list"|"grid"
  loading: boolean
  errorMsg: Uint8Array
  dialog: "none"|"new_folder"|"new_file"|"rename"|"delete"
  dialogInput: Uint8Array
  pathInput: Uint8Array  // editable breadcrumb input
  breadcrumbs: derived helper
  quickAccess: readonly QuickItem[]
}
Msg =
  | {kind:"navigate"; path: Uint8Array}
  | {kind:"navigate_up"}
  | {kind:"navigate_home"}
  | {kind:"navigate_root"}
  | {kind:"go_back"} | {kind:"go_forward"} | {kind:"refresh"}
  | {kind:"path_input"; text: Uint8Array} | {kind:"path_submit"}
  | {kind:"search_input"; text: Uint8Array}
  | {kind:"toggle_hidden"}
  | {kind:"set_sort"; by: SortBy} | {kind:"toggle_sort_order"}
  | {kind:"set_view"; mode: ViewMode}
  | {kind:"select"; name: Uint8Array} | {kind:"open_selected"} | {kind:"open_path"; path: Bytes}
  | {kind:"list_ok"; result: ListDirResult} | {kind:"list_err"; error: Uint8Array}
  | {kind:"create_folder"} | {kind:"create_file"} | {kind:"dialog_input"; text: Uint8Array} | {kind:"dialog_confirm"} | {kind:"dialog_cancel"}
  | {kind:"rename_start"} | {kind:"delete_start"} | {kind:"delete_confirm"}
  | {kind:"operation_ok"} | {kind:"operation_err"; error: Uint8Array}
  | {kind:"preview_loaded"; content: Uint8Array} | {kind:"preview_err"; error: Uint8Array}
  | {kind:"copy_path"} | {kind:"reveal_in_manager"}
  | {kind:"select_quick"; path: Bytes}
```

`update` routes:
- navigation msgs → push history, set loading, return `[model, fsListDir({path, showHidden})]`
- service result msgs → set entries, clear loading, optionally trigger preview
- dialog msgs → validate, call matching service op (`fsCreateDir`, `fsRenamePath`, etc.), on success re-list dir
- `initialModel()` → home or "/" + boot list command

Derived helpers (exported for markup):
- `visibleEntries(model): readonly FileEntry[]` — filter by searchQuery, sort by sortBy/sortOrder
- `breadcrumbs(model): readonly Breadcrumb[]` — split currentPath by "/"
- `selectedEntry(model): FileEntry|undefined`
- `statusText(model): Uint8Array`-like? Actually number + string composition via expressions; helpers return numbers.

### 3.5 UI (`src/app.native`)
Structure (single `<column>` root):

```
<column gap="0" grow="1" background="background">
  <!-- Titlebar -->
  <row gap="8" padding="8" cross="center" background="surface_subtle" border-color="border">
    <button size="sm" icon="chevron-left" on-press="go_back" label="Back"/>
    <button size="sm" icon="chevron-right" on-press="go_forward" label="Forward"/>
    <button size="sm" icon="arrow-up" on-press="navigate_up" label="Up"/>
    <button size="sm" icon="house" variant="ghost" on-press="navigate_home">Home</button>
    <separator/>
    <text-field text="{pathInput}" placeholder="/home/user" on-input="path_input" on-submit="path_submit" grow="1"/>
    <search-field placeholder="Filter…" text="{searchQuery}" on-input="search_input" width="200"/>
    <button size="sm" variant="ghost" icon="refresh-cw" on-press="refresh" label="Refresh"/>
    <toggle-group label="View">
      <toggle-button size="sm" selected="{viewMode == 'list'}" on-toggle="set_view_list">List</toggle-button>
      <toggle-button size="sm" selected="{viewMode == 'grid'}" on-toggle="set_view_grid">Grid</toggle-button>
    </toggle-group>
    <row gap="4" cross="center"><checkbox checked="{showHidden}" on-toggle="toggle_hidden"/><text size="sm">Hidden</text></row>
  </row>

  <!-- Breadcrumb bar -->
  <row gap="2" padding="6" cross="center" background="surface">
    <for each="breadcrumbs" as="crumb">
      <button size="sm" variant="ghost" on-press="navigate:{crumb.path}">{crumb.name}</button>
      <text foreground="text_muted">/</text>
    </for>
  </row>
  <separator/>

  <!-- Main split: sidebar | content | details -->
  <split value="{sidebarSplit}" on-resize="sidebar_resized" grow="1">
    <column gap="0" min-width="160" background="surface_subtle">
      <!-- Sidebar scroll -->
      <scroll grow="1"><column gap="6" padding="8">
        <text weight="medium" foreground="text_muted" size="sm">Quick Access</text>
        <for each="quickAccess" key="path" as="q">
          <list-item icon="{q.icon}" label="{q.label}" selected="{q.path == currentPath}" on-press="select_quick:{q.path}"><text>{q.label}</text></list-item>
        </for>
        <separator/>
        <text ...>Places</text>
        <for each="places" as="p"> ... </for>
      </column></scroll>
      <row gap="4" padding="8"><button size="sm" grow="1" on-press="create_folder">New Folder</button><button size="sm" grow="1" on-press="create_file">New File</button></row>
    </column>

    <split value="{detailSplit}" on-resize="detail_resized">
      <!-- Center: toolbar + file list -->
      <column gap="0" grow="1">
        <row gap="8" padding="6" cross="center"><text foreground="text_muted">{visibleEntries.length} items</text><spacer grow="1"/><select placeholder="Sort by" .../></row>
        <separator/>
        <scroll grow="1">
          <if test="{loading}"><row padding="16" main="center"><spinner/><text>Loading {currentPath}…</text></row></if>
          <else>
            <if test="{viewMode == 'list'}">
              <table gap="1">
                <table-row gap="2" background="surface_subtle">
                  <table-cell> Name </table-cell><table-cell> Size </table-cell><table-cell> Modified </table-cell><table-cell> Type </table-cell>
                </table-row>
                <for each="visibleEntries" key="name" as="e">
                  <table-row gap="2" selected="{e.name == selectedName}">
                    <table-cell on-press="select:{e.name}" on-double-press="open_path:{e.path}">
                      <row gap="6" cross="center"><icon name="{e.isDirectory ? 'folder' : 'file-text'}"/><text overflow="ellipsis">{e.name}</text></row>
                    </table-cell>
                    <table-cell>{e.isDirectory ? '—' : e.sizeLabel}</table-cell> <!-- use helpers -->
                    <table-cell>...</table-cell>
                    <table-cell>{e.isDirectory ? 'Folder' : 'File'}</table-cell>
                    <context-menu>
                      <menu-item on-press="select:{e.name}">Select</menu-item>
                      <menu-item on-press="open_path:{e.path}">Open</menu-item>
                      <separator/>
                      <menu-item on-press="rename_start">Rename</menu-item>
                      <menu-item on-press="delete_start">Delete</menu-item>
                      <separator/>
                      <menu-item on-press="copy_path">Copy Path</menu-item>
                      <menu-item on-press="reveal_in_manager">Reveal</menu-item>
                    </context-menu>
                  </table-row>
                </for>
              </table>
            </if>
            <else><!-- grid -->
              <grid columns="4" gap="8" padding="8">
                <for each="visibleEntries" as="e">
                  <card padding="8" selected="{e.name == selectedName}" on-press="select:{e.name}" on-double-press="open_path:{e.path}">
                    <column gap="4" cross="center"><icon name="{e.isDirectory ? 'folder' : 'file-text'}" width="32" height="32"/><text>{e.name}</text></column>
                  </card>
                </for>
              </grid>
            </else>
          </else>
        </scroll>
        <if test="{errorMsg.length > 0}"><alert text="Error"><text>{errorMsg}</text></alert></if>
      </column>

      <!-- Details pane -->
      <column gap="8" padding="12" background="surface" min-width="220">
        <text weight="medium">Details</text>
        <if test="{selectedName.length == 0}"><text foreground="text_muted">No selection</text></if>
        <else>
          <text>{selectedName}</text>
          <text foreground="text_muted">{selectedDetail}</text>
          <separator/>
          <text weight="medium">Preview</text>
          <scroll grow="1"><code source="{previewContent}" language="tsx" wrap="true"/></scroll>
        </else>
        <spacer grow="1"/>
        <row gap="4"><button size="sm" variant="outline" on-press="copy_path">Copy Path</button><button size="sm" variant="outline" on-press="reveal_in_manager">Reveal</button></row>
      </column>
    </split>
  </split>

  <status-bar>{statusText} | {currentPath}</status-bar>

  <!-- Dialogs -->
  <if test="{dialog == 'new_folder'}"><dialog text="New Folder"><column gap="8" padding="16"><text-field placeholder="Folder name" text="{dialogInput}" on-input="dialog_input" autofocus="true"/><row gap="8"><button variant="primary" on-press="dialog_confirm">Create</button><button variant="ghost" on-press="dialog_cancel">Cancel</button></row></column></dialog></if>
  <!-- similar for new_file, rename, delete -->
</column>
```

Styling: design tokens (`surface`, `background`, `text`, `text_muted`, `border`, `accent`), radius `md`, focus rings default.

---

## 4. Build & Runtime Steps

1. **Scaffold** — `pnpm dlx @native-sdk/cli init` (ts-core), set `platforms: ["linux","macos"]`, add permissions.
2. **Shared** — write `src/shared.ts` (boundary records).
3. **Services** — write `src/services/fs.ts` (8 ops) + `src/services/system.ts` (optional mounts).
4. **Core** — write `src/core.ts` implementing `Model/Msg/update/initialModel/subscriptions` + helpers.
5. **UI** — write `src/app.native` (imports, templates, root layout); add `src/components/` if needed.
6. **Assets** — generate `assets/icon.png` (file explorer icon, 1024²).
7. **Check** — `pnpm dlx @native-sdk/cli check` (subset + markup typed check after first build).
8. **Dev** — `pnpm dlx @native-sdk/cli dev --core` for logic, `native dev` for window.
9. **Build** — `pnpm dlx @native-sdk/cli build` → `zig-out/bin/explorer`.
10. **Package** — `pnpm dlx @native-sdk/cli package --target linux` (deb/tar).

Validation commands:
```
native check
native build
native doctor --strict
```

---

## 5. File Layout (final)

```
explorer/
  app.json
  package.json / tsconfig.json
  assets/icon.png
  src/
    shared.ts
    core.ts
    app.native
    services/
      fs.ts
  PLAN.md
  README.md
```

---

## 6. Risks & Mitigations

- **Filesystem permission `rejected` on external paths** → request `filesystem` permission, resolve paths via service before checking; show error in banner.
- **1 MiB read bound** → preview only first 8–64 KiB, never full file.
- **Service sync constraint** → use `*Sync` APIs; no async/await.
- **Large directories (10k entries)** → virtualized list, pagination, or cap at 5k with notice.
- **Symlinks & special files** → detect via `lstatSync`, show badge, avoid follow loops.
- **Linux display server differences (X11/Wayland)** → Native SDK abstracts via `system` web_engine; keep `gpu_backend` agnostic (auto).
- **Model heap 1 MiB** → keep entries compact (bytes paths), limit preview bytes, avoid storing full file contents.

---

## 7. Acceptance Criteria

- `native check` passes clean (subset + markup typed).
- `native build` produces Linux binary (and macOS dev binary) without errors.
- App launches with window 1100×720, shows `$HOME` listing, navigates folders via double-click/breadcrumb/back/forward/up/home.
- Sidebar Quick Access works; search filters; hidden toggle works; view toggle switches list/grid; sort works.
- New Folder/File/Rename/Delete round-trips through service and refreshes listing.
- Copy Path puts path on clipboard, Reveal opens system file manager, errors surface clearly.
- Details pane shows metadata + text preview; status bar accurate.
- No JS runtime in binary; logic runs both under `native dev --core` and natively.

---

## 8. Next Iterations (out of scope v1)

- Bookmarks persistence via `Cmd.store` or `persist` capability
- Icons by mime type, image thumbnails via `Cmd.imageLoad`
- Drag & drop, multi-select, bulk operations
- Integrated terminal (`Cmd.ptySpawn`)
- Find in files, recent files, trash integration, permissions editor
```

