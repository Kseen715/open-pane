import { createInterface } from 'node:readline';

import { createCollector } from '../collector';
import { footer } from './footer';
import type { Snapshot } from './footer';

// The Codex status line provider: an MCP server over stdio, one JSON-RPC
// message a line. Codex reads the footer about once a second, with the
// snapshot of the thread it shows; a read has 5 s and a bad answer stops
// the reader until the person picks the provider again. So the polls run on
// their own timer and a read answers from what they last found: stdout
// carries nothing but replies.

const URI = 'ui://open-pane/footer';
const STATE_KEY = 'com.openai/codex-statusline-state';
const POLL_MS = 1000;
// Sessions in the footer; the rest that run are counted.
const MOST_SESSIONS = 4;
// A thread not read this long is no longer shown: its polls stop.
const IDLE_MS = 60_000;
const TOOL = {
  name: 'open-pane',
  title: 'open-pane: agents this thread started',
  description:
    'Show the Codex, opencode and Claude Code agents this thread started.',
  inputSchema: { type: 'object', properties: {} },
  _meta: {
    'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: URI }] },
  },
};

type Params = { name?: string; uri?: string; _meta?: object };
type Request = { id?: unknown; method?: unknown; params?: Params };

const collector = createCollector(MOST_SESSIONS);
// The threads read lately, by id, and when last.
const threads = new Map<string, number>();

const read = (params: Params) => {
  if (params.uri !== URI)
    throw new RangeError(`unknown resource ${params.uri}`);

  const meta = (params._meta ?? {}) as { [STATE_KEY]?: Snapshot };
  const snapshot = meta[STATE_KEY] ?? {};
  const thread = snapshot.thread?.id ?? '';
  threads.set(thread, Date.now());
  const tree = footer(snapshot, collector.view(thread), Date.now());

  return {
    contents: [
      { uri: URI, mimeType: 'application/json', text: JSON.stringify(tree) },
    ],
  };
};

const respond = (method: string, params: Params) => {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'open-pane', version: '0.1.0' },
      };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: [TOOL] };
    case 'tools/call':
      if (params.name !== TOOL.name) throw new RangeError('unknown tool');
      return { content: [{ type: 'text', text: `The footer is ${URI}.` }] };
    case 'resources/list':
      return {
        resources: [{ name: 'footer', uri: URI, mimeType: 'application/json' }],
      };
    case 'resources/templates/list':
      return { resourceTemplates: [] };
    case 'resources/read':
      return read(params);
  }

  return undefined;
};

// A notification (no id) gets no reply.
const reply = (line: string) => {
  let request: Request;
  try {
    request = JSON.parse(line);
  } catch {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    };
  }
  if (typeof request?.method !== 'string') {
    const error = { code: -32600, message: 'Invalid request' };

    return { jsonrpc: '2.0', id: request?.id ?? null, error };
  }
  if (!('id' in request)) return undefined;

  const { id } = request;
  try {
    const result = respond(request.method, request.params ?? {});
    if (result !== undefined) return { jsonrpc: '2.0', id, result };

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: 'Method not found' },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return { jsonrpc: '2.0', id, error: { code: -32602, message } };
  }
};

const poll = async () => {
  const now = Date.now();
  for (const [thread, at] of threads) {
    if (now - at > IDLE_MS) threads.delete(thread);
    else if (thread)
      await collector.poll(thread, {
        claude: [],
        opencode: [],
        codex: [thread],
      });
  }
};

// An unhandled rejection would end the process, and the footer with it.
setInterval(() => poll().catch(() => {}), POLL_MS).unref();
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (line.trim() === '') return;

  const answer = reply(line);
  if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
});
lines.on('close', () => process.exit(0));
