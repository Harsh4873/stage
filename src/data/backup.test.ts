import { describe, expect, it } from 'vitest';
import { mergeStageBackup, parseStageBackup, type StageStore } from './backup';

const env = (id: string, updatedAtMs: number, deleted = false) => ({
  schemaVersion: 1 as const,
  id,
  updatedAtMs,
  clientId: 'cli_test',
  deleted,
  ...(deleted ? {} : { data: { id, title: `Doc ${id}` } }),
});

describe('stage backup', () => {
  it('parses valid backups and counts skipped malformed rows', () => {
    const raw = JSON.stringify({
      scripts: { a: env('a', 100), bad: { nope: true } },
      sessions: { s1: env('s1', 200), s2: env('s2', 201, true) },
      meta: {},
    });
    const parsed = parseStageBackup(raw);
    expect(parsed.scripts).toBe(1);
    expect(parsed.sessions).toBe(1);
    expect(parsed.skipped).toBe(1);
  });

  it('rejects invalid JSON or unrelated files', () => {
    expect(() => parseStageBackup('{oops')).toThrow('not valid JSON');
    expect(() => parseStageBackup('{"hello":"world"}')).toThrow('No scripts');
  });

  it('merges newer records in add mode and swaps fully in replace mode', () => {
    const current: StageStore = { scripts: { a: env('a', 50), b: env('b', 80) }, sessions: {}, meta: {} };
    const incoming: StageStore = { scripts: { a: env('a', 120), c: env('c', 90) }, sessions: {}, meta: {} };

    const merged = mergeStageBackup(current, incoming, 'add');
    expect(Object.keys(merged.scripts).sort()).toEqual(['a', 'b', 'c']);
    expect(merged.scripts.a.updatedAtMs).toBe(120);

    const replaced = mergeStageBackup(current, incoming, 'replace');
    expect(Object.keys(replaced.scripts).sort()).toEqual(['a', 'c']);
  });
});
