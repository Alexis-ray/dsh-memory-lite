import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import YAML from 'yaml';

export type Scope = 'global' | 'project';
export type Confidence = 'low' | 'medium' | 'high';
export type MemoryKind = 'user' | 'feedback' | 'project' | 'reference';
export type AnyScope = Scope | 'both';

/** Fixed group order used by the generated `MEMORY.md` index. */
export const MEMORY_KINDS: readonly MemoryKind[] = ['user', 'feedback', 'project', 'reference'];

export const DEFAULT_DESCRIPTION_MAX_CHARS = 160;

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

export class MemoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryError';
  }
}

/** Windows-safe canonical form used as the project key: lowercase drive, `/` separators, no trailing separator. */
export function normalizePath(input: string): string {
  let value = input.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (/^[a-zA-Z]:\//.test(value)) value = `${value[0]?.toLowerCase() ?? ''}${value.slice(1)}`;
  if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
  return value;
}

/** Stable per-directory key; renaming the directory produces a new key (documented limitation). */
export function projectKey(cwd: string): string {
  return createHash('sha256').update(normalizePath(cwd)).digest('hex').slice(0, 12);
}

/** Keep letters, digits and CJK; collapse everything else into single dashes. */
export function slugify(title: string): string {
  const slug = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug.length > 0 ? slug : 'memory';
}

function newId(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

const SECRET_PATTERNS = [/api[_-]?key/i, /secret/i, /passw(or)?d/i, /BEGIN [A-Z ]*PRIVATE KEY/, /\btoken\s*[:=]/i];

const MAX_TITLE_CODEPOINTS = 80;

/** Full id shape (`yyyymmdd-hhmm-<4 hex>`); anything shorter is never a lookup key. */
const ID_PATTERN = /^\d{8}-\d{4}-[0-9a-f]{4}$/;

export function isMemoryKind(value: unknown): value is MemoryKind {
  return typeof value === 'string' && (MEMORY_KINDS as readonly string[]).includes(value);
}

/** Collapse any whitespace to single spaces and cap by code points (not UTF-16 units). */
function oneLine(value: string, maxChars: number): string {
  const chars = [...value.replace(/\s+/g, ' ').trim()];
  if (chars.length <= maxChars) return chars.join('');
  let cut = chars.slice(0, maxChars).join('');
  // Do not leave a half-open inline-code span at the truncation point.
  if ((cut.match(/`/g) ?? []).length % 2 === 1) {
    cut = cut.slice(0, cut.lastIndexOf('`')).trim();
  }
  return cut;
}

/** Quote blocks, headings and horizontal rules are structure, not description content. */
function isNoiseLine(line: string): boolean {
  return line.startsWith('>') || line.startsWith('#') || /^-{3,}$/.test(line);
}

/**
 * First meaningful body line, one-lined and capped; used when no explicit
 * description exists. Skips empty lines, quote blocks (`>`), headings (`#`)
 * and `---` rules; if every line is noise, falls back to the first non-empty
 * line so old records keep their previous behaviour.
 */
export function deriveDescription(body: string, maxChars = DEFAULT_DESCRIPTION_MAX_CHARS): string {
  const lines = body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim());
  const meaningful = lines.find((line) => line.length > 0 && !isNoiseLine(line));
  if (meaningful !== undefined) return oneLine(meaningful, maxChars);
  const firstNonEmpty = lines.find((line) => line.length > 0);
  return firstNonEmpty === undefined ? '' : oneLine(firstNonEmpty, maxChars);
}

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
export function renderMemoryIndex(title: string, entries: readonly IndexEntry[], updatedAt: string): string {
  const lines: string[] = [
    `# ${title} 记忆索引`,
    `> 自动生成，请勿手改；共 ${entries.length} 条，更新于 ${updatedAt}`,
    '',
  ];
  for (const kind of MEMORY_KINDS) {
    const group = entries
      .filter((entry) => entry.record.kind === kind)
      .sort((a, b) => b.record.updatedAt.localeCompare(a.record.updatedAt));
    if (group.length === 0) continue;
    lines.push(`## ${kind}`);
    for (const { record, file } of group) {
      const description = record.description ?? deriveDescription(record.body);
      const suffix = description.length > 0 ? ` — ${description}` : '';
      lines.push(`- [${record.title}](${basename(file)})${suffix} · \`${record.id}\` · ${record.updatedAt.slice(0, 10)}`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** Markdown-backed memory store. One vault, one directory per project key. */
export class MemoryStore {
  readonly vaultPath: string;
  private readonly redactSecrets: boolean;
  private readonly maxFileBytes: number;
  private readonly autoIndex: boolean;
  private readonly descriptionMaxChars: number;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(options: StoreOptions) {
    this.vaultPath = options.vaultPath;
    this.redactSecrets = options.redactSecrets ?? true;
    this.maxFileBytes = options.maxFileBytes ?? 65_536;
    this.autoIndex = options.autoIndex ?? true;
    this.descriptionMaxChars = options.descriptionMaxChars ?? DEFAULT_DESCRIPTION_MAX_CHARS;
  }

  /** Default vault location: `<DSH_HOME>/memory-vault`, else `~/.dsh/memory-vault`. */
  static defaultVaultPath(): string {
    const home = process.env.DSH_HOME?.trim();
    return home ? join(home, 'memory-vault') : join(homedir(), '.dsh', 'memory-vault');
  }

  dirFor(scope: Scope, cwd?: string): string {
    if (scope === 'global') return join(this.vaultPath, 'global');
    if (!cwd) throw new MemoryError('project scope requires a working directory');
    return join(this.vaultPath, 'projects', projectKey(cwd));
  }

  private async ensureDir(dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
  }

  /** Serialize writes to one path so two tool calls cannot interleave. */
  private withLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.then(run, run);
    const settled = next.catch(() => undefined);
    this.locks.set(key, settled);
    void settled.finally(() => {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    return next;
  }

  private assertTitle(title: string): string {
    const trimmed = title.trim();
    if (trimmed.length === 0) throw new MemoryError('memory title must not be empty');
    if ([...trimmed].length > MAX_TITLE_CODEPOINTS) {
      throw new MemoryError(`memory title is over ${MAX_TITLE_CODEPOINTS} characters`);
    }
    return trimmed;
  }

  private assertKind(kind: string): MemoryKind {
    if (!isMemoryKind(kind)) {
      throw new MemoryError(`memory kind must be one of ${MEMORY_KINDS.join(', ')}`);
    }
    return kind;
  }

  private assertSafe(input: { title: string; body: string; description?: string }): void {
    if (this.redactSecrets) {
      const haystack = `${input.title}\n${input.body}\n${input.description ?? ''}`;
      const hit = SECRET_PATTERNS.find((re) => re.test(haystack));
      if (hit) throw new MemoryError('refusing to store credential-like content (disable redactSecrets to override)');
    }
  }

  /** Explicit description: one line, <= descriptionMaxChars code points; empty means "no description". */
  private normalizeDescription(value: string): string | undefined {
    const line = value.replace(/\s+/g, ' ').trim();
    if (line.length === 0) return undefined;
    if ([...line].length > this.descriptionMaxChars) {
      throw new MemoryError(`memory description is over ${this.descriptionMaxChars} characters`);
    }
    return line;
  }

  async save(input: SaveInput): Promise<MemoryRecord & { path: string }> {
    const scope = input.scope ?? 'project';
    const title = this.assertTitle(input.title);
    this.assertSafe({
      title,
      body: input.body,
      ...(input.description === undefined ? {} : { description: input.description }),
    });
    const kind = this.assertKind(input.kind ?? 'project');
    const description = input.description === undefined ? undefined : this.normalizeDescription(input.description);
    const now = new Date();
    const id = newId(now);
    const dir = this.dirFor(scope, input.projectPath);
    await this.ensureDir(dir);
    if (scope === 'project' && input.projectPath) {
      const meta = join(dir, 'project.json');
      const payload = JSON.stringify({ path: normalizePath(input.projectPath), name: input.projectPath.split(/[\\/]/).filter(Boolean).pop() ?? '' }, null, 2);
      await this.writeAtomic(meta, `${payload}\n`);
    }
    const record: MemoryRecord = {
      id,
      title,
      kind,
      ...(description === undefined ? {} : { description }),
      body: input.body,
      scope,
      ...(scope === 'project' && input.projectPath ? { projectPath: normalizePath(input.projectPath) } : {}),
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      confidence: input.confidence ?? 'medium',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      ...(input.source === undefined ? {} : { source: input.source }),
    };
    const content = serialize(record);
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > this.maxFileBytes) {
      throw new MemoryError(`memory file is ${bytes} bytes, over the ${this.maxFileBytes} byte limit`);
    }
    const file = join(dir, `${slugify(record.title)}-${record.id}.md`);
    await this.withLock(file, () => this.writeAtomic(file, content));
    await this.refreshIndex(dir);
    return { ...record, path: file };
  }

  /**
   * Update one memory in place. `id` and `createdAt` never change; `updatedAt`
   * is refreshed. A title change renames the file (`<slug>-<id>.md`): the new
   * file is written first, then the old one is removed, so a crash between the
   * two steps can at worst leave a duplicate, never lose the memory.
   */
  async update(id: string, patch: UpdateInput, cwd?: string): Promise<MemoryRecord & { path: string }> {
    const { path: oldPath, record } = await this.locate(id, cwd);
    const title = patch.title === undefined ? record.title : this.assertTitle(patch.title);
    const body = patch.body === undefined ? record.body : patch.body;
    const kind = patch.kind === undefined ? record.kind : this.assertKind(patch.kind);
    let description: string | undefined;
    if (patch.description !== undefined) {
      description = this.normalizeDescription(patch.description);
    } else if (record.descriptionDerived !== true) {
      description = record.description;
    }
    this.assertSafe({ title, body, ...(description === undefined ? {} : { description }) });
    const updated: MemoryRecord = {
      id: record.id,
      title,
      kind,
      ...(description === undefined ? {} : { description }),
      body,
      scope: record.scope,
      ...(record.projectPath === undefined ? {} : { projectPath: record.projectPath }),
      tags: patch.tags === undefined ? record.tags : patch.tags.map((t) => t.trim()).filter(Boolean),
      confidence: patch.confidence ?? record.confidence,
      createdAt: record.createdAt,
      updatedAt: new Date().toISOString(),
      ...(record.source === undefined ? {} : { source: record.source }),
    };
    const content = serialize(updated);
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > this.maxFileBytes) {
      throw new MemoryError(`memory file is ${bytes} bytes, over the ${this.maxFileBytes} byte limit`);
    }
    const dir = dirname(oldPath);
    const newPath = join(dir, `${slugify(updated.title)}-${updated.id}.md`);
    await this.withLock(newPath, async () => {
      await this.writeAtomic(newPath, content);
      if (newPath !== oldPath) await fs.rm(oldPath, { force: true });
    });
    await this.refreshIndex(dir);
    // Re-read so a description derived from the (possibly new) body is accurate.
    const saved = parse(await fs.readFile(newPath, 'utf8'), this.descriptionMaxChars);
    return { ...saved, path: newPath };
  }

  /**
   * Read one memory by exact id. Visibility follows SPEC §1: only `global` plus
   * the caller's own project directory (when `cwd` resolves) are searched, so a
   * session in directory B can never read directory A's project memory by id.
   */
  async get(id: string, cwd?: string): Promise<MemoryRecord> {
    return (await this.locate(id, cwd)).record;
  }

  async list(scope: AnyScope, cwd?: string): Promise<MemoryRecord[]> {
    const dirs = this.dirsFor(scope, cwd);
    const out: MemoryRecord[] = [];
    for (const dir of dirs) out.push(...(await readDir(dir, this.descriptionMaxChars)));
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** Archive (soft delete) one memory; same per-directory visibility rule as `get`. */
  async forget(id: string, cwd?: string): Promise<string> {
    const { path, record } = await this.locate(id, cwd);
    const archiveDir = join(this.vaultPath, '.archive');
    await this.ensureDir(archiveDir);
    const target = join(archiveDir, `${slugify(record.title)}-${id}.md`);
    const withStamp = serialize({ ...record, updatedAt: new Date().toISOString() }).replace(
      /^---\n/,
      `---\narchivedAt: ${JSON.stringify(new Date().toISOString())}\n`,
    );
    await this.writeAtomic(target, withStamp);
    await fs.rm(path, { force: true });
    await this.refreshIndex(dirname(path));
    return target;
  }

  /** List all project vaults recorded on disk (helpful to spot renamed/orphaned directories). */
  async listProjects(): Promise<Array<{ key: string; path?: string; name?: string; count: number }>> {
    const projectsRoot = join(this.vaultPath, 'projects');
    let entries: string[];
    try {
      entries = await fs.readdir(projectsRoot);
    } catch {
      return [];
    }
    const out: Array<{ key: string; path?: string; name?: string; count: number }> = [];
    for (const key of entries) {
      const dir = join(projectsRoot, key);
      let stat;
      try {
        stat = await fs.stat(dir);
      } catch {
        continue;
      }
      if (!stat.isDirectory()) continue;
      let path: string | undefined;
      let name: string | undefined;
      try {
        const meta = JSON.parse(await fs.readFile(join(dir, 'project.json'), 'utf8')) as { path?: unknown; name?: unknown };
        if (typeof meta.path === 'string') path = meta.path;
        if (typeof meta.name === 'string') name = meta.name;
      } catch {
        /* project.json is optional for legacy directories */
      }
      const records = await readDirEntries(dir, this.descriptionMaxChars);
      out.push({
        key,
        ...(path === undefined ? {} : { path }),
        ...(name === undefined ? {} : { name }),
        count: records.length,
      });
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  /**
   * Migrate all project-scoped memories from an old working directory to a new one
   * (e.g. after renaming or moving a workspace folder). Rewrites `projectPath`,
   * refreshes `project.json` and `MEMORY.md`, and skips ids already in the target.
   */
  async migrateProject(
    fromCwd: string,
    toCwd: string,
    options: { keepSource?: boolean } = {},
  ): Promise<{ fromKey: string; toKey: string; migrated: number; skipped: number }> {
    const normalizedFrom = normalizePath(fromCwd);
    const normalizedTo = normalizePath(toCwd);
    const fromKey = projectKey(normalizedFrom);
    const toKey = projectKey(normalizedTo);
    if (fromKey === toKey) {
      return { fromKey, toKey, migrated: 0, skipped: 0 };
    }
    const fromDir = this.dirFor('project', normalizedFrom);
    const toDir = this.dirFor('project', normalizedTo);
    const sourceEntries = await readDirEntries(fromDir, this.descriptionMaxChars);
    if (sourceEntries.length === 0) {
      return { fromKey, toKey, migrated: 0, skipped: 0 };
    }
    await this.ensureDir(toDir);
    const targetExisting = new Set((await readDirEntries(toDir, this.descriptionMaxChars)).map((e) => e.record.id));
    const meta = join(toDir, 'project.json');
    const payload = JSON.stringify(
      { path: normalizedTo, name: normalizedTo.split('/').filter(Boolean).pop() ?? '' },
      null,
      2,
    );
    await this.writeAtomic(meta, `${payload}\n`);

    let migrated = 0;
    let skipped = 0;
    for (const { record, file } of sourceEntries) {
      if (targetExisting.has(record.id)) {
        skipped += 1;
        continue;
      }
      const nextRecord: MemoryRecord = {
        ...record,
        projectPath: normalizedTo,
      };
      const targetFile = join(toDir, `${slugify(nextRecord.title)}-${nextRecord.id}.md`);
      await this.withLock(targetFile, () => this.writeAtomic(targetFile, serialize(nextRecord)));
      if (!options.keepSource) {
        await fs.rm(file, { force: true });
      }
      migrated += 1;
    }

    await this.refreshIndex(toDir);
    if (!options.keepSource) {
      await this.refreshIndex(fromDir);
    }
    return { fromKey, toKey, migrated, skipped };
  }

  /**
   * Rebuild `MEMORY.md` for one directory from the files on disk. Derived data:
   * a failure here must never fail the primary memory write.
   */
  private async refreshIndex(dir: string): Promise<void> {
    if (!this.autoIndex) return;
    const file = join(dir, 'MEMORY.md');
    try {
      await this.withLock(file, async () => {
        const entries = await readDirEntries(dir, this.descriptionMaxChars);
        const title = await this.indexTitle(dir);
        await this.writeAtomic(file, renderMemoryIndex(title, entries, new Date().toISOString()));
      });
    } catch {
      /* MEMORY.md is best-effort derived state; the memory files are authoritative */
    }
  }

  /** `Global` for the global directory, else the project name recorded in `project.json`. */
  private async indexTitle(dir: string): Promise<string> {
    if (basename(dir) === 'global') return 'Global';
    try {
      const meta = JSON.parse(await fs.readFile(join(dir, 'project.json'), 'utf8')) as { name?: unknown };
      if (typeof meta.name === 'string' && meta.name.trim().length > 0) return meta.name.trim();
    } catch {
      /* older project directories may have no project.json */
    }
    return `Project ${basename(dir)}`;
  }

  /**
   * Resolve one id inside the caller's visible directories. The id must be a
   * full `yyyymmdd-hhmm-xxxx` value and the file's own frontmatter must agree,
   * so a suffix or a mislabelled filename can never resolve to a record.
   */
  private async locate(id: string, cwd?: string): Promise<{ path: string; record: MemoryRecord }> {
    if (!ID_PATTERN.test(id)) throw new MemoryError(`memory not found: ${id}`);
    const path = await this.findFile(id, this.allowedDirs(cwd));
    if (!path) throw new MemoryError(`memory not found: ${id}`);
    const record = parse(await fs.readFile(path, 'utf8'), this.descriptionMaxChars);
    if (record.id !== id) throw new MemoryError(`memory not found: ${id}`);
    return { path, record };
  }

  /** Directories one caller may address: `global` plus its own project directory. */
  private allowedDirs(cwd?: string): string[] {
    if (cwd === undefined) return [join(this.vaultPath, 'global')];
    return [join(this.vaultPath, 'global'), this.dirFor('project', cwd)];
  }

  private dirsFor(scope: AnyScope, cwd?: string): string[] {
    if (scope === 'global') return [join(this.vaultPath, 'global')];
    if (scope === 'project') return cwd ? [this.dirFor('project', cwd)] : [];
    return cwd ? [join(this.vaultPath, 'global'), this.dirFor('project', cwd)] : [join(this.vaultPath, 'global')];
  }

  /** Match `<slug>-<id>.md` against the FULL id inside the allowed directories only. */
  private async findFile(id: string, dirs: string[]): Promise<string | undefined> {
    for (const dir of dirs) {
      let entries: string[];
      try {
        entries = await fs.readdir(dir);
      } catch {
        continue;
      }
      const hit = entries.find((entry) => entry.endsWith(`-${id}.md`));
      if (hit) return join(dir, hit);
    }
    return undefined;
  }

  /** tmp file + fsync + rename: a kill can lose the write, never leave a torn file. */
  private async writeAtomic(file: string, content: string): Promise<void> {
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
    const handle = await fs.open(tmp, 'w');
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, file);
  }
}

export function serialize(record: MemoryRecord): string {
  const front = {
    id: record.id,
    title: record.title,
    kind: record.kind,
    ...(record.description === undefined || record.descriptionDerived === true || record.description.length === 0
      ? {}
      : { description: record.description }),
    scope: record.scope,
    ...(record.projectPath === undefined ? {} : { projectPath: record.projectPath }),
    tags: record.tags,
    confidence: record.confidence,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.source === undefined ? {} : { source: record.source }),
  };
  return `---\n${YAML.stringify(front).trimEnd()}\n---\n\n${record.body.trimEnd()}\n`;
}

export function parse(raw: string, descriptionMaxChars = DEFAULT_DESCRIPTION_MAX_CHARS): MemoryRecord {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) throw new MemoryError('memory file has no frontmatter');
  const frontRaw = match[1];
  if (frontRaw === undefined) throw new MemoryError('memory file has no frontmatter');
  const front = YAML.parse(frontRaw) as Record<string, unknown>;
  const body = (match[2] ?? '').trim();
  const kind = front.kind !== undefined && isMemoryKind(front.kind) ? front.kind : 'project';
  const explicitDescription = typeof front.description === 'string' ? oneLine(front.description, descriptionMaxChars) : '';
  return {
    id: String(front.id ?? ''),
    title: String(front.title ?? ''),
    kind,
    ...(explicitDescription.length > 0
      ? { description: explicitDescription }
      : { description: deriveDescription(body, descriptionMaxChars), descriptionDerived: true }),
    body,
    scope: front.scope === 'global' ? 'global' : 'project',
    ...(typeof front.projectPath === 'string' ? { projectPath: front.projectPath } : {}),
    tags: Array.isArray(front.tags) ? front.tags.map(String) : [],
    confidence: front.confidence === 'low' || front.confidence === 'high' ? front.confidence : 'medium',
    createdAt: String(front.createdAt ?? ''),
    updatedAt: String(front.updatedAt ?? ''),
    ...(typeof front.source === 'string' ? { source: front.source } : {}),
  };
}

async function readDirEntries(dir: string, descriptionMaxChars: number): Promise<IndexEntry[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out: IndexEntry[] = [];
  for (const entry of entries) {
    // `MEMORY.md` is generated by this store and has no frontmatter: skip it
    // explicitly so listing/ranking never tries to parse the index as a memory.
    if (entry === 'MEMORY.md') continue;
    if (!entry.endsWith('.md')) continue;
    const file = join(dir, entry);
    try {
      out.push({ record: parse(await fs.readFile(file, 'utf8'), descriptionMaxChars), file });
    } catch {
      /* skip unreadable note; never fail the whole listing */
    }
  }
  return out;
}

async function readDir(dir: string, descriptionMaxChars: number): Promise<MemoryRecord[]> {
  return (await readDirEntries(dir, descriptionMaxChars)).map((entry) => entry.record);
}
