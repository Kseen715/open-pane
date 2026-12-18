import { expect, test } from 'claude-code/testing';

import {
  describe,
  fromClaude,
  fromOpencode,
  lastLimits,
} from '../hooks/limits';

const count = (used: number) =>
  JSON.stringify({
    timestamp: '2026-12-04T11:00:00.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        primary: { used_percent: used, window_minutes: 300, resets_at: 100 },
        secondary: {
          used_percent: 36,
          window_minutes: 10080,
          resets_at: 200,
        },
      },
    },
  });

test('the newest limits win, a cut first line is skipped', async () => {
  const text = `ut":1}\n${count(10)}\n${count(17)}\n{"type":"x"}\n`;

  expect(lastLimits(text)).toEqual({
    windows: [
      { minutes: 300, usedPercent: 17, resetsAt: 100_000 },
      { minutes: 10080, usedPercent: 36, resetsAt: 200_000 },
    ],
    at: Date.parse('2026-12-04T11:00:00.000Z'),
  });
  expect(lastLimits('{"type":"x"}\n')).toBe(undefined);
});

test('a window reads as usage and countdown; near its end, time', async () => {
  const now = new Date(2026, 11, 4, 14, 31).getTime();
  const soon = new Date(2026, 11, 4, 15, 49).getTime();
  const later = new Date(2026, 11, 10, 10, 10).getTime();

  expect(describe({ minutes: 300, usedPercent: 17, resetsAt: soon }, now)).toBe(
    '5h 17%, resets in 1h 18m',
  );
  expect(describe({ minutes: 300, usedPercent: 92, resetsAt: soon }, now)).toBe(
    '5h 92%, resets 15:49 (in 1h 18m)',
  );
  expect(
    describe({ minutes: 10080, usedPercent: 96, resetsAt: later }, now),
  ).toBe('week 96%, resets Thu 10:10 (in 5d 19h)');
  expect(describe({ minutes: 300, usedPercent: 99, resetsAt: 1 }, now)).toBe(
    '5h: reset since last seen',
  );
});

test('Claude windows map by kind, a spend limit stays out', async () => {
  const resetsAt = '2026-12-04T15:00:00.000Z';
  const found = fromClaude(
    [
      { kind: 'five_hour', percentUsed: 23.5, resetsAt },
      { kind: 'seven_day', percentUsed: 7, resetsAt },
      { kind: 'spend_limit', percentUsed: 50 },
    ],
    1,
  );

  expect(found).toEqual({
    windows: [
      { minutes: 300, usedPercent: 23.5, resetsAt: Date.parse(resetsAt) },
      { minutes: 10080, usedPercent: 7, resetsAt: Date.parse(resetsAt) },
    ],
    at: 1,
  });
  expect(fromClaude([], 1)).toBe(null);
});

test('opencode Go meters read by name, no workspace reads none', async () => {
  const meter = (percent: number) => ({ percent, limited: false, resetsAt: 9 });
  const go = { rolling: meter(5), weekly: meter(20), monthly: meter(61) };
  const stdout = JSON.stringify({
    location: { directory: '/h' },
    data: { workspace: { id: 'w', usageURL: 'u' }, go, budgets: [] },
  });

  expect(fromOpencode(stdout, 1)?.windows).toEqual([
    { minutes: 0, name: 'rolling', usedPercent: 5, resetsAt: 9 },
    { minutes: 0, name: 'week', usedPercent: 20, resetsAt: 9 },
    { minutes: 0, name: 'month', usedPercent: 61, resetsAt: 9 },
  ]);
  const signedOut = '{"location":{"directory":"/h"},"data":null}';
  expect(fromOpencode(signedOut, 1)).toBe(null);
  const failed = '{"_tag":"ServiceUnavailableError","message":"x"}';
  expect(() => fromOpencode(failed, 1)).toThrow();
  expect(
    describe({ minutes: 0, name: 'month', usedPercent: 61, resetsAt: 1 }, 2),
  ).toBe('month: reset since last seen');
});
