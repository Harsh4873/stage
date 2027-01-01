import { describe, expect, it } from 'vitest';
import { mergeStageBackup, parseStageBackup, type StageStore } from './backup';

const env = (id: string, updatedAtMs: number, deleted = false, clientId = 'cli_test1234', extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1 as const,
  id,
  updatedAtMs,
  clientId,
  deleted,
  ...(deleted ? {} : { data: { id, title: `Doc ${id}`, content: 'Body', ...extra } }),
});

describe('stage backup', () => {
  it('parses valid backups and counts skipped malformed rows', () => {
    const raw = JSON.stringify({
      scripts: { a: env('a', 100), bad: { nope: true }, wrongKey: env('other', 100) },
      sessions: {
        s1: { schemaVersion: 1, id: 's1', updatedAtMs: 200, clientId: 'cli_test1234', deleted: false, data: { dateIso: '2026-12-01T00:00:00Z', scriptTitle: 'A', durationSec: 90 } },
        s2: env('s2', 201, true),
      },
      meta: {},
    });
    const parsed = parseStageBackup(raw);
    expect(parsed.scripts).toBe(1);
    expect(parsed.sessions).toBe(1);
    expect(parsed.skipped).toBe(2);
  });

  it('rejects invalid JSON, arrays, or unrelated files', () => {
    expect(() => parseStageBackup('{oops')).toThrow('not valid JSON');
    expect(() => parseStageBackup('[]')).toThrow('does not look like');
    expect(() => parseStageBackup('{"scripts":[]}')).toThrow('No scripts');
    expect(() => parseStageBackup('{"hello":"world"}')).toThrow('No scripts');
  });

  it('merges newer records with clientId tie-breaking in add mode and writes tombstones in replace mode', () => {
    const current: StageStore = {
      scripts: { a: env('a', 50, false, 'cli_aaaa1111'), b: env('b', 80, false, 'cli_aaaa1111') },
      sessions: {},
      meta: {},
    };
    const incoming: StageStore = {
      scripts: { a: env('a', 50, false, 'cli_zzzz9999'), c: env('c', 90, false, 'cli_zzzz9999') },
      sessions: {},
      meta: {},
    };

    const merged = mergeStageBackup(current, incoming, 'add', 'cli_local000', 500);
    expect(Object.keys(merged.next.scripts).sort()).toEqual(['a', 'b', 'c']);
    expect(merged.next.scripts.a.clientId).toBe('cli_zzzz9999');
    expect(merged.changed.map((c) => c.env.id).sort()).toEqual(['a', 'c']);

    const replaced = mergeStageBackup(current, incoming, 'replace', 'cli_local000', 500);
    expect(replaced.next.scripts.b.deleted).toBe(true);
    expect(replaced.next.scripts.b.updatedAtMs).toBe(500);
    expect(replaced.next.scripts.a.updatedAtMs).toBe(51);
  });
});
