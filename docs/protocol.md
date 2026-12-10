# Teverun-Protokoll: Grundlage und Grenzen

TEV LAB implementiert die Schnittstelle eigenständig. Hier beschriebene Register sind durch bestehende Analyse und Quellcode belegt; die Website wurde noch nicht an einem echten Scooter verifiziert. Ein bekannter Paketaufbau beweist weder das Verkaufsmodell noch die Schreibkompatibilität sämtlicher Firmwarestände.

## Quellen

- Die vom Benutzer bereitgestellte lokale native App: `native-app/app/src/main/java/com/teverun/fighterpro/ble/BleClient.kt`, `BleProtocol.kt`, `TelemetryDecoder.kt`, `safety/BackupAnalyzer.kt`, `limits/SpeedLimitProtocol.kt`. Die Dateien wurden gelesen, aber weder private Dumps noch die APK werden veröffentlicht.
- [Laufbursche Edition: BLE protocol reference](https://github.com/Laufbursche42/tr-lb-edition/tree/7be345f8177a90222598c218426ab854bcd57e0c): GATT, Pakete, Feldpositionen, FF als „nicht ändern“, Plattformpräfixe und Unsicherheiten. Ergänzend wurden `FrameParser.java` und `OtaEngine.java` auf Commit `7be345f8177a90222598c218426ab854bcd57e0c` geprüft. Die Felder werden unabhängig implementiert; kein Anwendungscode wird übernommen. Das Quellprojekt steht unter PolyForm Noncommercial mit zusätzlichen Bedingungen.
- [Web Bluetooth: Chrome Developers](https://developer.chrome.com/docs/capabilities/bluetooth): Browserauswahl und explizite Serviceberechtigungen.

## GATT und Modellhinweise

Die lokale App sucht Dienste mit Präfix `0000FF`; der exakte Suffix ist dort nicht festgelegt. Öffentliche Treiber ergänzen ISSC-, RN487x-, Nordic- sowie FCxx–FFxx-Vendor-Dienste. Web Bluetooth bietet keine Präfixberechtigung. Daher werden diese bekannten UART-Kandidaten ausdrücklich als mögliche Dienste angefragt. Dies behauptet nicht, dass eine bestimmte Firmware einen bestimmten UUID-Suffix verwendet.

Der dokumentierte ISSC-Dienst lautet `49535343-fe7d-4ae5-8fa9-9fafd205e455`, Notify `49535343-1e4d-4bd9-ba61-23c647249616`, Write `49535343-aca3-481c-91ec-d85e28a60318`. Bei anderen unterstützten Diensten werden Characteristics anhand ihrer Eigenschaften gewählt. GAP Device Name wird zusätzlich gelesen, wenn verfügbar. Die Browserauswahl zeigt nur Gerätenamen, die mit `TD` beginnen; vier Groß-/Kleinschreibungsvarianten bilden den case-insensitiven Präfix ab, der restliche Name bleibt beliebig. Geräte ohne Namen erscheinen dadurch nicht in dieser Auswahl. Der Nutzer wählt seinen eigenen Teverun; anschließend werden UART-Dienst und Protokollframes geprüft. Die angefragten `optionalServices` erteilen Servicezugriff, filtern aber keine Geräte. Die Auswahl erfordert eine ausdrückliche Nutzeraktion.

T2 ist ein Hinweis auf eine neuere Plattform, TDE/TAT auf eine ältere regionale Plattform. Diese Präfixe bestätigen kein genaues Modell. Explizite Modellnamen im Gerätenamen werden als Namenskandidaten angezeigt. Die Website setzt keine automatisch vermutete Modellidentität als Schreibfreigabe ein. Viermotorpakete 79/7A und ein Tetra-Name sperren die vorhandenen Zweimotor-Schreibfunktionen.

Jede neue Verbindung beginnt mit einer leeren BLE-Sitzung: Geräte-/Characteristic-Referenzen, Listener, Authentifizierung, Empfangspuffer, Snapshots und Schreibqueue werden beim manuellen oder entfernten Trennen freigegeben. GATT-Objekte werden nach jeder Verbindung neu ermittelt. Verspätete Antworten alter Verbindungsversuche dürfen keine neuere Sitzung verändern; ein verspätetes Disconnect-Ereignis wird ignoriert, wenn derselbe GATT-Server inzwischen wieder verbunden ist. GAP-Lesezugriffe sind vor den Notifications abgeschlossen, damit die Anmeldung keine parallelen GATT-Zugriffe auslöst. Vorübergehende Transportfehler beim GATT-Verbindungsaufbau werden höchstens zweimal mit kurzer Pause wiederholt; Einstellungen werden dadurch nicht erneut geschrieben. Die Website speichert keine Bluetooth-Geräte-ID oder Anmeldung im Local Storage. Die Browser-Geräteberechtigung verwaltet der Browser; lokale Profilentwürfe sind davon unabhängig.

Eine zunächst leere oder mit `NotFoundError` fehlgeschlagene Dienstliste beendet den Verbindungsversuch nicht sofort. Die Website fragt bekannte UART-UUIDs zusätzlich direkt ab und wiederholt die Suche nach 1,5 Sekunden. Bleiben beide Durchläufe ohne geeigneten Notify-/Write-Dienst, wird die GATT-Verbindung nach einer kurzen Pause einmal neu aufgebaut und die Suche wiederholt. Alle GATT-Abfragen laufen nacheinander; alte Sitzungen dürfen weder weitersuchen noch eine neue Verbindung überschreiben. Berechtigungsfehler werden weiterhin unmittelbar gemeldet. Die Anmeldung startet erst, wenn ein vollständiger UART-Dienst gefunden und seine Notifications aktiviert wurden; während der Suchversuche werden keine Einstellungen geschrieben.

Die Website zeigt drei Fahrstufen. Bei einer aufgelösten Identität mit Präfix TDE/TAT werden die beobachteten Rohindizes 2/3/4 gemäß der BLE-Referenz als Displaystufen 1/2/3 zugeordnet (`ekfv-offset`). Andere Rohindizes 1/2/3 erhalten eine ausdrücklich direkte Zuordnung (`direct`); 4/5 bleiben ohne entsprechende Identität für die Displayzuordnung unbekannt. `gear` und der Schreibindex bleiben immer der tatsächliche Rohwert. Ein Profil wird nur geschrieben, wenn dieser Rohwert aktuell ausgelesen und am Scooter aktiv ist; die Darstellung löst keinen Gangwechsel aus. Ein unbekanntes Mapping muss anhand realer Dumps geklärt werden.

## Paketformat und Authentifizierung

Ein Anwendungsframe enthält 20 Bytes. Ausgehend: `AA`, Befehl, 17 Nutzbytes, CRC. Eingehend: `55`, Typ, 17 Nutzbytes, CRC. CRC-8 verwendet Polynom 07, Initialwert 00, keine Spiegelung, kein finales XOR; sie deckt Bytes 0–18 ab und steht in Byte 19. Zahlen über mehrere Bytes sind Big Endian. Fehlerhafte Empfangsframes bleiben für die Diagnose erhalten, ändern aber keine Telemetrie oder Authentifizierung.

Greeting/Keepalive: `AA 01 10 00 FF … CRC`, wiederholt etwa alle 6,5 Sekunden. Typ 81 mit Status 00 ist eine Challenge: Schritt 0 spiegelt vier Bytes; Schritt 1 verwendet deren Summe, Schritt 2 die CRC-8 und Schritt 3 `13572468 XOR Summe`, jeweils als 32-Bit Big Endian. Erst eine gültige Antwort `55 81 01` markiert die Sitzung als authentifiziert. Ein Controller, der nur nach Greeting streamt und keine explizite Bestätigung sendet, bleibt für Einstellungen gesperrt.

Der Webdecoder unterstützt ausschließlich vollständige, CRC-geprüfte 20-Byte-Frames; auf mehrere BLE-Notifications verteilte vollständige Frames werden zusammengesetzt. Die lokale native Referenz enthält zusätzlich Sonderbehandlung für kurze 41/81-Pakete. Ohne bestätigte Paketlängen und reale Referenzcaptures wird diese Variante im Browser nicht interpretiert; Controller mit ausschließlich kurzen Anmeldepaketen können hier keine Authentifizierung abschließen.

## Gelesene Daten

| RX-Typ | Beobachtungen |
| --- | --- |
| 41 | Batteriecode/Packkennung als ASCII |
| 42 | Serien-/Rahmennummer als ASCII in Bytes 2–18 |
| 43 | Software 2–4 und Hardware 6–8 als dezimale Version |
| 44/45 | Display-, Batterie-, Licht- und Motorcontroller-Versionen |
| 52 | Spannung BE16(2)/10; optional Polspannung BE16(4)/10, SOC Byte 8, SOH Byte 9, Temperaturen 10–16 minus 40, explizite Min-/Max-Temperatur 17/18, Strom BE16(6)/10 minus 1000 |
| 53 | Zellzahl Byte 14; Ladezustands-/MOS-/Balancing-Rohfelder, Kapazität und Ladezähler (ältere App: 32-Bit Bytes 10–13) je Firmware |
| 51/55/56 | Je acht Zellspannungen als BE16 ab Byte 2; Anzeige erst bei vollständiger plausibler Zellmenge |
| 54 | 17 Fehler-/Schweregradbytes plus Ladestatus in Byte 17; die Website zeigt Rohbytes und eine dokumentierte Warnheuristik, keine erfundenen Fehlernamen |
| 71 | Aktives Profil Byte 3; Kontrollbits (Cruise/ABS/Startmodus), Polpaare Byte 5, Radgröße Byte 6/10, Schutztemperatur Byte 7; Profilnibbles Bytes 8/9; Limit Byte 10; Globallimit Byte 11; Front-/Heckstromwerte 12/13; Unterspannungszuordnung Byte 14, Nennspannung Byte 15; Systemflags in Byte 17 |
| 72 | Motorflags, Front-/Heckstrom, rohe Motortemperaturen und Messperiode in Bytes 15/16; Status-Byte 11 enthält Scheinwerfer (Bit 4), Blinker rechts (Bit 5), Blinker links (Bit 6) und Parkstatus (Bit 7) |
| 73 | Je nach Firmware Fahrstatistik (Durchschnitt/Maximum/Trip/Odometer/Energierückgewinnung) oder Custom-Key-Rohwert in Byte 17; die Website kennzeichnet diese Varianten und bewahrt das Rohpaket |
| 4D/7A | Zusätzliche Tetra-Zusatzachsenfelder, wenn solche Frames tatsächlich eintreffen |

Die Geschwindigkeit wird anhand der Formel der bereitgestellten Legacy-App aus Messperiode und beobachteter Radgröße geschätzt. Nicht plausible Perioden, fehlende Radgröße und Sentinelwerte bleiben unbekannt. Unbekannte Geschwindigkeit wird nicht als Stillstand interpretiert. Bedeutung und Einheiten von Limit- und Stromregistern können je Firmware variieren; der Editor benennt Limitwerte deshalb als Rohwerte. Eine neue Firmwarevariante benötigt reale Dumps und einen Abgleich.

Die Website decodiert diese festen Statusmeldungen jetzt zusätzlich in Batterie-, Motor-, Versions- und Fahrstatistikfeldern. Fehlende Meldungen bleiben als „—“ sichtbar; unbekannte Bytes werden im Paketinspektor vollständig weitergeführt. Der BLE-Testmodus meldet Wechsel der beiden Blinkerstatus-Bits als beobachtete Zustandsänderung. Das belegt nicht, ob der Status durch einen physischen Knopfdruck, eine Automatik oder eine andere Steuerung ausgelöst wurde. Die 0x73-Daten sind absichtlich als Variantenfeld behandelt: Der lokale native Client nutzt Byte 17 als Custom-Key, während der öffentliche Legacy-Parser dieselbe Meldung als Statistik liest. Ohne konkreten Dump wird keine der beiden Bedeutungen als universell behauptet.

## Einstellungsschreiben

Der Browsereditor verwaltet drei lokale Entwürfe getrennt von beobachteten Gerätekonfigurationen. Er sendet für das aktive Profil einen AA18-Frame, Modus 2, mit aktuellem Rohprofilindex. Byte FF bedeutet unverändert; nur angefragte Felder werden belegt. Beim Ändern von Nibbles werden die bekannten Nachbarn erhalten und widersprüchliche Originalwerte führen zum Abbruch. Nullwerte in Profilnibbles (0–5) und Profil-/Stromregistern (0–100) sind gültige Beobachtungen und werden nicht als fehlende Werte behandelt. Der Zielprofilindex muss der aktuellen gültigen Rücklesung entsprechen. Der globale Limitwert wird vom Profileditor nicht mitgesendet.

Vorausgesetzt werden aktuelle gültige Identitäts-, Versions-, Akku- und Controllerpakete, bestätigte Authentifizierung, ein frischer Snapshot und eine ausdrückliche Stillstandsbestätigung. Unbekannte oder gemeldete Bewegung verhindert den Schreibversuch. Die Website bestätigt Erfolg erst durch ein nach dem abgeschlossenen GATT-Schreibvorgang empfangenes, geprüftes 71-Paket mit passenden geänderten Werten und unveränderten übrigen Registern. Die persistenten Systemflags werden dabei mit Maske `0x17` geprüft, auch wenn sie nicht mitgeschrieben wurden; Laufzeit-Overlays sind ausgenommen. Bei fehlender Bestätigung erfolgt kein automatischer Wiederholungsversuch. Ein BLE-Schreibtimeout beendet die GATT-Sitzung und sperrt alle weiteren Befehle bis zu einer neuen Verbindung; ein noch ausstehender Schreibvorgang darf die Queue nicht für parallele GATT-Operationen freigeben.

Der Snapshot ist eine Rohdatenaufnahme, kein Firmwaredump und kein vollständiges Recoverybackup. Viele Controller senden jeweils nur das aktive Profil; weitere Profile müssen am Display ausgewählt und einzeln beobachtet werden. Firmwareflash, Motorbitänderungen und nicht bestätigte Hardwareparameter sind nicht durch diese Schnittstelle freigegeben. Die Datei-Patchfunktion arbeitet unabhängig davon ausschließlich an lokal geöffneten Firmwaredateien.

## Firmware-OTA und Grenzen der Browser-Übertragung

Der geprüfte Referenzcode enthält einen realen OTA-Schreibpfad für die Fighter Mini Pro eKFV VCU: 12-Byte-`BB`-Anfragen und `CC`-Antworten mit CRC-8, Firmware-CRC16/MODBUS, 512-Byte-Pakete und zeitlichem Abstand zwischen den Datenwrites. Die Vorbereitung sendet `AA 04 03` mit Füllbytes und löscht damit den Controller-Flash, bevor die eigentliche Übertragung beginnt. Ein Abbruch kann den Controller im Bootloader zurücklassen; die Referenz dokumentiert zudem ein erforderliches Auto-Off-Setup am Scooter. Die dortige Android-Transportimplementierung belegt keine Stabilität des Web-Bluetooth-Transports. Ihre Modell-, Ziel- und Versionsprüfung ist teilweise übersteuerbar und dient deshalb nicht als ausreichende Browser-Sicherheitsfreigabe.

TEV LAB prüft ausgewählte lokale Firmwaredateien und kann bekannte Patches offline erzeugen. Die Website sendet keine Firmware an den Scooter. OTA bleibt deaktiviert, bis die Browser-Übertragung und eine strengere Geräte-/Versionsfreigabe am passenden Modell belastbar validiert sind. Ein Status- oder Verbindungstest darf niemals den destruktiven OTA-Vorbereitungsschritt verwenden.
