# Blink Studio handoff

**Blocked:** browser prints feed blank paper. See
`research/blank-print-handoff.md` for the latest payload, what is ruled out,
the live protocol, and the next checks (native `ble_test_print.swift` first).

This is the remaining work after protocol discovery and the first local build.

## Already completed

- [x] Identified the live target as `HB-6A43` / `26:00:01:03:6A:43`.
- [x] Captured the target's ISSC BLE service and write/notify characteristics.
- [x] Confirmed the APK's unframed ESC/POS protocol and 384-dot raster width.
- [x] Built the drawing, upload, drag/drop, transform, dithering, preview, and
      print-settings UI.
- [x] Added a direct Web Bluetooth transport with reconnect handling,
      182-byte pacing, density/copy commands, raster encoding, and final feed.
- [x] `npm test`, `npm run lint`, and `npm run build` pass.

## Must verify on the physical printer

- [ ] Compile and run `research/ble_test_print.swift` against the cached
      CoreBluetooth identifier in `research/live_ble_probe.md`. Confirm the
      small diagnostic raster prints without truncation or duplicate output.
- [ ] Run one end-to-end print from the browser UI using a drawing, then a
      photo upload. Confirm that `HB-6A43` is the selected device and that the
      output is centered, upright, and the expected 384 dots wide.
- [ ] Verify all five density settings, dithering on/off, 1–5 copies, each
      canvas height, rotate/flip, and long-strip output.
- [ ] Confirm that four final line feeds leave the sticker/roll positioned
      correctly. Test `LABELAT1` and `LABELV1` only if label stock needs
      automatic advance or calibration.
- [ ] If the bottom of an image is lost, increase `CHUNK_DELAY_MS` from 40 ms
      to 50–60 ms. If white horizontal bands appear, tune the delay downward.
- [ ] Confirm behavior after the printer's observed ~17-second idle disconnect:
      reconnect before printing and show a useful error if the link drops
      mid-job (do not blindly retry a partially sent job).

## Still to develop

- [ ] Add optional read-only status queries over RX notifications:
      `1E 47 03` (status/DPI), `1D 67 39` (serial), and `1D 67 69` (product
      ID). Parse responses and replace the current static diagnostics where
      possible.
- [ ] Decide whether density levels should remain the current interpolated
      five-step UI or expose the firmware-native light/medium/dark values
      (`0C/0F/12`) directly.
- [ ] Add a mock Web Bluetooth transport test for connect, disconnect, chunk
      pacing, and write ordering; keep the existing ESC/POS vector tests.
- [ ] Add browser-level smoke testing in Chrome/Edge for the permission picker,
      canvas pointer/touch drawing, image upload, and print error states.
- [ ] Add a clear Chrome/Edge-only compatibility message and document that
      Safari/Firefox do not provide Web Bluetooth for this local workflow.
- [ ] Refresh the README with the Blink Studio quick start, hardware
      prerequisites, Chrome/Edge requirement, target identity, and protocol
      references. Include attribution to the MIT-licensed YHK implementation.
- [ ] Decide whether to keep or remove unused starter Cloudflare/D1/Drizzle
      scaffolding for a smaller local-only distribution.
- [ ] Add a release/run script that starts the local server and prints the URL;
      optionally provide an Electron/native bridge for browsers without Web
      Bluetooth.

## Known limitations and safety notes

- [ ] A browser cannot select a BLE device by MAC alone; the picker is filtered
      to `HB-*`, and the exact target is checked by the advertised name.
- [ ] Disconnect the vendor app before connecting; BLE peripherals generally
      accept only one central connection at a time.
- [ ] Do not send arbitrary bytes to nearby devices. The `RW-BLE` / `1910`
      device observed during probing was a different peripheral and was
      deliberately excluded.
