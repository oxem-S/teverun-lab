/** Teverun's 20-byte UART messages. Offsets are documented in docs/protocol.md. */
export interface CaptureFrame {
  hex: string;
  capturedAt: number;
  direction: 'rx' | 'tx';
  type?: string;
}

export interface Telemetry {
  speedKmh?: number;
  batteryPercent?: number;
  voltage?: number;
  temperature?: number;
  /** Raw controller register, which can differ from the three display stages. */
  gear?: number;
  displayGear?: number;
  gearMapping?: 'ekfv-offset' | 'direct' | 'unknown';
  software?: string;
  hardware?: string;
  serial?: string;
  batteryCode?: string;
  displayVersion?: string;
  batteryVersion?: string;
  lightControllerVersion?: string;
  frontControllerVersion?: string;
  rearControllerVersion?: string;
  rearEnabled?: boolean;
  dualMotor?: boolean;
  /** Runtime ECU status flags from 55 72 byte 11; status is not proof of a physical button press. */
  turnSignalLeft?: boolean;
  turnSignalRight?: boolean;
  headlightOn?: boolean;
  cruiseActive?: boolean;
  parkStatus?: boolean;
  frontMotorCurrentA?: number;
  rearMotorCurrentA?: number;
  frontMotorTemperature?: number;
  rearMotorTemperature?: number;
  poleVoltage?: number;
  stateOfHealth?: number;
  temperatureMin?: number;
  temperatureMax?: number;
  capacityRaw?: number;
  chargeCounter?: number;
  chargeMosfetState?: number;
  dischargeMosfetState?: number;
  balanceMask?: number;
  minCellVoltageMv?: number;
  maxCellVoltageMv?: number;
  warningActive?: boolean;
  warningBytes?: number[];
  cruise?: number;
  absEnabled?: boolean;
  startMode?: number;
  motorPolePairs?: number;
  protectionTemperature?: number;
  lowVoltageThreshold?: number;
  economyMode?: boolean;
  antiTheftMode?: boolean;
  unitMiles?: boolean;
  smartBms?: boolean;
  unlockState?: number;
  rawSpeedPeriod?: number;
  averageSpeedKmh?: number;
  maxSpeedKmh?: number;
  tripKm?: number;
  totalKm?: number;
  energyFeedback?: number;
  batteryLocked?: boolean;
  gpsLocked?: boolean;
  powerMode?: boolean;
  lightSensor?: boolean;
  voiceEnabled?: boolean;
  customKeyFunction?: number;
  tetraDetected?: boolean;
  rightFrontMotorCurrentA?: number;
  rightRearMotorCurrentA?: number;
  rightFrontMotorTemperature?: number;
  rightRearMotorTemperature?: number;
  cellsMv?: number[];
  cellCount?: number;
  nominalVoltage?: number;
  wheelInches?: number;
  speedLimit?: number;
  currentA?: number;
  charging?: boolean;
  chargeStatus?: number;
  profiles?: ObservedProfile[];
}

/** Register values are observations, never replacement defaults for missing readback. */
export interface ObservedProfile {
  /** Raw index retained unchanged when writing this profile. */
  gear: number;
  displayGear?: number;
  speedLimit: number;
  eabsLevel: number;
  frontStartLevel: number;
  rearStartLevel: number;
  frontCurrent: number;
  rearCurrent: number;
}

export function crc8(bytes: ArrayLike<number>): number {
  let checksum = 0;
  for (let i = 0; i < bytes.length; i++) {
    checksum ^= bytes[i] & 255;
    for (let bit = 0; bit < 8; bit++) {
      checksum = ((checksum << 1) ^ (checksum & 128 ? 7 : 0)) & 255;
    }
  }
  return checksum;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[\s:,-]/g, '');
  if (clean.length % 2 || !/^[\da-f]*$/i.test(clean)) throw new Error('Ungültige Hexdaten');
  return Uint8Array.from(clean.match(/../g) ?? [], value => parseInt(value, 16));
}

export function bytesToHex(bytes: ArrayLike<number>): string {
  return Array.from(bytes, byte => (byte & 255).toString(16).padStart(2, '0')).join('');
}

export function validFrame(bytes: Uint8Array): boolean {
  return bytes.length === 20 && (bytes[0] === 0x55 || bytes[0] === 0xaa)
    && crc8(bytes.subarray(0, 19)) === bytes[19];
}

export function buildReadRequest(type: 1 | 2): Uint8Array {
  return commandFrame(0x01, { 2: type });
}

/** Only changed register bytes are sent; 0xFF asks the controller to preserve every other byte. */
export function buildSettingsChange(current: Uint8Array, patch: Record<string, number | boolean>): Uint8Array {
  if (!validFrame(current) || current[0] !== 0x55 || current[1] !== 0x71) throw new Error('Gültige Konfiguration 55 71 erforderlich');
  const targetGear = patch.profileGear ?? current[3];
  if (typeof targetGear !== 'number' || !Number.isInteger(targetGear) || targetGear < 1 || targetGear > 5 || targetGear !== current[3]) {
    throw new Error('Die gewählte Fahrstufe muss am Scooter aktiv und frisch ausgelesen sein');
  }
  const changes: Record<number, number> = { 2: 2, 3: current[3] };
  const values = Object.entries(patch).filter(([name]) => !['stationaryConfirmed', 'profileGear'].includes(name));
  if (!values.length) throw new Error('Keine Änderung ausgewählt');
  const integer = (value: number | boolean, min: number, max: number, field: string): number => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(`${field}: erwartet ${min}–${max}`);
    return value;
  };
  const flagValue = (value: number | boolean, name: string): number => {
    if (value !== true && value !== false && value !== 0 && value !== 1) throw new Error(`${name}: erwartet 0/1`);
    return Number(value);
  };
  for (const [name, value] of values) {
    const scalarFields: Record<string, [number, number, number]> = {
      speedLimit: [11, 1, 100], speedLimitGear: [10, 0, 100],
      frontCurrent: [12, 0, 100], fCurrent: [12, 0, 100], rearCurrent: [13, 0, 100], rCurrent: [13, 0, 100],
    };
    if (name in scalarFields) {
      const [offset, min, max] = scalarFields[name]; changes[offset] = integer(value, min, max, name); continue;
    }
    if (['eabsLevel', 'eabsRegen', 'frontStartLevel', 'fStartLevel', 'rearStartLevel', 'rStartLevel'].includes(name)) {
      if ((current[8] >> 4) !== (current[9] >> 4) || [current[8] >> 4, current[8] & 15, current[9] & 15].some(level => level < 0 || level > 5)) {
        throw new Error('EABS- und Anfahrwerte des Originalprofils sind nicht vollständig oder widersprüchlich');
      }
      const level = integer(value, 0, 5, name);
      if (name === 'eabsLevel' || name === 'eabsRegen') {
        changes[8] = (level << 4) | ((changes[8] ?? current[8]) & 15);
        changes[9] = (level << 4) | ((changes[9] ?? current[9]) & 15);
      } else {
        const offset = name.startsWith('f') ? 8 : 9;
        changes[offset] = ((changes[offset] ?? current[offset]) & 240) | level;
      }
      continue;
    }
    if (name === 'cruise' || name === 'abs' || name === 'startMode') {
      // RX[4]/RX[16] are rear/front control; TX[4]/TX[17] mirror their respective bytes.
      for (const [writeOffset, readOffset] of [[4, 4], [17, 16]]) {
        let original = changes[writeOffset] ?? current[readOffset];
        if (original === 255) throw new Error('Kontrollbits wurden nicht vollständig gelesen');
        if (name === 'cruise') {
          const setting = integer(value, 0, 2, name);
          original = (original & ~7) | (setting === 1 ? 3 : setting === 2 ? 4 : 0);
        } else {
          const mask = name === 'abs' ? 8 : 64;
          original = (original & ~mask) | (flagValue(value, name) ? mask : 0);
        }
        changes[writeOffset] = original;
      }
      continue;
    }
    if (name === 'unitMiles' || name === 'isUnitMile') {
      // Runtime-only bits (reverse/eKFV/monitor) are never copied to writable system flags.
      changes[16] = ((changes[16] ?? (current[17] & 0x17)) & ~2) | (flagValue(value, name) << 1);
      continue;
    }
    throw new Error(`${name}: Hardware- oder Plattformzuordnung für dieses Feld noch nicht bestätigt`);
  }
  return commandFrame(0x18, changes);
}

export function settingsReadbackMatches(before: Uint8Array, after: Uint8Array, command: Uint8Array): boolean {
  if (![before, after, command].every(validFrame) || before[1] !== 0x71 || after[1] !== 0x71 || command[1] !== 0x18) return false;
  if (before[3] !== after[3]) return false;
  const readOffset = (index: number): number => index === 16 ? 17 : index === 17 ? 16 : index;
  for (let index = 4; index <= 17; index++) {
    const offset = readOffset(index);
    if (command[index] !== 255) {
      const mask = index === 16 ? 0x17 : 255;
      if ((after[offset] & mask) !== (command[index] & mask)) return false;
    } else if (index === 16) {
      // Ignore runtime overlays, but verify every persistent system flag was preserved.
      if ((before[offset] & 0x17) !== (after[offset] & 0x17)) return false;
    } else if (before[offset] !== after[offset]) return false;
  }
  return true;
}

export function commandFrame(command: number, overrides: Record<number, number> = {}): Uint8Array {
  const bytes = new Uint8Array(20).fill(255);
  bytes[0] = 0xaa;
  bytes[1] = command;
  for (const [position, value] of Object.entries(overrides)) {
    const index = Number(position);
    if (!Number.isInteger(index) || index < 2 || index > 18 || !Number.isInteger(value) || value < 0 || value > 255) {
      throw new Error('Ungültiges Befehlsfeld');
    }
    bytes[index] = value;
  }
  bytes[19] = crc8(bytes.subarray(0, 19));
  return bytes;
}

export function buildGreeting(step = 0, data?: Uint8Array): Uint8Array {
  if (!Number.isInteger(step) || step < 0 || step > 2 || (data && data.length !== 4)) {
    throw new Error('Ungültiger Anmeldeschritt');
  }
  const fields: Record<number, number> = { 2: 0x10, 3: step };
  if (data) {
    fields[4] = data[0]; fields[5] = data[1]; fields[6] = data[2]; fields[7] = data[3];
  }
  return commandFrame(1, fields);
}

/** Return a response only for a complete, checksum-verified challenge. */
export function challengeResponse(frame: Uint8Array): Uint8Array | undefined {
  if (!validFrame(frame) || frame[0] !== 0x55 || frame[1] !== 0x81 || frame[2] !== 0) return;
  const step = frame[3];
  if (step > 3) return buildGreeting(1);
  const data = frame.slice(4, 8);
  if (step === 0) return buildGreeting(2, data);
  const sum = data.reduce((total, value) => total + value, 0);
  const answer = step === 1 ? sum : step === 2 ? crc8(data) : (13572468 ^ sum) >>> 0;
  const response = new Uint8Array(4);
  new DataView(response.buffer).setUint32(0, answer, false);
  return buildGreeting(2, response);
}

function ascii(frame: Uint8Array, start: number, end: number): string | undefined {
  const bytes = Array.from(frame.subarray(start, end));
  const endIndex = bytes.findIndex(byte => byte === 0 || byte === 255);
  const text = endIndex < 0 ? bytes : bytes.slice(0, endIndex);
  if (!text.length || text.some(byte => byte < 32 || byte > 126)) return;
  return String.fromCharCode(...text).trim() || undefined;
}

function version(frame: Uint8Array, offset: number): string | undefined {
  const parts = Array.from(frame.subarray(offset, offset + 3));
  return parts.every(value => value === 0) || parts.some(value => value === 255) ? undefined : parts.join('.');
}

const be16 = (bytes: Uint8Array, offset: number): number => bytes[offset] * 256 + bytes[offset + 1];
const be24 = (bytes: Uint8Array, offset: number): number => bytes[offset] * 65536 + bytes[offset + 1] * 256 + bytes[offset + 2];
const be32 = (bytes: Uint8Array, offset: number): number => bytes[offset] * 16777216 + bytes[offset + 1] * 65536 + bytes[offset + 2] * 256 + bytes[offset + 3];

export function decodeTelemetry(frames: CaptureFrame[], identityName = ''): Telemetry {
  const latest = new Map<number, Uint8Array>();
  const profiles = new Map<number, ObservedProfile>();
  const ekfvOffset = /^(TDE|TAT)/i.test(identityName);
  const displayGear = (raw: number): number | undefined => ekfvOffset
    ? (raw >= 2 && raw <= 4 ? raw - 1 : undefined)
    : (raw >= 1 && raw <= 3 ? raw : undefined);
  for (const captured of [...frames].sort((a, b) => a.capturedAt - b.capturedAt)) {
    if (captured.direction !== 'rx') continue;
    let bytes: Uint8Array;
    try { bytes = hexToBytes(captured.hex); } catch { continue; }
    if (!validFrame(bytes) || bytes[0] !== 0x55) continue;
    latest.set(bytes[1], bytes);
    if (bytes[1] === 0x71 && bytes[3] >= 1 && bytes[3] <= 5) {
      const front = bytes[8];
      const rear = bytes[9];
      if (front >> 4 === rear >> 4 && (rear >> 4) <= 5
        && (front & 15) <= 5 && (rear & 15) <= 5
        && [bytes[10], bytes[12], bytes[13]].every(value => value <= 100)) {
        profiles.set(bytes[3], {
          gear: bytes[3], speedLimit: bytes[10], eabsLevel: rear >> 4,
          displayGear: displayGear(bytes[3]),
          frontStartLevel: front & 15, rearStartLevel: rear & 15,
          frontCurrent: bytes[12], rearCurrent: bytes[13],
        });
      }
    }
  }
  const result: Telemetry = {};
  const isVer2 = /^T2/i.test(identityName);
  const batteryCodeFrame = latest.get(0x41);
  if (batteryCodeFrame) result.batteryCode = ascii(batteryCodeFrame, 2, 18);
  const identity = latest.get(0x42);
  if (identity) result.serial = ascii(identity, 2, 19);
  const firmware = latest.get(0x43);
  if (firmware) { result.software = version(firmware, 2); result.hardware = version(firmware, 6); }
  const components = latest.get(0x44);
  if (components) {
    result.displayVersion = version(components, 4);
    result.batteryVersion = version(components, 10);
    result.lightControllerVersion = version(components, 16);
  }
  const controllers = latest.get(0x45);
  if (controllers) {
    result.rearControllerVersion = version(controllers, 4);
    result.frontControllerVersion = version(controllers, 10);
  }
  const config = latest.get(0x71);
  if (config) {
    if (config[3] >= 1 && config[3] <= 5) {
      result.gear = config[3];
      result.displayGear = displayGear(config[3]);
      result.gearMapping = ekfvOffset ? 'ekfv-offset' : result.displayGear === undefined ? 'unknown' : 'direct';
    }
    const wheel = config[6] / 10;
    if (wheel >= 5 && wheel <= 25.5) result.wheelInches = wheel;
    if ([36, 48, 52, 60, 72, 84].includes(config[15])) result.nominalVoltage = config[15];
    if (config[11] >= 1 && config[11] <= 100) result.speedLimit = config[11];
    if (config[2] !== 255) result.unlockState = config[2];
    if (config[4] !== 255) {
      const flags = config[4];
      result.cruise = ((flags >> 2) & 1) * 2 + ((flags >> 1) & 1);
      result.absEnabled = Boolean(flags & 8);
      result.startMode = (flags >> 6) & 1;
    }
    if (config[5] !== 255) result.motorPolePairs = config[5];
    if (config[7] !== 255) result.protectionTemperature = config[7];
    const lowVoltage = ({ 36: 30, 48: 39, 52: 42, 60: 48, 72: 60, 84: 69 } as Record<number, number>)[config[14]];
    if (lowVoltage !== undefined) result.lowVoltageThreshold = lowVoltage;
    if (config[17] !== 255) {
      result.economyMode = Boolean(config[17] & 1);
      result.unitMiles = Boolean(config[17] & 2);
      result.antiTheftMode = Boolean(config[17] & 4);
      result.smartBms = Boolean(config[17] & 16);
    }
  }
  const battery = latest.get(0x52);
  if (battery) {
    if (battery[8] <= 100) result.batteryPercent = battery[8];
    if (battery[9] <= 100) result.stateOfHealth = battery[9];
    const volts = be16(battery, 2) / 10;
    if (volts >= 20 && volts <= 130) result.voltage = volts;
    const poleVolts = be16(battery, 4) / 10;
    if (poleVolts >= 20 && poleVolts <= 130) result.poleVoltage = poleVolts;
    const temperatures = Array.from(battery.subarray(10, 17)).filter(value => value > 0 && value < 166).map(value => value - 40);
    if (temperatures.length) {
      result.temperature = Math.max(...temperatures);
      result.temperatureMax = Math.max(...temperatures);
      result.temperatureMin = Math.min(...temperatures);
    }
    if (battery[17] > 0 && battery[17] < 166) {
      result.temperatureMax = battery[17] - 40;
      result.temperature = Math.max(result.temperature ?? -40, result.temperatureMax);
    }
    if (battery[18] > 0 && battery[18] < 166) result.temperatureMin = battery[18] - 40;
    if (be16(battery, 6) !== 65535) result.currentA = be16(battery, 6) / 10 - 1000;
  }
  const state = latest.get(0x53);
  if (state) {
    if (state[14] >= 1 && state[14] <= 24) result.cellCount = state[14];
    if (state[5] === 1 || state[5] === 2) result.charging = state[5] === 2;
    if (state[5] !== 255) result.chargeMosfetState = state[5];
    if (state[6] !== 255) result.dischargeMosfetState = state[6];
    if (state[7] !== 255) result.balanceMask = state[7];
    // T2/BMS v2 places capacity at t[10:11]; older packs use t[8:9].
    const capacity = be16(state, isVer2 ? 10 : 8);
    if (capacity !== 65535) result.capacityRaw = capacity;
    const cycles = be32(state, 10);
    if (cycles !== 0xffffffff) result.chargeCounter = cycles;
    const maxCell = be16(state, 15);
    const minCell = be16(state, 17);
    if (maxCell >= 2000 && maxCell <= 5000) result.maxCellVoltageMv = maxCell;
    if (minCell >= 2000 && minCell <= 5000) result.minCellVoltageMv = minCell;
  }
  if (result.cellCount) {
    const cells: number[] = [];
    for (let index = 0; index < result.cellCount; index++) {
      const bank = latest.get([0x51, 0x55, 0x56][Math.floor(index / 8)]);
      if (!bank) break;
      const millivolts = be16(bank, 2 + (index % 8) * 2);
      if (millivolts < 2000 || millivolts > 5000) break;
      cells.push(millivolts);
    }
    if (cells.length === result.cellCount) result.cellsMv = cells;
  }
  const motor = latest.get(0x72);
  if (motor) {
    if (motor[3] !== 255) result.dualMotor = Boolean(motor[3] & 8);
    if (motor[11] !== 255) {
      result.rearEnabled = Boolean(motor[11] & 8);
      result.turnSignalLeft = Boolean(motor[11] & 0x40);
      result.turnSignalRight = Boolean(motor[11] & 0x20);
      result.headlightOn = Boolean(motor[11] & 0x10);
      result.cruiseActive = Boolean(motor[11] & 0x01);
      result.parkStatus = Boolean(motor[11] & 0x80);
    }
    if (be16(motor, 4) !== 65535) result.frontMotorCurrentA = be16(motor, 4) / 10;
    if (be16(motor, 12) !== 65535) result.rearMotorCurrentA = be16(motor, 12) / 10;
    if (motor[9] > 0 && motor[9] < 166) result.frontMotorTemperature = motor[9];
    if (motor[17] > 0 && motor[17] < 166) result.rearMotorTemperature = motor[17];
    const period = be16(motor, 15);
    if (period > 0 && period < 65535) result.rawSpeedPeriod = period;
    // Period-based estimate from the legacy APK; zero/sentinel is not proof of standstill.
    if (result.wheelInches && period > 0 && period < 65535) {
      const speed = Math.PI * result.wheelInches / period * 3600000 / 63360 * 1.6093439;
      if (speed > 0 && speed <= 160) result.speedKmh = speed;
    }
  }
  const errors = latest.get(0x54);
  if (errors) {
    result.warningBytes = Array.from(errors.subarray(2, 19));
    if (errors[17] === 1 || errors[17] === 2) result.chargeStatus = errors[17];
    result.warningActive = result.warningBytes.some((value, index) => value > (index === 0 || index === 2 ? 1 : index === 16 ? 0 : 2));
  }
  const trip = latest.get(0x73);
  if (trip) {
    result.averageSpeedKmh = be16(trip, 2) / 10;
    result.maxSpeedKmh = be16(trip, 4) / 10;
    result.tripKm = be16(trip, 6) / 10;
    result.totalKm = be24(trip, 8);
    result.energyFeedback = be16(trip, 11) / 10;
    if (trip[16] !== 255) { result.batteryLocked = Boolean(trip[16] & 1); result.gpsLocked = Boolean(trip[16] & 2); }
    if (trip[17] !== 255) result.customKeyFunction = trip[17];
    if (trip[18] !== 255) { result.powerMode = Boolean(trip[18] & 8); result.lightSensor = Boolean(trip[18] & 16); result.voiceEnabled = Boolean(trip[18] & 32); }
  }
  const tetra = latest.get(0x7a);
  if (tetra || latest.has(0x79)) {
    result.tetraDetected = true;
  }
  if (tetra) {
    if (be16(tetra, 4) !== 65535) result.rightFrontMotorCurrentA = be16(tetra, 4) / 10;
    if (be16(tetra, 12) !== 65535) result.rightRearMotorCurrentA = be16(tetra, 12) / 10;
    if (tetra[9] > 0 && tetra[9] < 166) result.rightFrontMotorTemperature = tetra[9];
    if (tetra[17] > 0 && tetra[17] < 166) result.rightRearMotorTemperature = tetra[17];
  }
  if (profiles.size) result.profiles = [...profiles.values()].sort((a, b) => a.gear - b.gear);
  return result;
}

/** Synthetic examples only. They contain no real scooter identifiers or user captures. */
export function createDemoFrames(): CaptureFrame[] {
  const now = Date.now();
  const frames: CaptureFrame[] = [];
  const add = (type: number, fields: Record<number, number>) => {
    const bytes = new Uint8Array(20);
    bytes[0] = 0x55;
    bytes[1] = type;
    Object.entries(fields).forEach(([key, value]) => { bytes[Number(key)] = value; });
    bytes[19] = crc8(bytes.subarray(0, 19));
    frames.push({ hex: bytesToHex(bytes), capturedAt: now + frames.length, direction: 'rx', type: type.toString(16) });
  };
  add(0x41, Object.fromEntries(Array.from('BAT-DEMO', (value, index) => [index + 2, value.charCodeAt(0)])));
  add(0x42, Object.fromEntries(Array.from('DEMO-NO-DEVICE', (value, index) => [index + 2, value.charCodeAt(0)])));
  add(0x43, { 2: 5, 3: 4, 4: 19, 6: 1, 7: 0, 8: 0 });
  add(0x44, { 4: 2, 5: 1, 6: 3, 10: 4, 11: 5, 12: 6, 16: 7, 17: 8, 18: 9 });
  add(0x45, { 4: 3, 5: 2, 6: 1, 10: 9, 11: 8, 12: 7 });
  for (let gear = 1; gear <= 3; gear++) {
    add(0x71, { 3: gear, 4: 0x40, 5: 30, 6: 110, 7: 120, 8: 0x22, 9: 0x22, 10: gear * 20, 11: 100, 12: 15 + gear * 5, 13: 15 + gear * 5, 14: 60, 15: 72 });
  }
  add(0x52, { 2: 3, 3: 5, 4: 3, 5: 4, 6: 39, 7: 16, 8: 82, 9: 98, 10: 65, 11: 65, 12: 66, 13: 65, 14: 65, 15: 66, 16: 65, 17: 66, 18: 65 });
  add(0x53, { 2: 1, 3: 2, 5: 1, 6: 2, 7: 3, 8: 0x01, 9: 0xf4, 10: 0, 11: 0, 12: 0, 13: 12, 14: 20, 15: 0x0f, 16: 0x09, 17: 0x0e, 18: 0xf0 });
  for (let bank = 0; bank < 3; bank++) {
    const fields: Record<number, number> = {};
    for (let index = 0; index < 8; index++) {
      const mv = 3849 + ((bank * 8 + index) % 9);
      fields[2 + index * 2] = mv >> 8;
      fields[3 + index * 2] = mv & 255;
    }
    add([0x51, 0x55, 0x56][bank], fields);
  }
  add(0x72, { 3: 8, 4: 0, 5: 50, 9: 55, 11: 8, 12: 0, 13: 40, 15: 1, 16: 44, 17: 57 });
  add(0x54, {});
  add(0x73, { 2: 0, 3: 250, 4: 1, 5: 200, 6: 0, 7: 75, 8: 0, 9: 0, 10: 30, 11: 0, 12: 11, 16: 1, 17: 4, 18: 0x38 });
  return frames;
}
