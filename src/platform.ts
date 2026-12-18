import type { API, Characteristic, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig, Service } from 'homebridge';

import { isDeviceSelected, parseConfig, type UpSnapConfig } from './config.js';
import { DeviceAccessory, type DeviceContext } from './deviceAccessory.js';
import { DeviceRealtime, type RecordEvent } from './realtime.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { UpSnapClient, type UpSnapDevice } from './upsnapClient.js';

/**
 * Logs in to UpSnap, keeps one HomeKit accessory per UpSnap device, and keeps
 * their state current through polling and UpSnap's realtime stream.
 */
export class UpSnapPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;
  public readonly config!: UpSnapConfig;
  public readonly client!: UpSnapClient;

  /** Accessories restored from Homebridge's cache, by UUID. */
  private readonly cached = new Map<string, PlatformAccessory<DeviceContext>>();
  /** Live handlers, by UUID. */
  private readonly handlers = new Map<string, DeviceAccessory>();
  private realtime?: DeviceRealtime;
  private pollTimer?: NodeJS.Timeout;
  private refreshing?: Promise<void>;
  private lastErrorMessage?: string;

  constructor(
    public readonly log: Logging,
    rawConfig: PlatformConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    try {
      this.config = parseConfig(rawConfig);
    } catch (error) {
      log.error(`Not starting: ${(error as Error).message}`);
      return;
    }
    this.client = new UpSnapClient(this.config);

    api.on('didFinishLaunching', () => this.start());
    api.on('shutdown', () => this.stop());
  }

  /** Homebridge hands back each cached accessory before didFinishLaunching. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.cached.set(accessory.UUID, accessory as PlatformAccessory<DeviceContext>);
  }

  private start(): void {
    this.log.info(`Connecting to UpSnap at ${this.config.url}`);
    // show cached devices straight away; the first refresh brings them up to date
    for (const accessory of this.cached.values()) {
      if (accessory.context.device) {
        this.handlers.set(accessory.UUID, new DeviceAccessory(this, accessory));
      }
    }

    void this.refresh();
    this.pollTimer = setInterval(() => void this.refresh(), this.config.pollInterval * 1000);

    if (this.config.realtime) {
      // warn once per outage; the retries that follow go to the debug log
      let realtimeDown = false;
      this.realtime = new DeviceRealtime(this.client, {
        onEvent: (event) => this.onRealtimeEvent(event),
        onConnected: () => {
          this.log.debug('Realtime stream connected');
          realtimeDown = false;
          void this.refresh();
        },
        onError: (error) => {
          if (realtimeDown) {
            this.log.debug(error.message);
          } else {
            this.log.warn(error.message);
            realtimeDown = true;
          }
        },
      });
      this.realtime.start();
    }
  }

  private stop(): void {
    clearInterval(this.pollTimer);
    this.realtime?.stop();
  }

  private uuidFor(device: Pick<UpSnapDevice, 'id'>): string {
    return this.api.hap.uuid.generate(`${PLUGIN_NAME}:${device.id}`);
  }

  /** Fetch the device list and sync accessories. Concurrent calls share one fetch. */
  refresh(): Promise<void> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    let devices: UpSnapDevice[];
    try {
      devices = await this.client.listDevices();
    } catch (error) {
      const message = (error as Error).message;
      // log a repeated failure once rather than on every poll
      if (message !== this.lastErrorMessage) {
        this.log.error(message);
        this.lastErrorMessage = message;
      }
      for (const handler of this.handlers.values()) {
        handler.markUnreachable();
      }
      // keep the accessories: removing them on an outage would wipe the user's rooms and automations
      return;
    }
    if (this.lastErrorMessage) {
      this.log.info('Connected to UpSnap again');
      this.lastErrorMessage = undefined;
    }
    this.sync(devices.filter((device) => isDeviceSelected(this.config, device)));
  }

  private sync(devices: UpSnapDevice[]): void {
    const seen = new Set<string>();
    const added: PlatformAccessory<DeviceContext>[] = [];
    const changed: PlatformAccessory<DeviceContext>[] = [];

    for (const device of devices) {
      const uuid = this.uuidFor(device);
      seen.add(uuid);

      const cachedAccessory = this.cached.get(uuid);
      if (cachedAccessory && cachedAccessory.context.device?.name !== device.name) {
        changed.push(cachedAccessory);
      }

      const handler = this.handlers.get(uuid);
      if (handler) {
        handler.update(device);
        continue;
      }

      if (cachedAccessory) {
        cachedAccessory.context.device = device;
        this.handlers.set(uuid, new DeviceAccessory(this, cachedAccessory));
        continue;
      }

      this.log.info(`Adding ${device.name}`);
      const accessory = new this.api.platformAccessory<DeviceContext>(device.name, uuid);
      accessory.context.device = device;
      this.cached.set(uuid, accessory);
      this.handlers.set(uuid, new DeviceAccessory(this, accessory));
      added.push(accessory);
    }

    if (added.length > 0) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, added);
    }

    const removed: PlatformAccessory[] = [];
    for (const [uuid, accessory] of this.cached) {
      if (!seen.has(uuid)) {
        this.log.info(`Removing ${accessory.displayName}: no longer in UpSnap or filtered out`);
        removed.push(accessory);
        this.cached.delete(uuid);
        this.handlers.delete(uuid);
      }
    }
    if (removed.length > 0) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, removed);
    }

    // persist renamed devices to the cache; status alone is not worth a disk write every poll
    if (changed.length > 0) {
      this.api.updatePlatformAccessories(changed);
    }
  }

  private onRealtimeEvent(event: RecordEvent): void {
    const handler = this.handlers.get(this.uuidFor(event.record));
    const selected = isDeviceSelected(this.config, event.record);

    if (event.action === 'update' && handler && selected) {
      handler.update(event.record);
      return;
    }
    if (!handler && !selected) {
      // a device this platform does not show
      return;
    }
    // a device was added or deleted, or renamed into or out of the filters: resync the list
    void this.refresh();
  }
}
