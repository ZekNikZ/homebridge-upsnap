import type { AccountType } from './config.js';

export type DeviceStatus = 'online' | 'offline' | 'pending' | '';

/** The fields of an UpSnap `devices` record this plugin uses. */
export interface UpSnapDevice {
  id: string;
  name: string;
  ip: string;
  mac: string;
  status: DeviceStatus;
  /** Non-empty when UpSnap has a shutdown command configured for the device. */
  shutdown_cmd?: string;
  /** True when sleep-on-lan is configured for the device. */
  sol_enabled?: boolean;
  updated?: string;
}

interface ListResponse<T> {
  page: number;
  perPage: number;
  totalPages: number;
  totalItems: number;
  items: T[];
}

export class UpSnapError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'UpSnapError';
  }
}

export interface UpSnapClientOptions {
  url: string;
  username: string;
  password: string;
  accountType: AccountType;
  requestTimeout: number;
}

/** Re-authenticate this long before the token's own expiry. */
const TOKEN_REFRESH_MARGIN_MS = 10 * 60 * 1000;
const PAGE_SIZE = 200;

/** Read the `exp` claim of a JWT, in milliseconds. Returns 0 when it cannot be read. */
export function tokenExpiry(token: string): number {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

/**
 * A small client for the UpSnap (PocketBase) HTTP API.
 * It logs in with a password, keeps the token fresh, and retries once after a 401.
 */
export class UpSnapClient {
  private token?: string;
  private tokenExpiresAt = 0;
  private authInFlight?: Promise<string>;

  constructor(private readonly options: UpSnapClientOptions) {}

  get baseUrl(): string {
    return this.options.url;
  }

  private get authCollection(): string {
    return this.options.accountType === 'superuser' ? '_superusers' : 'users';
  }

  /** A valid token, logging in again when there is none or it is about to expire. */
  async getToken(): Promise<string> {
    if (this.token && (this.tokenExpiresAt === 0 || Date.now() < this.tokenExpiresAt - TOKEN_REFRESH_MARGIN_MS)) {
      return this.token;
    }
    // several requests may need a token at once: log in only once for all of them
    this.authInFlight ??= this.login().finally(() => {
      this.authInFlight = undefined;
    });
    return this.authInFlight;
  }

  private async login(): Promise<string> {
    const body = await this.send<{ token?: string }>('POST', `/api/collections/${this.authCollection}/auth-with-password`, {
      body: { identity: this.options.username, password: this.options.password },
    });
    if (!body.token) {
      throw new UpSnapError('UpSnap login returned no token');
    }
    this.token = body.token;
    this.tokenExpiresAt = tokenExpiry(body.token);
    return body.token;
  }

  /** Forget the current token so the next request logs in again. */
  invalidateToken(): void {
    this.token = undefined;
    this.tokenExpiresAt = 0;
  }

  /** Make an authenticated request, logging in again and retrying once on a 401. */
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.getToken();
    try {
      return await this.send<T>(method, path, { body, token });
    } catch (error) {
      if (error instanceof UpSnapError && error.status === 401) {
        this.invalidateToken();
        return this.send<T>(method, path, { body, token: await this.getToken() });
      }
      throw error;
    }
  }

  private async send<T>(method: string, path: string, { body, token }: { body?: unknown; token?: string }): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetch(this.options.url + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.requestTimeout),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError'
        ? `timed out after ${this.options.requestTimeout / 1000}s`
        : (error as Error).message;
      throw new UpSnapError(`Cannot reach UpSnap at ${this.options.url}: ${reason}`);
    }

    const text = await response.text();
    let data: unknown = undefined;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    if (!response.ok) {
      const message = (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string')
        ? data.message
        : response.statusText;
      throw new UpSnapError(`UpSnap ${method} ${path.split('?')[0]} failed (${response.status}): ${message}`, response.status);
    }
    return data as T;
  }

  /** All devices the account may read. */
  async listDevices(): Promise<UpSnapDevice[]> {
    const devices: UpSnapDevice[] = [];
    for (let page = 1; ; page++) {
      const result = await this.request<ListResponse<UpSnapDevice>>(
        'GET', `/api/collections/devices/records?page=${page}&perPage=${PAGE_SIZE}&sort=name`,
      );
      devices.push(...result.items);
      if (page >= result.totalPages || result.items.length === 0) {
        return devices;
      }
    }
  }

  /**
   * Send the Wake-on-LAN packet. With async, UpSnap answers at once and
   * reports the device online later, instead of holding the request until it boots.
   */
  async wake(id: string): Promise<void> {
    await this.request('GET', `/api/upsnap/wake/${encodeURIComponent(id)}?async=true`);
  }

  /** Run the device's shutdown command in UpSnap. */
  async shutdown(id: string): Promise<void> {
    await this.request('GET', `/api/upsnap/shutdown/${encodeURIComponent(id)}?async=true`);
  }

  /** Send the device to sleep with sleep-on-lan. */
  async sleep(id: string): Promise<void> {
    await this.request('GET', `/api/upsnap/sleep/${encodeURIComponent(id)}?async=true`);
  }
}
