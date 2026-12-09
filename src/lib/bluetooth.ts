import {
  buildGreeting, buildReadRequest, buildSettingsChange, bytesToHex, challengeResponse,
  decodeTelemetry, settingsReadbackMatches, validFrame,
} from './protocol';
import type { CaptureFrame, Telemetry } from './protocol';

export interface TeverunBluetoothCallbacks {
  onFrame: (frame: CaptureFrame) => void;
  onStatus: (status: string) => void;
  onDevice: (device: { name: string; id: string; services: string[]; model: string; confidence: string }) => void;
  onError: (message: string) => void;
}

const ISSC_SERVICE = '49535343-fe7d-4ae5-8fa9-9fafd205e455';
const ISSC_NOTIFY = '49535343-1e4d-4bd9-ba61-23c647249616';
const ISSC_WRITE = '49535343-aca3-481c-91ec-d85e28a60318';
const RN_SERVICE = '0003cdd0-0000-1000-8000-00805f9b0131';
const SNAPSHOT_TYPES = [0x42, 0x43, 0x52, 0x53, 0x71, 0x72];
const pause = (milliseconds: number): Promise<void> => new Promise(resolve => setTimeout(resolve, milliseconds));
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The capture belongs to one browser-selected device and one GATT connection. */
export class TeverunBluetooth {
  private device?: BluetoothDevice;
  private notify?: BluetoothRemoteGATTCharacteristic;
  private write?: BluetoothRemoteGATTCharacteristic;
  private keepAlive?: ReturnType<typeof setInterval>;
  private writeChain: Promise<void> = Promise.resolve();
  private frames: CaptureFrame[] = [];
  private latest = new Map<number, { bytes: Uint8Array; capturedAt: number }>();
  private snapshotAt = 0;
  private snapshotComplete = false;
  private auth = false;
  private ready = false;
  private fault?: string;
  private identityName = '';
  private session = 0;
  private incoming = new Uint8Array(0);
  private callback: TeverunBluetoothCallbacks;
  private writingSettings = false;

  constructor(callbacks: TeverunBluetoothCallbacks) { this.callback = callbacks; }
  get connected(): boolean { return this.ready && Boolean(this.device?.gatt?.connected); }
  get authenticated(): boolean { return this.auth; }
  get capture(): CaptureFrame[] { return this.frames.map(frame => ({ ...frame })); }
  get telemetry(): Telemetry { return decodeTelemetry(this.frames, this.identityName); }

  async connect(): Promise<void> {
    if (!globalThis.navigator?.bluetooth?.requestDevice) throw new Error('Web Bluetooth fehlt. Bitte Chrome oder Edge verwenden.');
    if (this.connected) return;
    this.disconnect(false);
    this.fault = undefined;
    const session = ++this.session;
    try {
      this.callback.onStatus('Bitte den eigenen Teverun in der Bluetooth-Auswahl wählen …');
      const device = await navigator.bluetooth.requestDevice({
        // Names and advertised services vary by firmware; validate UART and frames after selection.
        acceptAllDevices: true,
        // Native discovery matches the entire FFxx prefix, not a known suffix.
        // Web Bluetooth requires each permitted service UUID in advance.
        optionalServices: [ISSC_SERVICE, RN_SERVICE, 'generic_access', ...Array.from({ length: 256 }, (_, index) => `0000${(0xff00 + index).toString(16)}-0000-1000-8000-00805f9b34fb`)],
      });
      if (session !== this.session) return;
      this.device = device;
      device.addEventListener('gattserverdisconnected', () => {
        if (session !== this.session) return;
        this.ready = false; this.auth = false; this.snapshotComplete = false;
        this.clearKeepAlive(); this.callback.onStatus('Verbindung getrennt');
      });
      if (!device.gatt) throw new Error('Gerät stellt keinen GATT-Server bereit');
      this.callback.onStatus('Controller wird verbunden …');
      const server = await device.gatt.connect();
      const services = await server.getPrimaryServices();
      if (session !== this.session) return;
      const service = services.find(item => /^(495353|0000ff)/i.test(item.uuid)) ?? services.find(item => item.uuid.toLowerCase().includes('0003cdd0'));
      if (!service) throw new Error('Kein unterstützter Teverun-UART-Dienst gefunden');
      const chars = await service.getCharacteristics();
      if (service.uuid.toLowerCase().startsWith('495353')) {
        this.notify = chars.find(item => item.uuid.toLowerCase() === ISSC_NOTIFY);
        this.write = chars.find(item => item.uuid.toLowerCase() === ISSC_WRITE);
      } else {
        this.notify = chars.find(item => item.properties.notify);
        this.write = chars.find(item => item.properties.write) ?? chars.find(item => item.properties.writeWithoutResponse);
      }
      if (!this.notify || !this.write) throw new Error('Notify- oder Write-Characteristic fehlt');
      this.notify.addEventListener('characteristicvaluechanged', event => {
        if (session !== this.session) return;
        const value = (event.target as BluetoothRemoteGATTCharacteristic).value;
        if (value) this.receive(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      });
      await this.notify.startNotifications();
      if (session !== this.session) return;
      this.ready = true;
      let name = device.name ?? '';
      try {
        const gap = await server.getPrimaryService('generic_access');
        const nameChar = await gap.getCharacteristic('gap.device_name');
        const value = await nameChar.readValue();
        const gapName = new TextDecoder().decode(value).replace(/\0/g, '').trim();
        if (gapName) name = gapName;
      } catch { /* GAP access is optional. */ }
      if (session !== this.session || !this.connected) return;
      this.identityName = name;
      this.callback.onDevice({ name: name || 'Teverun', id: device.id, services: services.map(item => item.uuid), ...this.modelEvidence(name) });
      this.callback.onStatus('Verbunden; Protokoll-Anmeldung läuft …');
      await this.enqueue(buildGreeting(0));
      await this.enqueue(buildReadRequest(1));
      this.keepAlive = setInterval(() => {
        if (this.connected && !this.writingSettings) void this.enqueue(buildGreeting(0)).catch(error => this.callback.onError(errorMessage(error)));
      }, 6500);
    } catch (error) {
      if (session === this.session) { this.disconnect(false); this.callback.onError(errorMessage(error)); }
      throw error;
    }
  }

  disconnect(announce = true): void {
    this.session++; this.clearKeepAlive(); this.auth = false; this.ready = false;
    this.snapshotComplete = false; this.snapshotAt = 0; this.latest.clear(); this.frames = [];
    this.incoming = new Uint8Array(0); this.writingSettings = false; this.writeChain = Promise.resolve();
    this.identityName = '';
    try { this.device?.gatt?.disconnect(); } catch { /* device may already be gone */ }
    this.device = undefined; this.notify = undefined; this.write = undefined;
    if (announce) this.callback.onStatus('Getrennt');
  }

  async requestSnapshot(): Promise<void> {
    this.requireConnection();
    const session = this.session;
    this.snapshotAt = Date.now(); this.snapshotComplete = false;
    this.callback.onStatus('Rohdaten werden erfasst …');
    await this.enqueue(buildReadRequest(1)); await this.enqueue(buildReadRequest(2));
    for (let attempt = 0; attempt < 20; attempt++) {
      if (session !== this.session || !this.connected) throw new Error('Sicherung durch Verbindungsabbruch beendet');
      if (SNAPSHOT_TYPES.every(type => (this.latest.get(type)?.capturedAt ?? 0) >= this.snapshotAt)) { this.snapshotComplete = true; this.callback.onStatus('Rohdaten-Snapshot erfasst'); return; }
      await pause(150);
    }
    const missing = SNAPSHOT_TYPES.filter(type => (this.latest.get(type)?.capturedAt ?? 0) < this.snapshotAt).map(type => type.toString(16));
    this.callback.onStatus(`Teilsicherung erfasst; Pakettypen ${missing.join(', ')} fehlen`);
  }

  async applySettings(settings: Record<string, number | boolean>): Promise<void> {
    this.requireConnection();
    if (this.writingSettings) throw new Error('Eine Übertragung läuft bereits');
    if (!this.auth) throw new Error('Der Controller hat die Anmeldung noch nicht bestätigt');
    if (settings.stationaryConfirmed !== true) throw new Error('Vor dem Schreiben muss der Stillstand ausdrücklich bestätigt werden');
    if (!this.snapshotComplete || Date.now() - this.snapshotAt > 30_000) throw new Error('Zuerst einen frischen vollständigen Snapshot lesen');
    const source = this.latest.get(0x71), motor = this.latest.get(0x72), battery = this.latest.get(0x52);
    if (!source || !motor || !battery || [source, motor, battery].some(frame => Date.now() - frame.capturedAt > 5000)) throw new Error('Aktuelle Controller- und Telemetriedaten fehlen');
    if (this.latest.has(0x79) || this.latest.has(0x7a) || /tetra/i.test(this.device?.name ?? '')) throw new Error('Viermotor-Plattform erkannt; Schreibprotokoll ist noch nicht verifiziert');
    if (source.bytes[3] < 1 || source.bytes[3] > 5 || !this.telemetry.serial || !this.telemetry.software || !this.telemetry.hardware) throw new Error('Die Controller-Plattform konnte nicht vollständig eingeordnet werden');
    const speed = this.telemetry.speedKmh;
    if (speed === undefined) throw new Error('Geschwindigkeit unbekannt; Schreiben benötigt eine gültige aktuelle Messung und bestätigten Stillstand');
    if (speed > 0.5) throw new Error('Controller meldet Bewegung; Schreiben erst im Stand');
    const change = buildSettingsChange(source.bytes, settings); const session = this.session; this.writingSettings = true;
    try {
      this.callback.onStatus('Änderung wird übertragen; Rücklesung folgt …');
      await this.enqueue(change);
      const sentAt = Date.now();
      await this.enqueue(buildReadRequest(2));
      for (let attempt = 0; attempt < 25; attempt++) {
        if (session !== this.session || !this.connected) throw new Error('Verbindung während der Änderung getrennt');
        const after = this.latest.get(0x71);
        if (after && after.capturedAt > sentAt && settingsReadbackMatches(source.bytes, after.bytes, change)) { this.snapshotComplete = false; this.callback.onStatus('Änderung durch Rücklesung bestätigt'); return; }
        await pause(160);
      }
      this.snapshotComplete = false; throw new Error('Änderung nicht bestätigt. Keine weiteren Schreibversuche.');
    } finally { this.writingSettings = false; }
  }

  private receive(chunk: Uint8Array): void {
    const combined = new Uint8Array(this.incoming.length + chunk.length); combined.set(this.incoming); combined.set(chunk, this.incoming.length); this.incoming = combined;
    while (this.incoming.length >= 20) {
      const sync = this.incoming.indexOf(0x55); if (sync < 0) { this.incoming = new Uint8Array(0); break; }
      if (sync) this.incoming = this.incoming.slice(sync); if (this.incoming.length < 20) break;
      const bytes = this.incoming.slice(0, 20); this.incoming = this.incoming.slice(20);
      const frame: CaptureFrame = { hex: bytesToHex(bytes), capturedAt: Date.now(), direction: 'rx', type: bytes[1].toString(16).padStart(2, '0') }; this.record(frame);
      if (!validFrame(bytes)) continue; this.latest.set(bytes[1], { bytes, capturedAt: frame.capturedAt });
      if (bytes[1] === 0x81) {
        if (bytes[2] === 1) { this.auth = true; this.callback.onStatus('Anmeldung vom Controller bestätigt'); void this.enqueue(buildReadRequest(2)).catch(error => this.callback.onError(errorMessage(error))); }
        else if (bytes[2] === 2) { this.auth = false; this.snapshotComplete = false; void this.enqueue(buildGreeting(0)).catch(error => this.callback.onError(errorMessage(error))); }
        else { const response = challengeResponse(bytes); if (response) void this.enqueue(response).catch(error => this.callback.onError(errorMessage(error))); }
      }
    }
    if (this.incoming.length > 4096) this.incoming = new Uint8Array(0);
  }
  private modelEvidence(name: string): { model: string; confidence: string } {
    const namedModel = name.match(/(?:Fighter[ _-]*(?:Mini[ _-]*(?:Pro|Eco)?|Eleven|Supreme|Pro)|Blade[ _-]*Mini|Tetra|Space|GT)/i)?.[0];
    if (namedModel) return { model: `${namedModel.replace(/[_-]+/g, ' ')} · Kandidat aus Gerätename`, confidence: 'Hinweis aus Name · Modell unbestätigt' };
    if (/^T2/i.test(name)) return { model: 'Teverun T2-Plattform · Modell offen', confidence: 'Plattformhinweis · Modell unbestätigt' };
    if (/^T(DE|AT)/i.test(name)) return { model: 'Teverun T1/eKFV-Plattform · Modell offen', confidence: 'Plattformhinweis · Modell unbestätigt' };
    if (/^(T|XY|BT04)/i.test(name)) return { model: 'Teverun-Kandidat · Modell offen', confidence: 'Schwacher Namenshinweis' };
    return { model: 'Unbekannter Controller', confidence: 'Keine Modellzuordnung' };
  }
  private enqueue(bytes: Uint8Array): Promise<void> {
    const session = this.session;
    const operation = this.writeChain.then(async () => {
      if (session !== this.session) throw new Error('Verbindung wurde ersetzt'); this.requireConnection(); const write = this.write!;
      if (!validFrame(bytes) || bytes[0] !== 0xaa) throw new Error('Ungültiger Befehlsrahmen');
      const buffer = bytes.slice().buffer;
      const action = write.properties.write ? write.writeValueWithResponse(buffer) : write.writeValueWithoutResponse(buffer);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([action, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            const error = new Error('BLE-Schreiben hat das Zeitlimit überschritten');
            if (session === this.session) this.failConnection(error.message);
            reject(error);
          }, 5000);
        })]);
      } finally { if (timeout !== undefined) clearTimeout(timeout); }
      if (session !== this.session) throw new Error('Verbindung wurde während der Übertragung ersetzt'); this.record({ hex: bytesToHex(bytes), capturedAt: Date.now(), direction: 'tx', type: bytes[1].toString(16).padStart(2, '0') });
    }); this.writeChain = operation.catch(() => undefined); return operation;
  }
  private record(frame: CaptureFrame): void { this.frames.push(frame); if (this.frames.length > 4096) this.frames.shift(); this.callback.onFrame(frame); }
  private failConnection(message: string): void {
    this.fault = message; this.session++; this.clearKeepAlive();
    this.ready = false; this.auth = false; this.snapshotComplete = false; this.writingSettings = false;
    this.incoming = new Uint8Array(0);
    try { this.device?.gatt?.disconnect(); } catch { /* a failed GATT link may already be disconnected */ }
    this.device = undefined; this.notify = undefined; this.write = undefined;
    this.callback.onStatus(`${message}. Verbindung beendet; bitte neu verbinden.`);
  }
  private requireConnection(): void {
    if (this.fault) throw new Error(`${this.fault}. Bitte neu verbinden.`);
    if (!this.connected || !this.write) throw new Error('Kein Teverun verbunden');
  }
  private clearKeepAlive(): void { if (this.keepAlive) clearInterval(this.keepAlive); this.keepAlive = undefined; }
}
