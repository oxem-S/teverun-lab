import { decodeTelemetry, hexToBytes, validFrame } from './protocol';
import type { CaptureFrame, Telemetry } from './protocol';

export type MonitorEvent =
  | {
      kind: 'telemetry-change';
      at: number;
      field: string;
      label: string;
      before: unknown;
      after: unknown;
      sourceType?: string;
    }
  | {
      kind: 'raw-change';
      at: number;
      type: string;
      direction: CaptureFrame['direction'];
      changedOffsets: number[];
      before: string;
      after: string;
      interpretation: string;
    };

export interface MonitorSummary {
  startedAt: number;
  endedAt: number;
  durationMs: number;
  frameCount: number;
  retainedFrameCount: number;
  rxCount: number;
  txCount: number;
  validRxCount: number;
  frameTypes: Record<string, number>;
  telemetryChanges: number;
  rawChanges: number;
  retainedEventCount: number;
  events: MonitorEvent[];
  caveat: string;
}

const labels: Partial<Record<keyof Telemetry, string>> = {
  speedKmh: 'Geschwindigkeit', batteryPercent: 'Batteriestand', voltage: 'Batteriespannung',
  temperature: 'Batterietemperatur', gear: 'Fahrstufe (Rohwert)', displayGear: 'Angezeigte Fahrstufe',
  software: 'Controller-Software', hardware: 'Controller-Hardware', serial: 'Seriennummer',
  batteryCode: 'Batteriecode', displayVersion: 'Display-Version', batteryVersion: 'Batterie-Version',
  lightControllerVersion: 'Lichtcontroller-Version', frontControllerVersion: 'Vorderer Controller',
  rearControllerVersion: 'Hinterer Controller', rearEnabled: 'Hintermotor aktiv', dualMotor: 'Dualmotor',
  turnSignalLeft: 'Blinker links (Controllerstatus)', turnSignalRight: 'Blinker rechts (Controllerstatus)',
  headlightOn: 'Scheinwerferstatus', cruiseActive: 'Tempomatstatus', parkStatus: 'Parkstatus',
  frontMotorCurrentA: 'Motorstrom vorne', rearMotorCurrentA: 'Motorstrom hinten',
  frontMotorTemperature: 'Motortemperatur vorne', rearMotorTemperature: 'Motortemperatur hinten',
  poleVoltage: 'Polspannung', stateOfHealth: 'Batterie-SOH', temperatureMin: 'Min. Temperatur',
  temperatureMax: 'Max. Temperatur', capacityRaw: 'Kapazität (Rohwert)', chargeCounter: 'Ladezähler',
  chargeMosfetState: 'Lade-MOSFET', dischargeMosfetState: 'Entlade-MOSFET', balanceMask: 'Balancierstatus',
  minCellVoltageMv: 'Min. Zellspannung', maxCellVoltageMv: 'Max. Zellspannung', warningActive: 'Warnstatus',
  warningBytes: 'Warnbytes', cruise: 'Tempomatstatus', absEnabled: 'ABS-Status', startMode: 'Startmodus',
  motorPolePairs: 'Motorpolpaare', protectionTemperature: 'Temperaturschutz', lowVoltageThreshold: 'Unterspannungsgrenze',
  economyMode: 'Eco-Status', antiTheftMode: 'Diebstahlschutz', unitMiles: 'Einheit', smartBms: 'Smart-BMS',
  unlockState: 'Freigabestatus', rawSpeedPeriod: 'Geschwindigkeits-Rohwert', averageSpeedKmh: 'Ø-Geschwindigkeit',
  maxSpeedKmh: 'Maximalgeschwindigkeit', tripKm: 'Tageskilometer', totalKm: 'Gesamtkilometer',
  energyFeedback: 'Energierückgewinnung', batteryLocked: 'Batteriesperre', gpsLocked: 'GPS-Sperre',
  powerMode: 'Power-Modus', lightSensor: 'Lichtsensor', voiceEnabled: 'Sprachansage',
  customKeyFunction: 'Custom-Key-Funktion (Konfigurationswert)', tetraDetected: 'Tetra-Plattform erkannt',
  rightFrontMotorCurrentA: 'Rechter vorderer Motorstrom', rightRearMotorCurrentA: 'Rechter hinterer Motorstrom',
  rightFrontMotorTemperature: 'Rechte vordere Motortemperatur', rightRearMotorTemperature: 'Rechte hintere Motortemperatur',
  cellsMv: 'Zellspannungen', cellCount: 'Zellanzahl', nominalVoltage: 'Nennspannung', wheelInches: 'Radgröße',
  speedLimit: 'Geschwindigkeitsgrenze', currentA: 'Strom', charging: 'Ladevorgang', chargeStatus: 'Ladestatus',
  profiles: 'Ausgelesene Fahrprofile',
};

const sourceTypeForField: Partial<Record<keyof Telemetry, string>> = {
  speedKmh: '42', batteryPercent: '52', voltage: '52', temperature: '52',
  gear: '71', displayGear: '71', profiles: '71', speedLimit: '71',
  turnSignalLeft: '72', turnSignalRight: '72', headlightOn: '72', cruiseActive: '72', parkStatus: '72',
  tripKm: '73', totalKm: '73', customKeyFunction: '73',
};

const stable = (value: unknown): string => JSON.stringify(value);

/**
 * Collects observations during a user-started BLE test. Known ECU status
 * fields (including indicator state) are labeled as status, not physical input.
 * Any remaining raw byte delta is never assigned an unverified meaning.
 */
export class BleMonitorSession {
  readonly startedAt: number;
  readonly deviceName: string;
  readonly events: MonitorEvent[] = [];
  readonly frames: CaptureFrame[] = [];
  private readonly byType = new Map<string, Uint8Array>();
  private readonly latestFrames = new Map<string, CaptureFrame>();
  private previousTelemetry: Telemetry = {};
  private counts = new Map<string, number>();
  private rxCount = 0;
  private txCount = 0;
  private validRxCount = 0;
  private totalFrameCount = 0;
  private telemetryChanges = 0;
  private rawChanges = 0;

  constructor(startedAt = Date.now(), baseline: CaptureFrame[] = [], identityName = '') {
    this.startedAt = startedAt;
    this.deviceName = identityName;
    for (const frame of baseline) {
      if (frame.direction !== 'rx') continue;
      try {
        const bytes = hexToBytes(frame.hex);
        if (!validFrame(bytes) || bytes[0] !== 0x55) continue;
        const type = frame.type?.toLowerCase() || bytes[1].toString(16).padStart(2, '0');
        this.byType.set(`rx:${type}`, bytes);
        this.latestFrames.set(type, frame);
      } catch { /* ignore corrupt historical frames */ }
    }
    this.previousTelemetry = decodeTelemetry([...this.latestFrames.values()], identityName);
  }

  add(frame: CaptureFrame): MonitorEvent[] {
    this.totalFrameCount++;
    this.frames.push({ ...frame });
    if (this.frames.length > 20_000) this.frames.shift();
    const type = frame.type?.toLowerCase() || frame.hex.replace(/\s/g, '').slice(2, 4).toLowerCase() || '??';
    this.counts.set(type, (this.counts.get(type) ?? 0) + 1);
    if (frame.direction === 'tx') this.txCount++; else this.rxCount++;

    const emitted: MonitorEvent[] = [];
    let bytes: Uint8Array | undefined;
    try { bytes = hexToBytes(frame.hex); } catch { /* retain malformed capture as a count only */ }
    const isValidRx = frame.direction === 'rx' && bytes !== undefined && validFrame(bytes) && bytes[0] === 0x55;
    if (isValidRx && bytes) {
      this.validRxCount++;
      const key = `${frame.direction}:${type}`;
      const previous = this.byType.get(key);
      if (previous) {
        const changedOffsets: number[] = [];
        for (let index = 0; index < Math.min(previous.length, bytes.length); index++) {
          if (previous[index] !== bytes[index]) changedOffsets.push(index);
        }
        if (changedOffsets.length) {
          const event: MonitorEvent = {
            kind: 'raw-change', at: frame.capturedAt, type, direction: frame.direction,
            changedOffsets, before: hexOf(previous), after: hexOf(bytes),
            interpretation: 'Unzugeordnete Rohdatenänderung; mögliche Eingabe oder Statusänderung, Bedeutung nicht bestätigt.',
          };
          emitted.push(event); this.rawChanges++;
        }
      }
      this.byType.set(key, bytes.slice());

      this.latestFrames.set(type, { ...frame });
      const snapshot = decodeTelemetry([...this.latestFrames.values()], this.deviceName);
      for (const field of Object.keys(snapshot) as Array<keyof Telemetry>) {
        const after = snapshot[field];
        if (after === undefined) continue;
        const before = this.previousTelemetry[field];
        if (before !== undefined && stable(before) !== stable(after)) {
          emitted.push({
            kind: 'telemetry-change', at: frame.capturedAt, field,
            label: labels[field] ?? String(field), before, after,
            sourceType: sourceTypeForField[field] ?? type,
          });
          this.telemetryChanges++;
        }
      }
      this.previousTelemetry = { ...this.previousTelemetry, ...snapshot };
    }
    this.events.push(...emitted);
    // Bound memory during long tests without losing total counters.
    if (this.events.length > 10_000) this.events.splice(0, this.events.length - 10_000);
    return emitted;
  }

  summary(endedAt = Date.now()): MonitorSummary {
    return {
      startedAt: this.startedAt, endedAt, durationMs: Math.max(0, endedAt - this.startedAt),
      frameCount: this.totalFrameCount, retainedFrameCount: this.frames.length,
      rxCount: this.rxCount, txCount: this.txCount,
      validRxCount: this.validRxCount,
      frameTypes: Object.fromEntries([...this.counts.entries()].sort(([a], [b]) => a.localeCompare(b))),
      telemetryChanges: this.telemetryChanges, rawChanges: this.rawChanges, retainedEventCount: this.events.length,
      events: [...this.events],
      caveat: 'Blinker- und Lichtbits in 0x72 sind beobachtete Controllerstatuswerte; eine Änderung beweist keinen physischen Tastendruck. Nicht zugeordnete Rohdatenänderungen sind Hinweise, keine bestätigte Bedienaktion. 0x73 kann je nach Firmware Statistik oder Custom-Key-Konfiguration bedeuten.',
    };
  }
}

export function monitorReportJson(summary: MonitorSummary, deviceName = '', frames: CaptureFrame[] = []): string {
  return JSON.stringify({ schema: 'tev-lab.ble-test.v1', deviceName, ...summary, frames }, null, 2);
}

function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}
