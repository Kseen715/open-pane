import { expect, test } from 'claude-code/testing';

import { describe, lastLimits } from '../hooks/limits';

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

test('a window reads as usage, reset time and countdown', async () => {
  const now = new Date(2026, 11, 4, 14, 31).getTime();
  const soon = new Date(2026, 11, 4, 15, 49).getTime();
  const later = new Date(2026, 11, 10, 10, 10).getTime();

  expect(describe({ minutes: 300, usedPercent: 17, resetsAt: soon }, now)).toBe(
    '5h 17%, resets 15:49 (in 1h 18m)',
  );
  expect(
    describe({ minutes: 10080, usedPercent: 36, resetsAt: later }, now),
  ).toBe('week 36%, resets Thu 10:10 (in 5d 19h)');
  expect(describe({ minutes: 300, usedPercent: 99, resetsAt: 1 }, now)).toBe(
    '5h: reset since last seen',
  );
});
