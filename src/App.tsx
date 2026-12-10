import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  Battery,
  Bluetooth,
  Check,
  ChevronRight,
  CircleHelp,
  Code2,
  Cpu,
  Download,
  FileCode2,
  FileSearch,
  FlaskConical,
  Gauge,
  GitCompareArrows,
  Github,
  Layers,
  Menu,
  PlugZap,
  Radio,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { TeverunBluetooth } from "./lib/bluetooth";
import {
  createDemoFrames,
  decodeTelemetry,
  hexToBytes,
  validFrame,
} from "./lib/protocol";
import type { CaptureFrame } from "./lib/protocol";
import { analyzeDump, compareDumps } from "./lib/analyzer";
import type { DumpAnalysis } from "./lib/analyzer";
import { inspectFirmware, patchFirmware } from "./lib/firmware";
import type { FirmwareInspection } from "./lib/firmware";
import { firmwarePreflight, OTA_PROTOCOL_SOURCE } from "./lib/firmwarePreflight";
import { BleMonitorSession, monitorReportJson } from "./lib/ble-monitor";
import type { MonitorSummary } from "./lib/ble-monitor";

type View =
  | "cockpit"
  | "profiles"
  | "battery"
  | "analysis"
  | "firmware"
  | "sessions"
  | "help";
type Device = {
  name: string;
  id: string;
  services: string[];
  model: string;
  confidence: string;
};
type Profile = {
  limit: number;
  regen: number;
  frontStart: number;
  rearStart: number;
  frontCurrent: number;
  rearCurrent: number;
};
const nav = [
  { id: "cockpit", label: "Cockpit", icon: Gauge },
  { id: "profiles", label: "Fahrprofile", icon: SlidersHorizontal },
  { id: "battery", label: "Batterie", icon: Battery },
  { id: "analysis", label: "Dump-Analyse", icon: FileSearch },
  { id: "firmware", label: "Firmware", icon: Cpu },
  { id: "sessions", label: "Aufzeichnungen", icon: Layers },
] as const;
const defaults: Profile[] = Array.from({ length: 3 }, (_, i) => ({
  limit: (i + 1) * 20,
  regen: 2,
  frontStart: 2,
  rearStart: 2,
  frontCurrent: 50,
  rearCurrent: 50,
}));
function loadDraft() {
  try {
    const value = JSON.parse(localStorage.getItem("tev-draft") || "null");
    return Array.isArray(value) &&
      (value.length === 3 || value.length === 5) &&
      value.slice(0, 3).every((p) =>
        Object.keys(defaults[0]).every(
          (k) =>
            typeof p[k] === "number" &&
            Number.isFinite(p[k]) &&
            Number.isInteger(p[k]) &&
            p[k] >= 0 &&
            p[k] <=
              (["regen", "frontStart", "rearStart"].includes(k) ? 5 : 100),
        ),
      )
      ? (value.slice(0, 3) as Profile[])
      : defaults;
  } catch {
    return defaults;
  }
}
function download(
  name: string,
  content: string | Uint8Array,
  type = "application/json",
) {
  const blob = new Blob(
    [typeof content === "string" ? content : new Uint8Array(content).buffer],
    { type },
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const display = (value: number | undefined, digits = 0) =>
  value === undefined
    ? "—"
    : value.toLocaleString("de-DE", {
        maximumFractionDigits: digits,
        minimumFractionDigits: digits,
      });
function ScooterArt() {
  return (
    <img
      className="scooter-art"
      src="./images/teverun-fighter-mini.png"
      alt="Teverun Fighter Mini"
    />
  );
}
function Card({
  title,
  eyebrow,
  children,
  action,
  className = "",
}: {
  title?: string;
  eyebrow?: string;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || eyebrow) && (
        <div className="card-head">
          <div>
            {eyebrow && <span className="eyebrow">{eyebrow}</span>}
            {title && <h2>{title}</h2>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
function Badge({
  children,
  live = false,
}: {
  children: ReactNode;
  live?: boolean;
}) {
  return (
    <span className={`badge ${live ? "live" : ""}`}>
      <i />
      {children}
    </span>
  );
}
function Empty({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="empty">
      <span>{icon}</span>
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}
function Trend({
  values,
  label,
  unit = "",
}: {
  values: number[];
  label: string;
  unit?: string;
}) {
  const max = Math.max(1, ...values);
  const points = values
    .map(
      (v, i) =>
        `${10 + (i / Math.max(1, values.length - 1)) * 680},${115 - (v / max) * 94}`,
    )
    .join(" ");
  return (
    <div
      className="trend"
      role="img"
      aria-label={`${label}: ${values.length} Messpunkte ${unit}`}
    >
      <svg viewBox="0 0 700 145">
        <defs>
          <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#7e8c59" stopOpacity=".22" />
            <stop offset="1" stopColor="#7e8c59" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[24, 69, 115].map((y) => (
          <line
            key={y}
            x1="10"
            y1={y}
            x2="690"
            y2={y}
            stroke="#e2e2d8"
            strokeDasharray="3 5"
          />
        ))}
        {values.length > 1 && (
          <>
            <polygon points={`10,125 ${points} 690,125`} fill="url(#area)" />
            <polyline
              points={points}
              stroke="#68774b"
              strokeWidth="2.5"
              fill="none"
              strokeLinejoin="round"
            />
          </>
        )}
        <text x="10" y="142">
          {values.length ? "Beginn der Aufnahme" : "Warte auf Telemetrie"}
        </text>
        <text x="690" y="142" textAnchor="end">
          {values.length ? "Jetzt" : "—"}
        </text>
      </svg>
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<View>("cockpit");
  const [mobile, setMobile] = useState(false);
  const [frames, setFrames] = useState<CaptureFrame[]>([]);
  const [demo, setDemo] = useState(false);
  const [offline, setOffline] = useState(false);
  const [device, setDevice] = useState<Device>();
  const [status, setStatus] = useState("Nicht verbunden");
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState("");
  const [profiles, setProfiles] = useState<Profile[]>(loadDraft);
  const [gear, setGear] = useState(1);
  const [confirm, setConfirm] = useState(false);
  const [stationaryConfirmed, setStationaryConfirmed] = useState(false);
  const [writeBusy, setWriteBusy] = useState(false);
  const [dump, setDump] = useState<DumpAnalysis>();
  const [dumpBytes, setDumpBytes] = useState<Uint8Array>();
  const [loading, setLoading] = useState(false);
  const [diff, setDiff] = useState<ReturnType<typeof compareDumps>>();
  const [compareName, setCompareName] = useState("");
  const [firmware, setFirmware] = useState<{
    file: File;
    bytes: Uint8Array;
    inspection: FirmwareInspection;
  }>();
  const [patches, setPatches] = useState<string[]>([]);
  const [patchReport, setPatchReport] = useState("");
  const [packetFilter, setPacketFilter] = useState("");
  const [history, setHistory] = useState<number[]>([]);
  const [lastRx, setLastRx] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [monitorActive, setMonitorActive] = useState(false);
  const [monitorSummary, setMonitorSummary] = useState<MonitorSummary>();
  const [monitorRevision, setMonitorRevision] = useState(0);
  const monitorActiveRef = useRef(false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const bt = useRef<TeverunBluetooth | null>(null);
  const monitor = useRef<BleMonitorSession | null>(null);
  const telemetry = useMemo(() => decodeTelemetry(frames, device?.name), [frames, device?.name]);
  function finishMonitor() {
    if (!monitor.current) return;
    const summary = monitor.current.summary();
    monitorActiveRef.current = false;
    setMonitorActive(false);
    setMonitorSummary(summary);
    setMonitorRevision((revision) => revision + 1);
  }
  function startMonitor() {
    if (!connected || demo || offline) {
      setNotice("Der BLE-Testmodus benötigt eine aktive Live-Verbindung.");
      return;
    }
    monitor.current = new BleMonitorSession(Date.now(), frames, device?.name ?? "");
    monitorActiveRef.current = true;
    setMonitorSummary(undefined);
    setMonitorActive(true);
    setMonitorRevision((revision) => revision + 1);
    setNotice("BLE-Test läuft. Bedienungen können den Scooter beeinflussen; sichere ihn gegen Wegrollen.");
  }
  const fresh = connected && now - lastRx < 8000;
  const mode = demo
    ? "Demositzung"
    : offline
      ? "Importierte Sitzung"
      : fresh
        ? "Live verbunden"
        : connected
          ? "Warte auf Daten"
          : "Offline";
  useEffect(() => {
    bt.current = new TeverunBluetooth({
      onFrame: (f) => {
        setFrames((prev) => [...prev.slice(-19999), f]);
        if (f.direction === "rx") setLastRx(Date.now());
        if (monitor.current && monitorActiveRef.current) {
          monitor.current.add(f);
          setMonitorRevision((revision) => revision + 1);
        }
      },
      onStatus: (s) => {
        setStatus(s);
        setConnected(bt.current?.connected ?? false);
        if (monitorActiveRef.current && !bt.current?.connected) finishMonitor();
      },
      onDevice: setDevice,
      onError: setNotice,
    });
    const timer = setInterval(() => {
      setConnected(bt.current?.connected ?? false);
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
      bt.current?.disconnect();
    };
  }, []);
  useEffect(() => {
    if (telemetry.speedKmh !== undefined)
      setHistory((prev) => [...prev.slice(-119), telemetry.speedKmh!]);
  }, [telemetry.speedKmh, frames.length]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 8500);
    return () => clearTimeout(timer);
  }, [notice]);
  function go(id: View) {
    setView(id);
    setMobile(false);
  }
  async function connect() {
    if (bt.current?.connected) {
      bt.current.disconnect();
      setConnected(false);
      setFrames([]);
      setDevice(undefined);
      setHistory([]);
      setLastRx(0);
      setStationaryConfirmed(false);
      setConfirm(false);
      return;
    }
    setConnecting(true);
    setDemo(false);
    setOffline(false);
    setFrames([]);
    setDevice(undefined);
    setHistory([]);
    setLastRx(0);
    setNotice("");
    setStationaryConfirmed(false);
    setConfirm(false);
    try {
      await bt.current?.connect();
      setConnected(bt.current?.connected ?? false);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setConnecting(false);
    }
  }
  function startDemo() {
    bt.current?.disconnect();
    setConnected(false);
    setDemo(true);
    setOffline(false);
    setFrames(createDemoFrames());
    setHistory([
      0, 3, 6, 8, 7, 10, 12, 15, 18, 17, 19, 21, 19, 22, 22, 20, 18, 21, 23, 22,
      24, 24,
    ]);
    setDevice({
      name: "Fighter Mini · Beispieldaten",
      id: "demo",
      services: [],
      model: "Fighter Mini (Demo)",
      confidence: "Simulierte Sitzung · keine Geräteverbindung",
    });
    setNotice(
      "Demositzung geladen. Alle angezeigten Werte sind Beispieldaten.",
    );
  }
  function clearSession() {
    bt.current?.disconnect();
    setFrames([]);
    setDemo(false);
    setOffline(false);
    setDevice(undefined);
    setConnected(false);
    setHistory([]);
    setStatus("Nicht verbunden");
  }
  async function importDump(file?: File) {
    if (!file) return;
    if (file.size > 32 * 1024 * 1024) {
      setNotice("Bitte wähle eine Datei bis 32 MB.");
      return;
    }
    setLoading(true);
    setDiff(undefined);
    try {
      const result = await analyzeDump(file);
      setDump(result);
      setDumpBytes(new Uint8Array(await file.arrayBuffer()));
      setView("analysis");
    } catch (e) {
      setNotice(`Analyse fehlgeschlagen: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }
  function exportSession(csv = false) {
    if (!frames.length) {
      setNotice(
        "Noch keine Pakete aufgenommen. Verbinde ein Gerät oder öffne die Demo.",
      );
      return;
    }
    if (csv) {
      download(
        "tev-lab-pakete.csv",
        "timestamp,direction,type,hex\n" +
          frames
            .map(
              (f) =>
                `${new Date(f.capturedAt).toISOString()},${f.direction},${f.hex.slice(2, 4)},${f.hex}`,
            )
            .join("\n"),
        "text/csv",
      );
    } else
      download(
        `tev-lab-${demo ? "demo-" : ""}${Date.now()}.json`,
        JSON.stringify(
          {
            schema: "tev-lab.capture.v1",
            source: demo ? "demo" : offline ? "import" : "bluetooth",
            capturedAt: Date.now(),
            deviceName: device?.name ?? "",
            complete: false,
            note: "Rohpakete; kein vollständiges Firmware- oder Recovery-Backup.",
            frames,
          },
          null,
          2,
        ),
      );
  }
  async function compare(file?: File) {
    if (!file || !dumpBytes) return;
    if (file.size > 32 * 1024 * 1024) {
      setNotice("Vergleichsdatei darf maximal 32 MB groß sein.");
      return;
    }
    setDiff(compareDumps(dumpBytes, new Uint8Array(await file.arrayBuffer())));
    setCompareName(file.name);
  }
  async function openFirmware(file?: File) {
    if (!file) return;
    if (file.size > 32 * 1024 * 1024) {
      setNotice("Firmware-Datei zu groß (maximal 32 MB).");
      return;
    }
    setLoading(true);
    setPatches([]);
    setPatchReport("");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      setFirmware({
        file,
        bytes,
        inspection: await inspectFirmware(bytes, file.name),
      });
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  async function patch() {
    if (!firmware) return;
    setLoading(true);
    try {
      const result = await patchFirmware(firmware.bytes, patches);
      download(
        firmware.file.name.replace(/\.[^.]+$/, "") + "-tev-lab.hex",
        result.bytes,
        "text/plain",
      );
      setPatchReport(
        `${result.changes.length} Bytes geändert · ${result.profile} · SHA-256 ${result.sha256}`,
      );
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  const p = profiles[gear - 1];
  const observedProfile = telemetry.profiles?.find(profile => profile.displayGear === gear);
  const validCount = frames.filter((f) => {
    try {
      return validFrame(hexToBytes(f.hex));
    } catch {
      return false;
    }
  }).length;
  const cells = telemetry.cellsMv ?? [];
  const minCell = cells.length ? Math.min(...cells) : undefined;
  const maxCell = cells.length ? Math.max(...cells) : undefined;
  const hasTelemetry = demo || offline || fresh;
  const values = hasTelemetry ? telemetry : {};
  const otaPreflight = firmwarePreflight(firmware?.inspection, {
    connected,
    fresh,
    authenticated: bt.current?.authenticated ?? false,
    model: device?.model,
    software: telemetry.software,
    hardware: telemetry.hardware,
    speedKmh: telemetry.speedKmh,
    batteryPercent: telemetry.batteryPercent,
    voltage: telemetry.voltage,
  });
  function exportOtaPreflight() {
    download(
      "tev-lab-firmware-preflight.json",
      JSON.stringify({ ...otaPreflight, generatedAt: new Date().toISOString(), deviceName: device?.name ?? "" }, null, 2),
      "application/json",
    );
  }
  const pages: Record<View, { title: string; sub: string }> = {
    cockpit: {
      title: "Dein Scooter. Im Detail.",
      sub: "Verbinden, verstehen, abstimmen. Deine Werkstatt im Browser.",
    },
    profiles: {
      title: "Dein Setup. Dein Fahrgefühl.",
      sub: "Drei eKFV-Fahrstufen, ein übersichtlicher Editor. Änderungen bleiben zunächst als Entwurf.",
    },
    battery: {
      title: "Jede Zelle zählt.",
      sub: "Batteriestatus und Zellbalance aus den tatsächlich empfangenen BMS-Daten.",
    },
    analysis: {
      title: "Aus Bytes werden Einblicke.",
      sub: "Dumps, Firmware und Bluetooth-Logs lokal untersuchen und vergleichen.",
    },
    firmware: {
      title: "Verstehen, bevor du änderst.",
      sub: "Firmware prüfen und bekannte Referenzimages gezielt als Datei patchen.",
    },
    sessions: {
      title: "Alles im Blick. Alles gesichert.",
      sub: "Rohpakete nachverfolgen und deine Sitzung für eine spätere Analyse exportieren.",
    },
    help: {
      title: "Deine Werkstatt, erklärt.",
      sub: "Verbindung, unterstützte Funktionen und die Quellen hinter TEV LAB.",
    },
  };
  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobile ? "open" : ""}`}>
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            go("cockpit");
          }}
        >
          <span className="brand-icon">
            <Zap size={23} fill="currentColor" />
          </span>
          <span>
            TEV<span className="brand-light">LAB</span>
            <small>THE TEVERUN WORKSHOP</small>
          </span>
        </a>
        <div className="nav-label">
          WORKSPACE <span>01</span>
        </div>
        <nav aria-label="Hauptnavigation">
          {nav.map((n) => (
            <button
              key={n.id}
              className={view === n.id ? "active" : ""}
              onClick={() => go(n.id)}
            >
              <n.icon size={19} />
              {n.label}
              {n.id === "analysis" && <span className="nav-new">LAB</span>}
              {view === n.id && <i />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="local-note">
            <ShieldCheck size={20} />
            <div>
              <strong>Lokal. Privat. Direkt.</strong>
              <p>Deine Daten bleiben bei dir.</p>
            </div>
          </div>
          <button
            className={view === "help" ? "help-link active" : "help-link"}
            onClick={() => go("help")}
          >
            <CircleHelp size={18} />
            Hilfe & Kompatibilität
            <ChevronRight size={14} />
          </button>
          <a
            className="source-link"
            href="https://github.com/oxem-S/teverun-lab"
            target="_blank"
            rel="noreferrer"
          >
            <Github size={16} />
            GitHub<span>v1.0</span>
          </a>
        </div>
      </aside>
      <div className="main-wrap">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="mobile-menu icon-button"
              aria-label="Menü öffnen"
              onClick={() => setMobile(!mobile)}
            >
              <Menu size={22} />
            </button>
            <span>Workspace</span>
            <ChevronRight size={14} />
            <strong>{nav.find((n) => n.id === view)?.label ?? "Hilfe"}</strong>
          </div>
          <div className="top-actions">
            <Badge live={fresh}>{mode}</Badge>
            <button
              className="button dark connect-button"
              onClick={connect}
              disabled={connecting}
            >
              <Bluetooth size={16} />
              {connecting
                ? "Verbinde …"
                : connected
                  ? "Trennen"
                  : "Scooter verbinden"}
            </button>
          </div>
        </header>
        <main>
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                <span className="tiny-line" /> TEVERUN / PERSONAL WORKSHOP
              </div>
              <h1>{pages[view].title}</h1>
              <p>{pages[view].sub}</p>
            </div>
            <span className="page-index">
              0{Object.keys(pages).indexOf(view) + 1} <span>/ 07</span>
            </span>
          </div>
          {(demo || offline) && (
            <div className="session-banner">
              <FlaskConical size={17} />
              <span>
                {demo
                  ? "Demositzung · Die angezeigten Daten sind simuliert."
                  : "Importierte Sitzung · Historische Daten aus einer Datei."}
              </span>
              <button onClick={clearSession}>
                Sitzung schließen <X size={14} />
              </button>
            </div>
          )}
          {view === "cockpit" && (
            <>
              <section className="hero">
                <div className="hero-info">
                  <Badge live={fresh}>
                    {device
                      ? demo
                        ? "DEMO / FIGHTER SERIES"
                        : "GERÄT ERKANNT"
                      : "BEREIT, WENN DU ES BIST"}
                  </Badge>
                  <h2>
                    {device ? (
                      device.model
                    ) : (
                      <>
                        Dein Teverun.
                        <br />
                        Eine neue Perspektive.
                      </>
                    )}
                  </h2>
                  <p>
                    {device
                      ? device.confidence
                      : "Entdecke, was in deinem Scooter steckt. Starte eine Bluetooth-Verbindung oder sieh dich in der Demo um."}
                  </p>
                  <div className="hero-actions">
                    <button
                      className="button sand"
                      onClick={device ? () => go("sessions") : connect}
                    >
                      {device ? "Gerätedaten ansehen" : "Jetzt verbinden"}
                      <ArrowRight size={16} />
                    </button>
                    {!device && (
                      <button className="hero-demo" onClick={startDemo}>
                        Demo entdecken <ChevronRight size={15} />
                      </button>
                    )}
                  </div>
                  <div className="hero-foot">
                    <Radio size={13} />
                    <span>{device?.name ?? "Bluetooth LE"}</span>
                    <i />
                    <span>
                      {device
                        ? `${frames.length} Pakete erfasst`
                        : "Kein Account nötig"}
                    </span>
                  </div>
                </div>
                <ScooterArt />
                <span className="hero-art-caption">
                  ENGINEERED FOR CURIOSITY. <span>FIG. 001</span>
                </span>
              </section>
              <div className="metrics">
                <div className="metric">
                  <div>
                    <Gauge size={17} />
                    <span>Geschwindigkeit</span>
                  </div>
                  <strong>
                    {display(values.speedKmh, 1)}
                    <small>km/h</small>
                  </strong>
                  <p>
                    {hasTelemetry
                      ? "Aus Controllerdaten berechnet"
                      : "Warte auf Controllerdaten"}
                  </p>
                </div>
                <div className="metric">
                  <div>
                    <Battery size={17} />
                    <span>Batteriestand</span>
                  </div>
                  <strong>
                    {display(values.batteryPercent)}
                    <small>%</small>
                  </strong>
                  <p>
                    {values.voltage !== undefined
                      ? `${display(values.voltage, 1)} V Packspannung`
                      : "BMS-Daten ausstehend"}
                  </p>
                </div>
                <div className="metric">
                  <div>
                    <Settings2 size={17} />
                    <span>Aktive Fahrstufe</span>
                  </div>
                  <strong>
                    {display(values.displayGear)}
                    <small>/ 3</small>
                  </strong>
                  <p>
                    {values.rearEnabled === undefined
                      ? "Noch keine Motorinformationen"
                      : `${values.dualMotor ? "Dualmotor gemeldet" : "Einzelmotor gemeldet"} · Heck ${values.rearEnabled ? "an" : "aus"}`}
                  </p>
                </div>
                <div className="metric">
                  <div>
                    <Activity size={17} />
                    <span>Batterietemperatur</span>
                  </div>
                  <strong>
                    {display(values.temperature)}
                    <small>°C</small>
                  </strong>
                  <p>
                    {hasTelemetry
                      ? "Höchster gültiger BMS-Sensorwert"
                      : "Warte auf BMS-Sensordaten"}
                  </p>
                </div>
              </div>
              <div className="dashboard-grid">
                <Card
                  title="Deine Fahrt in Zahlen"
                  eyebrow="TELEMETRIE"
                  action={
                    <span className="chart-key">
                      <i />
                      Geschwindigkeit
                    </span>
                  }
                >
                  <Trend
                    values={hasTelemetry ? history : []}
                    label="Geschwindigkeitsverlauf"
                    unit="km/h"
                  />
                  <div className="chart-footer">
                    <span>
                      <span className="status-dot" />
                      {demo
                        ? "Beispielverlauf"
                        : offline
                          ? "Importierte Daten"
                          : fresh
                            ? "Datenempfang aktiv"
                            : "Noch keine Messwerte"}
                    </span>
                    <button
                      className="text-button"
                      onClick={() => go("sessions")}
                    >
                      Aufzeichnung öffnen <ArrowRight size={14} />
                    </button>
                  </div>
                </Card>
                <Card
                  title="Ein guter Ausgangspunkt"
                  eyebrow="DEIN NÄCHSTER SCHRITT"
                  className="quick-card"
                >
                  <button className="quick-row" onClick={() => go("profiles")}>
                    <span className="quick-icon">
                      <SlidersHorizontal size={20} />
                    </span>
                    <span>
                      <strong>Fahrprofile abstimmen</strong>
                      <small>Entwürfe für deine drei eKFV-Fahrstufen</small>
                    </span>
                    <ArrowRight size={17} />
                  </button>
                  <button className="quick-row" onClick={() => go("analysis")}>
                    <span className="quick-icon">
                      <FileSearch size={20} />
                    </span>
                    <span>
                      <strong>Einen Dump analysieren</strong>
                      <small>Datei öffnen. Details entdecken.</small>
                    </span>
                    <ArrowRight size={17} />
                  </button>
                  <button className="quick-row" onClick={() => go("battery")}>
                    <span className="quick-icon">
                      <Battery size={20} />
                    </span>
                    <span>
                      <strong>Batterie kennenlernen</strong>
                      <small>Zellspannungen und Balance prüfen</small>
                    </span>
                    <ArrowRight size={17} />
                  </button>
                </Card>
              </div>
              <Card
                title="Fighter Series"
                eyebrow="THE TEVERUN RANGE"
                className="model-gallery"
              >
                <div className="model-cards">
                  <div className="model-card">
                    <div className="model-photo mini">
                      <img
                        src="./images/teverun-fighter-mini.png"
                        alt="Teverun Fighter Mini"
                        loading="lazy"
                      />
                    </div>
                    <div className="model-info">
                      <span>
                        FIGHTER SERIES <i>01</i>
                      </span>
                      <h3>Fighter Mini</h3>
                      <p>Kompaktes Chassis. Große Möglichkeiten.</p>
                    </div>
                  </div>
                  <div className="model-card">
                    <div className="model-photo supreme">
                      <img
                        src="./images/teverun-fighter-supreme.png"
                        alt="Teverun Fighter Supreme"
                        loading="lazy"
                      />
                    </div>
                    <div className="model-info">
                      <span>
                        FIGHTER SERIES <i>02</i>
                      </span>
                      <h3>Fighter Supreme</h3>
                      <p>Mehr Chassis. Mehr zu entdecken.</p>
                    </div>
                  </div>
                </div>
                <div className="gallery-note">
                  <ShieldCheck size={15} />
                  Modellbeispiele. Die Geräteerkennung basiert auf den
                  empfangenen Daten.
                </div>
              </Card>
              <div className="bottom-note">
                <span>
                  <ShieldCheck size={16} />
                  Deine Werkstatt arbeitet lokal. Dumps werden nicht
                  hochgeladen.
                </span>
                <button className="text-button" onClick={() => go("help")}>
                  So funktioniert’s <ArrowRight size={14} />
                </button>
              </div>
            </>
          )}
          {view === "profiles" && (
            <>
              <div className="info-strip">
                <ShieldCheck size={18} />
                <p>
                  <strong>Entwurf auf diesem Browser.</strong> Die Werte unten
                  sind dein lokaler Entwurf. Zum Übertragen sind eine bestätigte
                  Protokollvariante, aktuelle Gerätedaten und eine Bestätigung
                  erforderlich.
                </p>
              </div>
              <div
                className="profile-tabs"
                role="tablist"
                aria-label="Fahrstufe"
              >
                {profiles.map((_, i) => (
                  <button
                    key={i}
                    role="tab"
                    aria-selected={gear === i + 1}
                    onClick={() => setGear(i + 1)}
                    className={gear === i + 1 ? "active" : ""}
                  >
                    <small>FAHRSTUFE</small>
                    <strong>0{i + 1}</strong>
                    <span>
                      {i === 0
                        ? "Sanft starten"
                        : i === 2
                          ? "Volles Profil"
                          : "Deine Abstimmung"}
                    </span>
                  </button>
                ))}
              </div>
              <div className="two-columns">
                <Card
                  title={`Fahrstufe ${gear} abstimmen`}
                  eyebrow="LOKALER ENTWURF"
                  action={<Badge>Entwurf</Badge>}
                >
                  {(
                    [
                      {
                        key: "limit",
                        label: "Limit · Rohwert",
                        min: 0,
                        max: 100,
                        note: "Die Einheit hängt von der Firmware ab; kein zugesicherter km/h-Wert.",
                      },
                      {
                        key: "regen",
                        label: "EABS / Rekuperationsstufe",
                        min: 0,
                        max: 5,
                      },
                      {
                        key: "frontStart",
                        label: "Anfahrstufe · vorne",
                        min: 0,
                        max: 5,
                      },
                      {
                        key: "rearStart",
                        label: "Anfahrstufe · hinten",
                        min: 0,
                        max: 5,
                      },
                      {
                        key: "frontCurrent",
                        label: "Stromlimit · vorne (Rohwert)",
                        min: 0,
                        max: 100,
                      },
                      {
                        key: "rearCurrent",
                        label: "Stromlimit · hinten (Rohwert)",
                        min: 0,
                        max: 100,
                      },
                    ] as const
                  ).map((field) => (
                    <label className="range-field" key={field.key}>
                      <span>
                        {field.label}
                        <output>{p[field.key]}</output>
                      </span>
                      <input
                        type="range"
                        min={field.min}
                        max={field.max}
                        value={p[field.key]}
                        onChange={(e) =>
                          setProfiles((prev) =>
                            prev.map((item, i) =>
                              i === gear - 1
                                ? {
                                    ...item,
                                    [field.key]: Number(e.target.value),
                                  }
                                : item,
                            ),
                          )
                        }
                      />
                      {"note" in field && <small>{field.note}</small>}
                    </label>
                  ))}
                  <div className="button-row">
                    <button
                      className="button dark"
                      onClick={() => {
                        try {
                          localStorage.setItem(
                            "tev-draft",
                            JSON.stringify(profiles),
                          );
                          setNotice(
                            "Alle drei eKFV-Fahrstufen als lokaler Entwurf gespeichert.",
                          );
                        } catch {
                          setNotice(
                            "Browser-Speicher nicht verfügbar. Exportiere den Entwurf als Datei.",
                          );
                        }
                      }}
                    >
                      <Save size={16} />
                      Entwurf speichern
                    </button>
                    <button
                      className="button"
                      onClick={() =>
                        download(
                          "tev-lab-fahrprofile.json",
                          JSON.stringify(
                            {
                              schema: "tev-lab.draft.v1",
                              profiles,
                              note: "Lokaler Entwurf; keine ausgelesene Gerätekonfiguration.",
                            },
                            null,
                            2,
                          ),
                        )
                      }
                    >
                      <Download size={16} />
                      Exportieren
                    </button>
                  </div>
                </Card>
                <div>
                  <Card title="Vom Entwurf zum Gerät" eyebrow="ÜBERTRAGUNG">
                    <div className="check-list">
                      <p>
                        <span className={connected ? "checked" : ""}>
                          {connected ? <Check size={14} /> : "1"}
                        </span>
                        Bluetooth-Verbindung herstellen
                      </p>
                      <p>
                        <span
                          className={bt.current?.authenticated ? "checked" : ""}
                        >
                          {bt.current?.authenticated ? (
                            <Check size={14} />
                          ) : (
                            "2"
                          )}
                        </span>
                        Protokoll & Authentifizierung prüfen
                      </p>
                      <p>
                        <span className={observedProfile ? "checked" : ""}>{observedProfile ? <Check size={14} /> : "3"}</span>
                        {observedProfile ? `Fahrstufe ${gear} ausgelesen` : `Fahrstufe ${gear} am Display wählen und auslesen`}
                      </p>
                      <p>
                        <span>4</span>Änderung bestätigen und zurücklesen
                      </p>
                    </div>
                    <button className="button full" disabled={!connected || demo || offline} onClick={async () => {
                      try { await bt.current?.requestSnapshot(); setNotice("Snapshot angefordert. Beobachtete Werte werden automatisch angezeigt."); }
                      catch (e) { setNotice((e as Error).message); }
                    }}><RefreshCw size={15} />Gerät jetzt auslesen</button>
                    <button
                      className="button dark full"
                      disabled={!connected || demo || offline || !observedProfile || telemetry.displayGear !== gear}
                      onClick={() => { setStationaryConfirmed(false); setConfirm(true); }}
                    >
                      <PlugZap size={16} />
                      Fahrstufe {gear} übertragen
                    </button>
                    <p className="muted small">
                      Nur die aktuell am Scooter aktive Fahrstufe kann geändert werden. Die übrigen Profile und unbekannte Register bleiben unverändert.
                    </p>
                  </Card>
                  <Card title={`Ausgelesene Fahrstufe ${gear}`} eyebrow="BEOBACHTETE GERÄTEWERTE">
                    <dl className="data-list">
                      <dt>Profil erfasst</dt><dd>{observedProfile ? `Stufe ${gear}` : "Noch nicht erfasst"}</dd>
                      <dt>Controllerindex</dt><dd>{display(observedProfile?.gear)}</dd>
                      <dt>Limit · Rohwert</dt><dd>{display(observedProfile?.speedLimit)}</dd>
                      <dt>EABS / vorne / hinten</dt><dd>{observedProfile ? `${observedProfile.eabsLevel} / ${observedProfile.frontStartLevel} / ${observedProfile.rearStartLevel}` : "—"}</dd>
                      <dt>Strom · vorn / hinten</dt><dd>{observedProfile ? `${observedProfile.frontCurrent} / ${observedProfile.rearCurrent}` : "—"}</dd>
                    </dl>
                    {observedProfile && <button className="button" onClick={() => setProfiles(prev => prev.map((item, index) => index === gear - 1 ? {
                      limit: observedProfile.speedLimit, regen: observedProfile.eabsLevel, frontStart: observedProfile.frontStartLevel,
                      rearStart: observedProfile.rearStartLevel, frontCurrent: observedProfile.frontCurrent, rearCurrent: observedProfile.rearCurrent,
                    } : item))}>Gerätewerte in Entwurf übernehmen</button>}
                    <p className="muted small">Hier erscheinen ausschließlich empfangene Werte. Fehlende Fahrstufen werden nicht aus Vorgabewerten ergänzt.</p>
                  </Card>
                  <div className="tip">
                    <span className="eyebrow">GUT ZU WISSEN</span>
                    <h3>Jede Stufe hat ihr eigenes Profil.</h3>
                    <p>
                      Viele Controller senden nur die aktuell gewählte
                      Fahrstufe. Wechsle die Stufen am Display bei stehendem
                      Scooter, um sie einzeln zu erfassen.
                    </p>
                    <button
                      className="text-button"
                      onClick={() => {
                        setProfiles((prev) =>
                          prev.map((item) => ({ ...item, limit: p.limit })),
                        );
                        setNotice(
                          "Limit in alle drei lokalen Entwürfe übernommen.",
                        );
                      }}
                    >
                      Limit auf alle Stufen kopieren <ArrowRight size={14} />
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
          {view === "battery" && (
            <>
              <div className="metrics three">
                <div className="metric">
                  <div>
                    <Battery size={18} />
                    Ladezustand
                  </div>
                  <strong>
                    {display(values.batteryPercent)}
                    <small>%</small>
                  </strong>
                  <p>{display(values.voltage, 1)} V Packspannung</p>
                </div>
                <div className="metric">
                  <div>
                    <Zap size={18} />
                    Zellabweichung
                  </div>
                  <strong>
                    {display(
                      minCell !== undefined &&
                        maxCell !== undefined &&
                        hasTelemetry
                        ? maxCell - minCell
                        : undefined,
                    )}
                    <small>mV</small>
                  </strong>
                  <p>Höchste minus niedrigste Zellspannung</p>
                </div>
                <div className="metric">
                  <div>
                    <Activity size={18} />
                    Temperatur
                  </div>
                  <strong>
                    {display(values.temperature)}
                    <small>°C</small>
                  </strong>
                  <p>Höchster gültiger BMS-Sensorwert</p>
                </div>
              </div>
              <Card
                title="Zellspannungen"
                eyebrow="BATTERIE / BMS"
                action={
                  <Badge>
                    {hasTelemetry && cells.length
                      ? `${cells.length} Zellen erfasst`
                      : "Daten ausstehend"}
                  </Badge>
                }
              >
                {hasTelemetry && cells.length ? (
                  <>
                    <div className="cell-grid">
                      {cells.map((mv, i) => (
                        <div className="cell" key={i}>
                          <span>ZELLE {String(i + 1).padStart(2, "0")}</span>
                          <strong>
                            {(mv / 1000).toFixed(3)} <small>V</small>
                          </strong>
                          <div>
                            <i
                              style={{
                                width: `${Math.max(0, Math.min(100, (mv - 2500) / 17))}%`,
                              }}
                            />
                          </div>
                          <small>
                            {mv === minCell
                              ? "Minimum"
                              : mv === maxCell
                                ? "Maximum"
                                : "Gemessen"}
                          </small>
                        </div>
                      ))}
                    </div>
                    <p className="muted small">
                      Eine Momentaufnahme der Zellspannungen erlaubt keine
                      verlässliche Aussage über die verbleibende Lebensdauer
                      oder die Akkukapazität.
                    </p>
                  </>
                ) : (
                  <Empty
                    icon={<Battery size={30} />}
                    title="Deine Batterie hat noch nichts gesendet."
                  >
                    Verbinde deinen Scooter, importiere eine Sitzung oder öffne
                    die Demo, um die Zellansicht zu erkunden.
                  </Empty>
                )}
              </Card>
              <div className="two-columns">
                <Card title="BMS-Details" eyebrow="WEITERE AUSGELESENE WERTE">
                  <dl className="data-list">
                    <dt>Gesundheit (SOH)</dt><dd>{display(values.stateOfHealth)} %</dd>
                    <dt>Strom</dt><dd>{display(values.currentA, 1)} A</dd>
                    <dt>Polspannung</dt><dd>{display(values.poleVoltage, 1)} V</dd>
                    <dt>Temperaturbereich</dt><dd>{display(values.temperatureMin)}–{display(values.temperatureMax)} °C</dd>
                    <dt>Ladezähler (Rohwert)</dt><dd>{display(values.chargeCounter)}</dd>
                    <dt>Kapazität (Rohwert)</dt><dd>{display(values.capacityRaw)}</dd>
                    <dt>Lade-MOS / Entlade-MOS</dt><dd>{display(values.chargeMosfetState)} / {display(values.dischargeMosfetState)}</dd>
                    <dt>Balancing-Maske</dt><dd>{values.balanceMask === undefined ? "—" : `0x${values.balanceMask.toString(16).padStart(2, "0")}`}</dd>
                    <dt>Zellgrenzen</dt><dd>{display(values.minCellVoltageMv)}–{display(values.maxCellVoltageMv)} mV</dd>
                    <dt>Warnbytes / Ladestatus</dt><dd>{values.warningActive === undefined ? "—" : values.warningActive ? "Warnung erkannt" : "Keine Rohwarnung"} / {display(values.chargeStatus)}</dd>
                  </dl>
                  <p className="muted small">Kapazität, MOSFET- und Warnfelder sind Firmware-Rohwerte. Ihre Bedeutung kann je BMS-Variante abweichen.</p>
                </Card>
                <Card title="Motor & Fahrt" eyebrow="CONTROLLER-TELEMETRIE">
                  <dl className="data-list">
                    <dt>Vorne / hinten Strom</dt><dd>{display(values.frontMotorCurrentA, 1)} / {display(values.rearMotorCurrentA, 1)} A</dd>
                    <dt>Vorne / hinten Temp.-Rohwert</dt><dd>{display(values.frontMotorTemperature)} / {display(values.rearMotorTemperature)}</dd>
                    <dt>Durchschnitt / Maximum*</dt><dd>{display(values.averageSpeedKmh, 1)} / {display(values.maxSpeedKmh, 1)} km/h</dd>
                    <dt>Strecke / Gesamt*</dt><dd>{display(values.tripKm, 1)} / {display(values.totalKm)} km</dd>
                    <dt>Energierückgewinnung</dt><dd>{display(values.energyFeedback, 1)}</dd>
                    <dt>Geschwindigkeitsrohwert</dt><dd>{display(values.rawSpeedPeriod)}</dd>
                    <dt>Fahrmodus / Startmodus</dt><dd>{display(values.cruise)} / {display(values.startMode)}</dd>
                    <dt>ABS / Anti-Diebstahl</dt><dd>{values.absEnabled === undefined ? "—" : values.absEnabled ? "an" : "aus"} / {values.antiTheftMode === undefined ? "—" : values.antiTheftMode ? "an" : "aus"}</dd>
                    <dt>Polpaare / Schutztemp.</dt><dd>{display(values.motorPolePairs)} / {display(values.protectionTemperature)} °C</dd>
                    <dt>Unterspannungsgrenze</dt><dd>{display(values.lowVoltageThreshold)} V</dd>
                    <dt>Einheit / Smart-BMS</dt><dd>{values.unitMiles === undefined ? "—" : values.unitMiles ? "Meilen" : "Kilometer"} / {values.smartBms === undefined ? "—" : values.smartBms ? "an" : "aus"}</dd>
                  </dl>
                  <p className="muted small">* 0x73 ist firmwareabhängig: Legacy-Geräte liefern hier Statistik, andere melden den Custom-Key. Motortemperaturen bleiben als Rohwerte gekennzeichnet.</p>
                </Card>
              </div>
            </>
          )}
          {view === "analysis" && (
            <>
              <input
                ref={uploadRef}
                type="file"
                className="sr-only"
                accept=".bin,.hex,.gpx,.json,.txt,.log,.csv,.dump"
                onChange={(e) => {
                  importDump(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <button
                className={`dropzone ${loading ? "busy" : ""}`}
                disabled={loading}
                onClick={() => uploadRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!loading) importDump(e.dataTransfer.files[0]);
                }}
              >
                <span className="upload-icon">
                  <Upload size={26} />
                </span>
                <strong>
                  {loading
                    ? "Datei wird untersucht …"
                    : dump
                      ? "Weitere Datei untersuchen"
                      : "Zieh deinen Dump hierher."}
                </strong>
                <span>Oder klicken, um eine Datei auszuwählen.</span>
                <small>
                  BIN, Intel HEX, Teverun HEX, JSON oder Bluetooth-Log · bis 32
                  MB · lokal
                </small>
              </button>
              {dump ? (
                <>
                  <div className="section-heading">
                    <h2>{dump.name}</h2>
                    <button
                      className="button"
                      onClick={() =>
                        download(
                          dump.name + "-analyse.json",
                          JSON.stringify(dump, null, 2),
                        )
                      }
                    >
                      <Download size={15} />
                      Bericht exportieren
                    </button>
                  </div>
                  <div className="metrics three compact">
                    <div className="metric">
                      <div>
                        <FileCode2 size={17} />
                        Dateiformat
                      </div>
                      <strong className="text-value">{dump.format}</strong>
                      <p>{dump.size.toLocaleString("de-DE")} Bytes</p>
                    </div>
                    <div className="metric">
                      <div>
                        <Activity size={17} />
                        Entropie
                      </div>
                      <strong>
                        {dump.entropy.toFixed(3)}
                        <small>bit/Byte</small>
                      </strong>
                      <p>Byteverteilung · kein Verschlüsselungsnachweis</p>
                    </div>
                    <div className="metric">
                      <div>
                        <ShieldCheck size={17} />
                        Paketprüfung
                      </div>
                      <strong>
                        {dump.crcValid}
                        <small>/ {dump.frames.length}</small>
                      </strong>
                      <p>{dump.crcInvalid} Pakete mit ungültiger CRC</p>
                    </div>
                  </div>
                  <Card title="Datei-Fingerabdruck" eyebrow="SHA-256">
                    <code className="hash">{dump.sha256}</code>
                    {dump.firmwareVersion && (
                      <p>
                        Firmware-Trailer:{" "}
                        <strong>{dump.firmwareVersion}</strong>
                      </p>
                    )}
                    <p className="muted small">
                      Der Hash identifiziert die Datei. Dateiname und enthaltene
                      Texte beweisen keine Modellkompatibilität.
                    </p>
                  </Card>
                  {dump.issues.length > 0 && (
                    <Card title="Beobachtungen & offene Punkte">
                      <ul className="issues">
                        {dump.issues.map((issue, i) => (
                          <li key={i}>{issue}</li>
                        ))}
                      </ul>
                    </Card>
                  )}
                  <div className="two-columns">
                    <Card title="Paketverteilung" eyebrow="BLUETOOTH">
                      {dump.packetTypes.length ? (
                        <>
                          <div className="packet-bars">
                            {dump.packetTypes.map((item) => (
                              <div key={item.type}>
                                <code>{item.type}</code>
                                <span>
                                  <i
                                    style={{
                                      width: `${(item.count / Math.max(1, ...dump.packetTypes.map((t) => t.count))) * 100}%`,
                                    }}
                                  />
                                </span>
                                <strong>{item.count}</strong>
                              </div>
                            ))}
                          </div>
                          <button
                            className="button"
                            onClick={() => {
                              bt.current?.disconnect();
                              setConnected(false);
                              setDemo(dump.captureSource === "demo");
                              setOffline(true);
                              setDevice({
                                name: dump.deviceName ?? dump.name,
                                id: "import",
                                services: [],
                                model: dump.captureSource === "demo" ? "Importierte Beispieldaten" : "Importierte Teverun-Daten",
                                confidence: dump.captureSource === "demo" ? "Simulierte Sitzung · keine Geräteverbindung" : "Identität aus Datei unbestätigt",
                              });
                              setFrames(dump.frames);
                              setHistory([]);
                              setView("cockpit");
                            }}
                          >
                            Als Sitzung öffnen <ArrowRight size={15} />
                          </button>
                        </>
                      ) : (
                        <p className="muted">
                          Keine Teverun-BLE-Pakete erkannt. Die Datei wird als
                          Binär- oder Firmware-Dump untersucht.
                        </p>
                      )}
                    </Card>
                    <Card title="Byte-Vergleich" eyebrow="ZWEITE DATEI">
                      <p className="muted">
                        Vergleiche die unveränderten Dateibytes.
                        Unterschiedliche Container oder Adressierungen sind kein
                        Firmware-Patchnachweis.
                      </p>
                      <label className="button file-button">
                        <GitCompareArrows size={16} />
                        Vergleichsdatei wählen
                        <input
                          type="file"
                          className="sr-only"
                          onChange={(e) => {
                            compare(e.target.files?.[0]);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      {diff && (
                        <div className="diff-results">
                          <strong>{compareName}</strong>
                          <p>
                            {diff.changed.toLocaleString("de-DE")} geändert ·{" "}
                            {diff.added.toLocaleString("de-DE")} hinzugefügt ·{" "}
                            {diff.removed.toLocaleString("de-DE")} entfernt
                          </p>
                          <pre>
                            {diff.ranges
                              .slice(0, 24)
                              .map(
                                (r) =>
                                  `0x${r.start.toString(16).padStart(8, "0")} – 0x${(r.end - 1).toString(16).padStart(8, "0")}`,
                              )
                              .join("\n") || "Dateien sind bytegleich."}
                          </pre>
                        </div>
                      )}
                    </Card>
                  </div>
                  <Card
                    title="Speicherbereiche & Byteverteilung"
                    eyebrow="DATEIANSICHT"
                  >
                    <div className="region-list">
                      {dump.regions.map((r, i) => (
                        <div key={i}>
                          <span>{r.label}</span>
                          <code>
                            0x{r.start.toString(16).padStart(6, "0")} – 0x
                            {(r.end - 1).toString(16).padStart(6, "0")}
                          </code>
                          <span className="entropy-track">
                            <i style={{ width: `${(r.entropy / 8) * 100}%` }} />
                          </span>
                          <strong>{r.entropy.toFixed(2)}</strong>
                        </div>
                      ))}
                    </div>
                  </Card>
                  <div className="two-columns">
                    <Card title="Erkannte Textfragmente" eyebrow="ASCII">
                      <pre className="strings">
                        {dump.strings.join("\n") ||
                          "Keine aussagekräftigen ASCII-Fragmente gefunden."}
                      </pre>
                    </Card>
                    <Card title="Hex-Vorschau" eyebrow="ERSTE BYTES">
                      <pre className="hex-preview">{dump.preview}</pre>
                    </Card>
                  </div>
                </>
              ) : (
                <div className="analysis-intro">
                  <div>
                    <span>01</span>
                    <h3>Integrität verstehen</h3>
                    <p>SHA-256, Paket-CRC und Intel-HEX-Datensätze prüfen.</p>
                  </div>
                  <div>
                    <span>02</span>
                    <h3>Strukturen entdecken</h3>
                    <p>
                      Pakettypen, Textfragmente und Byteverteilungen ansehen.
                    </p>
                  </div>
                  <div>
                    <span>03</span>
                    <h3>Änderungen vergleichen</h3>
                    <p>Zwei Dateien vergleichen und Unterschiede eingrenzen.</p>
                  </div>
                </div>
              )}
            </>
          )}
          {view === "firmware" && (
            <>
              <div className="info-strip">
                <Cpu size={19} />
                <p>
                  <strong>Datei-Werkstatt.</strong> Patchen ist für unveränderte
                  D5.4.14_11- und R5.4.19-Referenzen verfügbar. Firmware 5.4.23
                  und andere Images benötigen zuerst einen bestätigten Dump.
                  Geräteflashen ist nicht implementiert.
                </p>
              </div>
              <Card
                title="Firmware-Übertragung: Vorprüfung"
                eyebrow="OTA / SICHERHEIT"
                action={<Badge>Übertragung gesperrt</Badge>}
              >
                <p className="muted">
                  Diese Prüfung analysiert die lokal ausgewählte Datei und sichtbare Gerätedaten. Sie sendet keine Flash-Befehle. Die verlinkte Android-Referenz verwendet einen eigenen BB/CC-Bootloaderpfad; ein funktionierender nativer Ablauf belegt noch keine zuverlässige Web-Bluetooth-Übertragung oder die Kompatibilität deines Scooters.
                </p>
                <div style={{ display: "grid", gap: 12, marginBottom: 22 }}>
                  {otaPreflight.checks.map((check) => (
                    <div key={check.id} style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
                      <Badge live={check.status === "passed"}>{check.status === "passed" ? "OK" : check.status === "pending" ? "Offen" : "Gesperrt"}</Badge>
                      <div><strong style={{ display: "block", fontSize: 11, color: "#536346", marginBottom: 4 }}>{check.label}</strong><span className="muted small">{check.detail}</span></div>
                    </div>
                  ))}
                </div>
                {firmware?.inspection.metadata && (
                  <p className="muted small">
                    Image: {firmware.inspection.metadata.payloadBytes.toLocaleString("de-DE")} Byte · Ziel {`0x${firmware.inspection.metadata.target.toString(16).toUpperCase()}`} · Produkt {`0x${firmware.inspection.metadata.product.toString(16).toUpperCase()}`} · CRC16 {firmware.inspection.metadata.crc16}
                  </p>
                )}
                <div className="button-row">
                  <button className="button" onClick={exportOtaPreflight}>
                    <Download size={15} /> Vorprüfung exportieren
                  </button>
                  <a className="button" href={OTA_PROTOCOL_SOURCE} target="_blank" rel="noreferrer">
                    <Github size={15} /> OTA-Quellcode prüfen
                  </a>
                </div>
                <p className="patch-report">
                  <ShieldCheck size={17} /> Flash bleibt deaktiviert: Ziel-/Hardwarezuordnung, fortlaufendes Standstill- und Energie-Gating, Abbruchwiederherstellung sowie erfolgreiche Rückprüfung sind für die Web-App nicht belastbar bestätigt.
                </p>
              </Card>
              <Card title="Firmware auswählen" eyebrow="OFFLINE / HEX">
                <p className="muted">
                  Die Erkennung prüft den vollständigen Nutzdaten-Hash und die
                  erwarteten Bytes. Das Original bleibt erhalten.
                </p>
                <label className="button dark file-button">
                  <Upload size={16} />
                  {loading ? "Prüfe …" : "Firmware-Datei öffnen"}
                  <input
                    type="file"
                    className="sr-only"
                    disabled={loading}
                    accept=".hex,.gpx,.bin"
                    onChange={(e) => {
                      openFirmware(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              </Card>
              {firmware && (
                <Card
                  title={firmware.file.name}
                  eyebrow="ERGEBNIS DER PRÜFUNG"
                  action={
                    <Badge live={firmware.inspection.supported}>
                      {firmware.inspection.supported
                        ? "Referenz bestätigt"
                        : "Kein bestätigtes Patchprofil"}
                    </Badge>
                  }
                >
                  <p>{firmware.inspection.reason}</p>
                  <code className="hash">{firmware.inspection.sha256}</code>
                  {firmware.inspection.options.map((option) => (
                    <label className="patch-option" key={option.id}>
                      <input
                        type="checkbox"
                        checked={patches.includes(option.id)}
                        onChange={(e) =>
                          setPatches((prev) =>
                            e.target.checked
                              ? [...prev, option.id]
                              : prev.filter((p) => p !== option.id),
                          )
                        }
                      />
                      <span>
                        <strong>{option.label}</strong>
                        <small>{option.description}</small>
                      </span>
                    </label>
                  ))}
                  <button
                    className="button dark"
                    disabled={
                      !firmware.inspection.supported ||
                      !patches.length ||
                      loading
                    }
                    onClick={patch}
                  >
                    <Download size={16} />
                    Gepatchte Datei erzeugen
                  </button>
                  {patchReport && (
                    <p className="patch-report">
                      <Check size={17} />
                      {patchReport}
                    </p>
                  )}
                </Card>
              )}
              <div className="two-columns">
                <Card title="Was die Prüfung belegt" eyebrow="KOMPATIBILITÄT">
                  <p className="muted">
                    Ein bekanntes Image lässt sich exakt identifizieren und
                    reproduzierbar ändern. Die Prüfung bestätigt die Datei,
                    nicht den eingebauten Controller oder einen möglichen
                    Recoveryweg.
                  </p>
                </Card>
                <Card
                  title="Du hast einen neuen Dump?"
                  eyebrow="NÄCHSTER SCHRITT"
                >
                  <p className="muted">
                    Öffne die Datei in der Analyse. Der exportierte Bericht
                    enthält Hash, Struktur und Prüfergebnisse als Grundlage für
                    weitere Reverse-Engineering-Arbeit.
                  </p>
                  <button
                    className="text-button"
                    onClick={() => go("analysis")}
                  >
                    Zur Dump-Analyse <ArrowRight size={15} />
                  </button>
                </Card>
              </div>
            </>
          )}
          {view === "sessions" && (
            <>
              <div className="section-heading">
                <div>
                  <Badge live={fresh}>{mode}</Badge>
                  <p className="muted small">
                    {status} · {frames.length.toLocaleString("de-DE")} Pakete im
                    Sitzungsspeicher (max. 20.000)
                  </p>
                </div>
                <div className="button-row">
                  <button
                    className="button"
                    disabled={!frames.length}
                    onClick={() => exportSession(true)}
                  >
                    <Download size={16} />
                    CSV
                  </button>
                  <button
                    className="button dark"
                    disabled={!frames.length}
                    onClick={() => exportSession()}
                  >
                    <ArrowDownToLine size={16} />
                    Sitzung exportieren
                  </button>
                </div>
              </div>
              <div className="two-columns">
                <Card
                  title="BLE-Testmodus"
                  eyebrow={monitorActive ? "TEST LÄUFT" : monitorSummary ? "TEST BEENDET" : "BEDIENSTATUS BEOBACHTEN"}
                  action={
                    monitorActive ? (
                      <button className="button dark" onClick={finishMonitor}>
                        Test beenden
                      </button>
                    ) : (
                      <button className="button dark" disabled={!connected || demo || offline} onClick={startMonitor}>
                        <FlaskConical size={16} /> Test starten
                      </button>
                    )
                  }
                >
                  <div data-revision={monitorRevision}>
                    <p className="muted small">
                      {monitorActive
                        ? "Eingehende BLE-Frames werden live verglichen. Nutze Bedienelemente nur im sicheren Stand."
                        : "Startet eine zusätzliche Aufzeichnung der BLE-Änderungen. Das ist passiv und sendet keine Testbefehle."}
                    </p>
                    <p className="muted small">
                      Blinker- und Lichtwerte werden als Controllerstatus angezeigt. Ein Statuswechsel beweist keinen physischen Tastendruck; Rohbyteänderungen ohne bekannte Zuordnung bleiben ausdrücklich unbestätigt.
                    </p>
                    {(monitorActive || monitorSummary) && (() => {
                      const report = monitorActive && monitor.current ? monitor.current.summary() : monitorSummary!;
                      const events = report.events.slice(-100).reverse();
                      return (
                        <>
                          <div className="data-list">
                            <dt>Dauer</dt><dd>{Math.floor(report.durationMs / 1000)} s</dd>
                            <dt>Frames RX / TX</dt><dd>{report.rxCount} / {report.txCount}</dd>
                            <dt>Gültige RX-Frames</dt><dd>{report.validRxCount}</dd>
                            <dt>Erkannte Statusänderungen</dt><dd>{report.telemetryChanges}</dd>
                            <dt>Unzugeordnete Rohdeltas</dt><dd>{report.rawChanges}</dd>
                          </div>
                          <div className="button-row">
                            <button className="button" disabled={monitorActive || !monitorSummary} onClick={() => download(`tev-lab-ble-test-${Date.now()}.json`, monitorReportJson(monitorSummary!, monitor.current?.deviceName ?? device?.name ?? "", monitor.current?.frames ?? []))}>
                              <Download size={15} /> Testbericht exportieren
                            </button>
                          </div>
                          {events.length ? (
                            <div className="packet-table">
                              <table>
                                <thead><tr><th>Zeit</th><th>Erkennung</th><th>Änderung</th><th>Quelle</th></tr></thead>
                                <tbody>{events.map((event, index) => (
                                  <tr key={`${event.at}-${index}`}>
                                    <td>{new Date(event.at).toLocaleTimeString("de-DE")}</td>
                                    <td>{event.kind === "telemetry-change" ? event.label : `Rohdaten Typ ${event.type}`}</td>
                                    <td>{event.kind === "telemetry-change"
                                      ? `${String(event.before)} → ${String(event.after)}`
                                      : `${event.changedOffsets.length} Byte(s): ${event.changedOffsets.join(", ")}`}</td>
                                    <td>{event.kind === "telemetry-change"
                                      ? `RX 0x${event.sourceType ?? "??"}`
                                      : `${event.interpretation} · ${event.before} → ${event.after}`}</td>
                                  </tr>
                                ))}</tbody>
                              </table>
                            </div>
                          ) : (
                            <p className="muted">Noch keine Änderungen erkannt.</p>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </Card>
                <Card title="Geräteidentität" eyebrow="BEOBACHTETE DATEN">
                  <dl className="data-list">
                    <dt>Bluetooth-Name</dt>
                    <dd>{device?.name ?? "—"}</dd>
                    <dt>Modell / Familie</dt>
                    <dd>{device?.model ?? "Noch nicht erkannt"}</dd>
                    <dt>Erkennung</dt>
                    <dd>{device?.confidence ?? "Verbindung erforderlich"}</dd>
                    <dt>Seriennummer</dt>
                    <dd>{telemetry.serial ?? "—"}</dd>
                    <dt>Software</dt>
                    <dd>{telemetry.software ?? "—"}</dd>
                    <dt>Hardware</dt>
                    <dd>{telemetry.hardware ?? "—"}</dd>
                    <dt>Batteriecode</dt>
                    <dd>{telemetry.batteryCode ?? "—"}</dd>
                    <dt>Display / Batterie / Licht</dt>
                    <dd>{[telemetry.displayVersion, telemetry.batteryVersion, telemetry.lightControllerVersion].map(value => value ?? "—").join(" / ")}</dd>
                    <dt>Controller vorne / hinten</dt>
                    <dd>{telemetry.frontControllerVersion ?? "—"} / {telemetry.rearControllerVersion ?? "—"}</dd>
                    <dt>GATT-Dienste</dt>
                    <dd className="service-list">
                      {device?.services.join("\n") || "—"}
                    </dd>
                  </dl>
                </Card>
                <Card title="Qualität der Erfassung" eyebrow="INTEGRITÄT">
                  <div className="quality-number">
                    {validCount}
                    <small> / {frames.length}</small>
                  </div>
                  <p>Pakete mit gültiger Länge und CRC-8</p>
                  <p className="muted small">
                    Eine Sitzung enthält beobachtete Rohpakete. Sie ersetzt
                    weder ein vollständiges Firmware-Backup noch eine
                    vollständig zurückspielbare Konfiguration.
                  </p>
                  <button
                    className="button"
                    disabled={!connected}
                    onClick={async () => {
                      try {
                        await bt.current?.requestSnapshot();
                        setNotice(
                          "Geräteinformationen angefordert. Weitere Pakete werden in der Sitzung erfasst.",
                        );
                      } catch (e) {
                        setNotice((e as Error).message);
                      }
                    }}
                  >
                    <RefreshCw size={15} />
                    Informationen anfordern
                  </button>
                </Card>
              </div>
              <Card title="Ausgelesene Statusfelder" eyebrow="TELEMETRIE / 55-FRAMES">
                <div className="two-columns">
                  <dl className="data-list">
                    <dt>SOH / Strom</dt><dd>{display(telemetry.stateOfHealth)} % / {display(telemetry.currentA, 1)} A</dd>
                    <dt>Aktive Fahrstufe</dt><dd>{display(telemetry.displayGear)} (Rohwert {display(telemetry.gear)})</dd>
                    <dt>Warnstatus</dt><dd>{telemetry.warningActive === undefined ? "—" : telemetry.warningActive ? "Rohwarnung erkannt" : "Keine Rohwarnung"}</dd>
                    <dt>Fahrt</dt><dd>{display(telemetry.tripKm, 1)} km · gesamt {display(telemetry.totalKm, 1)} km</dd>
                  </dl>
                  <dl className="data-list">
                    <dt>Dualmotor / Heck</dt><dd>{telemetry.dualMotor === undefined ? "—" : telemetry.dualMotor ? "Dual" : "Einzel"} / {telemetry.rearEnabled === undefined ? "—" : telemetry.rearEnabled ? "an" : "aus"}</dd>
                    <dt>Custom-Key-Rohwert</dt><dd>{display(telemetry.customKeyFunction)}</dd>
                    <dt>Lock / GPS</dt><dd>{telemetry.batteryLocked === undefined ? "—" : telemetry.batteryLocked ? "gesperrt" : "frei"} / {telemetry.gpsLocked === undefined ? "—" : telemetry.gpsLocked ? "gesperrt" : "frei"}</dd>
                    <dt>Tetra-Zusatzachse</dt><dd>{telemetry.tetraDetected === undefined ? "nicht gesehen" : "erkannt"}</dd>
                  </dl>
                </div>
                <p className="muted small">Jedes Feld stammt aus einer empfangenen, CRC-geprüften Meldung. Rohwerte werden als solche bezeichnet, wenn die Modellzuordnung nicht sicher ist.</p>
              </Card>
              <Card
                title="Paketinspektor"
                eyebrow="RAW / BLE"
                action={
                  <input
                    aria-label="Pakete filtern"
                    className="search-input"
                    placeholder="Hex oder Typ filtern …"
                    value={packetFilter}
                    onChange={(e) => setPacketFilter(e.target.value)}
                  />
                }
              >
                {frames.length ? (
                  <>
                    <div className="packet-table">
                      <table>
                        <thead>
                          <tr>
                            <th>Zeit</th>
                            <th>Richtung</th>
                            <th>Typ</th>
                            <th>Rohdaten (Hex)</th>
                            <th>CRC</th>
                          </tr>
                        </thead>
                        <tbody>
                          {frames
                            .filter((f) =>
                              f.hex
                                .toLowerCase()
                                .includes(
                                  packetFilter.replace(/\s/g, "").toLowerCase(),
                                ),
                            )
                            .slice(-150)
                            .reverse()
                            .map((f, i) => (
                              <tr key={`${f.capturedAt}-${i}`}>
                                <td>
                                  {new Date(f.capturedAt).toLocaleTimeString(
                                    "de-DE",
                                  )}
                                </td>
                                <td>
                                  <span className="direction">
                                    {f.direction.toUpperCase()}
                                  </span>
                                </td>
                                <td>
                                  <code>
                                    {f.hex
                                      .replace(/\s/g, "")
                                      .slice(0, 4)
                                      .toUpperCase()}
                                  </code>
                                </td>
                                <td>
                                  <code>{f.hex}</code>
                                </td>
                                <td>
                                  {(() => {
                                    try {
                                      return validFrame(hexToBytes(f.hex)) ? (
                                        <span className="crc-ok">OK</span>
                                      ) : (
                                        <span className="crc-bad">Fehler</span>
                                      );
                                    } catch {
                                      return "Fehler";
                                    }
                                  })()}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="muted small">
                      Die letzten 150 passenden Pakete. Der Export enthält die
                      gesamte Sitzung im Speicher.
                    </p>
                  </>
                ) : (
                  <Empty
                    icon={<Code2 size={30} />}
                    title="Hier beginnt deine Aufzeichnung."
                  >
                    Verbinde ein Gerät oder starte die Demo. Empfangene und
                    gesendete Pakete erscheinen automatisch.
                  </Empty>
                )}
              </Card>
            </>
          )}
          {view === "help" && (
            <>
              <div className="two-columns">
                <Card title="In drei Schritten verbunden" eyebrow="QUICK START">
                  <ol className="help-steps">
                    <li>
                      <strong>Scooter einschalten.</strong>
                      <p>
                        Halte ihn in Bluetooth-Reichweite und trenne eine
                        eventuell verbundene Hersteller-App.
                      </p>
                    </li>
                    <li>
                      <strong>„Scooter verbinden“ wählen.</strong>
                      <p>
                        Nutze Chrome oder Edge unter Windows, macOS oder Android
                        und wähle deinen Scooter im Bluetooth-Dialog. Auf
                        iPhone/iPad bieten Safari und Chrome keine native
                        Web-Bluetooth-Unterstützung.
                      </p>
                    </li>
                    <li>
                      <strong>Daten prüfen und exportieren.</strong>
                      <p>
                        Die Website erkennt Dienste, Protokollfamilie und
                        verfügbare Identitätsdaten. Ein Name allein bestätigt
                        das genaue Verkaufsmodell nicht.
                      </p>
                    </li>
                  </ol>
                  <button className="button dark" onClick={connect}>
                    <Bluetooth size={16} />
                    Scooter verbinden
                  </button>
                </Card>
                <Card title="Was bereits möglich ist" eyebrow="FUNKTIONSUMFANG">
                  <dl className="capabilities">
                    <dt>Bluetooth & Diagnose</dt>
                    <dd>
                      GATT-Erkennung, Authentifizierung, Rohpaketerfassung,
                      CRC-Prüfung und Telemetrie
                    </dd>
                    <dt>Batterie</dt>
                    <dd>
                      Ladezustand, Spannung, Temperaturen und vollständige
                      Zellpakete, sofern gesendet
                    </dd>
                    <dt>Fahrprofile</dt>
                    <dd>
                      Drei lokale eKFV-Entwürfe, Export und bedingte Übertragung
                      unterstützter Varianten
                    </dd>
                    <dt>Dumps & Firmware</dt>
                    <dd>
                      SHA-256, Intel HEX, Teverun-Trailer, JSON-Logs,
                      Bytevergleich und bekannte Dateipatches
                    </dd>
                    <dt>Noch zu bestätigen</dt>
                    <dd>
                      Exaktes Modell für unbekannte Identitäten und zusätzliche
                      Firmwarevarianten anhand deiner Dumps
                    </dd>
                  </dl>
                </Card>
              </div>
              <Card
                title="Nachvollziehbare Grundlagen"
                eyebrow="QUELLEN & DATENSCHUTZ"
              >
                <p className="muted">
                  Eigenständige Web-Implementierung anhand der bereitgestellten
                  nativen App und beobachteter Protokollformate. Keine
                  Firmwaredateien und keine persönlichen Dumps werden mit der
                  Website ausgeliefert. Dateiinhalt wird im Browser verarbeitet;
                  es gibt keine Analyse-Uploads, Konten oder Analytics. GitHub
                  stellt die Website bereit.
                </p>
                <div className="source-cards">
                  <a
                    href="https://github.com/Laufbursche42/tr-lb-edition#ble-protocol-reference"
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Radio size={20} />
                    <strong>BLE-Protokollreferenz</strong>
                    <span>Laufbursche42 · beobachtete Schnittstelle ↗</span>
                  </a>
                  <a
                    href="https://github.com/Spooonky/Teverun-Fighter-Mini-Pro-Eco-eKFV-Firmware"
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Cpu size={20} />
                    <strong>Firmware-Referenzen</strong>
                    <span>Fighter Mini Pro / Eco eKFV ↗</span>
                  </a>
                  <a
                    href="https://developer.chrome.com/docs/capabilities/bluetooth"
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Bluetooth size={20} />
                    <strong>Web Bluetooth</strong>
                    <span>Chrome Developers · Browserunterstützung ↗</span>
                  </a>
                </div>
                <p className="muted small">
                  TEV LAB ist ein unabhängiges Projekt und keine offizielle
                  Teverun-Anwendung.
                </p>
              </Card>
            </>
          )}
          <footer>
            <span>
              TEV LAB <i /> BUILT FOR THE CURIOUS.
            </span>
            <span>
              <ShieldCheck size={13} /> Browserbasiert & lokal
            </span>
          </footer>
        </main>
      </div>
      {notice && (
        <div className="toast" role="status">
          <CircleHelp size={19} />
          <span>{notice}</span>
          <button
            className="icon-button"
            aria-label="Meldung schließen"
            onClick={() => setNotice("")}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {confirm && (
        <div className="modal-backdrop">
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
          >
            <div className="card-head">
              <h2 id="confirm-title">Fahrstufe {gear} übertragen?</h2>
              <button
                className="icon-button"
                aria-label="Abbrechen"
                onClick={() => setConfirm(false)}
              >
                <X size={20} />
              </button>
            </div>
            <p>
              Der Scooter muss stehen. Es wird ausschließlich das gewählte
              Profil angefragt. Die Protokollprüfung kann den Vorgang mit einer
              konkreten Begründung ablehnen.
            </p>
            <pre>{JSON.stringify(p, null, 2)}</pre>
            <label className="stationary-check"><input type="checkbox" checked={stationaryConfirmed} onChange={event => setStationaryConfirmed(event.target.checked)} disabled={writeBusy} />Ich bestätige: Der Scooter steht sicher und wird während der Übertragung nicht bewegt.</label>
            <div className="button-row">
              <button
                className="button"
                onClick={() => setConfirm(false)}
                disabled={writeBusy}
              >
                Abbrechen
              </button>
              <button
                className="button dark"
                disabled={writeBusy || !stationaryConfirmed || !observedProfile}
                onClick={async () => {
                  setWriteBusy(true);
                  try {
                    if (!observedProfile) throw new Error("Die gewählte Fahrstufe wurde noch nicht ausgelesen.");
                    await bt.current?.applySettings({
                      stationaryConfirmed,
                      profileGear: observedProfile.gear,
                      speedLimitGear: p.limit,
                      eabsLevel: p.regen,
                      frontStartLevel: p.frontStart,
                      rearStartLevel: p.rearStart,
                      frontCurrent: p.frontCurrent,
                      rearCurrent: p.rearCurrent,
                    });
                    setNotice("Übertragung und Rückleseprüfung erfolgreich.");
                    setConfirm(false);
                  } catch (e) {
                    setNotice((e as Error).message);
                  } finally {
                    setWriteBusy(false);
                  }
                }}
              >
                {writeBusy ? "Prüfe & übertrage …" : "Bestätigen & prüfen"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
