/**
 * Offline Teverun HEX inspector / patcher.
 * Compatibility is granted only for complete payloads matching the reviewed
 * image hashes below and every reviewed instruction byte. This does not flash.
 */

export interface FirmwareOption {
  id: string;
  label: string;
  description: string;
}

export interface FirmwareInspection {
  supported: boolean;
  /** Successful HEX parsing and payload/trailer CRC verification; not compatibility. */
  formatValid: boolean;
  profile?: string;
  version?: string;
  base?: number;
  sha256: string;
  payloadSha256?: string;
  reason: string;
  options: FirmwareOption[];
  metadata?: {
    payloadBytes: number;
    endAddress: number;
    target: number;
    product: number;
    crc16: string;
    entryPoint?: number;
  };
}

export interface FirmwareChange {
  address: number;
  before: number;
  after: number;
}

export interface FirmwarePatch {
  bytes: Uint8Array;
  changes: FirmwareChange[];
  profile: string;
  sha256: string;
}

interface VendorImage {
  base: number;
  data: Uint8Array;
  entryPoint?: number;
  target: number;
  product: number;
  version: string;
}

interface Site {
  address: number;
  before: number[];
  after: number[];
}

interface Profile {
  id: string;
  version: string;
  size: number;
  sha256: string;
  speedSites: Site[];
  blinkerSite?: Site;
}

// Hashes are of the entire application payload, never the filename or trailer.
const APPLICATION_BASE = 0x08007000;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const profiles: Profile[] = [
  {
    id: "d5_4_14_11", version: "5.4.14", size: 92436,
    sha256: "bd7d3583124055d985f1383f6027be68bb966ff03e031d09d8bfa9e74a45e413",
    speedSites: [
      { address: 0x0800FEEA, before: [0x4F, 0xF0, 0x16, 0x08], after: [0xAF, 0xF3, 0x00, 0x80] },
      { address: 0x0801011A, before: [0x4F, 0xF0, 0x16, 0x08], after: [0xAF, 0xF3, 0x00, 0x80] },
      { address: 0x080102B0, before: [0x16, 0x27], after: [0x00, 0xBF] },
      { address: 0x080104B6, before: [0x16, 0x27], after: [0x00, 0xBF] },
    ],
  },
  {
    id: "r5_4_19", version: "5.4.19", size: 92924,
    sha256: "1049f6f35465f7fb52859f035759dc572132dfee142a8c9898d04e93951f0a70",
    speedSites: [
      { address: 0x0801005C, before: [0x16, 0x27], after: [0x00, 0xBF] },
      { address: 0x0801020C, before: [0x16, 0x27], after: [0x00, 0xBF] },
      { address: 0x080103B4, before: [0x16, 0x27], after: [0x00, 0xBF] },
      { address: 0x080105D4, before: [0x16, 0x27], after: [0x00, 0xBF] },
    ],
    blinkerSite: { address: 0x08019610, before: [0xFF, 0xF7, 0x90, 0xFF], after: [0x00, 0xBF, 0x00, 0xBF] },
  },
];

const speedOption: FirmwareOption = {
  id: "speed-unlock", label: "Geschwindigkeitsbegrenzung entfernen",
  description: "Entfernt ausschließlich die geprüfte feste Controller-Begrenzung in diesem Firmwareprofil. Das setzt keinen bestimmten km/h-Wert.",
};
const blinkerOption: FirmwareOption = {
  id: "blinker-fix", label: "Blinker-Fix (R5.4.19)",
  description: "Wendet den separat geprüften R5.4.19-Blinker-Fix an.",
};

export async function inspectFirmware(bytes: Uint8Array, _name: string): Promise<FirmwareInspection> {
  if (bytes.length > MAX_FILE_BYTES) {
    return { supported: false, formatValid: false, sha256: "", reason: "Datei überschreitet 32 MiB; nicht verarbeitet.", options: [] };
  }
  const fileHash = await sha256(bytes);
  if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) {
    return { supported: false, formatValid: false, sha256: fileHash, reason: "Datei ist leer oder überschreitet 32 MiB.", options: [] };
  }
  let image: VendorImage;
  try {
    image = parseVendorHex(bytes);
  } catch (error) {
    return { supported: false, formatValid: false, sha256: fileHash, reason: error instanceof Error ? error.message : "Dateiformat nicht lesbar.", options: [] };
  }
  const payloadHash = await sha256(image.data);
  const metadata = {
    payloadBytes: image.data.length, endAddress: image.base + image.data.length - 1,
    target: image.target, product: image.product,
    crc16: crc16Modbus(image.data).toString(16).padStart(4, "0").toUpperCase(),
    ...(image.entryPoint === undefined ? {} : { entryPoint: image.entryPoint }),
  };
  const profile = profiles.find((candidate) => candidate.version === image.version &&
    candidate.size === image.data.length && candidate.sha256 === payloadHash &&
    image.base === APPLICATION_BASE && allSitesMatch(image, candidate));
  if (!profile) {
    return {
      supported: false, formatValid: true, metadata, sha256: fileHash, payloadSha256: payloadHash,
      version: image.version, base: image.base,
      reason: "Firmware ist syntaktisch gültig, aber passt nicht exakt zu einem geprüften Originalprofil. Veränderte und unbekannte Abbilder bleiben unangetastet.",
      options: [],
    };
  }
  return {
    supported: true, formatValid: true, metadata, profile: profile.id, version: image.version, base: image.base,
    sha256: fileHash, payloadSha256: payloadHash,
    reason: "Vollständiger Payload-Hash, Version, Basisadresse und geprüfte Patchbytes stimmen mit dem Profil überein. Dies bestätigt keine Gerätekompatibilität.",
    options: [speedOption, ...(profile.blinkerSite ? [blinkerOption] : [])],
  };
}

export async function patchFirmware(bytes: Uint8Array, options: string[]): Promise<FirmwarePatch> {
  if (!options.length || new Set(options).size !== options.length) throw new Error("Wähle mindestens eine Firmware-Änderung aus.");
  if (options.some((id) => id !== speedOption.id && id !== blinkerOption.id)) throw new Error("Unbekannte Firmware-Option.");
  if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) throw new Error("Firmware-Datei ist leer oder größer als 32 MiB.");
  const input = bytes.slice();
  const image = parseVendorHex(input);
  const payloadHash = await sha256(image.data);
  const profile = profiles.find((candidate) => candidate.version === image.version && candidate.size === image.data.length &&
    candidate.sha256 === payloadHash && image.base === APPLICATION_BASE && allSitesMatch(image, candidate));
  if (!profile) throw new Error("Nur unveränderte, vollständig geprüfte D5.4.14_11- und R5.4.19-Originale werden unterstützt.");
  if (options.includes(blinkerOption.id) && !profile.blinkerSite) throw new Error("Der Blinker-Fix ist nur im Profil R5.4.19 verfügbar.");

  const selected = [
    ...(options.includes(speedOption.id) ? profile.speedSites : []),
    ...(options.includes(blinkerOption.id) && profile.blinkerSite ? [profile.blinkerSite] : []),
  ];
  const changes: FirmwareChange[] = [];
  for (const site of selected) {
    const offset = site.address - image.base;
    for (let i = 0; i < site.before.length; i++) {
      if (image.data[offset + i] !== site.before[i]) throw new Error(`Originalbyte an 0x${(site.address + i).toString(16).toUpperCase()} stimmt nicht.`);
    }
  }
  const patched = image.data.slice();
  for (const site of selected) {
    for (let i = 0; i < site.before.length; i++) {
      if (site.before[i] !== site.after[i]) {
        patched[site.address - image.base + i] = site.after[i];
        changes.push({ address: site.address + i, before: site.before[i], after: site.after[i] });
      }
    }
  }
  if (!changes.length) throw new Error("Die ausgewählten Optionen bewirken keine Änderungen.");
  const output = encodeVendorHex({ ...image, data: patched });
  const verified = parseVendorHex(output);
  if (verified.base !== image.base || verified.entryPoint !== image.entryPoint ||
    verified.target !== image.target || verified.product !== image.product ||
    verified.version !== image.version || verified.data.length !== image.data.length) {
    throw new Error("Nachprüfung fehlgeschlagen: Firmware-Metadaten wurden verändert.");
  }
  const actualChanges = diffBytes(image.data, verified.data, image.base);
  if (actualChanges.length !== changes.length || actualChanges.some((item, i) =>
    item.address !== changes[i].address || item.before !== changes[i].before || item.after !== changes[i].after)) {
    throw new Error("Nachprüfung fehlgeschlagen: Ausgabe enthält unerwartete Änderungen.");
  }
  return { bytes: output, changes, profile: profile.id, sha256: await sha256(output) };
}

function parseVendorHex(bytes: Uint8Array): VendorImage {
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new Error("Datei ist leer oder überschreitet 32 MiB.");
  const offset = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? 3 : 0;
  for (let i = offset; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte > 0x7F) throw new Error("Firmware muss ASCII Intel HEX sein.");
  }
  const text = new TextDecoder().decode(bytes.subarray(offset));
  const lines = text.split(/\r?\n/);
  let upper = 0;
  let base: number | undefined;
  let nextAddress: number | undefined;
  let entryPoint: number | undefined;
  let sawEof = false;
  let trailer: number[] | undefined;
  const payload: number[] = [];
  let rowCount = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line) continue;
    if (++rowCount > 200_000) throw new Error("Zu viele HEX-Datensätze.");
    if (!/^:[0-9a-fA-F]+$/.test(line) || line.length < 11 || line.length > 521 || (line.length - 1) % 2) {
      throw new Error(`Ungültiger HEX-Datensatz in Zeile ${index + 1}.`);
    }
    const record = line.slice(1).match(/.{2}/g)!.map((hex) => Number.parseInt(hex, 16));
    const count = record[0];
    if (record.length !== count + 5) throw new Error(`Falsche Datensatzlänge in Zeile ${index + 1}.`);
    const address = (record[1] << 8) | record[2];
    const type = record[3];
    const sum = record.slice(0, -1).reduce((acc, value) => acc + value, 0) & 0xFF;
    if (record[record.length - 1] !== (type === 0x55 ? sum : (-sum & 0xFF))) throw new Error(`Prüfsumme ungültig in Zeile ${index + 1}.`);
    const data = record.slice(4, 4 + count);
    if (trailer) throw new Error("Unerwarteter Datensatz nach Teverun-Trailer.");
    if (sawEof && type !== 0x55) throw new Error("Nur Teverun-Trailer ist nach EOF erlaubt.");
    switch (type) {
      case 0x00: {
        if (count === 0 || address + count > 0x10000) throw new Error("Ungültiger oder über eine Grenze laufender Datenblock.");
        const start = upper + address;
        if (nextAddress !== undefined && start !== nextAddress) throw new Error("Firmware-Adressen enthalten eine Lücke, Überlappung oder falsche Reihenfolge.");
        if (payload.length + count > MAX_FILE_BYTES) throw new Error("Firmware-Payload überschreitet 32 MiB.");
        if (base === undefined) base = start;
        nextAddress = start + count;
        payload.push(...data);
        break;
      }
      case 0x04:
        if (count !== 2 || address !== 0) throw new Error("Ungültiger Extended-Linear-Address-Datensatz.");
        upper = ((data[0] << 8) | data[1]) * 0x10000;
        break;
      case 0x05:
        if (count !== 4 || address !== 0 || entryPoint !== undefined) throw new Error("Ungültiger oder mehrfacher Programmeinstieg.");
        entryPoint = data.reduce((acc, value) => acc * 256 + value, 0);
        break;
      case 0x01:
        if (count !== 0 || address !== 0 || sawEof) throw new Error("Ungültiger EOF-Datensatz.");
        sawEof = true;
        break;
      case 0x55:
        if (!sawEof || address !== 0xAAA5 || count !== 7) throw new Error("Teverun-Trailer muss mit sieben Bytes direkt nach EOF stehen.");
        trailer = data;
        break;
      default: throw new Error(`Nicht unterstützter Intel-HEX-Datensatztyp 0x${type.toString(16)}.`);
    }
  }
  if (!sawEof || !trailer || base === undefined || !payload.length) throw new Error("Vollständiger Teverun-Trailer oder Daten fehlen.");
  const crc = crc16Modbus(payload);
  const trailerCrc = (trailer[5] << 8) | trailer[6];
  if (crc !== trailerCrc) throw new Error("Teverun-Daten-CRC16 stimmt nicht überein.");
  return { base, data: Uint8Array.from(payload), entryPoint, target: trailer[0], product: trailer[1], version: `${trailer[2]}.${trailer[3]}.${trailer[4]}` };
}

function encodeVendorHex(image: VendorImage): Uint8Array {
  const lines: string[] = [];
  let crc = 0xFFFF;
  let cursor = 0;
  let lastUpper = -1;
  const addRecord = (type: number, address: number, data: number[]) => {
    const row = [data.length, (address >>> 8) & 255, address & 255, type, ...data];
    const sum = row.reduce((acc, value) => acc + value, 0) & 255;
    row.push(type === 0x55 ? sum : (-sum & 255));
    lines.push(`:${row.map((value) => value.toString(16).padStart(2, "0")).join("").toUpperCase()}`);
  };
  while (cursor < image.data.length) {
    const absolute = image.base + cursor;
    const nextUpper = Math.floor(absolute / 0x10000);
    if (nextUpper !== lastUpper) {
      addRecord(0x04, 0, [(nextUpper >>> 8) & 255, nextUpper & 255]);
      lastUpper = nextUpper;
    }
    const low = absolute & 0xFFFF;
    const length = Math.min(16, image.data.length - cursor, 0x10000 - low);
    const data = Array.from(image.data.slice(cursor, cursor + length));
    addRecord(0, low, data);
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xA001 : crc >>> 1;
    }
    cursor += length;
  }
  if (image.entryPoint !== undefined) {
    addRecord(5, 0, [24, 16, 8, 0].map((shift) => (image.entryPoint! >>> shift) & 255));
  }
  addRecord(1, 0, []);
  addRecord(0x55, 0xAAA5, [image.target, image.product, ...image.version.split(".").map(Number), (crc >>> 8) & 255, crc & 255]);
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

function crc16Modbus(bytes: ArrayLike<number>): number {
  let crc = 0xFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xA001 : crc >>> 1;
  }
  return crc;
}

function allSitesMatch(image: VendorImage, profile: Profile): boolean {
  return [...profile.speedSites, ...(profile.blinkerSite ? [profile.blinkerSite] : [])].every((site) => {
    const start = site.address - image.base;
    return start >= 0 && start + site.before.length <= image.data.length &&
      site.before.every((value, index) => image.data[start + index] === value);
  });
}

function diffBytes(before: Uint8Array, after: Uint8Array, base: number): FirmwareChange[] {
  const result: FirmwareChange[] = [];
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) result.push({ address: base + i, before: before[i], after: after[i] });
  return result;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}
