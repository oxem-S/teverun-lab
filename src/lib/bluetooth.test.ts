import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeverunBluetooth } from './bluetooth';
import { bytesToHex, createDemoFrames, crc8, hexToBytes } from './protocol';
import type { CaptureFrame } from './protocol';

function received(type: number, fields: Record<number, number> = {}): Uint8Array {
  const bytes = new Uint8Array(20);
  bytes[0] = 0x55; bytes[1] = type;
  Object.entries(fields).forEach(([offset, value]) => { bytes[Number(offset)] = value; });
  bytes[19] = crc8(bytes.subarray(0, 19));
  return bytes;
}

function fixture(name = 'Unnamed UART', gapName?: string) {
  class Notify extends EventTarget {
    uuid = '0000fff1-0000-1000-8000-00805f9b34fb';
    properties = { notify: true };
    value?: DataView;
    startNotifications = vi.fn(async () => this);
    emit(bytes: Uint8Array) {
      this.value = new DataView(bytes.slice().buffer);
      this.dispatchEvent(new Event('characteristicvaluechanged'));
    }
  }
  const notify = new Notify();
  const captures: CaptureFrame[] = [];
  const statuses: string[] = [];
  const writes: Uint8Array[] = [];
  let onWrite: (bytes: Uint8Array) => void | Promise<void> = () => undefined;
  const write = {
    uuid: '0000fff2-0000-1000-8000-00805f9b34fb', properties: { write: true },
    writeValueWithResponse: vi.fn(async (buffer: ArrayBuffer) => {
      const bytes = new Uint8Array(buffer); writes.push(bytes); await onWrite(bytes);
    }),
  };
  const service = {
    uuid: '0000fff0-0000-1000-8000-00805f9b34fb',
    getCharacteristics: vi.fn(async () => [notify, write]),
  };
  const device = Object.assign(new EventTarget(), { id: 'test-device', name });
  const server = {
    connected: false,
    connect: vi.fn(async () => { server.connected = true; return server; }),
    disconnect: vi.fn(() => { server.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); }),
    getPrimaryServices: vi.fn(async () => [service]),
    getPrimaryService: vi.fn(async () => {
      if (!gapName) throw new Error('Optional GAP unavailable');
      return { getCharacteristic: async () => ({
        readValue: async () => new DataView(new TextEncoder().encode(gapName).buffer),
      }) };
    }),
  };
  Object.assign(device, { gatt: server });
  const requestDevice = vi.fn(async (_options: RequestDeviceOptions) => device);
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } });
  const onDevice = vi.fn();
  const bluetooth = new TeverunBluetooth({
    onFrame: frame => captures.push(frame), onStatus: status => statuses.push(status),
    onDevice, onError: vi.fn(),
  });
  return { bluetooth, notify, server, write, writes, captures, statuses, requestDevice, onDevice,
    setWrite: (handler: typeof onWrite) => { onWrite = handler; } };
}

describe('Web Bluetooth connection and transaction boundaries', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-09T12:00:00Z')); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('offers devices independently of their advertised name while granting known UART service access', async () => {
    const rig = fixture();
    await rig.bluetooth.connect();
    const options = rig.requestDevice.mock.calls[0]![0] as RequestDeviceOptions | undefined;
    expect(options).toMatchObject({ acceptAllDevices: true });
    expect(options).not.toHaveProperty('filters');
    expect(options?.optionalServices).toContain('0000fff0-0000-1000-8000-00805f9b34fb');
    expect(options?.optionalServices).toContain('0003cdd0-0000-1000-8000-00805f9b0131');
    expect(rig.bluetooth.connected).toBe(true);
  });

  it('terminates a timed-out GATT session and never starts queued writes on it', async () => {
    const rig = fixture(); await rig.bluetooth.connect();
    let finishStalledWrite: (() => void) | undefined;
    rig.setWrite(() => new Promise<void>(resolve => { finishStalledWrite = resolve; }));
    const first = rig.bluetooth.requestSnapshot().catch(error => error as Error);
    const second = rig.bluetooth.requestSnapshot().catch(error => error as Error);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await first).toBeInstanceOf(Error);
    expect((await first as Error).message).toMatch(/Zeitlimit/);
    expect((await second as Error).message).toMatch(/ersetzt/);
    expect(rig.write.writeValueWithResponse).toHaveBeenCalledTimes(3);
    expect(rig.server.disconnect).toHaveBeenCalledOnce();
    expect(rig.bluetooth.connected).toBe(false);
    await expect(rig.bluetooth.requestSnapshot()).rejects.toThrow(/neu verbinden/);
    finishStalledWrite?.();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(rig.write.writeValueWithResponse).toHaveBeenCalledTimes(3);
    expect(rig.captures.filter(frame => frame.direction === 'tx')).toHaveLength(2);
    rig.setWrite(() => undefined);
    await rig.bluetooth.connect();
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.write.writeValueWithResponse).toHaveBeenCalledTimes(5);
  });

  it('uses the resolved GAP identity when mapping a real raw eKFV gear to the display', async () => {
    const rig = fixture('Unnamed UART', 'TDE-example');
    await rig.bluetooth.connect();
    const bytes = hexToBytes(createDemoFrames().find(frame => frame.type === '71')!.hex);
    bytes[3] = 4; bytes[19] = crc8(bytes.subarray(0, 19));
    rig.notify.emit(bytes);
    expect(rig.bluetooth.telemetry).toMatchObject({ gear: 4, displayGear: 3, gearMapping: 'ekfv-offset' });
    expect(rig.bluetooth.telemetry.profiles?.[0]).toMatchObject({ gear: 4, displayGear: 3 });
  });

  it.each(['manual', 'remote'])('does not announce a device after %s disconnect during the GAP read', async kind => {
    const rig = fixture();
    let finishNameRead: ((value: DataView<ArrayBuffer>) => void) | undefined;
    const nameRead = new Promise<DataView<ArrayBuffer>>(resolve => { finishNameRead = resolve; });
    rig.server.getPrimaryService.mockImplementationOnce(async () => ({
      getCharacteristic: async () => ({ readValue: async () => nameRead }),
    }));
    const connecting = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.server.getPrimaryService).toHaveBeenCalledOnce();
    if (kind === 'manual') rig.bluetooth.disconnect();
    else rig.server.disconnect();
    finishNameRead?.(new DataView(new TextEncoder().encode('TDE-old-device').buffer));
    await connecting;
    expect(rig.bluetooth.connected).toBe(false);
    expect(rig.onDevice).not.toHaveBeenCalled();
    expect(rig.statuses).not.toContain('Verbunden; Protokoll-Anmeldung läuft …');
    expect(rig.write.writeValueWithResponse).not.toHaveBeenCalled();
  });

  it('requires a config frame received after the settings write completes', async () => {
    const rig = fixture(); await rig.bluetooth.connect();
    rig.notify.emit(received(0x81, { 2: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    const baseline = createDemoFrames().map(frame => hexToBytes(frame.hex));
    const source = baseline.find(bytes => bytes[1] === 0x71)!;
    const motor = baseline.find(bytes => bytes[1] === 0x72)!;
    motor[15] = 0xea; motor[16] = 0x60; motor[19] = crc8(motor.subarray(0, 19));
    const snapshotFrames = baseline.filter(bytes => bytes[1] !== 0x71);
    snapshotFrames.push(source);
    rig.setWrite(bytes => { if (bytes[1] === 1 && bytes[2] === 2) snapshotFrames.forEach(frame => rig.notify.emit(frame)); });
    await rig.bluetooth.requestSnapshot();
    let finishSettingsWrite: (() => void) | undefined;
    let deliverReadback = false;
    const after = source.slice(); after[10] = 80; after[19] = crc8(after.subarray(0, 19));
    rig.setWrite(bytes => {
      if (bytes[1] === 0x18) return new Promise<void>(resolve => { finishSettingsWrite = resolve; });
      if (bytes[1] === 1 && bytes[2] === 2) deliverReadback = true;
    });
    let completed = false;
    const transfer = rig.bluetooth.applySettings({ stationaryConfirmed: true, profileGear: source[3], speedLimitGear: 80 }).then(() => { completed = true; });
    await vi.advanceTimersByTimeAsync(1);
    rig.notify.emit(after);
    await vi.advanceTimersByTimeAsync(1);
    finishSettingsWrite?.();
    await vi.advanceTimersByTimeAsync(1);
    expect(deliverReadback).toBe(true);
    expect(completed).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(completed).toBe(false);
    rig.notify.emit(after);
    await vi.advanceTimersByTimeAsync(200);
    await transfer;
    expect(completed).toBe(true);
    expect(rig.captures.some(frame => frame.hex === bytesToHex(after))).toBe(true);
  });
});
