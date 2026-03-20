import { describe, it, expect } from 'vitest';
import { isMember } from './members';

describe('isMember', () => {
  it('returns true for a member', async () => {
    const mockDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => ({ id: 'danny@spesh.com' }),
        }),
      }),
    };
    expect(await isMember(mockDb as any, 'danny@spesh.com')).toBe(true);
  });

  it('returns false for a non-member', async () => {
    const mockDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => null,
        }),
      }),
    };
    expect(await isMember(mockDb as any, 'nobody@example.com')).toBe(false);
  });
});
