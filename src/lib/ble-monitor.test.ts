import { describe, expect, it } from 'vitest';
import { BleMonitorSession } from './ble-monitor';
import { bytesToHex, createDemoFrames, crc8, hexToBytes } from './protocol';

describe('BLE test monitor', () => {
  it('reports documented indicator state changes and labels them as status, not button presses', () => {
    const source = createDemoFrames().find(frame => frame.type === '72')!;
    const monitor = new BleMonitorSession(source.capturedAt);
    monitor.add(source);
    const changed = hexToBytes(source.hex);
    changed[11] |= 0x40;
    changed[19] = crc8(changed.subarray(0, 19));
    const events = monitor.add({ ...source, capturedAt: source.capturedAt + 100, hex: bytesToHex(changed) });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'telemetry-change', field: 'turnSignalLeft', label: 'Blinker links (Controllerstatus)', before: false, after: true,
    }));
    expect(monitor.summary(source.capturedAt + 200)).toMatchObject({ frameCount: 2, retainedFrameCount: 2, rxCount: 2, validRxCount: 2, telemetryChanges: 1, rawChanges: 1 });
    expect(monitor.summary().caveat).toMatch(/Statuswerte; eine Änderung beweist keinen physischen Tastendruck/i);
  });

  it('keeps other raw changes unassigned and ignores invalid RX frames for decoding', () => {
    const source = createDemoFrames().find(frame => frame.type === '72')!;
    const monitor = new BleMonitorSession(source.capturedAt);
    monitor.add(source);
    const changed = hexToBytes(source.hex);
    changed[2] ^= 1;
    changed[19] = crc8(changed.subarray(0, 19));
    const events = monitor.add({ ...source, capturedAt: source.capturedAt + 100, hex: bytesToHex(changed) });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'raw-change', interpretation: expect.stringContaining('Unzugeordnete') }));

    const invalid = changed.slice(); invalid[2] ^= 2;
    const ignored = monitor.add({ ...source, capturedAt: source.capturedAt + 200, hex: bytesToHex(invalid) });
    expect(ignored).toEqual([]);
    expect(monitor.summary().validRxCount).toBe(2);
  });
});
