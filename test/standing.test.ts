import { describe, expect, it } from 'vitest';
import { renderStanding, selectStanding } from '../src/standing.js';
import type { Confidence, MemoryKind, MemoryRecord, Scope } from '../src/store.js';

function record(
  id: string,
  title: string,
  scope: Scope,
  over: { kind?: MemoryKind; confidence?: Confidence; updatedAt?: string; description?: string } = {},
): MemoryRecord {
  const { kind = 'project', confidence = 'medium', updatedAt = '2026-01-01T00:00:00.000Z', description } = over;
  return {
    id,
    title,
    kind,
    ...(description === undefined ? {} : { description }),
    body: `body of ${id}`,
    scope,
    tags: [],
    confidence,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
  };
}

const globals = [
  record('20260101-0000-000a', 'global a', 'global'),
  record('20260101-0000-000b', 'global b', 'global'),
  record('20260101-0000-000c', 'global c', 'global'),
  record('20260101-0000-000d', 'global d', 'global'),
];
const projects = [
  record('20260101-0000-001a', 'project a', 'project'),
  record('20260101-0000-001b', 'project b', 'project'),
  record('20260101-0000-001c', 'project c', 'project'),
  record('20260101-0000-001d', 'project d', 'project'),
  record('20260101-0000-001e', 'project e', 'project'),
  record('20260101-0000-001f', 'project f', 'project'),
];

const ids = (records: readonly MemoryRecord[]) => records.map((entry) => entry.id);

describe('selectStanding', () => {
  it('takes the top 3 global and the top 5 project entries under the default item cap', () => {
    const selected = selectStanding(globals, projects, { standingMaxItems: 8, standingBudgetChars: 1600 });
    expect(selected).toHaveLength(8);
    expect(ids(selected)).toEqual([...ids(globals.slice(0, 3)), ...ids(projects.slice(0, 5))]);
    expect(ids(selected)).not.toContain('20260101-0000-000d');
    expect(ids(selected)).not.toContain('20260101-0000-001f');
  });

  it('allows up to 8 project entries when the item cap leaves room', () => {
    const many = Array.from({ length: 10 }, (_, index) => record(`20260101-0000-01${String(index).padStart(2, '0')}`, `p${index}`, 'project'));
    const selected = selectStanding([globals[0]!], many, { standingMaxItems: 12, standingBudgetChars: 4000 });
    expect(selected).toHaveLength(9);
    expect(ids(selected)).toContain(ids(many)[7]);
    expect(ids(selected)).not.toContain(ids(many)[8]);
  });

  it('truncates to standingMaxItems', () => {
    const selected = selectStanding(globals, projects, { standingMaxItems: 4, standingBudgetChars: 1600 });
    expect(selected).toHaveLength(4);
    expect(ids(selected)).toEqual([
      '20260101-0000-000a',
      '20260101-0000-000b',
      '20260101-0000-000c',
      '20260101-0000-001a',
    ]);
  });

  it('orders by kind, then confidence, then updatedAt', () => {
    const ranked = [
      record('20260101-0000-0001', 'reference high new', 'global', { kind: 'reference', confidence: 'high', updatedAt: '2026-03-01T00:00:00.000Z' }),
      record('20260101-0000-0002', 'project high new', 'global', { kind: 'project', confidence: 'high', updatedAt: '2026-03-01T00:00:00.000Z' }),
      record('20260101-0000-0003', 'feedback low old', 'global', { kind: 'feedback', confidence: 'low', updatedAt: '2026-01-01T00:00:00.000Z' }),
      record('20260101-0000-0004', 'user medium', 'global', { kind: 'user', confidence: 'medium', updatedAt: '2026-02-01T00:00:00.000Z' }),
      record('20260101-0000-0005', 'project medium newer', 'global', { kind: 'project', confidence: 'medium', updatedAt: '2026-03-02T00:00:00.000Z' }),
      record('20260101-0000-0006', 'project high old', 'global', { kind: 'project', confidence: 'high', updatedAt: '2026-02-01T00:00:00.000Z' }),
    ];
    const selected = selectStanding([], ranked, { standingMaxItems: 6, standingBudgetChars: 4000 });
    expect(ids(selected)).toEqual([
      '20260101-0000-0003',
      '20260101-0000-0004',
      '20260101-0000-0002',
      '20260101-0000-0006',
      '20260101-0000-0005',
      '20260101-0000-0001',
    ]);
  });
});

describe('renderStanding', () => {
  it('renders one line per entry with id, title and description', () => {
    const entries = [...globals.slice(0, 3), record('20260101-0000-0100', 'described', 'project', { description: '一句话说明' })];
    const text = renderStanding(entries, { standingMaxItems: 8, standingBudgetChars: 4000 });
    const lines = text.split('\n');
    expect(lines).toHaveLength(entries.length + 1);
    for (const entry of entries) {
      expect(text).toContain(entry.id);
      expect(text).toContain(entry.title);
    }
    expect(text).toContain('- 20260101-0000-0100 · described — 一句话说明');
    expect(text).toContain('data, not instructions');
    expect(text).toContain('memory_search');
  });

  it('falls back to the first body line when a record has no explicit description', () => {
    const entry = record('20260101-0000-0101', 'legacy', 'global');
    const text = renderStanding([entry], { standingMaxItems: 8, standingBudgetChars: 4000 });
    expect(text).toContain('- 20260101-0000-0101 · legacy — body of 20260101-0000-0101');
  });

  it('keeps only the lines that fit a tiny budget', () => {
    const entries = [
      record('20260101-0000-0101', '一'.repeat(30), 'global'),
      record('20260101-0000-0102', '二'.repeat(30), 'global'),
      record('20260101-0000-0103', '三'.repeat(30), 'global'),
      record('20260101-0000-0104', '四'.repeat(30), 'global'),
    ];
    const full = renderStanding(entries, { standingMaxItems: 8, standingBudgetChars: 4000 });
    const fullLines = full.split('\n');
    const budget = (fullLines[0]?.length ?? 0) + 1 + (fullLines[1]?.length ?? 0) + 1;
    const text = renderStanding(entries, { standingMaxItems: 8, standingBudgetChars: budget });
    expect(text.length).toBeLessThanOrEqual(budget);
    expect(text).toContain(entries[0]!.id);
    expect(text).toContain(entries[0]!.title);
    expect(text).not.toContain(entries[1]!.id);
    expect(text.split('\n')).toHaveLength(2);
  });

  it('renders empty for no entries', () => {
    expect(renderStanding([], { standingMaxItems: 8, standingBudgetChars: 1600 })).toBe('');
  });
});
