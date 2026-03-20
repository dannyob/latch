import { describe, it, expect } from 'vitest';
import { upsertUserKey } from './keys';

describe('upsertUserKey', () => {
  it('inserts a new key', async () => {
    const calls: any[] = [];
    const mockDb = {
      prepare: (sql: string) => ({
        bind: (...args: any[]) => {
          calls.push({ sql, args });
          return {
            first: async () => null,
            run: async () => ({}),
          };
        },
      }),
    };

    const result = await upsertUserKey(mockDb as any, 'danny@spesh.com', 'age1abc...');
    expect(result.action).toBe('created');
  });

  it('increments generation on key change', async () => {
    const mockDb = {
      prepare: (sql: string) => ({
        bind: (...args: any[]) => ({
          first: async () => ({ id: 'danny@spesh.com', pubkey: 'age1old...', generation: 2, times_seen: 5 }),
          run: async () => ({}),
        }),
      }),
    };

    const result = await upsertUserKey(mockDb as any, 'danny@spesh.com', 'age1new...');
    expect(result.action).toBe('rotated');
    expect(result.generation).toBe(3);
  });
});
