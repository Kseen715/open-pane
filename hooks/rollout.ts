import type { Entry } from '../types';

// What one line of a Codex rollout file means for the pane.
export type Parsed =
  | { kind: 'entries'; entries: Entry[]; activity: string }
  | { kind: 'prompt'; text: string }
  // `outcome` only when the turn did not complete, as Codex gave it.
  | { kind: 'done'; outcome?: string }
  | { kind: 'meta'; threadId: string; cwd: string; startedAt: number }
  | { kind: 'model'; model: string; effort: string }
  | undefined;

const OUTPUT_LINES = 2;
const CALL_LINES = 3;

type Part = { type?: string; text?: string };
type Payload = {
  type?: string;
  id?: string;
  model?: string;
  effort?: string | null;
  cwd?: string;
  timestamp?: string;
  role?: string;
  name?: string;
  input?: string;
  arguments?: string;
  output?: string | Part[];
  content?: Part[];
  summary?: Part[];
  item?: { type?: string; content?: Part[] };
  reason?: string;
};

const texts = (parts: Part[] | undefined): string =>
  (parts ?? []).map((part) => part.text ?? '').join('\n');

const lines = (text: string, most: number): string[] =>
  text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
    .slice(0, most);

const ACTIVITIES = { say: 'writing', think: 'thinking', output: 'thinking' };

const entries = (
  kind: Entry['kind'],
  text: string,
  most: number,
  activity = kind === 'call' ? 'running' : ACTIVITIES[kind],
) => ({
  kind: 'entries' as const,
  entries: lines(text, most).map((line) => ({ kind, text: line })),
  activity,
});

const call = (payload: Payload): Parsed => {
  const body = payload.input ?? payload.arguments ?? '';

  const name = payload.name ?? 'tool';

  return entries('call', `${name}: ${body}`, CALL_LINES, `running ${name}`);
};

const output = (payload: Payload): Parsed => {
  const { output } = payload;
  const text = typeof output === 'string' ? output : texts(output);

  return entries('output', text, OUTPUT_LINES);
};

const responseItem = (payload: Payload): Parsed => {
  switch (payload.type) {
    case 'message':
      return payload.role === 'assistant'
        ? entries('say', texts(payload.content), Infinity)
        : undefined;
    case 'reasoning':
      return entries('think', texts(payload.summary), Infinity);
    case 'custom_tool_call':
    case 'function_call':
    case 'local_shell_call':
      return call(payload);
    case 'custom_tool_call_output':
    case 'function_call_output':
      return output(payload);
  }

  return undefined;
};

const eventMsg = (payload: Payload): Parsed => {
  if (payload.type === 'task_complete') return { kind: 'done' };
  if (payload.type === 'turn_aborted') {
    return { kind: 'done', outcome: payload.reason || 'aborted' };
  }

  const { item } = payload;
  const isPrompt =
    payload.type === 'item_completed' && item?.type === 'UserMessage';

  return isPrompt ? { kind: 'prompt', text: texts(item?.content) } : undefined;
};

export const parseLine = (line: string): Parsed => {
  let record: { type?: string; payload?: Payload };
  try {
    record = JSON.parse(line);
  } catch {
    return undefined;
  }

  const payload = record.payload ?? {};
  if (record.type === 'response_item') return responseItem(payload);
  if (record.type === 'event_msg') return eventMsg(payload);
  if (record.type === 'turn_context' && payload.model) {
    return {
      kind: 'model',
      model: payload.model,
      effort: payload.effort ?? '',
    };
  }
  if (record.type === 'session_meta') {
    const startedAt = Date.parse(payload.timestamp ?? '');

    return {
      kind: 'meta',
      threadId: payload.id ?? '',
      cwd: payload.cwd ?? '',
      startedAt,
    };
  }

  return undefined;
};

// $.fs reads by byte offsets, while JS strings count UTF-16 units.
export const utf8Length = (text: string): number => {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }

  return bytes;
};

const BASE64 =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// The byte index of the first newline in base64 data, or -1. A text read
// cannot say how many bytes a cut character at its edge took, bytes can.
export const firstNewline = (base64: string): number => {
  for (let i = 0; i + 3 < base64.length; i += 4) {
    const quad = [0, 1, 2, 3].map((k) => BASE64.indexOf(base64[i + k] ?? '='));
    const [a = 0, b = 0, c = -1, d = -1] = quad;
    const bytes = [(a << 2) | (b >> 4)];
    if (c >= 0) bytes.push(((b & 15) << 4) | (c >> 2));
    if (d >= 0) bytes.push(((c & 3) << 6) | d);
    const at = bytes.indexOf(10);
    if (at >= 0) return (i / 4) * 3 + at;
  }

  return -1;
};
