import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { MemoryStore } from '../src/store.js';
import { createMemoryTools } from '../src/tools.js';

interface Saved {
  id: string;
  path: string;
  scope: string;
  warnings: string[];
}
interface Updated {
  id: string;
  path: string;
  title: string;
  kind: string;
  updatedAt: string;
}
interface Hit {
  id: string;
  title: string;
  scope: string;
  snippet: string;
}
interface Listed {
  entries: string[];
}
interface Got {
  id: string;
  title: string;
  body: string;
}
interface Archived {
  archivedPath: string;
}

// Only `agent` and `signal` are read by these tools; the cast keeps the probe stub honest.
const probe = { agent: { id: 'probe' } } as unknown as Parameters<ToolDefinition['execute']>[1];

let vault: string;
let cwd: string;
let store: MemoryStore;
let tools: Map<string, ToolDefinition>;

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'memory-tools-'));
  cwd = 'C:\\proj-a';
  store = new MemoryStore({ vaultPath: vault });
  const deps = {
    store,
    resolveCwd: async (): Promise<string | undefined> => cwd,
    allowGlobalScope: true,
    defaultLimit: 8,
  };
  tools = new Map(createMemoryTools(deps).map((tool) => [tool.name, tool]));
});

afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

async function call<T>(name: string, args: unknown): Promise<T> {
  const tool = tools.get(name);
  if (tool === undefined) throw new Error(`tool not registered: ${name}`);
  return (await tool.execute(args, probe)) as T;
}

describe('memory_save', () => {
  it('returns id/path/scope and writes a real markdown file', async () => {
    const saved = await call<Saved>('memory_save', {
      title: '交付物偏好',
      body: 'LaTeX 先转 PDF 再交付',
      tags: ['交付'],
    });
    expect(saved.id).toMatch(/^\d{8}-\d{4}-[0-9a-f]{4}$/);
    expect(saved.scope).toBe('project');
    expect(saved.path.endsWith(`-${saved.id}.md`)).toBe(true);
    expect(saved.path.startsWith(vault)).toBe(true);
    expect((await stat(saved.path)).isFile()).toBe(true);
    expect(await readFile(saved.path, 'utf8')).toContain('LaTeX 先转 PDF 再交付');
    expect(saved.warnings).toEqual([]);
  });

  it('rejects a call without title through the schema', async () => {
    const error = await call('memory_save', { body: 'x' }).catch((cause: unknown) => cause as Error);
    expect(error.name).toBe('ToolArgsError');
    expect(error.message).toMatch(/invalid arguments/);
  });

  it('warns about a near-duplicate title without blocking the write', async () => {
    const first = await call<Saved>('memory_save', { title: 'pnpm 约定', body: '用 pnpm' });
    expect(first.warnings).toEqual([]);
    const second = await call<Saved>('memory_save', { title: 'pnpm 约定 2', body: '也用 pnpm' });
    expect(second.warnings).toHaveLength(1);
    expect(second.warnings[0]).toMatch(/memory_update/);
    expect(second.warnings[0]).toContain(first.id);
    const listed = await call<Listed>('memory_list', {});
    expect(listed.entries).toHaveLength(2);
  });

  it('stores kind and description and shows them in memory_list', async () => {
    await call<Saved>('memory_save', {
      title: '回答风格',
      body: '回答尽量短。',
      kind: 'user',
      description: '用户偏好简洁回答',
    });
    const entries = (await call<Listed>('memory_list', {})).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toContain('(user)');
    expect(entries[0]).toContain('用户偏好简洁回答');
  });
});

describe('memory_update', () => {
  it('updates in place, keeps id/createdAt and renames the file when the title changes', async () => {
    const saved = await call<Saved>('memory_save', { title: '旧标题', body: '旧正文', tags: ['旧'] });
    const before = await store.get(saved.id, cwd);
    const updated = await call<Updated>('memory_update', {
      id: saved.id,
      title: '新标题',
      body: '新正文',
      kind: 'feedback',
      description: '新说明',
      tags: ['新'],
      confidence: 'high',
    });
    expect(updated.id).toBe(saved.id);
    expect(updated.path).not.toBe(saved.path);
    expect(updated.path).toContain(saved.id);
    expect(updated.title).toBe('新标题');
    expect(updated.kind).toBe('feedback');
    await expect(stat(saved.path)).rejects.toThrow();
    const after = await store.get(saved.id, cwd);
    expect(after.body).toBe('新正文');
    expect(after.tags).toEqual(['新']);
    expect(after.confidence).toBe('high');
    expect(after.description).toBe('新说明');
    expect(after.createdAt).toBe(before.createdAt);
    expect(after.updatedAt >= before.updatedAt).toBe(true);
    expect(await readFile(updated.path, 'utf8')).toContain('新正文');
    const index = await readFile(join(dirname(updated.path), 'MEMORY.md'), 'utf8');
    expect(index).toContain('新标题');
    expect(index).not.toContain('旧标题');
  });

  it('clears an explicit description with an empty string and re-derives it from the body', async () => {
    const saved = await call<Saved>('memory_save', { title: '说明', body: '第一行', description: '旧说明' });
    await call<Updated>('memory_update', { id: saved.id, description: '' });
    const after = await store.get(saved.id, cwd);
    expect(after.description).toBe('第一行');
    expect(after.descriptionDerived).toBe(true);
  });

  it('rejects an empty patch', async () => {
    const saved = await call<Saved>('memory_save', { title: '空补丁', body: 'x' });
    await expect(call('memory_update', { id: saved.id })).rejects.toThrow(/at least one/);
  });

  it('cannot update another project\'s record', async () => {
    const saved = await call<Saved>('memory_save', { title: 'A 的秘密', body: '只在 A' });
    cwd = 'C:\\proj-b';
    await expect(call('memory_update', { id: saved.id, title: '偷改' })).rejects.toThrow(/memory not found/);
  });
});

describe('memory_search', () => {
  it('finds a saved memory and prefers the title hit', async () => {
    await call('memory_save', { title: 'pnpm 约定', body: '这个仓库用 pnpm，不要用 npm' });
    await call('memory_save', { title: '其他事项', body: '顺便提一下 pnpm 也行' });
    const result = await call<{ hits: Hit[] }>('memory_search', { query: 'pnpm' });
    expect(result.hits).toHaveLength(2);
    expect(result.hits[0]?.title).toBe('pnpm 约定');
    expect(result.hits[0]?.snippet.length).toBeGreaterThan(0);
  });

  it('filters by kind', async () => {
    await call('memory_save', { title: '用户偏好', body: '共同 pnpm', kind: 'user' });
    await call('memory_save', { title: '项目约定', body: '共同 pnpm', kind: 'project' });
    const all = await call<{ hits: Hit[] }>('memory_search', { query: 'pnpm' });
    expect(all.hits).toHaveLength(2);
    const users = await call<{ hits: Hit[] }>('memory_search', { query: 'pnpm', kind: 'user' });
    expect(users.hits).toHaveLength(1);
    expect(users.hits[0]?.title).toBe('用户偏好');
    const references = await call<{ hits: Hit[] }>('memory_search', { query: 'pnpm', kind: 'reference' });
    expect(references.hits).toHaveLength(0);
  });
});

describe('memory_get', () => {
  it('returns the full body', async () => {
    const saved = await call<Saved>('memory_save', {
      title: '多行正文',
      body: '第一行\n第二行\n第三行',
    });
    const record = await call<Got>('memory_get', { id: saved.id });
    expect(record.id).toBe(saved.id);
    expect(record.title).toBe('多行正文');
    expect(record.body).toBe('第一行\n第二行\n第三行');
  });

  it('hides another project\'s record from get and forget', async () => {
    const saved = await call<Saved>('memory_save', { title: 'A 的秘密', body: '只在 A' });
    cwd = 'C:\\proj-b';
    await expect(call('memory_get', { id: saved.id })).rejects.toThrow(/memory not found/);
    await expect(call('memory_forget', { id: saved.id })).rejects.toThrow(/memory not found/);
  });
});

describe('memory_list', () => {
  it('lists entries carrying the full id', async () => {
    const saved = await call<Saved>('memory_save', { title: '列表项', body: 'x' });
    const result = await call<Listed>('memory_list', {});
    expect(result.entries).toHaveLength(1);
    expect(result.entries.some((entry) => entry.includes(saved.id))).toBe(true);
    expect(result.entries.join('\n')).toContain('列表项');
  });

  it('filters by kind', async () => {
    await call('memory_save', { title: '偏好项', body: 'x', kind: 'user' });
    await call('memory_save', { title: '反馈项', body: 'y', kind: 'feedback' });
    await call('memory_save', { title: '项目项', body: 'z', kind: 'project' });
    const feedback = await call<Listed>('memory_list', { kind: 'feedback' });
    expect(feedback.entries).toHaveLength(1);
    expect(feedback.entries[0]).toContain('反馈项');
    const all = await call<Listed>('memory_list', {});
    expect(all.entries).toHaveLength(3);
  });
});

describe('memory_forget', () => {
  it('archives the file and makes the id unreadable', async () => {
    const saved = await call<Saved>('memory_save', { title: '临时', body: 'x' });
    const result = await call<Archived>('memory_forget', { id: saved.id });
    expect(result.archivedPath).toContain(join(vault, '.archive'));
    await expect(call('memory_get', { id: saved.id })).rejects.toThrow(/memory not found/);
    expect((await readdir(join(vault, '.archive'))).length).toBe(1);
  });

  it('keeps MEMORY.md in sync through save, update and forget', async () => {
    const saved = await call<Saved>('memory_save', { title: '索引项', body: '正文' });
    const indexFile = join(dirname(saved.path), 'MEMORY.md');
    expect(await readFile(indexFile, 'utf8')).toContain('索引项');
    await call<Updated>('memory_update', { id: saved.id, title: '改名项' });
    const updatedIndex = await readFile(indexFile, 'utf8');
    expect(updatedIndex).toContain('改名项');
    expect(updatedIndex).not.toContain('索引项');
    await call<Archived>('memory_forget', { id: saved.id });
    expect(await readFile(indexFile, 'utf8')).toContain('共 0 条');
  });
});

describe('global scope', () => {
  it('is visible from another working directory', async () => {
    const saved = await call<Saved>('memory_save', {
      title: '全局偏好',
      body: '所有项目适用',
      scope: 'global',
    });
    cwd = 'C:\\proj-b';
    const listed = await call<Listed>('memory_list', {});
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries.join('\n')).toContain('全局偏好');
    const record = await call<Got>('memory_get', { id: saved.id });
    expect(record.body).toBe('所有项目适用');
  });

  it('updates global memory from another working directory and regenerates its index', async () => {
    const saved = await call<Saved>('memory_save', { title: '全局旧', body: 'x', scope: 'global' });
    cwd = 'C:\\proj-b';
    await call<Updated>('memory_update', { id: saved.id, title: '全局新' });
    const list = await call<Listed>('memory_list', { scope: 'global' });
    expect(list.entries.join('\n')).toContain('全局新');
    const index = await readFile(join(vault, 'global', 'MEMORY.md'), 'utf8');
    expect(index).toContain('全局新');
    expect(index).not.toContain('全局旧');
  });
});
