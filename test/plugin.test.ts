import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { isDeviceSelected, parseConfig } from '../dist/config.js';
import { offCommand, resolveOn } from '../dist/powerState.js';
import { DeviceRealtime, parseSse, type RecordEvent } from '../dist/realtime.js';
import { UpSnapClient, UpSnapError, tokenExpiry } from '../dist/upsnapClient.js';
import { makeDevice, startFakeUpsnap, type FakeUpsnap } from './fakeUpsnap.ts';

const until = async (check: () => boolean, timeoutMs = 2000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('parseConfig', () => {
  const base = { url: 'http://upsnap.local:8090/', username: 'hb', password: 'pw' };

  it('fills in defaults and strips the trailing slash', () => {
    const config = parseConfig(base);
    assert.equal(config.url, 'http://upsnap.local:8090');
    assert.equal(config.accountType, 'user');
    assert.equal(config.offAction, 'shutdown');
    assert.equal(config.pollInterval, 30);
    assert.equal(config.realtime, true);
    assert.equal(config.requestTimeout, 10_000);
    assert.deepEqual(config.includeDevices, []);
  });

  it('keeps a reverse-proxy sub-path', () => {
    assert.equal(parseConfig({ ...base, url: 'https://home.example/upsnap/' }).url, 'https://home.example/upsnap');
  });

  it('rejects missing or invalid settings', () => {
    assert.throws(() => parseConfig({ ...base, url: '' }), /"url" is required/);
    assert.throws(() => parseConfig({ ...base, url: 'ftp://x' }), /http:\/\/ or https:\/\//);
    assert.throws(() => parseConfig({ ...base, password: '' }), /"username" and "password"/);
    assert.throws(() => parseConfig({ ...base, offAction: 'explode' }), /"offAction"/);
    assert.throws(() => parseConfig({ ...base, includeDevices: 'PC' }), /"includeDevices"/);
  });

  it('enforces the minimum poll interval', () => {
    assert.equal(parseConfig({ ...base, pollInterval: 1 }).pollInterval, 5);
  });
});

describe('isDeviceSelected', () => {
  const pc = { id: 'abc123', name: 'Gaming PC' };
  it('selects everything with no filters', () => {
    assert.equal(isDeviceSelected({ includeDevices: [], excludeDevices: [] }, pc), true);
  });
  it('matches by id or case-insensitive name', () => {
    assert.equal(isDeviceSelected({ includeDevices: ['gaming pc'], excludeDevices: [] }, pc), true);
    assert.equal(isDeviceSelected({ includeDevices: ['abc123'], excludeDevices: [] }, pc), true);
    assert.equal(isDeviceSelected({ includeDevices: ['NAS'], excludeDevices: [] }, pc), false);
    assert.equal(isDeviceSelected({ includeDevices: [], excludeDevices: ['Gaming PC'] }, pc), false);
  });
});

describe('power state', () => {
  it('follows settled statuses', () => {
    assert.equal(resolveOn('online', undefined, false), true);
    assert.equal(resolveOn('offline', true, true), false);
  });
  it('shows the target of a change we started while pending', () => {
    assert.equal(resolveOn('pending', true, false), true);
    assert.equal(resolveOn('pending', false, true), false);
  });
  it('keeps the last settled state for a pending change started elsewhere', () => {
    assert.equal(resolveOn('pending', undefined, true), true);
    assert.equal(resolveOn('pending', undefined, false), false);
  });
  it('picks the off command the device supports', () => {
    assert.equal(offCommand('shutdown', { shutdown_cmd: 'ssh pc poweroff' }), 'shutdown');
    assert.equal(offCommand('shutdown', { shutdown_cmd: '  ' }), undefined);
    assert.equal(offCommand('sleep', { sol_enabled: true }), 'sleep');
    assert.equal(offCommand('sleep', { shutdown_cmd: 'x', sol_enabled: false }), undefined);
    assert.equal(offCommand('none', { shutdown_cmd: 'x', sol_enabled: true }), undefined);
  });
});

describe('parseSse', () => {
  it('splits complete messages and keeps the remainder', () => {
    const { messages, rest } = parseSse('id:1\nevent:PB_CONNECT\ndata:{"clientId":"1"}\n\n: comment\n\nevent:devices\r\ndata: {"a":1}\r\n\r\nevent:dev');
    assert.deepEqual(messages, [
      { event: 'PB_CONNECT', data: '{"clientId":"1"}' },
      { event: 'devices', data: '{"a":1}' },
    ]);
    assert.equal(rest, 'event:dev');
  });
});

describe('UpSnapClient against a fake UpSnap', () => {
  let fake: FakeUpsnap;
  let client: UpSnapClient;

  before(async () => {
    const devices = [makeDevice('pc1', 'Gaming PC', { shutdown_cmd: 'poweroff' })];
    for (let i = 0; i < 250; i++) {
      devices.push(makeDevice(`d${i}`, `Device ${String(i).padStart(3, '0')}`));
    }
    fake = await startFakeUpsnap({ devices });
    client = new UpSnapClient({ url: fake.url, username: 'homebridge', password: 'secret', accountType: 'user', requestTimeout: 2000 });
  });
  after(() => fake.close());

  it('reads the token expiry', () => {
    const payload = Buffer.from(JSON.stringify({ exp: 1_800_000_000 })).toString('base64url');
    assert.equal(tokenExpiry(`x.${payload}.y`), 1_800_000_000_000);
    assert.equal(tokenExpiry('garbage'), 0);
  });

  it('logs in once and pages through every device', async () => {
    const devices = await client.listDevices();
    assert.equal(devices.length, 251);
    assert.equal(fake.logins, 1);
    await client.listDevices();
    assert.equal(fake.logins, 1);
  });

  it('logs in again after the token is rejected', async () => {
    fake.validTokens.clear();
    const devices = await client.listDevices();
    assert.equal(devices.length, 251);
    assert.equal(fake.logins, 2);
  });

  it('wakes and shuts down asynchronously', async () => {
    await client.wake('pc1');
    await client.shutdown('pc1');
    assert.deepEqual(fake.calls.slice(-2), ['wake:pc1:async=true', 'shutdown:pc1:async=true']);
  });

  it('reports UpSnap errors with their message', async () => {
    await assert.rejects(client.shutdown('d0'), (error: UpSnapError) => {
      assert.equal(error.status, 400);
      assert.match(error.message, /no shutdown_cmd defined/);
      return true;
    });
  });

  it('fails clearly on bad credentials', async () => {
    const bad = new UpSnapClient({ url: fake.url, username: 'homebridge', password: 'wrong', accountType: 'user', requestTimeout: 2000 });
    await assert.rejects(bad.listDevices(), /Failed to authenticate/);
  });

  it('fails clearly when UpSnap is unreachable', async () => {
    const gone = new UpSnapClient({ url: 'http://127.0.0.1:1', username: 'a', password: 'b', accountType: 'user', requestTimeout: 2000 });
    await assert.rejects(gone.listDevices(), /Cannot reach UpSnap/);
  });
});

describe('DeviceRealtime against a fake UpSnap', () => {
  it('subscribes, delivers device events, and reconnects after a drop', async () => {
    const fake = await startFakeUpsnap({ devices: [makeDevice('pc1', 'Gaming PC')], transitionMs: 20 });
    const client = new UpSnapClient({ url: fake.url, username: 'homebridge', password: 'secret', accountType: 'user', requestTimeout: 2000 });
    const events: RecordEvent[] = [];
    let connects = 0;
    const realtime = new DeviceRealtime(client, {
      onEvent: (event) => events.push(event),
      onConnected: () => connects++,
      onError: () => {},
    });

    try {
      realtime.start();
      // the server records the subscription before its reply reaches the client, so wait for both
      await until(() => fake.realtimeSubscribers() === 1 && connects === 1);

      await client.wake('pc1');
      await until(() => events.some((e) => e.record.status === 'online'));
      assert.deepEqual(events.map((e) => `${e.action}:${e.record.status}`), ['update:pending', 'update:online']);

      fake.dropRealtime();
      await until(() => connects === 2 && fake.realtimeSubscribers() === 1, 4000);

      fake.addDevice(makeDevice('pc2', 'Laptop'));
      await until(() => events.some((e) => e.action === 'create'));
    } finally {
      realtime.stop();
      await fake.close();
    }
  });
});
