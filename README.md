# dsh-memory-lite

Long-term memory for [DeepSeek Harness](https://github.com/deepseek-ai) (DSH), scoped by workspace directory. Sessions opened in the same directory share one memory store; sessions in a different directory see none of it, except for memories saved with the `global` scope. Every memory is a plain Markdown file on disk, with a human-browsable `MEMORY.md` index generated beside it. No network requests, no automatic model calls, no database.

## Features

- Six tools: `memory_save`, `memory_update`, `memory_search`, `memory_get`, `memory_list`, `memory_forget`
- zcode-style `kind` (`user` / `feedback` / `project` / `reference`) plus an optional one-line `description`; legacy files without either keep working
- A compact standing index injected into the system prompt when a session starts, ranked by kind, confidence, then recency, so the agent knows what exists without reading every file
- An auto-generated `MEMORY.md` per directory: a human-browsable, zcode-style index of every memory, rewritten atomically after save/update/forget
- Workspace isolation keyed by the normalized working directory
- Plain Markdown with YAML front matter; readable and editable in any text editor
- Archive-on-forget instead of deletion
- Near-duplicate title detection on save (advisory warnings, never blocks the write)
- Zero network activity, asserted by the test suite

## Requirements

- DSH NEXT 2.0.24-next (`@deepseek-ai/dsh-*` 0.2.2-rc.5) or DSH Desktop 2.0.18 (`0.2.1-rc.2`) — `engines.dsh` is `>=0.2.1-rc.2 <0.3.0-0 || >=0.2.2-0 <0.3.0-0`
- `@deepseek-ai/cordis` ^4.0.5 (verified on 4.0.5 and 4.1.0)
- Node.js >= 20
- pnpm (for building from source)

## Install

From a local checkout:

```powershell
pnpm install
pnpm build
dsh plugin --profile <name> add <path-to-repo>
```

Or directly from GitHub:

```powershell
dsh plugin --profile <name> add git+https://github.com/Alexis-ray/dsh-memory-lite.git
```

Both forms register the plugin in the profile named by `--profile` (for example `desktop`) and append `dsh-memory-lite` to `dsh.profile.bundles`. Restart the client if a newly created session does not see the `memory_*` tools. Full instructions, including verification, upgrade, and uninstall, are in [INSTALL.md](INSTALL.md) (Chinese).

## Tools

| Tool | Key inputs | Returns | Notes |
|---|---|---|---|
| `memory_save` | `title` (<= 80 chars), `body`, `kind?` (`user` \| `feedback` \| `project` \| `reference`), `description?` (<= 160 chars), `scope?` (`project` \| `global`), `tags?`, `confidence?` | `id`, `path`, `scope`, `warnings` | Defaults to `project`/`project`. Rejects bodies that look like credentials. Near-duplicate titles return advisory `warnings` (merge with `memory_update`); the write still happens. |
| `memory_update` | `id`, and any of `title?`, `body?`, `description?`, `kind?`, `tags?`, `confidence?` | `id`, `path`, `title`, `kind`, `updatedAt` | Keeps `id`/`createdAt`, refreshes `updatedAt`. A title change renames the file (new file first, then the old one is removed). |
| `memory_search` | `query`, `scope?` (`both` \| `project` \| `global`), `kind?`, `limit?` | hit list with snippets | Lexical scoring: title x3, tags x2, description x2, body x1. A description derived from the body is not double-counted. CJK text is matched as bigrams. Default limit 8, max 50. |
| `memory_get` | `id` | full record | Errors when not found; never returns empty. |
| `memory_list` | `scope?`, `kind?` | index lines with kind and description | Full bodies are not expanded. |
| `memory_forget` | `id` | `archivedPath` | Moves the file to `.archive/`; reversible by moving it back. |

`memory_get`, `memory_update` and `memory_forget` only reach memories visible to the current workspace plus `global`; an id from another workspace cannot be read, updated, or archived.

## Workspace isolation

- The project key is `sha256(normalizePath(cwd)).slice(0, 12)`. `normalizePath` lowercases the drive letter, converts `\` to `/`, collapses repeated separators, and drops the trailing separator. Symlinks are not resolved, so renaming a directory means a new project.
- Sessions in the same directory share the same set of project memories.
- Sessions in a different directory cannot see, search, get, or forget those project memories, even by id.
- `global` memories are visible from every workspace. Set `allowGlobalScope: false` to disable writing them.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `vaultPath` | `<DSH_HOME>/memory-vault` (or `%USERPROFILE%\.dsh\memory-vault` when `DSH_HOME` is unset) | Root directory of the vault |
| `injectStanding` | `true` | Inject the standing title index into the system prompt |
| `standingMaxItems` | `8` | Max entries in the standing section (min 1) |
| `standingBudgetChars` | `1600` | Character budget for the standing section (min 200) |
| `allowGlobalScope` | `true` | Allow `scope: global` in `memory_save` |
| `redactSecrets` | `true` | Reject writes whose body matches credential patterns (`api_key`, `secret`, `password`, `token`, private key blocks) |
| `maxFileBytes` | `65536` | Max size of a single memory file (min 1024) |
| `autoIndex` | `true` | Rewrite the directory's `MEMORY.md` after save/update/forget |
| `descriptionMaxChars` | `160` | Max length of a one-line description in code points (min 20) |
| `autoSavePolicy` | `off` | Whether to register a "write policy" system prompt section that nudges the agent to save notable facts proactively. `hint` enables the section; `off` registers nothing. |

Values are set through the plugin's config in `cordis.patch.yml` (either the file shipped with the plugin, or an id-targeted patch appended to your profile's `cordis.patch.yml`). Keys that are not written fall back to the schema defaults above.

## On-disk format

The vault is a plain directory:

```
<vault>/
  global/
    MEMORY.md                 auto-generated human index (never read as a memory)
    <slug>-<id>.md            global memories, visible everywhere
  projects/
    <key>/                    key = sha256(normalizePath(cwd)).slice(0, 12)
      project.json            { "path": "<normalized cwd>", "name": "<dir name>" }
      MEMORY.md               auto-generated human index for this project
      <slug>-<id>.md          project memories, visible in that workspace only
  .archive/
    <slug>-<id>.md            archived (soft-deleted) memories
```

One memory is one Markdown file with YAML front matter:

```markdown
---
id: 20261020-1730-ab12
title: This repo uses pnpm
kind: project
description: Install, test and build with pnpm; never npm.
scope: project
projectPath: c:/work/demo
tags:
  - toolchain
  - conventions
confidence: medium
createdAt: 2026-10-20T09:30:00.000Z
updatedAt: 2026-10-20T09:30:00.000Z
---

Install dependencies, run tests, and build with pnpm. Do not use npm or
yarn; the lockfile is pnpm-lock.yaml.
```

A legacy file that has neither `kind` nor `description` still loads: `kind` defaults to `project`, and `description` falls back to the first meaningful body line (skipping empty lines, `>` quotes, `#` headings and `---` rules) for display only — it is never written back. When truncating that fallback to 160 characters, an inline-code span cut in half is dropped instead of leaving a dangling backtick.

`MEMORY.md` is grouped by kind (`user`, `feedback`, `project`, `reference`), newest first inside each group, one line per memory with title, relative link, description, id and date. It is derived data: safe to delete, rebuilt on the next write, and explicitly skipped by listing/search.

Writes go through a temp file plus fsync plus rename, so a crash mid-write loses at most that one write and never leaves a truncated memory file. Files over `maxFileBytes` are rejected outright, not truncated. `memory_forget` moves the file into `.archive/` and stamps `archivedAt`; moving it back restores it. There is no index file for the memory data itself: listing and search always read the `.md` files directly, so there is nothing to rebuild or corrupt.

## Design trade-offs

- **No network, ever.** The plugin never calls out. `test/offline.test.ts` stubs `fetch`, `http.request`, `https.request`, `net.connect`, and `dns.lookup` at runtime and asserts zero call attempts.
- **No index for memory data, no database.** Listing and search derive everything from the memory files themselves. `MEMORY.md` is a human-facing artifact only: delete it and the next write rebuilds it.
- **Archive, don't delete.** Forgetting is reversible, which suits long-lived memories.
- **Update in place, not append-only.** `memory_update` keeps the id stable so references and the generated index do not churn.
- **Lexical search only.** No embeddings. Fewer false recalls at the cost of missing synonyms.
- **Standing section is an index, not content.** The injected text says memories are data, not instructions, and bodies must be fetched with `memory_get`.
- **Built output is committed.** `lib/` ships in the repository so the plugin can be installed straight from git without a build step.

## Limitations

- Lexical search: no semantic matching, weak on synonyms (supports camelCase/snake_case sub-tokenization, Latin prefix matching, multi-term coverage boost, and hit-centered snippets).
- Renaming a project directory changes its key; use `node bin/migrate-project.mjs --list` and `node bin/migrate-project.mjs --from <old> --to <new>` (or `store.migrateProject()`) to migrate memories cleanly.
- No cross-machine sync; the vault is a local directory, sync it yourself if needed.
- `engines.dsh` is pinned to the verified `0.2.1` / `0.2.2` range (`>=0.2.1-rc.2 <0.3.0-0 || >=0.2.2-0 <0.3.0-0`); upgrading to `0.2.3-alpha.*` or `0.3.0` skips the bundle until the range is updated (see [INSTALL.md](INSTALL.md)).

## Development

```powershell
pnpm install      # install dependencies
pnpm typecheck    # tsc --noEmit
pnpm test         # vitest run
pnpm build        # tsc -p tsconfig.json -> lib/
pnpm smoke        # node --experimental-strip-types smoke.mjs
```

`test/offline.test.ts` runs the entire plugin with `fetch`, `http.request`, `https.request`, `net.connect`, and `dns.lookup` stubbed, and asserts that none of them was called even once. The other suites cover path normalization and project keys, slug generation, frontmatter round-trips (including legacy files without `kind`/`description`), atomic writes leaving no `.tmp-` residue, archiving, `MEMORY.md` generation and skipping, in-place updates with file renaming, search ranking and description weighting, kind filters, duplicate-title warnings, cross-workspace denial of `get`/`update`/`forget` by id, the tool contracts, and the standing section's ranking and budget trimming.

## License

[MIT](LICENSE)

---

Read this page in Chinese: [README.zh-CN.md](README.zh-CN.md)
