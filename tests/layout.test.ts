import { expect, test } from 'claude-code/testing';

import { grid, wrap } from '../hooks/layout';

test('sessions split the pane into a near-square grid', async () => {
  expect(grid(1, 80, 40)).toEqual({ columns: 1, rows: 1 });
  expect(grid(2, 80, 40)).toEqual({ columns: 1, rows: 2 });
  expect(grid(2, 200, 30)).toEqual({ columns: 2, rows: 1 });
  expect(grid(4, 160, 40)).toEqual({ columns: 2, rows: 2 });
  expect(grid(3, 60, 40)).toEqual({ columns: 1, rows: 3 });
  expect(grid(0, 80, 40)).toEqual({ columns: 1, rows: 1 });
});

test('text wraps into rows of the cell width', async () => {
  expect(wrap('abcdef', 4)).toEqual(['abcd', 'ef']);
  expect(wrap('жжжж', 2)).toEqual(['жж', 'жж']);
  expect(wrap('', 4)).toEqual(['']);
  expect(wrap('ab', 0)).toEqual(['a', 'b']);
  expect(wrap('The poll loop now skips', 9)).toEqual([
    'The poll',
    'loop now',
    'skips',
  ]);
  expect(wrap('see /a/very/long/path ok', 8)).toEqual([
    'see',
    '/a/very/',
    'long/pat',
    'h ok',
  ]);
});
