// Optional original-image regression checks. No manufacturer firmware is bundled.
// Set TEVERUN_REFERENCE_DIR to a local directory containing these two images.
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { inspectFirmware, patchFirmware } from './firmware';

const referenceDir = process.env.TEVERUN_REFERENCE_DIR;
const stockChecks = referenceDir ? describe : describe.skip;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Independent output decoding, not the production parser.
function decode(bytes) {
  const rows = new TextDecoder().decode(bytes).trim().split(/\r?\n/);
  const payload = [];
  const metadata = {};
  let upper = 0;
  for (const line of rows) {
    const r = line.slice(1).match(/../g).map(value => parseInt(value, 16));
    const count = r[0], type = r[3], address = (r[1] << 8) | r[2], data = r.slice(4, -1);
    expect(data).toHaveLength(count);
    const sum = r.slice(0, -1).reduce((sum, value) => sum + value, 0) & 255;
    expect(r.at(-1)).toBe(type === 0x55 ? sum : (-sum & 255));
    if (type === 4) upper = ((data[0] << 8) | data[1]) * 0x10000;
    if (type === 0) {
      if (metadata.base === undefined) metadata.base = upper + address;
      expect(upper + address).toBe(metadata.base + payload.length);
      payload.push(...data);
    }
    if (type === 5) metadata.entryPoint = data.join(',');
    if (type === 0x55) metadata.trailer = data;
  }
  return { data: Uint8Array.from(payload), metadata };
}

stockChecks('reviewed firmware originals (local only)', () => {
  for (const fixture of [
    { file: 'AWIVCU_APP_D5_4_14_11.hex', profile: 'd5_4_14_11', changes: 12,
      patchedHash: '3bcb0f137d53bcab109bb9739b1577bfb2a3d8f071f86aa6772b1df6328b8b76',
      addresses: [0x0800FEEA, 0x0800FEEB, 0x0800FEEC, 0x0800FEED, 0x0801011A, 0x0801011B, 0x0801011C, 0x0801011D, 0x080102B0, 0x080102B1, 0x080104B6, 0x080104B7] },
    { file: 'AWIVCU_APP_R5_4_19.hex', profile: 'r5_4_19', changes: 8,
      patchedHash: '8c6ef486ad1bdee078807c387cc64c996c648ef5e4888814e60a85b8be2bf50a',
      addresses: [0x0801005C, 0x0801005D, 0x0801020C, 0x0801020D, 0x080103B4, 0x080103B5, 0x080105D4, 0x080105D5] },
  ]) {
    it(`patches exactly the reviewed bytes of ${fixture.profile}`, async () => {
      const input = new Uint8Array(await readFile(join(referenceDir, fixture.file)));
      const original = input.slice();
      const inspection = await inspectFirmware(input, 'renamed.hex');
      expect(inspection).toMatchObject({ supported: true, profile: fixture.profile });
      const result = await patchFirmware(input, ['speed-unlock']);
      expect(input).toEqual(original);
      expect(result.changes).toHaveLength(fixture.changes);
      expect(result.changes.map(change => change.address)).toEqual(fixture.addresses);
      const before = decode(input), after = decode(result.bytes);
      expect(hash(after.data)).toBe(fixture.patchedHash);
      expect(after.metadata.base).toBe(before.metadata.base);
      expect(after.metadata.entryPoint).toBe(before.metadata.entryPoint);
      expect(after.metadata.trailer.slice(0, 5)).toEqual(before.metadata.trailer.slice(0, 5));
      for (let i = 0; i < before.data.length; i++) {
        if (!fixture.addresses.includes(before.metadata.base + i)) expect(after.data[i]).toBe(before.data[i]);
      }
      expect(result.sha256).toBe(hash(result.bytes));
      expect((await inspectFirmware(result.bytes, fixture.file)).supported).toBe(false);
      await expect(patchFirmware(result.bytes, ['speed-unlock'])).rejects.toThrow(/Originale/);
    });
  }

  it('supports the R5 blinker fix alone and combined, but refuses it for D5', async () => {
    const r5 = new Uint8Array(await readFile(join(referenceDir, 'AWIVCU_APP_R5_4_19.hex')));
    const only = await patchFirmware(r5, ['blinker-fix']);
    expect(only.changes.map(change => change.address)).toEqual([0x08019610, 0x08019611, 0x08019612, 0x08019613]);
    expect((await patchFirmware(r5, ['speed-unlock', 'blinker-fix'])).changes).toHaveLength(12);
    const d5 = new Uint8Array(await readFile(join(referenceDir, 'AWIVCU_APP_D5_4_14_11.hex')));
    await expect(patchFirmware(d5, ['blinker-fix'])).rejects.toThrow(/R5/);
  });
});
