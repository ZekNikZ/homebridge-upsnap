import type { OffAction } from './config.js';
import type { UpSnapDevice } from './upsnapClient.js';

/**
 * What HomeKit should show for a device.
 *
 * UpSnap reports `pending` while a wake or shutdown is in progress. During that
 * time show where the device is heading if we started the change, otherwise keep
 * the last settled state so the tile does not flicker.
 */
export function resolveOn(status: UpSnapDevice['status'], pendingTarget: boolean | undefined, lastSettled: boolean): boolean {
  if (status === 'online') {
    return true;
  }
  if (status === 'offline') {
    return false;
  }
  return pendingTarget ?? lastSettled;
}

/** The UpSnap call that turns this device off, or undefined when it cannot be turned off. */
export function offCommand(offAction: OffAction, device: Pick<UpSnapDevice, 'shutdown_cmd' | 'sol_enabled'>): 'shutdown' | 'sleep' | undefined {
  if (offAction === 'shutdown' && device.shutdown_cmd?.trim()) {
    return 'shutdown';
  }
  if (offAction === 'sleep' && device.sol_enabled) {
    return 'sleep';
  }
  return undefined;
}
