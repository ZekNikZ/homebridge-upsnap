/**
 * A stand-in for the parts of the UpSnap API this plugin uses: password login,
 * the devices list, wake/shutdown/sleep, and the realtime stream.
 *
 * Used by the tests, and runnable for local Homebridge development:
 *   npm run fake-upsnap      # listens on http://127.0.0.1:8090, login homebridge / secret
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

export interface FakeDevice {
  id: string;
  name: string;
  ip: string;
  mac: string;
  status: 'online' | 'offline' | 'pending';
  shutdown_cmd: string;
  sol_enabled: boolean;
}

export interface FakeUpsnapOptions {
  devices?: FakeDevice[];
  username?: string;
  password?: string;
  /** Token lifetime in seconds. */
  tokenTtl?: number;
  /** Simulated boot/shutdown time in ms before status settles after a wake/shutdown. */
  transitionMs?: number;
  port?: number;
}

export interface FakeUpsnap {
  url: string;
  devices: FakeDevice[];
  calls: string[];
  logins: number;
  /** Tokens issued so far that are still accepted. */
  validTokens: Set<string>;
  setStatus(id: string, status: FakeDevice['status']): void;
  addDevice(device: FakeDevice): void;
  deleteDevice(id: string): void;
  /** Close every realtime stream, as PocketBase does to idle clients. */
  dropRealtime(): void;
  realtimeSubscribers(): number;
  close(): Promise<void>;
}

export function makeDevice(id: string, name: string, overrides: Partial<FakeDevice> = {}): FakeDevice {
  return { id, name, ip: '192.168.1.20', mac: 'aa:bb:cc:dd:ee:ff', status: 'offline', shutdown_cmd: '', sol_enabled: false, ...overrides };
}

function fakeJwt(ttlSeconds: number): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ id: 'user1', exp: Math.floor(Date.now() / 1000) + ttlSeconds, nonce: randomUUID() })}.sig`;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
  }
  return text ? JSON.parse(text) : {};
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function startFakeUpsnap(options: FakeUpsnapOptions = {}): Promise<FakeUpsnap> {
  const username = options.username ?? 'homebridge';
  const password = options.password ?? 'secret';
  const transitionMs = options.transitionMs ?? 50;
  const devices = options.devices ?? [];
  const calls: string[] = [];
  const validTokens = new Set<string>();
  const streams = new Map<string, ServerResponse>();
  const subscribed = new Set<string>();
  let logins = 0;

  const broadcast = (action: string, record: FakeDevice) => {
    for (const clientId of subscribed) {
      streams.get(clientId)?.write(`id:${clientId}\nevent:devices\ndata:${JSON.stringify({ action, record })}\n\n`);
    }
  };

  const setStatus = (id: string, status: FakeDevice['status']) => {
    const device = devices.find((d) => d.id === id);
    if (device) {
      device.status = status;
      broadcast('update', device);
    }
  };

  const authorized = (req: IncomingMessage) => validTokens.has((req.headers.authorization ?? '').replace(/^Bearer /, ''));

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (req.method === 'POST' && /^\/api\/collections\/(users|_superusers)\/auth-with-password$/.test(path)) {
      const body = await readJson(req);
      if (body.identity !== username || body.password !== password) {
        return send(res, 400, { message: 'Failed to authenticate.' });
      }
      logins++;
      const token = fakeJwt(options.tokenTtl ?? 3600);
      validTokens.add(token);
      return send(res, 200, { token, record: { id: 'user1' } });
    }

    if (req.method === 'GET' && path === '/api/realtime') {
      const clientId = randomUUID();
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      streams.set(clientId, res);
      res.on('close', () => {
        streams.delete(clientId);
        subscribed.delete(clientId);
      });
      res.write(`id:${clientId}\nevent:PB_CONNECT\ndata:${JSON.stringify({ clientId })}\n\n`);
      return;
    }

    if (!authorized(req)) {
      return send(res, 401, { message: 'The request requires valid record authorization token.' });
    }

    if (req.method === 'POST' && path === '/api/realtime') {
      const body = await readJson(req);
      const clientId = String(body.clientId);
      if (!streams.has(clientId)) {
        return send(res, 404, { message: 'Missing or invalid client id.' });
      }
      if ((body.subscriptions as string[]).includes('devices')) {
        subscribed.add(clientId);
      }
      res.writeHead(204).end();
      return;
    }

    if (req.method === 'GET' && path === '/api/collections/devices/records') {
      const page = Number(url.searchParams.get('page') ?? 1);
      const perPage = Number(url.searchParams.get('perPage') ?? 30);
      const sorted = [...devices].sort((a, b) => a.name.localeCompare(b.name));
      return send(res, 200, {
        page,
        perPage,
        totalItems: sorted.length,
        totalPages: Math.max(1, Math.ceil(sorted.length / perPage)),
        items: sorted.slice((page - 1) * perPage, page * perPage),
      });
    }

    const action = path.match(/^\/api\/upsnap\/(wake|shutdown|sleep)\/([^/]+)$/);
    if (req.method === 'GET' && action) {
      const [, verb, id] = action;
      const device = devices.find((d) => d.id === id);
      if (!device) {
        return send(res, 404, { message: 'The device does not exist.' });
      }
      if (verb === 'shutdown' && !device.shutdown_cmd) {
        return send(res, 400, { message: `${device.name}: no shutdown_cmd defined` });
      }
      calls.push(`${verb}:${id}:async=${url.searchParams.get('async')}`);
      setStatus(id, 'pending');
      setTimeout(() => setStatus(id, verb === 'wake' ? 'online' : 'offline'), transitionMs);
      return send(res, 200, device);
    }

    send(res, 404, { message: 'Not found.' });
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    devices,
    calls,
    get logins() {
      return logins;
    },
    validTokens,
    setStatus,
    addDevice(device) {
      devices.push(device);
      broadcast('create', device);
    },
    deleteDevice(id) {
      const index = devices.findIndex((d) => d.id === id);
      if (index !== -1) {
        const [device] = devices.splice(index, 1);
        broadcast('delete', device);
      }
    },
    dropRealtime() {
      for (const stream of streams.values()) {
        stream.end();
      }
    },
    realtimeSubscribers: () => subscribed.size,
    close: () => new Promise<void>((resolve) => {
      for (const stream of streams.values()) {
        stream.destroy();
      }
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

if (import.meta.main) {
  const fake = await startFakeUpsnap({
    port: Number(process.env.PORT ?? 8090),
    transitionMs: 5_000,
    devices: [
      makeDevice('gamingpc0000001', 'Gaming PC', { shutdown_cmd: 'ssh pc shutdown' }),
      makeDevice('nas000000000001', 'NAS', { status: 'online', mac: '11:22:33:44:55:66' }),
    ],
  });
  console.log(`Fake UpSnap on ${fake.url} (login homebridge / secret)`);
}
