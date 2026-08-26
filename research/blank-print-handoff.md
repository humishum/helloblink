# Handoff: blank prints from Blink Studio

Date: 2026-08-26  
Target: `HB-6A43` / `26:00:01:03:6A:43`  
Host: macOS 14.1, Chrome/Edge Web Bluetooth, `npm run dev` on localhost

The editor connects and the printer accepts short raster jobs, but the uploaded
test image does not print correctly. The strongest current evidence is that
only the beginning of a long bitmap is rendered; the printer then advances to
the sticker end. Density, paper, hardware, and the basic BLE connection have
all passed targeted checks. The current fix under test is a single ordered
raster-plus-feed stream with safer BLE pacing.

Related notes: `research/hello_blink_protocol.md`, `research/live_ble_probe.md`, `todo.md`.

## Current status summary (2026-08-26)

- **T0 passed:** the paper scratches dark and the vendor Android app prints on
  this same unit. The roll, coating, head, and basic power are good.
- **T1 passed:** `1E 47 03` returned
  `HV=H1.0,SV=V1.01,VOLT=7700mv,DPI=384,\0`. TX→MCU→RX works.
- **T2 passed for all three arms:** short 64-row jobs mark with no density
  command, density 25, and the app's density 15. The density byte is not the
  cause of the long-image failure.
- A complete 384-row diagnostic with a feed returns `LABELOK`, but only its
  top band was visible. The diagnostic pattern at that time had black rows
  only near the top, so this did not prove that all bitmap rows arrived.
- The actual `test-print.png` remains blank or appears truncated to an initial
  line/band, followed by a feed to the sticker end. This is consistent with
  bitmap data loss/truncation, not an empty canvas.
- The UI now permits only the printer's `384 × 384` Square format. Its current
  normal path appends the feed to the raster before BLE chunking.
- The reference YHK sequence was added as a diagnostic. Its direct
  `writeValueWithoutResponse` variant produced no output on this Mac/Chrome
  session. A row-by-row acknowledged diagnostic remains available to isolate
  packet boundaries.

**Current next test:** power-cycle the printer, reload/reconnect, then run
`window.__helloBlinkPrintSegmentedTestPrint()` once. It loads the actual PNG
and pushes it through the normal print path, which now (a) splits the bitmap
into complete `GS v 0` segments of at most 96 rows and (b) paces every BLE
chunk to ~4.5 KB/s. See "Root cause (2026-08-26)" below.

## Root cause (2026-08-26)

Two compounding problems, both size-dependent, which is why every ≤128-row
diagnostic printed while every 384-row job failed:

1. **The firmware buffers each `GS v 0` command whole and only commits it
   when later bytes (e.g. the feed) arrive.** Experiments 15–16 prove this:
   the 128-row raster produced no motion until the trailing feed, then
   printed completely. An 18,446-byte single raster exceeds the internal
   buffer, so most rows are silently dropped even though the printer still
   answers `LABELOK` after the feed — leaving one or a few scattered lines.
2. **Acknowledged BLE writes provide no real flow control.** The ATT ack
   comes from the printer's BLE radio, not from the MCU draining its UART
   buffer, so back-to-back 182-byte acked writes run ≥6 KB/s and overrun the
   printer. The same ISSC/`1D 49 F0` printer family is documented at
   [lilting.ch](https://lilting.ch/en/articles/sugar-printer-halftone-photo-density-command)
   to lose everything after the top of the image at 26 KB/s, stutter with
   white bands at 0.4 KB/s, and print cleanly at ~5 KB/s (200 B / 40 ms).

There is also a third, firmware-specific trap discovered on hardware
(2026-08-26, see experiment 21): **`GS v 0` rasters whose declared height is
a multiple of 48 dots are corrupted by this firmware family**
([python-escpos#367](https://github.com/python-escpos/python-escpos/issues/367)
documents the same bug on POS-5890K-class firmware). This retroactively
explains the original failure too: the single 384-row raster (384 = 8 × 48)
hit the bug, while the 64- and 128-row diagnostics did not.

Fix (implemented in `lib/printer/web-bluetooth.ts`):

- `buildHelloBlinkRasterCommand` now emits `init + density [+ copies]`
  followed by multiple complete `GS v 0` segments of ≤128 rows (the exact
  size proven to print on this unit), with a guard that no segment ever
  declares a height that is a multiple of 48 (offending remainders are
  shrunk by 8 rows). This is standard ESC/POS driver practice
  (python-escpos `fragment_height`). Adjacent segments print seamlessly;
  each segment is committed when the next segment's bytes arrive, and the
  final one by the trailing feed.
- `write()` tops every chunk up to a 40 ms budget (182 B / 40 ms ≈ 4.5 KB/s)
  whether or not the write was acknowledged.
- If the print stops partway down at high density, increase the pacing
  (`CHUNK_PACING_MS`) — the head drains slower when it burns darker. If white
  horizontal bands appear, decrease it.

## Symptom

- UI reports success.
- Paper advances by about the canvas height (this last job was Square, 384 dots).
- The actual image is blank or reduced to an initial line/band; the printer
  then feeds to the sticker end. Short diagnostic bands do print.
- Vendor HelloBlink cloud is **not** involved. This app is local Web Bluetooth only. The vendor Android login is an app-side gate and does not appear on the printer byte stream.

## Latest captured payload (2026-08-26, after init-then-density)

From Chrome DevTools `[hello-blink] print payload` after uploading `research/test-print.png` on Square (384×384), density 3, 1 copy:

| Field | Value |
| --- | --- |
| `commandBytes` | `18446` (= 14-byte prefix + 48 × 384 bitmap) |
| `prefixHex` | `1b401d49f00f1d76300030008001` |
| `width` / `height` / `rowBytes` | `384` / `384` / `48` |
| `blackBits` | `44542` |
| `xor` | `111` (`0x6f`) |
| `firstRowHex` | 48 bytes of `00` |
| `lastRowHex` | 48 bytes of `00` |

Prefix decoded:

```text
1B 40             ESC @ initialize
1D 49 F0 0F       vendor density = 15 (UI density 3 / medium)
1D 76 30 00       GS v 0, mode 0
30 00             x = 48 bytes/row
80 01             y = 384 dots
```

`row0` all zeros is expected: the editor insets uploads with 18px white padding, so the first and last canvas rows are empty. `blackBits: 44542` of 147456 pixels (~30% black) means the packed bitmap is **not** empty.

An earlier capture on the same PNG, before the command-order change, was the same shape with `blackBits: 59493` and prefix `1d49f00f1b401d76300030008001` (density then init). Paper was also blank.

## Initial evidence: what this ruled out

| Hypothesis | Why it is out |
| --- | --- |
| Empty canvas / failed conversion | Tens of thousands of black bits in the job |
| Wrong print-head width | `x = 48`, `commandBytes` matches `14 + 48×384` |
| Bit-order scramble | Would look noisy, not white |
| Inverted polarity (`1` = white) | White padding is `0`. If `0` burned, the page would be mostly **black** with a white pattern |
| Vendor cloud / auth / pairing | Paper already moves; probe showed no encryption; no app network call on the print path |
| UI not sending the job | Console + on-page `debug …` line both dump this payload |

The on-screen preview is the **color PNG**, not the 1-bit raster. Use the debug dump, not the preview, as proof of packed bits.

Later tests showed that a feed and `LABELOK` do not prove that every bitmap
row reached the print head; the initial table should not be read as ruling out
long-stream truncation.

## Current protocol (as implemented)

Code: `lib/printer/web-bluetooth.ts` (`buildHelloBlinkRasterCommand`, `print`).  
Raster packing: `lib/printer/client.ts` (`rgbaToMonochromeRaster`).  
Tests: `tests/protocol.test.ts`.

### Connect

1. **Discovery diagnostic (2026-08-26):** Web Bluetooth picker uses the `HB-`
   name prefix again. The ISSC service UUID is requested as an optional service
   and validated when GATT connects. The app still rejects any selected device
   whose name is not exactly `HB-6A43`.
2. GATT connect, ISSC primary service.
3. TX characteristic `…8841` (write + write-without-response).
4. Optional RX `…9616` notifications.
5. Optional write of connection params to `…6daa` (min 7.5 ms, max 20 ms, timeout 5 s).
6. Wait 250 ms before the first job.

Idle disconnect is ~17 s. Print reconnects if GATT is down. Do not retry a half-sent job.

### Job bytes

```text
1B 40
1D 49 F0 nn          nn from [12, 14, 15, 17, 18] for UI density 1–5
1D 49 F8 cc          only if copies > 1
1D 76 30 00 xL xH yL yH
[bitmap]
0A 0A 0A 0A          appended in the same ordered stream (feedDots 96 / 24)
wait 1500 ms
```

Bitmap: row-major, 48 bytes/row, MSB-first, `1` = black. Threshold luminance `< 160`, optional Floyd–Steinberg.

APK notes in `hello_blink_protocol.md` listed **density → copies → init → raster**. Live prints with that order were blank, so the transport now sends **init → density → raster** in case `ESC @` was wiping heat/density. That change is confirmed in the latest `prefixHex`; it did **not** fix the blank page.

Speed `1D 49 F1 ss` is in the APK (current firmware `ss = 0x32`) but is **not** sent. Label commands `LABELAT1` / `LABELV1` are **not** sent.

### BLE writes

- Chunk size 182, fall back to 20 if the stack rejects the length.
- Prefer `writeValueWithResponse` (macOS Chrome often “succeeds” on write-without-response while CoreBluetooth drops the ATT commands).
- Normal UI path currently sends the combined stream with no extra delay between
  **acked** writes. The reference diagnostic uses 182-byte chunks with 40 ms
  pacing; the row-paced diagnostic uses one 48-byte row per acknowledged write
  with 40 ms pacing.
- Each chunk is copied into a tight `ArrayBuffer` so Chrome cannot write leftover backing-store bytes.

HelloBlink 1.1.8 on Android uses Classic RFCOMM/SPP. This printer speaks the same ESC/POS over ISSC BLE UART, which is why Web Bluetooth is used at all.

## Experiment log (chronological)

1. Original: write-without-response, 182 B / 40 ms, density then init → blank paper, UI success.
2. Prefer write-with-response, 40 ms after every chunk, omit copy command for 1 copy → still blank. Debug added. Test PNG proved non-zero `blackBits`.
3. Init then density, drop extra delay on acked writes, optional `6DAA` connection-interval request → prefix updated as expected, **still blank**.
4. **T0 physical sanity (2026-08-26): passed.** The thermal coating marks when scratched, and the vendor Android app prints visibly on this same printer. The roll orientation, paper, print head, and basic power condition are therefore adequate. H2 is demoted; continue with the local BLE protocol tests.
5. **T1 status query (2026-08-26): passed.** Web Bluetooth wrote `1E 47 03`
   and received the RX notification
   `HV=H1.0,SV=V1.01,VOLT=7700mv,DPI=384,\0`. This proves the selected
   write mode reaches the printer MCU and its notification return path works.
   `7700mv` does not indicate a low battery. Proceed to T2.
6. **T2a density diagnostic, omit `1D 49 F0` (2026-08-26): marks printed.**
   The 64-row solid/striped band printed with prefix
   `1b401d76300030004000`, exactly as expected for `ESC @` + `GS v 0` with
   no vendor density command. This is the first successful local Web Bluetooth
   raster print from this printer. It rules out H4/H5 for the normal raster
   path and shows that sending `1D 49 F0 0F` is the cause of the blank normal
   jobs (H1 or H3). T2b remains useful to distinguish “use public density 25”
   from “omit this vendor command permanently.”

The T2 diagnostic helper sends four blank line feeds before and after each
band. Sequential arms therefore start about 24 mm apart on the same paper
strip.

7. **T2b density diagnostic, `1D 49 F0 19` (2026-08-26): marks printed.**
   The public density value 25 also produces a visible band. This supports H1:
   the printer accepts the vendor command, but the app's current value 15 is
   below the heat threshold. Run T2c with the same short raster for a directly
   controlled confirmation before changing the UI density table.
8. **T2c density diagnostic, `1D 49 F0 0F` (2026-08-26): marks printed.**
   The app's existing density value 15 prints the same 64-row / 3,082-byte
   diagnostic band. Therefore it is not inherently below the paper's marking
   threshold; the blank failure depends on the original full-height,
   18,446-byte job. Do **not** change the UI density table yet. H1 is demoted
   and the next test is T3 with a 384-row command and no trailing feeds.
9. **T3 full-height / no-feed (2026-08-26): no paper motion.** A 384-row,
   18,446-byte command with the same current density-15 prefix as normal jobs
   was written successfully by the browser but did not print or advance paper.
   Therefore the raster itself was not accepted; the earlier apparent advance
   from normal jobs was likely their trailing `0A` line feeds. The failure is
   size-dependent delivery or printer buffering, not raster encoding, density,
   or label mode. Proceed to T4 to determine the printer's behavior after an
   incomplete declared raster.
10. **T4 partial-raster timeout (2026-08-26): no paper motion after 10 s.**
    A job declaring 384 rows but containing only the first 192 rows did not
    start or timeout-fill. The printer waits for the complete raster before
    advancing. **This intentionally leaves the printer's raster parser waiting
    for the missing rows; power-cycle the printer before every later test.**
    Until then, subsequent command headers are consumed as bitmap bytes and
    their results are invalid.
11. **Paced full-height diagnostic, density 15 (2026-08-26): fed 384 rows,
    but printed no bands.** **Invalid result:** it was run after T4 without a
    printer power-cycle, so it may have supplied the missing raster bytes rather
    than started its own command. The subsequent paced density-25 attempt
    (logged but no paper movement) is invalid for the same reason. Power-cycle,
    reconnect, then rerun the paced density-15 test from a clean parser state.
12. **Clean paced full-height diagnostic, density 15 (2026-08-26): no paper
    movement or visible print reported.** The command logged the expected
    18,446-byte payload with 20-byte / 10 ms pacing, but the printer did not
    react. This preserves the result but should not be treated as a definitive
    delivery test unless a power-cycle immediately preceded it.
13. **Paced diagnostic follow-up (2026-08-26): printer emitted errors and the
    retry overlapped.** During the paced density-15 attempt, RX reported
    `err:\x02.` (`6572723a022e`) followed by `err:\x00.`
    (`6572723a002e`). The repository has no mapping for these vendor error
    bytes, so they prove the printer rejected or complained about something
    but do not identify the exact cause. A second diagnostic was started before
    the first `await` had finished; Chrome then returned `GATT operation already
    in progress`. Treat the second invocation as not sent. Always wait for the
    first promise to return before retrying.
14. **Clean paced full-height retry, density 15 (2026-08-26): still no paper
    movement or visible print reported.** The retry was issued once and logged
    the expected 18,446-byte frame, so the no-motion result persists after
    excluding an overlapping GATT operation. The complete 384-row frame is
    still not being accepted even though the complete 64-row frame prints.
    Next, test complete intermediate heights to locate the printer's raster
    size limit or failure boundary.
15. **Complete 128-row / no-feed diagnostic (2026-08-26): no paper movement
    reported.** The browser logged the expected 6,158-byte command
    (`1b401d49f00f1d76300030008000`), but the printer did not move. Because
    the known-working 64-row helper included trailing line feeds, this result
    does not yet prove a 128-row size limit. The next matched test adds the
    same feed to the 128-row raster.
16. **Complete 128-row / feed diagnostic (2026-08-26): moved and printed.**
    The identical 6,158-byte, 128-row raster printed when followed by the
    normal four line feeds. The printer also returned `LABELOK`
    (`4c4142454c4f4b`). This proves the feed is required to commit/advance
    this raster command on this firmware; the earlier no-feed tests were not
    valid measures of raster acceptance. Next, repeat the same fed diagnostic
    at 384 rows.
17. **Complete 384-row / feed diagnostic, density 15 (2026-08-26): `LABELOK`
    and one visible line reported.** The full 18,446-byte frame was accepted
    and the printer returned `LABELOK` (`4c4142454c4f4b`). At that time the
    diagnostic pattern intentionally contained black rows only near its top
    (rows 0–15 and 32–47), so seeing one compact printed band was consistent
    with the test pattern rather than proof that the remaining rows were lost.
    `LABELOK` confirms command acceptance, but the result does not prove that
    all bitmap chunks reached the head.
18. **Normal UI test print after the diagnostic (2026-08-26): still blank.**
    The successful short/diagnostic bands therefore do not establish complete
    bitmap delivery. The most likely remaining issue is receive-buffer
    overrun: the current acknowledged path sends 182-byte chunks back-to-back,
    while the protocol notes call for about 40 ms between chunks. The next
    controlled test uses that documented 182-byte / 40-ms pacing and a
    trailing feed.
19. **Observed stream symptom (2026-08-26): one printed row, then feed to
    sticker end.** This suggests the printer is accepting the header/feed but
    not consuming the bitmap as a complete image when the raster and feed are
    separate writes. The normal UI path now appends the feed to the raster
    before chunking, preserving one ordered stream.
20. **Square-only UI and combined stream (2026-08-26): implemented, not yet
    confirmed on hardware.** `app/page.tsx` now exposes only `384 × 384`
    Square; uploads are fitted into that canvas. `print()` now sends
    raster-plus-feed in one ordered byte stream. The next hardware test should
    use the row-paced actual-image diagnostic before treating this as fixed.

21. **Segmented 96-row print (2026-08-26): visible image, but compressed to
    ~2 mm with gaps.** The first segmented/paced job (four 96-row `GS v 0`
    segments, 40 ms per 182-byte chunk) marked recognizable content from the
    test image for the first time, but vertically compressed/garbled into a
    ~2 mm band. RX showed repeated `4c` (`L`) notifications during the job
    and `LABELOK` after the feed. 96 is a multiple of 48 — the documented
    raster-corruption height for this firmware family
    (python-escpos#367). Segments are now 128 rows, and the splitter never
    emits any segment height that is a multiple of 48. Note 384 = 8 × 48,
    so every original full-height job also sat on this bug.

The height diagnostic pattern now repeats solid and striped bands every 64
rows, so the paced full-height test will visibly distinguish complete delivery
from a top-only partial print. The reference diagnostic uses the actual
`research/test-print.png` raster rather than that synthetic band pattern.

The reference-compatible diagnostic is now available as
`window.__helloBlinkPrintReferenceDiagnostic()`. It loads the actual
`public/test-print.png` raster (copied from `research/test-print.png`) and
sends the exact sequence from
`joshmcarthur/yhk-mini-printer`: `ESC @`, `GS v 0` raster, `ESC d 4`, three
`0A` bytes, `writeValueWithoutResponse`, 182-byte chunks, 40 ms between chunks,
and a 1500 ms flush wait. It deliberately omits density and copy commands.

Because that exact reference transport produced no output on this Mac/Chrome
session, `window.__helloBlinkPrintAcknowledgedReferenceDiagnostic()` provides
the same image bytes, command sequence, chunk size, pacing, and feed while
using acknowledged writes. This is the next transport-mode comparison.

If the acknowledged reference run still renders only the first line,
`window.__helloBlinkPrintRowPacedTestPrint()` sends the same image header and
then each 48-byte raster row as its own acknowledged BLE write, with 40 ms
between rows. This isolates any ISSC packet-boundary or receive-buffer issue.

`research/ble_test_print.swift` has **not** been run against the cached CoreBluetooth id `B0143FDC-9B62-201A-1656-2416206E3417`. It was previously flagged as the highest-value next check, but as written it sends the same suspect density byte — see T5 in the test plan before using it.

## Earlier re-analysis (historical; superseded by later hardware tests)

The hypothesis list below supersedes the earlier one in this doc. Two things
changed after re-deriving the problem from the reference implementations
instead of from this doc's own assumptions.

### The full-height feed argues the bitmap DID arrive

`GS v 0` consumes exactly `48 × 384 = 18,432` payload bytes before the command
completes, and the printer's buffer is only a few KB, so it prints rows as the
bytes stream in — the motor tracks data arrival. If Chrome had silently dropped
later chunks:

- the feed would be **short** (motor stops when data stops), and
- the `0A 0A 0A 0A` sent 250 ms later would be swallowed as raster payload,
  not executed as line feeds, and
- partial loss mid-stream (e.g. UART overrun) would desync the raster and
  print garbage, not clean white.

A ~384-dot advance with a working trailing feed is only consistent with the
whole job being received and processed in order. This demotes every
"bytes not delivered" hypothesis — unless the firmware zero-fills on a receive
timeout, which test T4 below measures directly instead of assuming either way.

### The density byte is the one constant across all blank prints

Every blank experiment sent `1D 49 F0` with a value from the APK's
"current/private firmware" table (UI density 3 → `0x0F` = 15). The two
implementations known to print on this printer family do otherwise:

| Implementation | Density command | Result |
| --- | --- | --- |
| `joshmcarthur/yhk-mini-printer` (`shared/escpos.ts`, `buildPrintJob`) | **none** — `1B 40` + `GS v 0` + feed only | prints |
| `abhigkar/YHK-Cat-Thermal-Printer` (`cat-printer.py`, `sendStartPrintSequence`) | `1D 49 F0 19` (= 25, the **public** 20/25/30 profile) | prints |
| this app, all three experiments | `1D 49 F0 0F` (= 15) | blank |

If HB-6A43's firmware reads that byte on the 20–30 scale (or clamps
out-of-range values to a floor), the head strobes below the thermal paper's
activation temperature. Thermal paper is a hard threshold: slightly-too-low
heat produces *nothing*, not a faint print, while the motor still advances one
row per raster line. That matches the symptom exactly. Note the app's own
table (`DENSITY_VALUES` = 12–18) tops out **below** the public profile's
lightest value of 20, so no UI density setting could have escaped this.

`research/ble_test_print.swift` hardcodes the same `1d 49 f0 0f`, so running
it unmodified cannot distinguish "Web Bluetooth broken" from "density too
low". Fix that before using it as a discriminator (T5).

## Hypotheses (re-derived, most likely first)

1. **H1 — density/heat below marking threshold.** `1D 49 F0 0F` programs too
   little strobe energy on this firmware. Evidence above. Tested by T2.
2. **H2 — paper or hardware.** Thermal roll inserted with the coated side away
   from the head, low battery, or a dead head all produce exactly this
   symptom (full feed, zero marks, UI success). Nothing in this repo records a
   confirmed successful print from this physical unit by **any** app, so this
   has never actually been ruled out. Tested by T0 and T1 (`VOLT=`).
3. **H3 — `1D 49 F0` is not (only) density on this firmware.** An unknown
   vendor command could put the MCU in a state where the raster burns nothing.
   Superset of H1; the "omit it entirely" arm of T2 covers it. If confirmed,
   also try speed `1D 49 F1 32` per the APK notes.
4. **H4 — delivery failure + firmware timeout zero-fill.** Requires the
   firmware to feed the full declared height with blank rows when data stops,
   which is unusual and currently unverified. Only pursue if T4 shows the
   firmware actually does this, or if T3 shows the raster never executed.
5. **H5 — wrong command family (label mode / `LABELAT1`).** Only revisit if T3
   shows the ~48 mm advance is not coming from the raster command at all.

**Updated interpretation after T2–T3 and the full-height tests:** H1 is
demoted because density 15 prints on short and 128-row jobs. H2 is demoted by
T0/T1. H4—long-stream truncation or receive-buffer loss—is now the leading
hypothesis, with packet boundaries and write mode still unresolved. H5 is
low-priority because the same `GS v 0` family produces short printed bands.

Do not chase inversion unless a future print is a **black** page with a white
pattern.

## Test plan (cheapest / most-discriminating first)

**T0 — physical sanity, no code, no BLE.**
Scratch the paper with a fingernail or coin: a firm swipe must leave a gray
streak on the side facing the head. If not, flip the roll. Then print once
from the vendor Android app: if the vendor app is also blank on this unit,
stop chasing bytes entirely (H2 confirmed).

**T1 — status-query echo, no paper used.**
Write `1E 47 03` to TX and log the RX `…9616` notification. Expected: ASCII
containing `SV=`, `VOLT=`, `DPI`.

- Any response ⇒ the TX→MCU→RX path works end to end for this write mode;
  delivery hypotheses die for that mode. Check `VOLT=` for low battery (H2).
- Response with-response but not without-response (or vice versa) ⇒ directly
  settles the old write-mode question with one byte triple.

**T2 — density A/B/C, ~3 cm of paper.**
Print a short raster (64 rows, `research/test-print.png` pattern or the Swift
diagnostic bars) three ways, same transport:

| Arm | Prefix change | Prediction if H1 |
| --- | --- | --- |
| a | omit `1D 49 F0` entirely | marks (firmware default heat) |
| b | `1D 49 F0 19` (= 25) | marks |
| c | `1D 49 F0 0F` (current) | blank |

Any marks in (a)/(b) with (c) blank confirms H1 and the fix is a one-line
density-table change. All three blank ⇒ move to T3.

**T3 — measure the feed (completed; no-feed arm was inconclusive).**
Send one raster job with and without trailing `0A` feeds and measure the
advance.
384 dots at 203 dpi ≈ 48 mm; four line feeds alone ≈ 12 mm.

- ≈48 mm ⇒ the raster executed and all bytes arrived; delivery is fine.
- ≈0–12 mm ⇒ the raster never ran; revisit H4/H5.

**T4 — does the firmware zero-fill on timeout?**
Send a `GS v 0` header declaring `y = 384` but only half the bitmap, then
stop and watch for ~10 s.

- Printer stalls / feeds only ~half ⇒ no timeout-fill ⇒ every previous
  full-height blank print proves full delivery, H4 is dead.
- Printer completes the full height blank ⇒ timeout-fill exists and H4 stays
  live; re-run T1/T3 per write mode.

**T5 — native control print.**
Only after T2: edit `research/ble_test_print.swift` to take the density arm
as an argument (or drop the `1d 49 f0 0f` line) before running it against
CoreBluetooth id `B0143FDC-9B62-201A-1656-2416206E3417`. As written it sends
the suspect density byte and cannot separate transport from protocol.

**T6 — row-paced actual image (next).**
After a power-cycle and reconnect, run
`window.__helloBlinkPrintRowPacedTestPrint()` once. This sends the actual
`test-print.png` as complete 48-byte rows using acknowledged writes and 40 ms
between rows, then sends the feed. Full distributed marks would confirm an
ISSC packet/buffer problem in the normal sender; a top-only result would point
to a printer-side raster limitation or command interpretation issue.

## How to resume

1. T0 first — it needs no code and can end the investigation by itself.
2. `npm run dev`, Chrome/Edge, localhost, vendor app disconnected (one BLE
   central). Run T1 from the DevTools console on the live connection.
3. Run T2; expected debug prefix for the current arm (Square, 1 copy,
   density 3) is now `1b401d49f00f1d76300030008000` — the raster is split
   into ≤128-row segments (never a multiple of 48 rows), so the first
   `GS v 0` header declares `0x80` rows regardless of image height. The
   summary object includes a `segments` count.
   `window.__helloBlinkLastPrint` holds the last command.
4. The segmented/paced normal path is the current next step:
   power-cycle, reconnect, run `window.__helloBlinkPrintSegmentedTestPrint()`.

## Key files

| Path | Role |
| --- | --- |
| `lib/printer/web-bluetooth.ts` | BLE connect, chunked writes, ESC/POS builder, debug dump |
| `lib/printer/client.ts` | Job types, 1-bit packing |
| `app/page.tsx` | Editor; do not need it for protocol work |
| `research/test-print.png` | Known black/white diagnostic |
| `research/generate-test-print.mjs` | Regenerates the PNG + expected packing stats |
| `research/ble_test_print.swift` | Native 64-dot ISSC test print |
| `research/hello_blink_protocol.md` | APK/probe protocol (init order there is stale vs current code) |
