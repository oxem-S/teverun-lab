import { describe, expect, it } from 'vitest';
import { analyzeBytes, compareDumps, crc8, parseCaptureText } from './analyzer';

function frame(head: number, type: number): Uint8Array {
  const bytes = new Uint8Array(20);
  bytes[0] = head;
  bytes[1] = type;
  for (let i = 2; i < 19; i++) bytes[i] = (i * 13 + type) & 0xff;
  bytes[19] = crc8(bytes, 19);
  return bytes;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

describe('capture parsing and local analysis', () => {
  it('finds a valid RX frame and rejects bad CRC in the analysis counts', async () => {
    const good = frame(0x55, 0x71);
    const bad = frame(0x55, 0x72);
    bad[19] ^= 0xff;
    const text = `2026-01-01 RX ${hex(good)}\nRX ${hex(bad)}`;
    expect(parseCaptureText(text)).toHaveLength(2);
    const result = await analyzeBytes(new TextEncoder().encode(text), 'session.log');
    expect(result.format).toBe('Text · BLE-Log');
    expect(result.crcValid).toBe(1);
    expect(result.crcInvalid).toBe(1);
    expect(result.packetTypes).toEqual([{ type: '71', count: 1 }, { type: '72', count: 1 }]);
  });

  it('never accepts a frame with a wrong length or a checksum as valid', () => {
    const good = frame(0x55, 0x43);
    const tooShort = [...good].slice(0, 19).map((byte) => byte.toString(16).padStart(2, '0')).join('');
    expect(parseCaptureText(`RX ${tooShort}`)).toHaveLength(0);
  });

  it('parses native backup-like JSON frames and identifies checksum mismatch', async () => {
    const good = frame(0x55, 0x42);
    const source = JSON.stringify({ deviceName: 'capture', frames: [{ type: '42', hex: [...good].map((b) => b.toString(16).padStart(2, '0')).join(''), capturedAt: 4 }] });
    const result = await analyzeBytes(new TextEncoder().encode(source), 'backup.json');
    expect(result.format).toBe('JSON · Gerätesicherung/Frames');
    expect(result.frames).toHaveLength(1);
    expect(result.crcValid).toBe(1);
    expect(result.deviceName).toBeUndefined();
    expect(result.captureSource).toBeUndefined();
  });

  it('round-trips the app session export at its 20,000-frame limit', async () => {
    const bytes = frame(0x55, 0x71);
    const rawFrame = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const frames = Array.from({ length: 20_000 }, (_, index) => ({
      hex: rawFrame,
      capturedAt: 1_700_000_000_000 + index,
      direction: 'rx' as const,
      type: '71',
    }));
    const exported = JSON.stringify({
      schema: 'tev-lab.capture.v1', source: 'bluetooth', capturedAt: Date.now(),
      deviceName: 'TDE-123456', complete: false, note: 'Rohpakete', frames,
    }, null, 2);
    expect(exported.length).toBeGreaterThan(1_000_000);
    expect(new TextEncoder().encode(exported).byteLength).toBeLessThan(32 * 1024 * 1024);
    const result = await analyzeBytes(new TextEncoder().encode(exported), 'tev-lab-session.json');
    expect(result.format).toBe('JSON · Gerätesicherung/Frames');
    expect(result.frames).toHaveLength(20_000);
    expect(result.crcValid).toBe(20_000);
    expect(result.deviceName).toBe('TDE-123456');
    expect(result.captureSource).toBe('bluetooth');
  });

  it.each(['demo', 'import', 'bluetooth'] as const)('preserves the %s source and device label of an app capture', async (source) => {
    const exported = JSON.stringify({
      schema: 'tev-lab.capture.v1', source, deviceName: ' TAT-123456 ',
      frames: [{ hex: hex(frame(0x55, 0x71)), capturedAt: 1 }],
    });
    const result = await analyzeBytes(new TextEncoder().encode(exported), 'capture.json');
    expect(result.deviceName).toBe('TAT-123456');
    expect(result.captureSource).toBe(source);
    expect(result.frames).toHaveLength(1);
  });

  it.each([
    { schema: 'other-schema', deviceName: 'TDE-123456', source: 'demo', frames: [] },
    { schema: 'tev-lab.capture.v1', deviceName: 'TDE-123456', source: 'demo', frames: {} },
    { schema: 'tev-lab.capture.v1', deviceName: 'TDE-' + 'x'.repeat(125), source: 'live', frames: [] },
    { schema: 'tev-lab.capture.v1', deviceName: '\nTDE-123456', source: {}, frames: [] },
    { schema: 'tev-lab.capture.v1', deviceName: 'TDE-\u202e123456', source: 1, frames: [] },
  ])('ignores unsupported or malformed capture metadata: %j', async (envelope) => {
    const result = await analyzeBytes(new TextEncoder().encode(JSON.stringify(envelope)), 'capture.json');
    expect(result.deviceName).toBeUndefined();
    expect(result.captureSource).toBeUndefined();
  });

  it('reads the app CSV export with ISO timestamp, direction, type, and hex columns', () => {
    const one = frame(0x55, 0x71);
    const two = frame(0xaa, 0x01);
    const toHex = (value: Uint8Array) => [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const csv = [
      'timestamp,direction,type,hex',
      `2026-12-09T12:00:00.000Z,rx,71,${toHex(one)}`,
      `2026-12-09T12:00:01.000Z,tx,01,${toHex(two)}`,
    ].join('\n');
    const frames = parseCaptureText(csv);
    expect(frames).toHaveLength(2);
    expect(frames.map((capture) => capture.direction)).toEqual(['rx', 'tx']);
  });

  it('reports bounded byte differences including additions/removals', () => {
    const result = compareDumps(Uint8Array.from([1, 2, 3, 4]), Uint8Array.from([1, 9, 3, 4, 8]));
    expect(result).toEqual({ changed: 1, added: 1, removed: 0, ranges: [{ start: 1, end: 2 }, { start: 4, end: 5 }] });
  });
});
