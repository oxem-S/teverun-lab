# TEV LAB · Teverun Workshop

TEV LAB is a browser-based workshop for Teverun scooters. It connects through Web Bluetooth, captures and validates the observed 20-byte controller frames, shows live telemetry and lets you inspect local dumps and known firmware reference images.

The app is deliberately local-first: files are parsed in the browser, there is no account, analytics service, upload endpoint or bundled scooter firmware. A model name is shown as confirmed only when the connected data supports it; a Bluetooth name or prefix alone is displayed as a candidate.

## What is included

- Web Bluetooth discovery for the documented ISSC and 0000FF UART families, notification reassembly, CRC-8 validation, authentication challenge handling and keep-alive.
- Live speed, battery, voltage, temperature, gear, motor state, cell voltage and observed identity fields when the controller sends them.
- A live BLE test mode that records valid frames and reports decoded telemetry/status changes, including left/right turn-signal state, plus unassigned raw-byte differences. It does not claim a physical button press from a status change; its report can be exported as JSON.
- Three local profile drafts for the eKFV variant, export, and guarded single-profile writes. Writes require explicit stationary confirmation, a fresh complete observation, authenticated protocol state and successful readback.
- Local analysis for binary dumps, Intel HEX and the documented Teverun trailer, native JSON captures and text Bluetooth logs. It reports SHA-256, entropy, ASCII fragments, packet counts, CRC quality and byte diffs.
- An offline firmware inspector/patcher for the exact reviewed D5.4.14_11 and R5.4.19 reference images only, plus a local OTA preflight report for HEX integrity and device evidence. Unknown or modified images are rejected; firmware transfer stays disabled because browser transport and recovery have not been qualified on hardware.
- A simulated demo session so the UI can be explored without hardware.

## Run locally

```bash
npm install
npm run dev
```

Use Chrome or Edge on a secure origin (localhost is allowed) for Web Bluetooth. iOS browsers do not expose the required Web Bluetooth API. The tests and production build are:

```bash
npm test
npm run build
```

## Data and safety boundary

The project reads and writes only the data you explicitly select or the Bluetooth device you explicitly choose. Imported files stay in the browser tab. A capture is a collection of observed packets, not a complete recovery backup. Firmware patching is content-gated to reviewed hashes and does not send a file to hardware.

The protocol implementation is independent. Public references, including a focused review of the linked Android BLE and OTA source, are available in [the protocol notes](docs/protocol.md) and [source review](docs/tr-lb-edition-review.md). Teverun is a trademark of its owner; TEV LAB is independent and unofficial.

## Deployment

GitHub Pages serves the generated site from the `gh-pages` branch. Run `npm run deploy` to test, build and publish the generated files using your existing Git credentials. The source branch is managed separately with normal Git commits and pushes. The deployed path is `https://oxem-s.github.io/teverun-lab/`.
