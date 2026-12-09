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
    getPrimaryService: vi.fn(async (uuid: BluetoothServiceUUID): Promise<unknown> => {
      if (uuid !== 'generic_access' || !gapName) throw new DOMException('Service not found', 'NotFoundError');
      return { getCharacteristic: async () => ({
        readValue: async () => new DataView(new TextEncoder().encode(gapName).buffer),
      }) };
    }),
  };
  Object.assign(device, { gatt: server });
  const requestDevice = vi.fn(async (_options: RequestDeviceOptions) => device);
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } });
  const onDevice = vi.fn();
  const onError = vi.fn();
  const bluetooth = new TeverunBluetooth({
    onFrame: frame => captures.push(frame), onStatus: status => statuses.push(status),
    onDevice, onError,
  });
  return { bluetooth, device, service, notify, server, write, writes, captures, statuses, requestDevice, onDevice, onError,
    setWrite: (handler: typeof onWrite) => { onWrite = handler; } };
}

describe('Web Bluetooth connection and transaction boundaries', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-09T12:00:00Z')); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('offers only devices whose advertised name starts with TD in any letter case', async () => {
    const rig = fixture();
    await rig.bluetooth.connect();
    const options = rig.requestDevice.mock.calls[0]![0] as RequestDeviceOptions | undefined;
    expect(options).not.toHaveProperty('acceptAllDevices');
    expect((options as RequestDeviceOptions & { filters?: BluetoothLEScanFilter[] })?.filters).toEqual([
      { namePrefix: 'TD' }, { namePrefix: 'Td' }, { namePrefix: 'tD' }, { namePrefix: 'td' },
    ]);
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

  it('finds the UART directly when service enumeration fails on the second connection', async () => {
    const rig = fixture();
    await rig.bluetooth.connect();
    rig.bluetooth.disconnect();
    rig.server.getPrimaryServices.mockRejectedValue(new DOMException('No Services found in device.', 'NotFoundError'));
    rig.server.getPrimaryService.mockImplementation(async uuid => {
      if (uuid === rig.service.uuid) return rig.service;
      throw new DOMException('Service not found', 'NotFoundError');
    });
    await rig.bluetooth.connect();
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.onDevice).toHaveBeenLastCalledWith(expect.objectContaining({ services: [rig.service.uuid] }));
    expect(rig.service.getCharacteristics).toHaveBeenCalledTimes(2);
    expect(rig.onError).not.toHaveBeenCalled();
  });

  it.each(['empty', 'not-found'])('waits for delayed services after an initially %s discovery', async kind => {
    const rig = fixture();
    if (kind === 'empty') rig.server.getPrimaryServices.mockResolvedValueOnce([]);
    else rig.server.getPrimaryServices.mockRejectedValueOnce(new DOMException('No Services found in device.', 'NotFoundError'));
    const connecting = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(1499);
    expect(rig.server.getPrimaryServices).toHaveBeenCalledOnce();
    expect(rig.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await connecting;
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.server.getPrimaryServices).toHaveBeenCalledTimes(2);
    expect(rig.server.connect).toHaveBeenCalledOnce();
  });

  it('rebuilds the GATT link once if the first link never exposes services', async () => {
    const rig = fixture();
    rig.server.getPrimaryServices.mockImplementation(async () => rig.server.connect.mock.calls.length < 2 ? [] : [rig.service]);
    const connecting = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(5000);
    await connecting;
    expect(rig.server.connect).toHaveBeenCalledTimes(2);
    expect(rig.server.disconnect).toHaveBeenCalledOnce();
    expect(rig.requestDevice).toHaveBeenCalledOnce();
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.writes).toHaveLength(2);
  });

  it('stops after bounded discovery attempts and explains a permanently empty service list', async () => {
    const rig = fixture();
    rig.server.getPrimaryServices.mockRejectedValue(new DOMException('No Services found in device.', 'NotFoundError'));
    const connecting = rig.bluetooth.connect().catch(error => error as Error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await connecting).toMatchObject({ message: expect.stringMatching(/Keine.*UART-Dienste.*wiederholter/i) });
    expect(rig.server.connect).toHaveBeenCalledTimes(2);
    expect(rig.server.getPrimaryServices).toHaveBeenCalledTimes(4);
    expect(rig.writes).toHaveLength(0);
    expect(rig.onDevice).not.toHaveBeenCalled();
    expect(rig.bluetooth.connected).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels service discovery during its wait without starting a new GATT connection', async () => {
    const rig = fixture();
    rig.server.getPrimaryServices.mockResolvedValue([]);
    const connecting = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(100);
    const queries = rig.server.getPrimaryService.mock.calls.length;
    rig.bluetooth.disconnect();
    await vi.advanceTimersByTimeAsync(10_000);
    await connecting;
    expect(rig.server.getPrimaryServices).toHaveBeenCalledOnce();
    expect(rig.server.getPrimaryService).toHaveBeenCalledTimes(queries);
    expect(rig.server.connect).toHaveBeenCalledOnce();
    expect(rig.writes).toHaveLength(0);
    expect(rig.onError).not.toHaveBeenCalled();
  });

  it('ignores a stale direct service lookup after another scooter connects', async () => {
    const old = fixture('old scooter');
    old.server.getPrimaryServices.mockResolvedValue([]);
    let finishLookup: ((service: unknown) => void) | undefined;
    old.server.getPrimaryService.mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve; }));
    const connecting = old.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(0);
    old.bluetooth.disconnect();
    const next = fixture('new scooter');
    await old.bluetooth.connect();
    finishLookup?.(old.service);
    await connecting;
    expect(old.service.getCharacteristics).not.toHaveBeenCalled();
    expect(old.writes).toHaveLength(0);
    expect(next.writes).toHaveLength(2);
    expect(old.bluetooth.connected).toBe(true);
    expect(old.onDevice).toHaveBeenCalledOnce();
  });

  it.each(['SecurityError', 'NotAllowedError'])('preserves %s instead of retrying denied service access', async name => {
    const rig = fixture();
    rig.server.getPrimaryServices.mockRejectedValue(new DOMException('Service access denied', name));
    await expect(rig.bluetooth.connect()).rejects.toMatchObject({ name });
    expect(rig.server.connect).toHaveBeenCalledOnce();
    expect(rig.server.getPrimaryServices).toHaveBeenCalledOnce();
    expect(rig.server.getPrimaryService).not.toHaveBeenCalled();
    expect(rig.writes).toHaveLength(0);
  });

  it('skips a vendor service without UART characteristics and uses the complete service', async () => {
    const rig = fixture();
    const incomplete = { uuid: '0000ffe0-0000-1000-8000-00805f9b34fb', getCharacteristics: vi.fn(async () => [rig.write]) };
    rig.server.getPrimaryServices.mockResolvedValue([incomplete, rig.service]);
    await rig.bluetooth.connect();
    expect(incomplete.getCharacteristics).toHaveBeenCalledOnce();
    expect(rig.service.getCharacteristics).toHaveBeenCalledOnce();
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.writes).toHaveLength(2);
  });

  it('starts each connection to the same scooter with fresh data and detached old listeners', async () => {
    const rig = fixture();
    const removeNotify = vi.spyOn(rig.notify, 'removeEventListener');
    const removeDisconnect = vi.spyOn(rig.device, 'removeEventListener');
    for (let cycle = 0; cycle < 3; cycle++) {
      await rig.bluetooth.connect();
      expect(rig.bluetooth.authenticated).toBe(false);
      expect(rig.bluetooth.capture.filter(frame => frame.direction === 'rx')).toHaveLength(0);
      rig.notify.emit(received(0x81, { 2: 1 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(rig.bluetooth.authenticated).toBe(true);
      rig.bluetooth.disconnect();
      expect(rig.bluetooth.capture).toHaveLength(0);
      expect(rig.bluetooth.authenticated).toBe(false);
      expect(removeNotify).toHaveBeenCalledTimes(cycle + 1);
      expect(removeDisconnect).toHaveBeenCalledTimes(cycle + 1);
    }
    expect(rig.writes).toHaveLength(9); // Greeting, identity request and one auth-triggered config request per session.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores a delayed old disconnect event when the same scooter has already reconnected', async () => {
    const rig = fixture();
    await rig.bluetooth.connect();
    rig.server.disconnect.mockImplementation(() => { rig.server.connected = false; });
    rig.bluetooth.disconnect();
    await rig.bluetooth.connect();
    rig.device.dispatchEvent(new Event('gattserverdisconnected'));
    expect(rig.server.connected).toBe(true);
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.statuses.at(-1)).toBe('Verbunden; Protokoll-Anmeldung läuft …');
    rig.notify.emit(received(0x81, { 2: 1 }));
    expect(rig.bluetooth.authenticated).toBe(true);
  });

  it('invalidates all old notifications and captured state on a remote disconnect', async () => {
    const rig = fixture();
    await rig.bluetooth.connect();
    rig.notify.emit(received(0x42, { 2: 65 }));
    rig.server.disconnect();
    const statusCount = rig.statuses.length;
    rig.notify.emit(received(0x81, { 2: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.bluetooth.authenticated).toBe(false);
    expect(rig.bluetooth.capture).toHaveLength(0);
    expect(rig.statuses).toHaveLength(statusCount);
    expect(rig.onError).not.toHaveBeenCalled();
    expect(rig.writes).toHaveLength(2);
    await rig.bluetooth.connect();
    expect(rig.bluetooth.connected).toBe(true);
  });

  it('ignores an old disconnect event while reconnecting to the same scooter', async () => {
    const rig = fixture();
    await rig.bluetooth.connect();
    rig.server.disconnect.mockImplementation(() => { rig.server.connected = false; });
    rig.bluetooth.disconnect();
    let finishConnect: (() => void) | undefined;
    rig.server.connect.mockImplementationOnce(() => new Promise(resolve => {
      finishConnect = () => { rig.server.connected = true; resolve(rig.server); };
    }));
    const connecting = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(0);
    rig.device.dispatchEvent(new Event('gattserverdisconnected'));
    finishConnect?.();
    await connecting;
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.onDevice).toHaveBeenCalledTimes(2);
    expect(rig.onError).not.toHaveBeenCalled();
  });

  it('never reports an old auth write failure into a new connection', async () => {
    const rig = fixture();
    await rig.bluetooth.connect();
    let failOldWrite: ((error: Error) => void) | undefined;
    rig.setWrite(() => new Promise<void>((_resolve, reject) => { failOldWrite = reject; }));
    rig.notify.emit(received(0x81, { 2: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    rig.bluetooth.disconnect();
    rig.setWrite(() => undefined);
    await rig.bluetooth.connect();
    failOldWrite?.(new Error('Old GATT link failed'));
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.bluetooth.authenticated).toBe(false);
    expect(rig.onError).not.toHaveBeenCalled();
  });

  it('never lets an old characteristic discovery overwrite a replacement connection', async () => {
    const old = fixture('old scooter');
    let finishDiscovery: ((chars: unknown[]) => void) | undefined;
    old.service.getCharacteristics.mockImplementationOnce(() => new Promise(resolve => {
      finishDiscovery = resolve as (chars: unknown[]) => void;
    }));
    const first = old.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(old.service.getCharacteristics).toHaveBeenCalledOnce();
    old.bluetooth.disconnect();
    const next = fixture('new scooter');
    await old.bluetooth.connect();
    finishDiscovery?.([old.notify, old.write]);
    await first;
    next.notify.emit(received(0x81, { 2: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(old.notify.startNotifications).not.toHaveBeenCalled();
    expect(old.writes).toHaveLength(0);
    expect(next.writes).toHaveLength(3);
    expect(old.bluetooth.connected).toBe(true);
    expect(old.bluetooth.authenticated).toBe(true);
    expect(old.onDevice).toHaveBeenCalledTimes(1);
    expect(old.onDevice.mock.calls[0]![0]).toMatchObject({ name: 'new scooter' });
  });

  it('retries a transient GATT reconnect failure without reusing old characteristics', async () => {
    const rig = fixture();
    await rig.bluetooth.connect();
    rig.bluetooth.disconnect();
    rig.server.connect.mockRejectedValueOnce(new DOMException('GATT connection not ready', 'NetworkError'));
    const reconnect = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(1000);
    await reconnect;
    expect(rig.bluetooth.connected).toBe(true);
    expect(rig.server.connect).toHaveBeenCalledTimes(3);
    expect(rig.service.getCharacteristics).toHaveBeenCalledTimes(2);
    expect(rig.requestDevice).toHaveBeenCalledTimes(2);
    expect(rig.onError).not.toHaveBeenCalled();
  });

  it('cancels reconnect retries when the session is disconnected', async () => {
    const rig = fixture();
    rig.server.connect.mockRejectedValueOnce(new DOMException('Adapter busy', 'NetworkError'));
    const connecting = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(0);
    rig.bluetooth.disconnect();
    await vi.advanceTimersByTimeAsync(1000);
    await connecting;
    expect(rig.server.connect).toHaveBeenCalledOnce();
    expect(rig.bluetooth.connected).toBe(false);
    expect(rig.service.getCharacteristics).not.toHaveBeenCalled();
    expect(rig.onError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes an unowned GATT link that finishes connecting after cancellation', async () => {
    const rig = fixture();
    let finishConnect: (() => void) | undefined;
    rig.server.connect.mockImplementationOnce(() => new Promise(resolve => {
      finishConnect = () => { rig.server.connected = true; resolve(rig.server); };
    }));
    const connecting = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(0);
    rig.bluetooth.disconnect();
    expect(rig.server.disconnect).toHaveBeenCalledOnce();
    finishConnect?.();
    await connecting;
    expect(rig.server.connected).toBe(false);
    expect(rig.bluetooth.connected).toBe(false);
    expect(rig.server.disconnect).toHaveBeenCalledTimes(2);
    expect(rig.onDevice).not.toHaveBeenCalled();
  });

  it('does not retry denied permission or retry a transient connection forever', async () => {
    const denied = fixture();
    denied.server.connect.mockRejectedValue(new DOMException('Permission denied', 'NotAllowedError'));
    await expect(denied.bluetooth.connect()).rejects.toThrow('Permission denied');
    expect(denied.server.connect).toHaveBeenCalledOnce();
    const busy = fixture();
    busy.server.connect.mockRejectedValue(new DOMException('Adapter busy', 'NetworkError'));
    const connecting = busy.bluetooth.connect().catch(error => error as Error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await connecting).toMatchObject({ name: 'NetworkError' });
    expect(busy.server.connect).toHaveBeenCalledTimes(3);
    expect(busy.bluetooth.connected).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for notifications to be enabled before answering an early auth challenge', async () => {
    const rig = fixture();
    let finishNotifications: (() => void) | undefined;
    rig.notify.startNotifications.mockImplementationOnce(() => new Promise(resolve => {
      finishNotifications = () => resolve(rig.notify);
    }));
    const connecting = rig.bluetooth.connect();
    await vi.advanceTimersByTimeAsync(0);
    rig.notify.emit(received(0x81, { 2: 0, 3: 0, 4: 42 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.writes).toHaveLength(0);
    expect(rig.onError).not.toHaveBeenCalled();
    finishNotifications?.();
    await connecting;
    expect(rig.writes).toHaveLength(3);
    expect(rig.writes[0]![3]).toBe(2);
    expect(rig.writes[0]![4]).toBe(42);
    expect(rig.onError).not.toHaveBeenCalled();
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
