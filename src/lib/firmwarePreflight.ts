import type { FirmwareInspection } from './firmware';

const SOURCE_COMMIT = '7be345f8177a90222598c218426ab854bcd57e0c';
export const OTA_PROTOCOL_SOURCE = `https://github.com/Laufbursche42/tr-lb-edition/blob/${SOURCE_COMMIT}/app/src/main/java/com/lb/edition/OtaEngine.java`;

interface DeviceObservation {
  connected: boolean;
  fresh: boolean;
  authenticated: boolean;
  model?: string;
  software?: string;
  hardware?: string;
  speedKmh?: number;
  batteryPercent?: number;
  voltage?: number;
}

export interface FirmwarePreflight {
  schema: 'tev-lab.firmware-preflight.v1';
  /** A report is never a transport authorization. No flash sender is present. */
  canFlash: false;
  protocolSource: string;
  checks: { id: string; label: string; status: 'passed' | 'pending' | 'blocked'; detail: string }[];
  file?: FirmwareInspection;
  observation: DeviceObservation;
}

const hex = (value: number) => `0x${value.toString(16).toUpperCase()}`;

/** Local, read-only evidence report. Deliberately has no BLE writer or unlock override. */
export function firmwarePreflight(file: FirmwareInspection | undefined, observation: DeviceObservation): FirmwarePreflight {
  const live = observation.connected && observation.fresh && observation.authenticated;
  const checks: FirmwarePreflight['checks'] = [
    {
      id: 'integrity', label: 'Datei und Prüfsummen',
      status: file ? file.formatValid ? 'passed' : 'blocked' : 'pending',
      detail: file ? file.formatValid
        ? `HEX-Datensätze und Teverun-CRC16 ${file.metadata?.crc16} gültig. Datei- und Payload-SHA-256 berechnet.`
        : file.reason : 'Öffne eine lokale Teverun-HEX-Datei.',
    },
    {
      id: 'reference', label: 'Bekanntes Original',
      status: file ? file.supported ? 'passed' : 'blocked' : 'pending',
      detail: file?.supported ? `Exaktes Patchprofil ${file.profile}.` : 'Nur die vollständig geprüften Original-Hashes erhalten ein Patchprofil.',
    },
    {
      id: 'address', label: 'Controller-App-Startadresse',
      status: file?.formatValid ? file.base === 0x08007000 ? 'passed' : 'blocked' : 'pending',
      detail: file?.base === undefined ? 'Noch kein geprüfter Adressbereich.'
        : `${hex(file.base)}${file.metadata ? ` bis ${hex(file.metadata.endAddress)}` : ''}. Erwarteter IVCU-App-Start: 0x08007000; die verfügbare Flashgröße ist damit noch nicht bestätigt.`,
    },
    {
      id: 'connection', label: 'Aktuelle BLE-Beobachtung', status: live ? 'passed' : 'pending',
      detail: live ? 'Verbunden, authentifiziert und Daten empfangen.' : 'Eine aktuelle, authentifizierte Geräteverbindung fehlt.',
    },
    {
      id: 'target', label: 'Zielgerät und Versionsfreigabe', status: 'blocked',
      detail: `Dateiversion ${file?.version ?? '—'}; Geräteversion ${observation.software ?? '—'}; Hardware ${observation.hardware ?? '—'}. ${file?.metadata ? `Trailer-Ziel ${hex(file.metadata.target)}, Produkt ${hex(file.metadata.product)}. ` : ''}Eine geprüfte Zuordnung zum eingebauten Controller und eine Freigabe dieses Versionswechsels fehlen.`,
    },
    {
      id: 'stationary', label: 'Stillstand während der Übertragung', status: 'blocked',
      detail: live && observation.speedKmh !== undefined
        ? `${observation.speedKmh.toFixed(1)} km/h zuletzt gemeldet. Ein einzelner Telemetriewert ersetzt keine durchgehend geprüfte Stillstandsfreigabe.`
        : 'Aktuell bestätigter Stillstand fehlt. Unbekannte Geschwindigkeit zählt nicht als Stillstand.',
    },
    {
      id: 'power', label: 'Stromversorgung und Recovery', status: 'blocked',
      detail: `${live ? `Zuletzt gemeldet: ${observation.batteryPercent ?? '—'} % / ${observation.voltage ?? '—'} V. ` : ''}Eine bestätigte Mindestversorgung für diesen Controller und ein verifizierter Wiederherstellungsweg fehlen.`,
    },
    {
      id: 'transport', label: 'Browser-OTA und Rückprüfung', status: 'blocked',
      detail: 'Der native Referenzclient nutzt ein separates BB/CC-Bootloaderprotokoll. Übertragung, Abbruchbehandlung und Rückprüfung sind für diese Website und dein Gerät noch nicht qualifiziert. Es wird kein Erase- oder Flashbefehl gesendet.',
    },
  ];
  return { schema: 'tev-lab.firmware-preflight.v1', canFlash: false, protocolSource: OTA_PROTOCOL_SOURCE, checks, file, observation: { ...observation } };
}
