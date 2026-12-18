import { expect, test } from 'claude-code/testing';

import { firstNewline, parseLine, utf8Length } from '../hooks/rollout';

const line = (type: string, payload: object) =>
  JSON.stringify({ timestamp: 't', type, payload });

test('a rollout line becomes pane entries', async () => {
  const say = line('response_item', {
    type: 'message',
    role: 'assistant',
    content: [{ type: 'output_text', text: 'one\n\ntwo' }],
  });
  expect(parseLine(say)).toEqual({
    kind: 'entries',
    entries: [
      { kind: 'say', text: 'one' },
      { kind: 'say', text: 'two' },
    ],
    activity: 'writing',
  });

  const call = line('response_item', {
    type: 'custom_tool_call',
    name: 'exec',
    input: 'a\nb\nc\nd',
  });
  expect(parseLine(call)).toEqual({
    kind: 'entries',
    entries: [
      { kind: 'call', text: 'exec: a' },
      { kind: 'call', text: 'b' },
      { kind: 'call', text: 'c' },
    ],
    activity: 'running exec',
  });

  const developer = line('response_item', {
    type: 'message',
    role: 'developer',
    content: [{ type: 'input_text', text: 'rules' }],
  });
  expect(parseLine(developer)).toBe(undefined);
});

test('prompt, finish, meta and junk', async () => {
  const prompt = line('event_msg', {
    type: 'item_completed',
    item: { type: 'UserMessage', content: [{ type: 'text', text: 'do x' }] },
  });
  expect(parseLine(prompt)).toEqual({ kind: 'prompt', text: 'do x' });
  expect(parseLine(line('event_msg', { type: 'task_complete' }))).toEqual({
    kind: 'done',
  });
  const aborted = { type: 'turn_aborted', reason: 'interrupted' };
  expect(parseLine(line('event_msg', aborted))).toEqual({
    kind: 'done',
    outcome: 'interrupted',
  });
  const meta = line('session_meta', {
    id: 't1',
    cwd: '/p',
    timestamp: '2026-12-04T11:08:51.414Z',
  });
  expect(parseLine(meta)).toEqual({
    kind: 'meta',
    threadId: 't1',
    cwd: '/p',
    startedAt: Date.parse('2026-12-04T11:08:51.414Z'),
  });
  expect(parseLine('{"cut')).toBe(undefined);
  expect(parseLine(line('turn_context', { model: 'gpt-x' }))).toEqual({
    kind: 'model',
    model: 'gpt-x',
    effort: '',
  });
  const context = line('turn_context', { model: 'gpt-x', effort: 'high' });
  expect(parseLine(context)).toEqual({
    kind: 'model',
    model: 'gpt-x',
    effort: 'high',
  });
});

test('byte length counts UTF-8', async () => {
  expect(utf8Length('a')).toBe(1);
  expect(utf8Length('ж')).toBe(2);
  expect(utf8Length('€')).toBe(3);
  expect(utf8Length('😀\n')).toBe(5);
});

test('the first newline is found in bytes', async () => {
  // 'ab\ncd' and 'жж\n': base64 of their UTF-8 bytes
  expect(firstNewline('YWIKY2Q=')).toBe(2);
  expect(firstNewline('0LbQtgo=')).toBe(4);
  expect(firstNewline('YWJj')).toBe(-1);
  expect(firstNewline('')).toBe(-1);
});
