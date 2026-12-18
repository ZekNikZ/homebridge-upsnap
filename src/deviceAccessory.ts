import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';

import type { UpSnapPlatform } from './platform.js';
import { offCommand, resolveOn } from './powerState.js';
import type { UpSnapDevice } from './upsnapClient.js';

export interface DeviceContext {
  device: UpSnapDevice;
}

/**
 * One UpSnap device, shown in HomeKit as a Switch:
 * on = the device answers UpSnap's ping; turning it on sends Wake-on-LAN.
 */
export class DeviceAccessory {
  private readonly service: Service;
  private device: UpSnapDevice;
  /** Where a wake/shutdown we started is heading, until UpSnap reports a settled state. */
  private pendingTarget?: boolean;
  private lastSettled: boolean;
  private reachable = true;

  constructor(
    private readonly platform: UpSnapPlatform,
    private readonly accessory: PlatformAccessory<DeviceContext>,
  ) {
    const { Characteristic, Service } = platform;
    this.device = accessory.context.device;
    this.lastSettled = this.device.status === 'online';

    accessory.getService(Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Manufacturer, 'UpSnap')
      .setCharacteristic(Characteristic.Model, 'Wake-on-LAN device')
      .setCharacteristic(Characteristic.SerialNumber, this.device.mac || this.device.id);

    this.service = accessory.getService(Service.Switch) ?? accessory.addService(Service.Switch);
    this.service.setCharacteristic(Characteristic.Name, this.device.name);

    this.service.getCharacteristic(Characteristic.On)
      .onGet(this.getOn.bind(this))
      .onSet(this.setOn.bind(this));

    this.service.updateCharacteristic(Characteristic.On, this.isOn);
  }

  get id(): string {
    return this.device.id;
  }

  private get isOn(): boolean {
    return resolveOn(this.device.status, this.pendingTarget, this.lastSettled);
  }

  /** Apply a fresh device record from UpSnap and push the state to HomeKit. */
  update(device: UpSnapDevice): void {
    const renamed = device.name !== this.device.name;
    this.device = device;
    this.accessory.context.device = device;
    this.reachable = true;

    if (device.status === 'online' || device.status === 'offline') {
      this.lastSettled = device.status === 'online';
      this.pendingTarget = undefined;
    }
    if (renamed) {
      this.service.updateCharacteristic(this.platform.Characteristic.Name, device.name);
    }
    this.service.updateCharacteristic(this.platform.Characteristic.On, this.isOn);
  }

  /** UpSnap cannot be reached: make the tile show "No Response" until it comes back. */
  markUnreachable(): void {
    this.reachable = false;
    this.service.updateCharacteristic(this.platform.Characteristic.On, this.communicationError());
  }

  private communicationError() {
    const { HapStatusError, HAPStatus } = this.platform.api.hap;
    return new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  private async getOn(): Promise<CharacteristicValue> {
    if (!this.reachable) {
      throw this.communicationError();
    }
    return this.isOn;
  }

  private async setOn(value: CharacteristicValue): Promise<void> {
    const on = value === true || value === 1;
    const log = this.platform.log;

    if (on === this.isOn && this.device.status !== 'pending') {
      return;
    }

    if (on) {
      log.info(`Waking ${this.device.name}`);
      this.pendingTarget = true;
      try {
        await this.platform.client.wake(this.device.id);
      } catch (error) {
        log.error(`Could not wake ${this.device.name}: ${(error as Error).message}`);
        this.pendingTarget = undefined;
        this.revertSoon();
        throw this.communicationError();
      }
      return;
    }

    const command = offCommand(this.platform.config.offAction, this.device);
    if (!command) {
      log.info(`${this.device.name} cannot be turned off from HomeKit`
        + (this.platform.config.offAction === 'none'
          ? ' (offAction is "none")'
          : ` (no ${this.platform.config.offAction === 'sleep' ? 'sleep-on-lan' : 'shutdown command'} set up in UpSnap)`));
      this.revertSoon();
      return;
    }

    log.info(`${command === 'sleep' ? 'Sleeping' : 'Shutting down'} ${this.device.name}`);
    this.pendingTarget = false;
    try {
      await this.platform.client[command](this.device.id);
    } catch (error) {
      log.error(`Could not ${command === 'sleep' ? 'sleep' : 'shut down'} ${this.device.name}: ${(error as Error).message}`);
      this.pendingTarget = undefined;
      this.revertSoon();
      throw this.communicationError();
    }
  }

  /** Flip the switch back to the real state after HomeKit has finished its own update. */
  private revertSoon(): void {
    setTimeout(() => {
      this.service.updateCharacteristic(this.platform.Characteristic.On, this.isOn);
    }, 300);
  }
}
