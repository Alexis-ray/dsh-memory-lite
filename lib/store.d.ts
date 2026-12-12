export type Scope = 'global' | 'project';
export type Confidence = 'low' | 'medium' | 'high';
export type MemoryKind = 'user' | 'feedback' | 'project' | 'reference';
export type AnyScope = Scope | 'both';
/** Fixed group order used by the generated `MEMORY.md` index. */
export declare const MEMORY_KINDS: readonly MemoryKind[];
export declare const DEFAULT_DESCRIPTION_MAX_CHARS = 160;
export interface MemoryRecord {
    id: string;
    title: string;
    kind: MemoryKind;
    /** One-line summary. When absent, `parse` derives it from the body (see `descriptionDerived`). */
    description?: string;
    /** Internal flag: `description` came from the first body line and must never be serialized. */
    descriptionDerived?: boolean;
    body: string;
    scope: Scope;
    projectPath?: string;
    tags: string[];
    confidence: Confidence;
    createdAt: string;
    updatedAt: string;
    source?: string;
}
export interface SaveInput {
    title: string;
    body: string;
    kind?: MemoryKind;
    description?: string;
    scope?: Scope;
    projectPath?: string;
    tags?: string[];
    confidence?: Confidence;
    source?: string;
}
/** Partial update; omitted fields keep their stored value. */
export interface UpdateInput {
    title?: string;
    body?: string;
    kind?: MemoryKind;
    description?: string;
    tags?: string[];
    confidence?: Confidence;
}
export declare class MemoryError extends Error {
    constructor(message: string);
}
/** Windows-safe canonical form used as the project key: lowercase drive, `/` separators, no trailing separator. */
export declare function normalizePath(input: string): string;
/** Stable per-directory key; renaming the directory produces a new key (documented limitation). */
export declare function projectKey(cwd: string): string;
/** Keep letters, digits and CJK; collapse everything else into single dashes. */
export declare function slugify(title: string): string;
export declare function isMemoryKind(value: unknown): value is MemoryKind;
/**
 * First meaningful body line, one-lined and capped; used when no explicit
 * description exists. Skips empty lines, quote blocks (`>`), headings (`#`)
 * and `---` rules; if every line is noise, falls back to the first non-empty
 * line so old records keep their previous behaviour.
 */
export declare function deriveDescription(body: string, maxChars?: number): string;
export interface StoreOptions {
    vaultPath: string;
    redactSecrets?: boolean;
    maxFileBytes?: number;
    /** Regenerate `MEMORY.md` after save/update/forget; default true. */
    autoIndex?: boolean;
    /** One-line description cap in code points; default 160. */
    descriptionMaxChars?: number;
}
export interface IndexEntry {
    record: MemoryRecord;
    /** Absolute path of the source `.md` file; its basename is the link target. */
    file: string;
}
/**
 * Render the human-facing `MEMORY.md` index: fixed kind groups, newest first
 * inside a group. This is derived data and is rewritten atomically, never read
 * back as a memory.
 */
export declare function renderMemoryIndex(title: string, entries: readonly IndexEntry[], updatedAt: string): string;
/** Markdown-backed memory store. One vault, one directory per project key. */
export declare class MemoryStore {
    readonly vaultPath: string;
    private readonly redactSecrets;
    private readonly maxFileBytes;
    private readonly autoIndex;
    private readonly descriptionMaxChars;
    private readonly locks;
    constructor(options: StoreOptions);
    /** Default vault location: `<DSH_HOME>/memory-vault`, else `~/.dsh/memory-vault`. */
    static defaultVaultPath(): string;
    dirFor(scope: Scope, cwd?: string): string;
    private ensureDir;
    /** Serialize writes to one path so two tool calls cannot interleave. */
    private withLock;
    private assertTitle;
    private assertKind;
    private assertSafe;
    /** Explicit description: one line, <= descriptionMaxChars code points; empty means "no description". */
    private normalizeDescription;
    save(input: SaveInput): Promise<MemoryRecord & {
        path: string;
    }>;
    /**
     * Update one memory in place. `id` and `createdAt` never change; `updatedAt`
     * is refreshed. A title change renames the file (`<slug>-<id>.md`): the new
     * file is written first, then the old one is removed, so a crash between the
     * two steps can at worst leave a duplicate, never lose the memory.
     */
    update(id: string, patch: UpdateInput, cwd?: string): Promise<MemoryRecord & {
        path: string;
    }>;
    /**
     * Read one memory by exact id. Visibility follows SPEC §1: only `global` plus
     * the caller's own project directory (when `cwd` resolves) are searched, so a
     * session in directory B can never read directory A's project memory by id.
     */
    get(id: string, cwd?: string): Promise<MemoryRecord>;
    list(scope: AnyScope, cwd?: string): Promise<MemoryRecord[]>;
    /** Archive (soft delete) one memory; same per-directory visibility rule as `get`. */
    forget(id: string, cwd?: string): Promise<string>;
    /** List all project vaults recorded on disk (helpful to spot renamed/orphaned directories). */
    listProjects(): Promise<Array<{
        key: string;
        path?: string;
        name?: string;
        count: number;
    }>>;
    /**
     * Migrate all project-scoped memories from an old working directory to a new one
     * (e.g. after renaming or moving a workspace folder). Rewrites `projectPath`,
     * refreshes `project.json` and `MEMORY.md`, and skips ids already in the target.
     */
    migrateProject(fromCwd: string, toCwd: string, options?: {
        keepSource?: boolean;
    }): Promise<{
        fromKey: string;
        toKey: string;
        migrated: number;
        skipped: number;
    }>;
    /**
     * Rebuild `MEMORY.md` for one directory from the files on disk. Derived data:
     * a failure here must never fail the primary memory write.
     */
    private refreshIndex;
    /** `Global` for the global directory, else the project name recorded in `project.json`. */
    private indexTitle;
    /**
     * Resolve one id inside the caller's visible directories. The id must be a
     * full `yyyymmdd-hhmm-xxxx` value and the file's own frontmatter must agree,
     * so a suffix or a mislabelled filename can never resolve to a record.
     */
    private locate;
    /** Directories one caller may address: `global` plus its own project directory. */
    private allowedDirs;
    private dirsFor;
    /** Match `<slug>-<id>.md` against the FULL id inside the allowed directories only. */
    private findFile;
    /** tmp file + fsync + rename: a kill can lose the write, never leave a torn file. */
    private writeAtomic;
}
export declare function serialize(record: MemoryRecord): string;
export declare function parse(raw: string, descriptionMaxChars?: number): MemoryRecord;
