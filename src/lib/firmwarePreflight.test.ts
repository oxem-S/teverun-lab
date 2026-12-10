import { describe, expect, it } from 'vitest';
import type { FirmwareInspection } from './firmware';
import { firmwarePreflight } from './firmwarePreflight';

const validFile: FirmwareInspection = {
  supported: true, formatValid: true, profile: 'r5_4_19', version: '5.4.19', base: 0x08007000,
  sha256: 'a'.repeat(64), payloadSha256: 'b'.repeat(64), reason: 'verified', options: [],
  metadata: { payloadBytes: 92_924, endAddress: 0x0801D9FB, target: 0x10, product: 0x02, crc16: '29AF' },
};

const liveScooter = {
  connected: true, fresh: true, authenticated: true, model: 'Fighter Mini', software: '5.4.19',
  hardware: '1.0', speedKmh: 0, batteryPercent: 84, voltage: 54.1,
};

describe('read-only firmware OTA preflight', () => {
  it('reports validated local integrity and matching start address, while never authorizing flash', () => {
    const result = firmwarePreflight(validFile, liveScooter);
    expect(result.canFlash).toBe(false);
    expect(result.checks.find(check => check.id === 'integrity')?.status).toBe('passed');
    expect(result.checks.find(check => check.id === 'address')?.status).toBe('passed');
    expect(result.checks.filter(check => check.status === 'blocked').map(check => check.id))
      .toEqual(['target', 'stationary', 'power', 'transport']);
  });

  it('treats missing connection and unknown speed as pending/blocked, never as safe', () => {
    const result = firmwarePreflight(validFile, { connected: false, fresh: false, authenticated: false });
    expect(result.checks.find(check => check.id === 'connection')?.status).toBe('pending');
    expect(result.checks.find(check => check.id === 'stationary')?.status).toBe('blocked');
    expect(result.checks.find(check => check.id === 'stationary')?.detail).toContain('Unbekannte Geschwindigkeit');
    expect(result.canFlash).toBe(false);
  });

  it('shows that a syntactically valid but unrecognized image is not a compatible reference', () => {
    const unknown = { ...validFile, supported: false, profile: undefined, reason: 'Unbekanntes Original' };
    const result = firmwarePreflight(unknown, liveScooter);
    expect(result.checks.find(check => check.id === 'integrity')?.status).toBe('passed');
    expect(result.checks.find(check => check.id === 'reference')?.status).toBe('blocked');
    expect(result.canFlash).toBe(false);
  });
});
