/**
 * The server friends' browsers talk to, on the local network:
 *
 * - `GET /?k=token`: their page.
 * - `GET /events?k&c`: a live feed (server-sent events) of what plays,
 *   the queue and Auto DJ (`state`), and the stream's offer (`offer`).
 * - `POST /listen`, `/stop`, `/answer` (`?k&c`): start / stop hearing the
 *   stream (WebRTC, set up through the renderer, which makes the sound).
 * - `POST /rpc?k`: a control (`{ method, params }`), run in the renderer.
 *
 * Every request needs the link's token.
 */
import { randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';

import { createBackend } from '@/utils';

import { lanAddress } from './network';
import { page } from './page';
import {
  ANSWER_CHANNEL,
  JOIN_CHANNEL,
  type Join,
  type Latency,
  LATENCY_CHANNEL,
  LEAVE_CHANNEL,
  MAX_LISTENERS,
  OFFER_CHANNEL,
  type Request,
  REQUEST_CHANNEL,
  type Response,
  RESPONSE_CHANNEL,
  type Signal,
  type State,
  STATE_CHANNEL,
} from './protocol';

import type { ListenTogetherConfig } from './config';

const TIMEOUT = 30_000;
const MAX_BODY = 64 * 1024;
const KEEPALIVE = 15_000;

let server: Server | undefined;
let keepalive: NodeJS.Timeout | undefined;
/** Friends' live feeds, by their page's id. */
const feeds = new Map<string, ServerResponse>();
/** The pages hearing the stream. */
const listening = new Set<string>();
let lastState: State | undefined;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (response: Response) => void; timer: NodeJS.Timeout }
>();

const push = (feed: ServerResponse, event: string, data: unknown) =>
  feed.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

const readBody = (req: IncomingMessage) =>
  new Promise<Record<string, unknown>>((resolve, reject) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString();
      if (body.length > MAX_BODY) {
        req.destroy();
        reject(new Error('Too large'));
      }
    });
    req.on('end', () => {
      try {
        const parsed: unknown = JSON.parse(body || '{}');
        resolve(
          parsed && typeof parsed === 'object'
            ? (parsed as Record<string, unknown>)
            : {},
        );
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });

export const backend = createBackend<unknown, ListenTogetherConfig>({
  async start({ ipc, getConfig, setConfig }) {
    const config = await getConfig();
    let token = config.token;
    if (!token) {
      token = randomBytes(12).toString('hex');
      await setConfig({ token });
    }

    const join = (client: string) => {
      const message: Join = { client, address: lanAddress() ?? '' };
      ipc.send(JOIN_CHANNEL, message);
    };
    const leave = (client: string) => {
      listening.delete(client);
      ipc.send(LEAVE_CHANNEL, client);
    };

    ipc.on(STATE_CHANNEL, (state: State) => {
      lastState = state;
      for (const feed of feeds.values()) push(feed, 'state', state);
    });
    ipc.on(OFFER_CHANNEL, (signal: Signal) => {
      const feed = feeds.get(signal.client);
      if (feed) push(feed, 'offer', { sdp: signal.sdp });
    });
    ipc.on(RESPONSE_CHANNEL, (response: Response) => {
      const entry = pending.get(response.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(response.id);
      entry.resolve(response);
    });

    const call = (method: string, params: Record<string, unknown>) =>
      new Promise<Response>((resolve) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ id, error: 'The app did not answer' });
        }, TIMEOUT);
        pending.set(id, { resolve, timer });
        const request: Request = { id, method, params };
        ipc.send(REQUEST_CHANNEL, request);
      });

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        });
        res.end(JSON.stringify(body));
      };
      if (url.searchParams.get('k') !== token) {
        reply(403, { error: 'This link is not valid' });
        return;
      }
      const client = url.searchParams.get('c') ?? '';

      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(page);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/events' && client) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
          'connection': 'keep-alive',
        });
        res.write('\n');
        feeds.get(client)?.end();
        feeds.set(client, res);
        if (lastState) push(res, 'state', lastState);
        req.on('close', () => {
          if (feeds.get(client) !== res) return;
          feeds.delete(client);
          leave(client);
        });
        return;
      }

      if (req.method !== 'POST') {
        reply(404, { error: 'Not found' });
        return;
      }

      readBody(req)
        .then(async (body) => {
          switch (url.pathname) {
            case '/listen':
              if (!feeds.has(client)) {
                reply(400, { error: 'Not connected' });
                return;
              }
              if (!listening.has(client) && listening.size >= MAX_LISTENERS) {
                reply(409, {
                  error: `${MAX_LISTENERS} people are listening already`,
                });
                return;
              }
              listening.add(client);
              join(client);
              reply(200, { ok: true });
              return;
            case '/stop':
              leave(client);
              reply(200, { ok: true });
              return;
            case '/answer': {
              if (typeof body.sdp !== 'string' || !client) {
                reply(400, { error: 'Missing answer' });
                return;
              }
              const signal: Signal = { client, sdp: body.sdp };
              ipc.send(ANSWER_CHANNEL, signal);
              reply(200, { ok: true });
              return;
            }
            case '/latency': {
              const seconds = body.seconds;
              if (
                typeof seconds !== 'number' ||
                !Number.isFinite(seconds) ||
                seconds < 0 ||
                seconds > 2 ||
                !listening.has(client)
              ) {
                reply(400, { error: 'Bad latency' });
                return;
              }
              const latency: Latency = { client, seconds };
              ipc.send(LATENCY_CHANNEL, latency);
              reply(200, { ok: true });
              return;
            }
            case '/rpc': {
              if (typeof body.method !== 'string') {
                reply(400, { error: 'Missing method' });
                return;
              }
              const params =
                body.params && typeof body.params === 'object'
                  ? (body.params as Record<string, unknown>)
                  : {};
              const response = await call(body.method, params);
              if (response.error) reply(500, { error: response.error });
              else reply(200, { result: response.result ?? null });
              return;
            }
            default:
              reply(404, { error: 'Not found' });
          }
        })
        .catch((err: unknown) => reply(400, { error: String(err) }));
    });
    server.on('error', (err) => console.warn('[listen-together]', err));
    server.listen(config.port, '0.0.0.0');

    keepalive = setInterval(() => {
      for (const feed of feeds.values()) feed.write(': ping\n\n');
    }, KEEPALIVE);
  },

  stop() {
    clearInterval(keepalive);
    for (const [client, feed] of feeds) {
      feed.end();
      feeds.delete(client);
    }
    server?.close();
    server = undefined;
    lastState = undefined;
    listening.clear();
    for (const { timer } of pending.values()) clearTimeout(timer);
    pending.clear();
  },
});
