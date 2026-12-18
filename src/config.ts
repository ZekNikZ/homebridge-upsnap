/** What HomeKit's "off" does for a device. */
export type OffAction = 'shutdown' | 'sleep' | 'none';

/** Which UpSnap account collection to log in against. */
export type AccountType = 'user' | 'superuser';

export interface UpSnapConfig {
  name: string;
  /** UpSnap base URL without a trailing slash, e.g. http://192.168.1.10:8090 */
  url: string;
  username: string;
  password: string;
  accountType: AccountType;
  /** Seconds between full device refreshes. */
  pollInterval: number;
  /** Subscribe to UpSnap's realtime stream for instant status changes. */
  realtime: boolean;
  offAction: OffAction;
  /** Device names or ids to expose. Empty means all devices the account can read. */
  includeDevices: string[];
  /** Device names or ids to hide. */
  excludeDevices: string[];
  /** Milliseconds before an UpSnap API request is abandoned. */
  requestTimeout: number;
}

export const DEFAULT_POLL_INTERVAL = 30;
export const MIN_POLL_INTERVAL = 5;
export const DEFAULT_REQUEST_TIMEOUT = 10_000;

const OFF_ACTIONS: readonly OffAction[] = ['shutdown', 'sleep', 'none'];
const ACCOUNT_TYPES: readonly AccountType[] = ['user', 'superuser'];

function stringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`"${field}" must be a list of device names or ids`);
  }
  return value
    .map((item) => String(item).trim())
    .filter((item) => item.length > 0);
}

/**
 * Validate the raw platform block from config.json and fill in defaults.
 * Throws an Error with a user-readable message when the config is unusable.
 */
export function parseConfig(raw: Record<string, unknown>): UpSnapConfig {
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url) {
    throw new Error('"url" is required (for example http://192.168.1.10:8090)');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`"url" is not a valid URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`"url" must start with http:// or https://: ${url}`);
  }

  const username = typeof raw.username === 'string' ? raw.username.trim() : '';
  const password = typeof raw.password === 'string' ? raw.password : '';
  if (!username || !password) {
    throw new Error('"username" and "password" of an UpSnap account are required');
  }

  const accountType = (raw.accountType ?? 'user') as AccountType;
  if (!ACCOUNT_TYPES.includes(accountType)) {
    throw new Error(`"accountType" must be one of: ${ACCOUNT_TYPES.join(', ')}`);
  }

  const offAction = (raw.offAction ?? 'shutdown') as OffAction;
  if (!OFF_ACTIONS.includes(offAction)) {
    throw new Error(`"offAction" must be one of: ${OFF_ACTIONS.join(', ')}`);
  }

  let pollInterval = Number(raw.pollInterval ?? DEFAULT_POLL_INTERVAL);
  if (!Number.isFinite(pollInterval)) {
    pollInterval = DEFAULT_POLL_INTERVAL;
  }
  pollInterval = Math.max(MIN_POLL_INTERVAL, pollInterval);

  let requestTimeout = Number(raw.requestTimeout ?? DEFAULT_REQUEST_TIMEOUT / 1000) * 1000;
  if (!Number.isFinite(requestTimeout) || requestTimeout <= 0) {
    requestTimeout = DEFAULT_REQUEST_TIMEOUT;
  }

  return {
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'UpSnap',
    // drop the trailing slash so paths can be appended directly; keep any sub-path for reverse proxies
    url: parsed.href.replace(/\/+$/, ''),
    username,
    password,
    accountType,
    pollInterval,
    realtime: raw.realtime !== false,
    offAction,
    includeDevices: stringList(raw.includeDevices, 'includeDevices'),
    excludeDevices: stringList(raw.excludeDevices, 'excludeDevices'),
    requestTimeout,
  };
}

/** Whether a device passes the include/exclude filters (matched by id or case-insensitive name). */
export function isDeviceSelected(config: Pick<UpSnapConfig, 'includeDevices' | 'excludeDevices'>, device: { id: string; name: string }): boolean {
  const matches = (list: string[]) =>
    list.some((entry) => entry === device.id || entry.toLowerCase() === device.name.toLowerCase());

  if (config.includeDevices.length > 0 && !matches(config.includeDevices)) {
    return false;
  }
  return !matches(config.excludeDevices);
}
