import { describe, expect, it } from 'vitest';
import {
  buildGreeting, buildSettingsChange, bytesToHex, challengeResponse, createDemoFrames,
  crc8, decodeTelemetry, hexToBytes, settingsReadbackMatches, validFrame,
} from './protocol';

describe('Teverun wire protocol', () => {
  it('uses CRC-8/07 over the first 19 bytes and rejects corruption', () => {
    const packet = buildGreeting(0);
    expect(packet).toHaveLength(20);
    expect(packet[19]).toBe(crc8(packet.subarray(0, 19)));
    expect(validFrame(packet)).toBe(true);
    packet[7] ^= 1;
    expect(validFrame(packet)).toBe(false);
  });

  it('answers a verified 55 81 challenge without trusting malformed input', () => {
    const challenge = new Uint8Array(20).fill(255);
    challenge[0] = 0x55; challenge[1] = 0x81; challenge[2] = 0; challenge[3] = 0;
    challenge.set([1, 2, 3, 4], 4); challenge[19] = crc8(challenge.subarray(0, 19));
    const answer = challengeResponse(challenge);
    expect(answer && bytesToHex(answer).startsWith('aa01100201020304')).toBe(true);
    challenge[19] ^= 1;
    expect(challengeResponse(challenge)).toBeUndefined();
  });

  it('decodes only checksum-valid demo frames and exposes observed registers', () => {
    const telemetry = decodeTelemetry(createDemoFrames());
    expect(telemetry.serial).toBe('DEMO-NO-DEVICE');
    expect(telemetry.software).toBe('5.4.19');
    expect(telemetry.nominalVoltage).toBe(72);
    expect(telemetry.cellCount).toBe(20);
    expect(telemetry.cellsMv).toHaveLength(20);
    expect(telemetry.profiles).toHaveLength(5);
  });

  it('preserves unknown settings in a partial change and verifies readback', () => {
    const source = hexToBytes(createDemoFrames().find(frame => frame.type === '71')!.hex);
    const change = buildSettingsChange(source, { speedLimit: 80 });
    expect(change[2]).toBe(2);
    expect(change[11]).toBe(80);
    expect(change[8]).toBe(255);
    expect(change[18]).toBe(255);
    const after = source.slice(); after[11] = 80; after[19] = crc8(after.subarray(0, 19));
    expect(settingsReadbackMatches(source, after, change)).toBe(true);
    after[7] ^= 1; after[19] = crc8(after.subarray(0, 19));
    expect(settingsReadbackMatches(source, after, change)).toBe(false);
  });

  it('rejects a different target gear and invalid nibble neighbors', () => {
    const source = hexToBytes(createDemoFrames().find(frame => frame.type === '71')!.hex);
    expect(() => buildSettingsChange(source, { profileGear: 2, speedLimitGear: 30 })).toThrow(/Fahrstufe/);
    source[8] = 255; source[19] = crc8(source.subarray(0, 19));
    expect(() => buildSettingsChange(source, { profileGear: 1, frontStartLevel: 2 })).toThrow(/Originalprofil/);
  });
});
