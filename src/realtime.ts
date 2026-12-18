import type { UpSnapClient, UpSnapDevice } from './upsnapClient.js';

export interface RecordEvent {
  action: 'create' | 'update' | 'delete';
  record: UpSnapDevice;
}

export interface RealtimeHandlers {
  /** A device record changed. */
  onEvent(event: RecordEvent): void;
  /** The stream (re)connected and is subscribed: events may have been missed while it was down. */
  onConnected(): void;
  onError(error: Error): void;
}

interface SseMessage {
  event: string;
  data: string;
}

const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;

/** Split a server-sent-events buffer into complete messages and the unfinished remainder. */
export function parseSse(buffer: string): { messages: SseMessage[]; rest: string } {
  const normalized = buffer.replace(/\r\n?/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const messages: SseMessage[] = [];
  for (const block of blocks) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        continue;
      }
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) {
        value = value.slice(1);
      }
      if (field === 'event') {
        event = value;
      } else if (field === 'data') {
        data.push(value);
      }
    }
    if (data.length > 0) {
      messages.push({ event, data: data.join('\n') });
    }
  }
  return { messages, rest };
}

/**
 * Follows PocketBase's realtime stream (/api/realtime) for the `devices` collection.
 *
 * Besides pushing status changes instantly, an open subscription counts as a
 * connected client in UpSnap, so its ping job keeps running when "lazy ping" is on.
 * Reconnects with backoff whenever the stream drops.
 */
export class DeviceRealtime {
  private abort?: AbortController;
  private stopped = true;
  private backoff = MIN_BACKOFF_MS;
  private retryTimer?: NodeJS.Timeout;

  constructor(
    private readonly client: UpSnapClient,
    private readonly handlers: RealtimeHandlers,
  ) {}

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.abort?.abort();
  }

  private async connect(): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    try {
      const response = await fetch(`${this.client.baseUrl}/api/realtime`, {
        headers: { Accept: 'text/event-stream' },
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`realtime connection refused (${response.status})`);
      }

      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk as Uint8Array, { stream: true });
        const { messages, rest } = parseSse(buffer);
        buffer = rest;
        for (const message of messages) {
          await this.handle(message);
        }
      }
      throw new Error('realtime stream closed by UpSnap');
    } catch (error) {
      if (this.stopped) {
        return;
      }
      abort.abort();
      // PocketBase closes idle streams after a few minutes; that is routine, not worth a warning
      const message = (error as Error).message;
      if (!/closed by UpSnap/.test(message)) {
        this.handlers.onError(new Error(`UpSnap realtime: ${message}; reconnecting in ${this.backoff / 1000}s`));
      }
      this.retryTimer = setTimeout(() => void this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    }
  }

  private async handle(message: SseMessage): Promise<void> {
    if (message.event === 'PB_CONNECT') {
      const { clientId } = JSON.parse(message.data) as { clientId: string };
      // the subscription carries our auth: PocketBase only sends records this account may view
      await this.client.request('POST', '/api/realtime', { clientId, subscriptions: ['devices'] });
      this.backoff = MIN_BACKOFF_MS;
      this.handlers.onConnected();
      return;
    }
    if (message.event === 'devices') {
      try {
        this.handlers.onEvent(JSON.parse(message.data) as RecordEvent);
      } catch (error) {
        this.handlers.onError(new Error(`UpSnap realtime: unreadable event: ${(error as Error).message}`));
      }
    }
  }
}
