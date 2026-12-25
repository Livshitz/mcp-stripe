// tier: quick
import { describe, expect, test } from 'bun:test';
import { searchQuery, toUnix } from './routes.ts';

describe('dates', () => {
  test('unix seconds pass through, YYYY-MM-DD is UTC midnight', () => {
    expect(toUnix('1797616800')).toBe(1797616800);
    expect(toUnix('2026-12-01')).toBe(Date.UTC(2026, 11, 1) / 1000);
  });
  test('a bad date says how to write it', () => expect(() => toUnix('last week')).toThrow(/YYYY-MM-DD/));
  test('search folds the range into the query', () => {
    expect(searchQuery("status:'trialing'", '2026-12-01', '2026-12-02')).toBe(`status:'trialing' AND created>=${Date.UTC(2026, 11, 1) / 1000} AND created<=${Date.UTC(2026, 11, 2) / 1000}`);
    expect(searchQuery('x')).toBe('x');
  });
});
