# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Makers, tinkerers, and creators who want to quickly draw, format, dither, and print graphics, notes, or photos directly to Bluetooth Low Energy (BLE) thermal pocket printers (such as HB-6A43) from their browser without needing proprietary vendor mobile apps or accounts.

## Product Purpose
Provide a fast, private, local-first web interface to compose, transform, and print 384-dot raster images directly to portable BLE thermal printers via Web Bluetooth.

## Positioning
Direct browser-to-hardware printing with client-side 1-bit ESC/POS raster generation and live Floyd-Steinberg / threshold dithering preview—zero telemetry, zero cloud dependencies, and zero vendor lock-in.

## Operating Context
- Running in Chromium-based browsers (Google Chrome, Microsoft Edge, Opera, Brave) supporting the Web Bluetooth API.
- Interacting with BLE thermal printers advertising `HB-*` services (ISSC BLE service `49535343-FE7D-4AE5-8FA9-9FAFD205E455`).
- Physical limitations: 384-dot width thermal paper rolls, paced 182-byte chunk transmissions, BLE idle timeouts (~17s), and single-central connection limits.

## Capabilities and Constraints
- Direct BLE connection and automatic reconnection before print jobs.
- Interactive drawing canvas (pen, eraser, line weight, clear) and image file upload (PNG, JPEG, WebP) with drag-and-drop.
- Image transformation tools (scale, fit, fill, rotate 90°, flip horizontal/vertical).
- Live dithering algorithms (Floyd-Steinberg error diffusion and threshold) with threshold tuning.
- Print job controls: density presets (lightest to darkest), copy count (1–5), line feeds.
- Constraints: Requires Web Bluetooth (unsupported in Safari, Firefox, or iOS browsers); desktop/mobile Chrome on supported OSes only.

## Brand Commitments
- Name: Blink Studio (hello-blink-local)
- Tone: Tactical, clean, tool-focused, reliable hardware craft.

## Evidence on Hand
- Protocol test suite: `tests/protocol.test.ts`
- Research documentation: `research/live_ble_probe.md`, `research/ble_test_print.swift`
- Protocol implementation: `lib/printer/client.ts`, `lib/printer/web-bluetooth.ts`
- Hand-off task list: `todo.md`

## Product Principles
1. **Hardware Respect**: Always pace chunks reliably (182-byte packets with proper inter-packet delays) to avoid buffer underruns or printer lockup.
2. **Local & Private**: All image processing, canvas operations, and rasterization happen purely in client-side memory.
3. **What You See Is What You Print**: Real-time 384-dot binary raster preview accurately reflects physical paper output.
4. **Immediate Feedback**: Clear visual indicator of printer connection state, transmission progress, and error diagnostics.

## Accessibility & Inclusion
- Full keyboard and pointer navigation for canvas and control panels.
- High-contrast visual controls and status alerts readable in desktop workshop environments.
