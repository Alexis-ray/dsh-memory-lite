import type { Dirent } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryStore, normalizePath, parse, projectKey, serialize, slugify } from '../src/store.js';
import { rank, tokenize } from '../src/search.js';

let vault: string;

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'memory-lite-'));
});

afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

async function noTmpLeftovers(root: string): Promise<boolean> {
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() ?? '';
    let entries: Dirent[] = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.includes('.tmp-')) return false;
      if (entry.isDirectory()) stack.push(join(dir, entry.name));
    }
  }
  return true;
}

describe('paths', () => {
  it('normalizes windows paths', () => {
    expect(normalizePath('C:\\work\\demo\\')).toBe('c:/work/demo');
    expect(normalizePath('c:\\\\a\\\\b')).toBe('c:/a/b');
  });

  it('keys projects stably and case-insensitively on the drive', () => {
    expect(projectKey('C:\\work\\demo')).toBe(projectKey('c:/work/demo/'));
    expect(projectKey('C:\\work\\demo')).not.toBe(projectKey('C:\\work\\demo\\sub'));
  });

  it('slugifies chinese titles and keeps them readable', () => {
    expect(slugify('交付物偏好：LaTeX 转 PDF')).toBe('交付物偏好-latex-转-pdf');
    expect(slugify('!!!')).toBe('memory');
  });
});

describe('store', () => {
  it('round-trips a record through markdown frontmatter', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({ title: '交付物偏好', body: '先转 PDF 再交付。', scope: 'global' });
    const loaded = await store.get(saved.id, 'C:\\proj-a');
    expect(loaded.title).toBe('交付物偏好');
    expect(loaded.body).toBe('先转 PDF 再交付。');
    expect(loaded.scope).toBe('global');
    expect(loaded.tags).toEqual([]);
  });

  it('save() returns the real file path and the file exists', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({ title: '路径', body: 'x', scope: 'global' });
    expect(saved.path.endsWith(`-${saved.id}.md`)).toBe(true);
    expect(saved.path.startsWith(vault)).toBe(true);
    const raw = await readFile(saved.path, 'utf8');
    expect(raw).toContain(saved.id);
  });

  it('isolates project scope by working directory', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    await store.save({ title: '项目 A 约定', body: '用 pnpm', scope: 'project', projectPath: 'C:\\proj-a' });
    expect(await store.list('project', 'C:\\proj-b')).toHaveLength(0);
    expect(await store.list('project', 'C:\\proj-a')).toHaveLength(1);
    expect(await store.list('both', 'C:\\proj-b')).toHaveLength(0);
  });

  it('rejects cross-project get and forget by id', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({ title: '项目 A 秘密', body: '只在 A', scope: 'project', projectPath: 'C:\\proj-a' });
    await expect(store.get(saved.id, 'C:\\proj-b')).rejects.toThrow(/not found/);
    await expect(store.forget(saved.id, 'C:\\proj-b')).rejects.toThrow(/not found/);
    // same project still reads it
    expect((await store.get(saved.id, 'C:\\proj-a')).title).toBe('项目 A 秘密');
    // cwd unresolved: global only
    await expect(store.get(saved.id)).rejects.toThrow(/not found/);
  });

  it('matches ids as a full suffix, not a substring', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const a = await store.save({ title: 'one', body: 'x', scope: 'global' });
    const b = await store.save({ title: 'two', body: 'y', scope: 'global' });
    expect(a.id).not.toBe(b.id);
    const suffix = a.id.slice(-4);
    await expect(store.get(suffix, 'C:\\proj-a')).rejects.toThrow(/not found/);
  });

  it('validates titles: non-empty after trim, at most 80 code points', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    await expect(store.save({ title: '   ', body: 'x', scope: 'global' })).rejects.toThrow(/title/);
    await expect(store.save({ title: 'あ'.repeat(81), body: 'x', scope: 'global' })).rejects.toThrow(/80/);
    // 80 code points still passes
    await expect(store.save({ title: 'あ'.repeat(80), body: 'x', scope: 'global' })).resolves.toBeTruthy();
  });

  it('archives instead of deleting', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({ title: '临时', body: 'x', scope: 'global' });
    const archived = await store.forget(saved.id, 'C:\\proj-a');
    expect((await readdir(join(vault, '.archive'))).length).toBe(1);
    await expect(store.get(saved.id, 'C:\\proj-a')).rejects.toThrow(/not found/);
    const note = await readFile(archived, 'utf8');
    expect(note).toContain('archivedAt:');
  });

  it('refuses credential-like content', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    await expect(store.save({ title: 'key', body: 'api_key=sk-1234567890', scope: 'global' })).rejects.toThrow(/credential/);
    await expect(
      store.save({ title: 'key', body: '干净正文', description: 'api_key=sk-1234567890', scope: 'global' }),
    ).rejects.toThrow(/credential/);
  });

  it('refuses serialized files over the byte limit and leaves no tmp leftovers', async () => {
    const store = new MemoryStore({ vaultPath: vault, maxFileBytes: 1024 });
    await expect(store.save({ title: 'big', body: 'x'.repeat(2048), scope: 'global' })).rejects.toThrow(/limit/);
    expect(await readdir(join(vault, 'global'))).toHaveLength(0);
    expect(await noTmpLeftovers(vault)).toBe(true);
  });

  it('leaves no *.tmp-* files after normal writes either', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    await store.save({ title: 'a', body: 'b', scope: 'global', projectPath: 'C:\\p' });
    await store.save({ title: 'c', body: 'd', scope: 'project', projectPath: 'C:\\p' });
    expect(await noTmpLeftovers(vault)).toBe(true);
  });

  it('scans nested project directories for tmp leftovers', async () => {
    const nested = join(vault, 'projects', 'deadbeefcafe', 'nested', 'a.tmp-1234-abcd');
    await mkdir(dirname(nested), { recursive: true });
    await writeFile(nested, 'x');
    expect(await noTmpLeftovers(vault)).toBe(false);
  });

  it('rejects a file whose frontmatter id does not match the requested id', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    await mkdir(join(vault, 'global'), { recursive: true });
    const record = {
      id: '20200101-0000-beef',
      title: 'mislabelled',
      kind: 'project' as const,
      body: 'x',
      scope: 'global' as const,
      tags: [],
      confidence: 'medium' as const,
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '2020-01-01T00:00:00.000Z',
    };
    await writeFile(join(vault, 'global', 'mislabelled-20200101-0000-dead.md'), serialize(record));
    await expect(store.get('20200101-0000-dead', 'C:\\p')).rejects.toThrow(/memory not found/);
    await expect(store.forget('20200101-0000-dead', 'C:\\p')).rejects.toThrow(/memory not found/);
    await expect(store.get('20200101-0000-beef', 'C:\\p')).rejects.toThrow(/memory not found/);
  });

  it('survives a corrupt index because there is no index file', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({ title: 'a', body: 'b', scope: 'global' });
    await writeFile(join(vault, '.index.json'), '{ not json');
    expect((await store.get(saved.id, 'C:\\p')).id).toBe(saved.id);
  });
});

describe('serialize/parse', () => {
  it('keeps bodies with leading dashes intact', () => {
    const raw = serialize({
      id: '1',
      title: 't',
      kind: 'project',
      body: '- a\n- b',
      scope: 'global',
      tags: ['x'],
      confidence: 'high',
      createdAt: '2026-10-20T00:00:00.000Z',
      updatedAt: '2026-10-20T00:00:00.000Z',
    });
    expect(parse(raw).body).toBe('- a\n- b');
  });
});

describe('kind and description', () => {
  it('round-trips kind and description in the documented frontmatter order', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({
      title: '用户偏好',
      body: '正文',
      kind: 'user',
      description: '一句话说明',
      scope: 'global',
    });
    const raw = await readFile(saved.path, 'utf8');
    const keys = ['id:', 'title:', 'kind:', 'description:', 'scope:', 'tags:', 'confidence:', 'createdAt:', 'updatedAt:'];
    const positions = keys.map((key) => raw.indexOf(`\n${key}`));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    const loaded = await store.get(saved.id, 'C:\\proj-a');
    expect(loaded.kind).toBe('user');
    expect(loaded.description).toBe('一句话说明');
    expect(loaded.descriptionDerived).toBeUndefined();
  });

  it('reads legacy files without kind/description and derives the description on read only', async () => {
    await mkdir(join(vault, 'global'), { recursive: true });
    const file = join(vault, 'global', '老记忆-20200101-0000-abcd.md');
    const legacy = [
      '---',
      'id: 20200101-0000-abcd',
      'title: 老记忆',
      'scope: global',
      'tags: []',
      'confidence: high',
      'createdAt: 2020-01-01T00:00:00.000Z',
      'updatedAt: 2020-01-01T00:00:00.000Z',
      '---',
      '',
      '第一行正文',
      '第二行正文',
      '',
    ].join('\n');
    await writeFile(file, legacy);
    const store = new MemoryStore({ vaultPath: vault });
    const record = await store.get('20200101-0000-abcd', 'C:\\proj-a');
    expect(record.kind).toBe('project');
    expect(record.description).toBe('第一行正文');
    expect(record.descriptionDerived).toBe(true);
    expect(await store.list('global')).toHaveLength(1);
    // get/list are read-only: the legacy file must not gain a description field.
    expect(await readFile(file, 'utf8')).toBe(legacy);
    expect(serialize(parse(legacy))).not.toContain('description:');
  });

  it('derives descriptions from the first non-empty body line, capped by code points', () => {
    const front = (body: string) => `---\nid: x\ntitle: t\nscope: global\n---\n\n${body}`;
    expect(parse(front('\n\n第二行\n第三行')).description).toBe('第二行');
    expect(parse(front(`${'あ'.repeat(200)}`)).description).toBe('あ'.repeat(160));
    expect([...(parse(front(`${'あ'.repeat(200)}`)).description ?? '')]).toHaveLength(160);
  });

  it('skips a leading quote note and uses the first meaningful body line', () => {
    const front = (body: string) => `---\nid: x\ntitle: t\nscope: global\n---\n\n${body}`;
    const body = '> 迁移注记（2026-12-08，来自 zcode）：历史缓存，DSH 不读取\n\n本工作区是概率统计课程。\n第二行';
    expect(parse(front(body)).description).toBe('本工作区是概率统计课程。');
  });

  it('skips heading and rule lines when deriving the description', () => {
    const front = (body: string) => `---\nid: x\ntitle: t\nscope: global\n---\n\n${body}`;
    expect(parse(front('# 标题\n\n正文第一行')).description).toBe('正文第一行');
    expect(parse(front('---\n\n正文第一行')).description).toBe('正文第一行');
    // every line is noise: fall back to the first non-empty line (old behaviour)
    expect(parse(front('> 只有引用\n> 第二行引用')).description).toBe('> 只有引用');
  });

  it('does not leave an unclosed inline-code span when truncating', () => {
    const front = (body: string) => `---\nid: x\ntitle: t\nscope: global\n---\n\n${body}`;
    // 160 code points land inside the inline-code span opened after 150 甲.
    const body = `${'甲'.repeat(150)} \`${'乙'.repeat(30)}\` 尾巴`;
    const description = parse(front(body)).description ?? '';
    expect(description).toBe('甲'.repeat(150));
    expect((description.match(/`/g) ?? []).length % 2).toBe(0);
  });

  it('normalizes an explicit description to one line and rejects over-long values', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({
      title: '多行说明',
      body: '正文',
      description: '  第一行\n  第二行  ',
      scope: 'global',
    });
    expect((await store.get(saved.id, 'C:\\proj-a')).description).toBe('第一行 第二行');
    await expect(
      store.save({ title: '太长', body: '正文', description: '字'.repeat(161), scope: 'global' }),
    ).rejects.toThrow(/160/);
  });
});

describe('MEMORY.md index', () => {
  it('groups by kind in fixed order and is skipped by list/search', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const feedback = await store.save({ title: '纠正', body: '反馈正文', kind: 'feedback', scope: 'global' });
    const user = await store.save({ title: '偏好', body: '用户正文', kind: 'user', scope: 'global' });
    const project = await store.save({ title: '项目', body: '项目正文', kind: 'project', scope: 'global' });
    const dir = join(vault, 'global');
    const index = await readFile(join(dir, 'MEMORY.md'), 'utf8');
    expect(index).toContain('# Global 记忆索引');
    expect(index).toContain('自动生成，请勿手改');
    expect(index).toContain('共 3 条');
    expect(index.indexOf('## user')).toBeGreaterThan(-1);
    expect(index.indexOf('## user')).toBeLessThan(index.indexOf('## feedback'));
    expect(index.indexOf('## feedback')).toBeLessThan(index.indexOf('## project'));
    expect(index).not.toContain('## reference');
    expect(index).toContain(`- [偏好](${basename(user.path)}) — 用户正文 · \`${user.id}\` · ${user.updatedAt.slice(0, 10)}`);
    expect(index).toContain(`- [纠正](${basename(feedback.path)})`);
    expect(index).toContain(`- [项目](${basename(project.path)})`);
    expect(await store.list('global')).toHaveLength(3);
    expect(rank('记忆索引', await store.list('global'), 8)).toHaveLength(0);
    // forget rewrites the index without the archived group
    await store.forget(feedback.id, 'C:\\proj-a');
    const after = await readFile(join(dir, 'MEMORY.md'), 'utf8');
    expect(after).toContain('共 2 条');
    expect(after).not.toContain('## feedback');
  });

  it('uses the project name in the title and respects autoIndex=false', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({ title: '项目笔记', body: 'x', scope: 'project', projectPath: 'C:\\work\\demo' });
    const dir = dirname(saved.path);
    expect(await readFile(join(dir, 'MEMORY.md'), 'utf8')).toContain('# demo 记忆索引');
    await expect(readFile(join(dir, 'project.json'), 'utf8')).resolves.toContain('c:/work/demo');
    await expect(readFile(join(dir, 'MEMORY.md'), 'utf8')).resolves.toContain('项目笔记');

    const quiet = new MemoryStore({ vaultPath: vault, autoIndex: false });
    await quiet.save({ title: '静默', body: 'x', scope: 'global' });
    await expect(readFile(join(vault, 'global', 'MEMORY.md'), 'utf8')).rejects.toThrow();
  });
});

describe('search', () => {
  it('tokenizes cjk into bigrams and latin into words', () => {
    expect(tokenize('交付物 PDF')).toEqual(['pdf', '交付', '付物']);
  });

  it('ranks title matches above body matches', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    await store.save({ title: 'pnpm 约定', body: '无关', scope: 'global' });
    await store.save({ title: '其他', body: '这里也提到 pnpm', scope: 'global' });
    const hits = rank('pnpm', await store.list('both'), 8);
    expect(hits[0]?.title).toBe('pnpm 约定');
  });

  it('weights an explicit description above a plain body match', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const bodyHit = await store.save({ title: '正文命中', body: 'pnpm', scope: 'global' });
    const descriptionHit = await store.save({ title: '描述命中', body: '无关内容', description: 'pnpm', scope: 'global' });
    const hits = rank('pnpm', await store.list('global'), 8);
    expect(hits.map((hit) => hit.id)).toEqual([descriptionHit.id, bodyHit.id]);
    expect(hits[0]?.score).toBe(2);
    expect(hits[1]?.score).toBe(1);
    // A derived description is body text and must not be double-counted.
    const legacyHit = await store.save({ title: '其他', body: 'pnpm', scope: 'global' });
    const legacy = (await store.list('global')).find((record) => record.id === legacyHit.id);
    expect(legacy?.descriptionDerived).toBe(true);
    expect(rank('pnpm', [legacy!], 8)[0]?.score).toBe(1);
  });

  it('splits camelCase and snake_case identifiers into sub-tokens while keeping the full token', () => {
    expect(tokenize('mcpBridge forward_system_prompt')).toEqual([
      'mcpbridge',
      'mcp',
      'bridge',
      'forward_system_prompt',
      'forward',
      'system',
      'prompt',
    ]);
  });

  it('matches Latin prefixes and ranks exact hits above prefix hits', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const prefixRec = await store.save({ title: '其他', body: 'workspace migration completed', scope: 'global' });
    const exactRec = await store.save({ title: '其他2', body: 'migrat exact token', scope: 'global' });
    const hits = rank('migrat', await store.list('global'), 8);
    expect(hits.map((h) => h.id)).toEqual([exactRec.id, prefixRec.id]);
    expect(hits[1]?.score).toBe(0.5);
  });

  it('rewards multi-term query coverage over repeating a single term', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const spam = await store.save({ title: '笔记', body: 'bridge bridge bridge bridge', scope: 'global' });
    const both = await store.save({ title: '笔记', body: 'bridge prompt', scope: 'global' });
    const hits = rank('bridge prompt', await store.list('global'), 8);
    expect(hits.map((h) => h.id)).toEqual([both.id, spam.id]);
  });

  it('centers snippet around a late match in a long body', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const prefix = '填充前导内容 '.repeat(60);
    const body = `${prefix}这里记录了关键参数 forwardSystemPrompt 必须开启才能注入指令。${'尾部说明 '.repeat(20)}`;
    await store.save({ title: '长文', body, scope: 'global' });
    const hits = rank('forwardSystemPrompt', await store.list('global'), 8);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.snippet).toContain('forwardSystemPrompt');
    expect(hits[0]?.snippet.startsWith('…')).toBe(true);
  });
});

describe('project listing and migration', () => {
  it('lists project vaults and migrates memories from a renamed directory', async () => {
    const store = new MemoryStore({ vaultPath: vault });
    const saved = await store.save({
      title: '旧目录记忆',
      body: '迁移后仍应可见',
      scope: 'project',
      projectPath: 'C:\\old-name',
    });
    const beforeProjects = await store.listProjects();
    expect(beforeProjects).toHaveLength(1);
    expect(beforeProjects[0]?.count).toBe(1);
    expect(beforeProjects[0]?.path).toBe('c:/old-name');

    const res = await store.migrateProject('C:\\old-name', 'C:\\new-name');
    expect(res.migrated).toBe(1);
    expect(res.skipped).toBe(0);
    expect(await store.list('project', 'C:\\old-name')).toHaveLength(0);
    const after = await store.list('project', 'C:\\new-name');
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(saved.id);
    expect(after[0]?.projectPath).toBe('c:/new-name');

    // Re-running with keepSource skips already migrated records
    await store.save({ title: '新加', body: 'extra', scope: 'project', projectPath: 'C:\\old-name' });
    const res2 = await store.migrateProject('C:\\old-name', 'C:\\new-name', { keepSource: true });
    expect(res2.migrated).toBe(1);
    expect(await store.list('project', 'C:\\old-name')).toHaveLength(1);
    expect(await store.list('project', 'C:\\new-name')).toHaveLength(2);
  });
});
