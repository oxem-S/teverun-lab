import type { CaptureFrame } from './protocol';

export interface DumpRegion {
  label: string;
  /** For binary/text these are file byte offsets; Intel HEX regions use absolute addresses. */
  start: number;
  /** Exclusive end address/offset. */
  end: number;
  entropy: number;
}

export interface DumpAnalysis {
  name: string;
  size: number;
  sha256: string;
  format: string;
  entropy: number;
  frames: CaptureFrame[];
  crcValid: number;
  crcInvalid: number;
  packetTypes: { type: string; count: number }[];
  strings: string[];
  regions: DumpRegion[];
  issues: string[];
  preview: string;
  firmwareVersion?: string;
  /** Untrusted label from the app's versioned capture envelope, not a verified model. */
  deviceName?: string;
  /** Preserved app capture origin: demo, imported/offline, or Bluetooth/live. */
  captureSource?: 'demo' | 'import' | 'bluetooth';
}

const MAX_BYTES = 32 * 1024 * 1024;
// JSON exports from the app contain up to 20,000 raw 20-byte frames and can
// legitimately be several MiB. Keep the parser bound aligned with the file
// limit so every export accepted by the UI can be imported again.
const MAX_JSON_CHARS = MAX_BYTES;
const MAX_HEX_RECORDS = 200_000;
const MAX_EXTRACTED_FRAMES = 50_000;
const MAX_REGIONS = 128;
const MAX_STRINGS = 80;
const MAX_TEXT_SCAN = 4 * 1024 * 1024;

interface HexImage {
  data: Uint8Array;
  start: number;
  ranges: Array<{ start: number; end: number }>;
  version?: string;
  vendor: boolean;
  issues: string[];
}

/** CRC-8/ATM (poly 0x07, init 0), used by the observed 20-byte RX records. */
export function crc8(bytes: ArrayLike<number>, endExclusive = bytes.length): number {
  let crc = 0;
  for (let i = 0; i < endExclusive; i++) {
    crc ^= bytes[i] & 0xff;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
  }
  return crc;
}

function validRxFrame(bytes: Uint8Array): boolean {
  return bytes.length === 20 && bytes[0] === 0x55 && crc8(bytes, 19) === bytes[19];
}

export function parseCaptureText(text: string): CaptureFrame[] {
  const frames: CaptureFrame[] = [];
  const limitedText = text.slice(0, MAX_TEXT_SCAN);
  // Each line is scanned independently so timestamps and packet separators cannot bleed across records.
  for (const line of limitedText.split(/\r?\n/)) {
    if (frames.length >= MAX_EXTRACTED_FRAMES) break;
    const normalized = line.replace(/(?:0x|\\x)([\da-f]{2})/gi, '$1');
    // Match complete hex tokens, never pairs inside arbitrary words such as "device" or timestamps.
    const runs = normalized.match(/(?<![\da-z])(?:[\da-f]{2}[ \t,:;-]+){19,}[\da-f]{2}(?![\da-z])|(?<![\da-z])[\da-f]{40,}(?![\da-z])/gi) ?? [];
    for (const run of runs) {
      const compact = run.replace(/[ \t,:;-]/g, '');
      if (compact.length % 2 !== 0) continue;
      const bytes = Uint8Array.from(compact.match(/../g)!, (part) => Number.parseInt(part, 16));
      for (let offset = 0; offset + 20 <= bytes.length && frames.length < MAX_EXTRACTED_FRAMES; offset++) {
        if (bytes[offset] !== 0x55 && bytes[offset] !== 0xaa) continue;
        frames.push(captureFrame(bytes.subarray(offset, offset + 20), frames.length));
        offset += 19;
      }
    }
  }
  return frames;
}

function captureFrame(bytes: Uint8Array, capturedAt: number): CaptureFrame {
  return { hex: bytesToHex(bytes), capturedAt, direction: bytes[0] === 0x55 ? 'rx' : 'tx', type: bytes[1].toString(16).padStart(2, '0') };
}

function parseBinaryCaptures(bytes: Uint8Array): CaptureFrame[] {
  const frames: CaptureFrame[] = [];
  const headAt = (offset: number): boolean => bytes[offset] === 0x55 || bytes[offset] === 0xaa;
  const checkedAt = (offset: number): boolean => offset + 20 <= bytes.length && headAt(offset) && crc8(bytes.subarray(offset, offset + 19)) === bytes[offset + 19];
  // A raw firmware image can coincidentally contain CRC-valid bytes. Demand an aligned stream
  // or three adjacent frames before interpreting binary data as a BLE capture.
  if (bytes.length % 20 === 0 && bytes.length >= 20) {
    let heads = 0;
    let valid = 0;
    const examined = Math.min(bytes.length / 20, MAX_EXTRACTED_FRAMES);
    for (let index = 0; index < examined; index++) {
      if (headAt(index * 20)) heads++;
      if (checkedAt(index * 20)) valid++;
    }
    if (heads === examined && valid > 0) {
      for (let index = 0; index < examined; index++) frames.push(captureFrame(bytes.subarray(index * 20, index * 20 + 20), index));
      return frames;
    }
  }
  const limit = Math.min(bytes.length, MAX_TEXT_SCAN);
  for (let offset = 0; offset + 60 <= limit && frames.length < MAX_EXTRACTED_FRAMES; offset++) {
    if (!checkedAt(offset) || !checkedAt(offset + 20) || !checkedAt(offset + 40)) continue;
    while (offset + 20 <= limit && headAt(offset) && frames.length < MAX_EXTRACTED_FRAMES) {
      frames.push(captureFrame(bytes.subarray(offset, offset + 20), frames.length));
      offset += 20;
    }
    offset--;
  }
  return frames;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function entropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (const byte of bytes) counts[byte]++;
  let result = 0;
  for (const count of counts) if (count) {
    const p = count / bytes.length;
    result -= p * Math.log2(p);
  }
  return result;
}

function printableStrings(bytes: Uint8Array): string[] {
  const result: string[] = [];
  let current = '';
  for (const byte of bytes) {
    if (byte >= 32 && byte <= 126) current += String.fromCharCode(byte);
    else {
      if (current.length >= 5) result.push(current);
      current = '';
      if (result.length >= MAX_STRINGS) break;
    }
  }
  if (current.length >= 5 && result.length < MAX_STRINGS) result.push(current);
  return result;
}

function makeRegions(bytes: Uint8Array, absoluteStart = 0, label = 'Daten'): DumpRegion[] {
  const result: DumpRegion[] = [];
  const blockSize = Math.max(1024, Math.ceil(bytes.length / Math.min(MAX_REGIONS, Math.ceil(bytes.length / 4096))));
  for (let offset = 0; offset < bytes.length && result.length < MAX_REGIONS; offset += blockSize) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + blockSize));
    result.push({ label: `${label} ${result.length + 1}`, start: absoluteStart + offset, end: absoluteStart + offset + chunk.length, entropy: entropy(chunk) });
  }
  return result;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('SHA-256 benötigt einen Browser mit Web Crypto (HTTPS oder localhost).');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function crc16Modbus(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc & 0xffff;
}

function parseIntelHex(text: string): HexImage {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  if (lines.length > MAX_HEX_RECORDS + 16) throw new Error('Intel HEX enthält zu viele Datensätze.');
  let upper = 0;
  let eof = false;
  let entryPoint: number | undefined;
  let trailer: Uint8Array | undefined;
  let trailerLine = -1;
  let recordCount = 0;
  let previousEnd: number | undefined;
  let startAddress: number | undefined;
  let version: string | undefined;
  const chunks: Uint8Array[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  const issues: string[] = [];
  let storedBytes = 0;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    if (++recordCount > MAX_HEX_RECORDS) throw new Error('Intel HEX enthält zu viele Datensätze.');
    if (line.length < 11 || line.length > 521 || !/^:[\da-f]+$/i.test(line) || (line.length - 1) % 2 !== 0) {
      throw new Error(`Ungültiger Intel-HEX-Datensatz in Zeile ${index + 1}.`);
    }
    const record = Uint8Array.from(line.slice(1).match(/../g)!, (pair) => Number.parseInt(pair, 16));
    const count = record[0];
    if (record.length !== count + 5) throw new Error(`Falsche Datensatzlänge in Zeile ${index + 1}.`);
    const address = (record[1] << 8) | record[2];
    const type = record[3];
    const data = record.subarray(4, 4 + count);
    let sum = 0;
    for (let i = 0; i < record.length - 1; i++) sum = (sum + record[i]) & 0xff;
    // Intel HEX uses two's-complement checksums; the Teverun type-55 trailer uses an additive checksum.
    const expected = type === 0x55 ? sum : (-sum) & 0xff;
    if (record[record.length - 1] !== expected) throw new Error(`Prüfsumme stimmt in HEX-Zeile ${index + 1} nicht.`);
    if (trailer) throw new Error(`Datensatz nach dem Teverun-Dateiende (Zeile ${index + 1}).`);
    if (eof && type !== 0x55) throw new Error(`Nur der Teverun-Trailer darf nach EOF stehen (Zeile ${index + 1}).`);

    switch (type) {
      case 0x00: {
        if (count === 0) throw new Error(`Leerer Datensatz in Zeile ${index + 1}.`);
        const start = upper + address;
        const end = start + count;
        if (!Number.isSafeInteger(start) || end > 0x1_0000_0000 || address + count > 0x1_0000) throw new Error(`Adressüberlauf in HEX-Zeile ${index + 1}.`);
        if (previousEnd !== undefined && start < previousEnd) throw new Error(`Überlappende oder rückwärts sortierte Daten in HEX-Zeile ${index + 1}.`);
        if (storedBytes + count > MAX_BYTES) throw new Error('Intel-HEX-Nutzdaten überschreiten 32 MiB.');
        if (previousEnd !== undefined && start !== previousEnd) issues.push(`Adresslücke bei 0x${previousEnd.toString(16)}–0x${start.toString(16)}; der Dump wurde nicht aufgefüllt.`);
        if (startAddress === undefined) startAddress = start;
        previousEnd = end;
        chunks.push(data.slice());
        ranges.push({ start, end });
        storedBytes += count;
        break;
      }
      case 0x01:
        if (count !== 0 || address !== 0) throw new Error(`Ungültiger EOF-Datensatz in Zeile ${index + 1}.`);
        eof = true;
        break;
      case 0x02:
        if (count !== 2 || address !== 0) throw new Error(`Ungültige Segmentadresse in HEX-Zeile ${index + 1}.`);
        upper = ((data[0] << 8) | data[1]) << 4;
        break;
      case 0x03:
        if (count !== 4 || address !== 0 || entryPoint !== undefined) throw new Error(`Ungültiger Startsegment-Datensatz in Zeile ${index + 1}.`);
        entryPoint = (((data[0] << 8) | data[1]) << 4) + ((data[2] << 8) | data[3]);
        break;
      case 0x04:
        if (count !== 2 || address !== 0) throw new Error(`Ungültige erweiterte Adresse in Zeile ${index + 1}.`);
        upper = ((data[0] << 8) | data[1]) * 0x10000;
        break;
      case 0x05:
        if (count !== 4 || address !== 0 || entryPoint !== undefined) throw new Error(`Ungültige oder doppelte Startadresse in Zeile ${index + 1}.`);
        entryPoint = data.reduce((value, byte) => value * 256 + byte, 0);
        break;
      case 0x55:
        if (!eof || address !== 0xaaa5 || count !== 7 || trailer) throw new Error('Der Teverun-Trailer muss genau einmal mit sieben Bytes hinter EOF stehen.');
        trailer = data.slice();
        trailerLine = index + 1;
        version = `${trailer[2]}.${trailer[3]}.${trailer[4]}`;
        break;
      default:
        throw new Error(`Nicht unterstützter HEX-Datensatztyp 0x${type.toString(16)} in Zeile ${index + 1}.`);
    }
  }
  if (!eof) throw new Error('Der Intel-HEX-EOF-Datensatz fehlt.');
  if (startAddress === undefined || chunks.length === 0) throw new Error('Intel HEX enthält keine Datenbytes.');
  const data = new Uint8Array(storedBytes);
  let outputOffset = 0;
  for (const chunk of chunks) { data.set(chunk, outputOffset); outputOffset += chunk.length; }
  let vendor = false;
  if (trailer) {
    vendor = true;
    const trailerCrc = (trailer[5] << 8) | trailer[6];
    if (crc16Modbus(data) !== trailerCrc) issues.push(`Teverun-Trailer in Zeile ${trailerLine} meldet CRC16 0x${trailerCrc.toString(16).padStart(4, '0')}; der Export-Payload ergibt 0x${crc16Modbus(data).toString(16).padStart(4, '0')}.`);
  }
  if (entryPoint !== undefined && (entryPoint < 0 || entryPoint > 0xffffffff)) issues.push('HEX-Startadresse außerhalb des 32-Bit-Bereichs.');
  return { data, start: startAddress, ranges, version, vendor, issues };
}

function bytesFromHex(value: unknown): Uint8Array | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.replace(/\s|[:,-]/g, '').replace(/^(?:0x|\\x)/i, '');
  if (normalized.length < 40 || normalized.length % 2 !== 0 || !/^[\da-f]+$/i.test(normalized)) return undefined;
  const bytes = Uint8Array.from(normalized.match(/../g)!, (pair) => Number.parseInt(pair, 16));
  return bytes.length === 20 && (bytes[0] === 0x55 || bytes[0] === 0xaa) ? bytes : undefined;
}

function extractJsonFrames(value: unknown): CaptureFrame[] {
  const frames: CaptureFrame[] = [];
  const seen = new WeakSet<object>();
  const walk = (node: unknown, depth: number): void => {
    if (frames.length >= MAX_EXTRACTED_FRAMES || depth > 12 || node === null || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const child of node) walk(child, depth + 1);
      return;
    }
    const record = node as Record<string, unknown>;
    const bytes = bytesFromHex(record.hex ?? record.data ?? record.payloadHex);
    if (bytes) {
      frames.push({
        hex: bytesToHex(bytes),
        capturedAt: typeof record.capturedAt === 'number' && Number.isFinite(record.capturedAt) ? record.capturedAt : frames.length,
        direction: bytes[0] === 0xaa ? 'tx' : 'rx',
        type: bytes[1].toString(16).padStart(2, '0'),
      });
      return;
    }
    for (const child of Object.values(record)) walk(child, depth + 1);
  };
  walk(value, 0);
  return frames;
}

function packetStats(frames: CaptureFrame[]): { type: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const frame of frames) counts.set(frame.type ?? '??', (counts.get(frame.type ?? '??') ?? 0) + 1);
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => ({ type, count }));
}

function telemetryFrames(frames: CaptureFrame[]): CaptureFrame[] {
  return frames.filter((frame) => {
    if (frame.direction !== 'rx') return false;
    const bytes = bytesFromHex(frame.hex);
    return bytes !== undefined && validRxFrame(bytes);
  });
}

function decodeSummary(frames: CaptureFrame[]): string[] {
  const messages: string[] = [];
  const valid = telemetryFrames(frames);
  if (valid.length) messages.push(`${valid.length} gültige RX-Frames (CRC8/07, 20 Byte) erkannt.`);
  const badRx = frames.filter((frame) => frame.direction === 'rx' && !telemetryFrames([frame]).length).length;
  if (badRx) messages.push(`${badRx} RX-Frame(s) mit ungültiger oder unbekannter CRC; Werte daraus werden nicht dekodiert.`);
  if (frames.some((frame) => frame.direction === 'tx')) messages.push('TX-Frames gefunden; Befehle werden nur protokolliert, nicht ausgeführt.');
  return messages;
}

function jsonCanonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(jsonCanonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${jsonCanonical(record[key])}`).join(',')}}`;
}

function bytePreview(bytes: Uint8Array): string {
  return bytesToHex(bytes.subarray(0, 64)).match(/../g)?.join(' ') ?? '';
}

async function buildAnalysis(args: {
  name: string; raw: Uint8Array; format: string; analysisBytes?: Uint8Array; ranges?: DumpRegion[];
  frames?: CaptureFrame[]; issues?: string[]; version?: string; deviceName?: string;
  captureSource?: DumpAnalysis['captureSource'];
}): Promise<DumpAnalysis> {
  const frames = args.frames ?? [];
  const rx = frames.filter((frame) => frame.direction === 'rx');
  const crcValid = rx.filter((frame) => { const bytes = bytesFromHex(frame.hex); return bytes !== undefined && validRxFrame(bytes); }).length;
  const crcInvalid = rx.length - crcValid;
  const base = args.analysisBytes ?? args.raw;
  const issues = [...(args.issues ?? []), ...decodeSummary(frames)];
  return {
    name: args.name, size: args.raw.length, sha256: await sha256(args.raw), format: args.format,
    entropy: entropy(base), frames, crcValid, crcInvalid, packetTypes: packetStats(frames),
    strings: printableStrings(base), regions: args.ranges ?? makeRegions(base), issues,
    preview: bytePreview(args.raw), ...(args.version ? { firmwareVersion: args.version } : {}),
    ...(args.deviceName ? { deviceName: args.deviceName } : {}),
    ...(args.captureSource ? { captureSource: args.captureSource } : {}),
  };
}

/** Analyze a local file. The contents are read in-browser and are never uploaded. */
export async function analyzeDump(file: File): Promise<DumpAnalysis> {
  if (file.size <= 0) throw new Error('Die Datei ist leer.');
  if (file.size > MAX_BYTES) throw new Error('Dateien über 32 MiB werden nicht analysiert.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  return analyzeBytes(bytes, file.name);
}

export async function analyzeBytes(bytes: Uint8Array, name: string): Promise<DumpAnalysis> {
  if (!(bytes instanceof Uint8Array)) throw new Error('Ungültige Eingabedaten.');
  if (bytes.length === 0) throw new Error('Die Datei ist leer.');
  if (bytes.length > MAX_BYTES) throw new Error('Dateien über 32 MiB werden nicht analysiert.');
  const safeName = (name || 'dump.bin').slice(0, 255);
  let text = '';
  let isText = false;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    isText = !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text);
  } catch { /* Binary input is handled below. */ }
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();

  if (isText && (/\.json$/i.test(safeName) || (trimmed.startsWith('{') || trimmed.startsWith('[')))) {
    if (text.length > MAX_JSON_CHARS) return buildAnalysis({ name: safeName, raw: bytes, format: 'JSON (zu groß)', issues: ['JSON über 1 MB wird aus Sicherheitsgründen nicht geparst.'] });
    try {
      const parsed: unknown = JSON.parse(text);
      const frames = extractJsonFrames(parsed);
      const issues: string[] = [];
      let deviceName: string | undefined;
      let captureSource: DumpAnalysis['captureSource'];
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const envelope = parsed as Record<string, unknown>;
        // Preserve identity/origin only for the app's documented envelope. Treat both as
        // user-controlled labels; never infer a supported scooter model from deviceName.
        if (envelope.schema === 'tev-lab.capture.v1' && Array.isArray(envelope.frames)) {
          if (typeof envelope.deviceName === 'string') {
            const candidate = envelope.deviceName.trim();
            const hasControlCharacters = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(envelope.deviceName);
            if (candidate.length > 0 && candidate.length <= 128 && !hasControlCharacters) {
              deviceName = candidate;
            } else if (candidate.length > 128 || hasControlCharacters) {
              issues.push('Aufnahme-Metadaten: Gerätename wegen Länge oder Steuerzeichen verworfen.');
            }
          }
          if (envelope.source === 'demo' || envelope.source === 'import' || envelope.source === 'bluetooth') {
            captureSource = envelope.source;
          } else if (envelope.source !== undefined) {
            issues.push('Aufnahme-Metadaten: unbekannte Quelle verworfen.');
          }
        }
        if (envelope.payload && typeof envelope.payload === 'object' && typeof envelope.sha256 === 'string') {
          const expected = envelope.sha256.toLowerCase();
          try {
            const actual = await sha256(new TextEncoder().encode(jsonCanonical(envelope.payload)));
            if (!/^[a-f0-9]{64}$/.test(expected) || expected !== actual) issues.push('Native Backup-Umschlag: SHA-256 stimmt nicht mit dem kanonischen Payload überein.');
            else issues.push('Native Backup-Umschlag: SHA-256 des Payloads ist gültig; Vollständigkeit und Modellzuordnung bleiben ungeprüft.');
          } catch {
            issues.push('Native Backup-Umschlag erkannt; die SHA-256-Prüfung ist in dieser Browserumgebung nicht verfügbar.');
          }
        }
      }
      const format = frames.length ? 'JSON · Gerätesicherung/Frames' : 'JSON · Datenstruktur';
      return buildAnalysis({ name: safeName, raw: bytes, format, frames, issues, deviceName, captureSource });
    } catch (error) {
      return buildAnalysis({ name: safeName, raw: bytes, format: 'JSON (ungültig)', issues: [`JSON konnte nicht sicher gelesen werden: ${error instanceof Error ? error.message : 'unbekannter Fehler'}`] });
    }
  }

  if (trimmed.startsWith(':')) {
    try {
      const image = parseIntelHex(text);
      let offset = 0;
      const regions = image.ranges.slice(0, MAX_REGIONS).map((range) => {
        const chunk = image.data.subarray(offset, offset + range.end - range.start);
        offset += range.end - range.start;
        return { label: `0x${range.start.toString(16)}–0x${(range.end - 1).toString(16)}`, start: range.start, end: range.end, entropy: entropy(chunk) };
      });
      return buildAnalysis({ name: safeName, raw: bytes, format: image.vendor ? 'Intel HEX / Teverun-Trailer' : 'Intel HEX', analysisBytes: image.data, ranges: regions, issues: image.issues, version: image.version });
    } catch (error) {
      return buildAnalysis({ name: safeName, raw: bytes, format: 'Intel HEX (ungültig)', issues: [error instanceof Error ? error.message : 'Intel-HEX-Struktur konnte nicht gelesen werden.'] });
    }
  }

  if (isText) {
    const frames = parseCaptureText(text);
    return buildAnalysis({ name: safeName, raw: bytes, format: frames.length ? 'Text · BLE-Log' : 'Text · unbekannt', frames, issues: frames.length ? [] : ['Kein 20-Byte-Frame mit AA/55-Kopf erkannt.'] });
  }
  const frames = parseBinaryCaptures(bytes);
  return buildAnalysis({ name: safeName, raw: bytes, format: frames.length ? 'Binär · BLE-Frames' : 'Binär · unbekannt', frames, issues: ['Binärdaten werden als Rohdaten analysiert; ohne bestätigtes Profil erfolgt keine Modell- oder Firmwarezuordnung.'] });
}

export function compareDumps(a: Uint8Array, b: Uint8Array): {
  changed: number; added: number; removed: number; ranges: { start: number; end: number }[];
} {
  const common = Math.min(a.length, b.length);
  let changed = 0;
  let rangeStart = -1;
  const ranges: Array<{ start: number; end: number }> = [];
  const flush = (end: number): void => {
    if (rangeStart < 0) return;
    if (ranges.length < 200) ranges.push({ start: rangeStart, end });
    rangeStart = -1;
  };
  for (let i = 0; i < common; i++) {
    if (a[i] !== b[i]) {
      changed++;
      if (rangeStart < 0) rangeStart = i;
    } else flush(i);
  }
  flush(common);
  if (a.length !== b.length && ranges.length < 200) ranges.push({ start: common, end: Math.max(a.length, b.length) });
  return { changed, added: Math.max(0, b.length - a.length), removed: Math.max(0, a.length - b.length), ranges };
}
