import { describe, expect, it } from 'vitest';
import { inspectFirmware, patchFirmware } from './firmware';

const encoder = new TextEncoder();

function record(type: number, address: number, data: number[]): string {
  const bytes = [data.length, (address >>> 8) & 255, address & 255, type, ...data];
  const sum = bytes.reduce((acc, byte) => acc + byte, 0) & 255;
  return ':' + [...bytes, type === 0x55 ? sum : (-sum & 255)].map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function crc16(bytes: number[]): number {
  let result = 0xFFFF;
  for (const byte of bytes) {
    result ^= byte;
    for (let bit = 0; bit < 8; bit++) result = result & 1 ? (result >>> 1) ^ 0xA001 : result >>> 1;
  }
  return result;
}

function synthetic(data = [1, 2, 3, 4], base = 0x08007000, version = [5, 4, 19]): string {
  const crc = crc16(data);
  return [
    record(4, 0, [(base >>> 24) & 255, (base >>> 16) & 255]),
    record(0, base & 0xFFFF, data),
    record(5, 0, [8, 0, 0x71, 0x49]),
    record(1, 0, []),
    record(0x55, 0xAAA5, [0, 0, ...version, (crc >>> 8) & 255, crc & 255]),
  ].join('\n') + '\n';
}

describe('offline firmware verification', () => {
  it('uses content instead of filename/version alone to grant a patch profile', async () => {
    const input = encoder.encode(synthetic());
    const inspection = await inspectFirmware(input, 'AWIVCU_APP_R5_4_19.hex');
    expect(inspection).toMatchObject({ supported: false, version: '5.4.19', base: 0x08007000, options: [] });
    expect(inspection.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(inspection.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    await expect(patchFirmware(input, ['speed-unlock'])).rejects.toThrow(/Originale/);
  });

  it('rejects data corruption even when every record checksum has been recomputed', async () => {
    const source = synthetic().replace(record(0, 0x7000, [1, 2, 3, 4]), record(0, 0x7000, [9, 2, 3, 4]));
    const result = await inspectFirmware(encoder.encode(source), 'renamed.hex');
    expect(result.supported).toBe(false);
    expect(result.reason).toContain('CRC16');
  });

  it('rejects broken line checksums, malformed records and missing trailer', async () => {
    for (const text of [synthetic().replace(':02000004', ':02000104'), ':00000001F', ':00000001FF\n']) {
      const result = await inspectFirmware(encoder.encode(text), 'invalid.hex');
      expect(result.supported).toBe(false);
      expect(result.options).toEqual([]);
      await expect(patchFirmware(encoder.encode(text), ['speed-unlock'])).rejects.toThrow();
    }
  });

  it('enforces one EOF followed by exactly one Teverun trailer', async () => {
    const original = synthetic();
    for (const changed of [
      original.replace(record(1, 0, []), `${record(1, 0, [])}\n${record(1, 0, [])}`),
      original + record(4, 0, [8, 0]),
      original.replace(record(1, 0, []) + '\n', ''),
    ]) {
      const result = await inspectFirmware(encoder.encode(changed), 'bad.hex');
      expect(result.supported).toBe(false);
      expect(result.reason).not.toContain('syntaktisch gültig');
    }
  });

  it('rejects sparse, overlapping and unsupported record layouts', async () => {
    const dataRow = record(0, 0x7000, [1, 2, 3, 4]);
    for (const added of [record(0, 0x7006, [5]), record(0, 0x7003, [5]), record(2, 0, [0, 0])]) {
      const changed = synthetic().replace(dataRow, `${dataRow}\n${added}`);
      const result = await inspectFirmware(encoder.encode(changed), 'bad.hex');
      expect(result.reason).not.toContain('syntaktisch gültig');
    }
  });

  it('retains the unsigned 32-bit address space and accepts a BOM', async () => {
    const input = encoder.encode('\uFEFF' + synthetic([1, 2, 3, 4], 0xFFFF0000));
    const result = await inspectFirmware(input, 'unknown.hex');
    expect(result.base).toBe(0xFFFF0000);
    expect(result.supported).toBe(false);
    expect(result.reason).toContain('syntaktisch gültig');
  });

  it('rejects overflowing data records and binary files', async () => {
    const overflow = synthetic().replace(record(0, 0x7000, [1, 2, 3, 4]), record(0, 0xFFFF, [1, 2, 3, 4]));
    expect((await inspectFirmware(encoder.encode(overflow), 'bad.hex')).reason).toContain('Grenze');
    expect((await inspectFirmware(new Uint8Array([0xAA, 0x55]), 'dump.bin')).supported).toBe(false);
  });

  it('never mutates the caller buffer on rejected patches and rejects invalid options', async () => {
    const input = encoder.encode(synthetic());
    const before = input.slice();
    for (const options of [[], ['unknown'], ['speed-unlock', 'speed-unlock']]) {
      await expect(patchFirmware(input, options)).rejects.toThrow();
      expect(input).toEqual(before);
    }
  });
});
