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
    expect(telemetry.profiles).toHaveLength(3);
    expect(telemetry.batteryCode).toBe('BAT-DEMO');
    expect(telemetry.displayVersion).toBe('2.1.3');
    expect(telemetry.frontControllerVersion).toBe('9.8.7');
    expect(telemetry.stateOfHealth).toBe(98);
    expect(telemetry.chargeCounter).toBe(12);
    expect(telemetry.frontMotorCurrentA).toBe(5);
    expect(telemetry.rearMotorCurrentA).toBe(4);
    expect(telemetry.averageSpeedKmh).toBe(25);
    expect(telemetry.tripKm).toBe(7.5);
    expect(telemetry.totalKm).toBe(30);
    expect(telemetry.customKeyFunction).toBe(4);
    expect(telemetry.absEnabled).toBe(false);
    expect(telemetry.motorPolePairs).toBe(30);
    expect(telemetry.protectionTemperature).toBe(120);
    expect(telemetry.lowVoltageThreshold).toBe(48);
  });

  it('decodes the documented 0x72 ECU indicator and status bits', () => {
    const motor = createDemoFrames().find(frame => frame.type === '72')!;
    const bytes = hexToBytes(motor.hex);
    bytes[11] = 0x40 | 0x20 | 0x10 | 0x01 | 0x80;
    bytes[19] = crc8(bytes.subarray(0, 19));
    expect(decodeTelemetry([{ ...motor, hex: bytesToHex(bytes) }])).toMatchObject({
      turnSignalLeft: true, turnSignalRight: true, headlightOn: true,
      cruiseActive: true, parkStatus: true,
    });
    bytes[11] = 0; bytes[19] = crc8(bytes.subarray(0, 19));
    expect(decodeTelemetry([{ ...motor, hex: bytesToHex(bytes) }])).toMatchObject({
      turnSignalLeft: false, turnSignalRight: false, headlightOn: false,
      cruiseActive: false, parkStatus: false,
    });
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

  it('keeps observed zero-valued profile settings instead of hiding the whole profile', () => {
    const captured = createDemoFrames().find(frame => frame.type === '71')!;
    const source = hexToBytes(captured.hex);
    source[8] = 0; source[9] = 0; source[10] = 0; source[12] = 0; source[13] = 0;
    source[19] = crc8(source.subarray(0, 19));
    const telemetry = decodeTelemetry([{ ...captured, hex: bytesToHex(source) }]);
    expect(telemetry.profiles).toEqual([{
      gear: 1, displayGear: 1, speedLimit: 0, eabsLevel: 0, frontStartLevel: 0,
      rearStartLevel: 0, frontCurrent: 0, rearCurrent: 0,
    }]);
    expect(() => buildSettingsChange(source, { eabsLevel: 1 })).not.toThrow();
  });

  it.each([0x01, 0x02, 0x04, 0x10])('detects an unintended persistent system flag change (%i)', bit => {
    const source = hexToBytes(createDemoFrames().find(frame => frame.type === '71')!.hex);
    const command = buildSettingsChange(source, { speedLimitGear: 80 });
    const after = source.slice(); after[10] = 80; after[17] ^= bit;
    after[19] = crc8(after.subarray(0, 19));
    expect(command[16]).toBe(255);
    expect(settingsReadbackMatches(source, after, command)).toBe(false);
  });

  it('ignores runtime overlays when verifying unchanged persistent system flags', () => {
    const source = hexToBytes(createDemoFrames().find(frame => frame.type === '71')!.hex);
    const command = buildSettingsChange(source, { speedLimitGear: 80 });
    const after = source.slice(); after[10] = 80; after[17] ^= 0xe8;
    after[19] = crc8(after.subarray(0, 19));
    expect(settingsReadbackMatches(source, after, command)).toBe(true);
  });

  it.each(['TDE-example', 'TAT-example'])('maps the three eKFV display stages while preserving raw registers (%s)', name => {
    const captured = createDemoFrames().find(frame => frame.type === '71')!;
    const frames = [2, 3, 4].map((gear, index) => {
      const bytes = hexToBytes(captured.hex); bytes[3] = gear;
      bytes[19] = crc8(bytes.subarray(0, 19));
      return { ...captured, capturedAt: captured.capturedAt + index, hex: bytesToHex(bytes) };
    });
    const telemetry = decodeTelemetry(frames, name);
    expect(telemetry).toMatchObject({ gear: 4, displayGear: 3, gearMapping: 'ekfv-offset' });
    expect(telemetry.profiles?.map(profile => [profile.gear, profile.displayGear])).toEqual([[2, 1], [3, 2], [4, 3]]);
    const command = buildSettingsChange(hexToBytes(frames[2].hex), { profileGear: 4, speedLimitGear: 70 });
    expect(command[3]).toBe(4);
  });

  it('uses direct stages 1–3 and leaves unidentified raw stages 4/5 without display mapping', () => {
    expect(decodeTelemetry(createDemoFrames())).toMatchObject({ gear: 3, displayGear: 3, gearMapping: 'direct' });
    const captured = createDemoFrames().find(frame => frame.type === '71')!;
    for (const gear of [4, 5]) {
      const bytes = hexToBytes(captured.hex); bytes[3] = gear; bytes[19] = crc8(bytes.subarray(0, 19));
      const telemetry = decodeTelemetry([{ ...captured, hex: bytesToHex(bytes) }], 'T2-example');
      expect(telemetry.gear).toBe(gear);
      expect(telemetry.displayGear).toBeUndefined();
      expect(telemetry.gearMapping).toBe('unknown');
      expect(telemetry.profiles?.[0].displayGear).toBeUndefined();
    }
  });
});
