# Hello Blink printer protocol

This note records the protocol used by the nearby Hello Blink printer and the
evidence used to identify it. The target is the device supplied by the user,
not the unrelated `RW-BLE` advertiser that was also nearby.

## Target identity

- Advertised name: `HB-6A43`
- Public Bluetooth address: `26:00:01:03:6A:43`
- macOS CoreBluetooth identifier: `B0143FDC-9B62-201A-1656-2416206E3417`
- Manufacturer data: `00 00 26 00 01 03 6A 43`
- ATT MTU observed during the live probe: 527
- Pairing/encryption: not required for the BLE GATT connection
- Idle disconnect observed after roughly 17 seconds

The Android app's decompiled `BluetoothFragment` explicitly includes names
containing `HB` (except names containing `_ble` or `-le`) as well as `YHK`.
This confirms that `HB-6A43` is the intended Hello Blink hardware family.

## BLE transport

The device exposes the Microchip/ISSC Transparent UART service.

| Role | UUID | Properties |
| --- | --- | --- |
| Service | `49535343-fe7d-4ae5-8fa9-9fafd205e455` | primary service |
| TX, host to printer | `49535343-8841-43f4-a8d4-ecbe34729bb3` | write, write without response |
| RX, printer to host | `49535343-1e4d-4bd9-ba61-23c647249616` | notify |
| Auxiliary write | `49535343-6daa-4d02-abf6-19569aca69fe` | write |
| Auxiliary write/RX | `49535343-aca3-481c-91ec-d85e28a60318` | write, notify |

Use TX `...8841` for print traffic. Enable RX `...9616` when reading query
responses. The exact same primary TX/RX pair is used by tested YHK/WalkPrint
printers in the open-source implementation linked below.

Although the HelloBlink Android APK uses Bluetooth Classic RFCOMM/SPP UUID
`00001101-0000-1000-8000-00805f9b34fb`, the bytes carried over the stream are
plain ESC/POS. The target exposes the same ISSC BLE UART profile as tested YHK
implementations, making that the expected transport for the same bytes from Web
Bluetooth. A live print is still the final end-to-end validation.

### BLE pacing

Use 182-byte writes with about 40 ms between writes and allow about 1500 ms
after the final chunk. This is conservative even though the observed ATT MTU is
527: the limiting resource is the printer's small internal buffer. If an image
is truncated at the bottom, increase the inter-chunk delay to 50-60 ms. If the
output develops horizontal white bands, reduce the delay.

## Print command stream

The HelloBlink 1.1.8 print task uses this sequence:

1. Set density: `1D 49 F0 nn`
2. For multiple copies only: `1D 49 F8 cc`
3. Initialize each image: `1B 40`
4. Send the raster command and bitmap
5. Wait 250 ms
6. Normal paper advance: `0A 0A 0A 0A`

For label/tag stock, the final paper advance can instead be the ASCII command
`LABELAT1` (`4C 41 42 45 4C 41 54 31`). The related calibration command found
in the app is `LABELV1` (`4C 41 42 45 4C 56 31`).

The density values used for current/private firmware are:

| Setting | Decimal | Hex |
| --- | ---: | ---: |
| Light | 12 | `0C` |
| Medium/default | 15 | `0F` |
| Dark | 18 | `12` |

Older firmware uses 5/10/15. A separate public-firmware profile uses 20/25/30.
The app also contains a speed command, `1D 49 F1 ss`; current firmware selects
`ss=32` (50 decimal), while old variants contain `03`, `05`, `14`, and `1E`.
The print task sends the speed command only for old private firmware.

### Raster encoding

The bitmap is standard ESC/POS `GS v 0` raster data:

```text
1D 76 30 00 xL xH yL yH [bitmap bytes]
```

- `x` is the number of bytes per row, little-endian.
- `y` is the height in dots, little-endian.
- The vendor app defaults this model family to 384 dots, and compatible tested
  YHK heads are 384 dots, so `x = 48` and the width field is `30 00`.
- Data is row-major.
- Each byte is MSB first: bit 7 is the leftmost pixel.
- `1` prints a black dot; `0` leaves the dot white.

For a 384 by `h` image, the complete raster header is therefore:

```text
1D 76 30 00 30 00 hL hH
```

The vendor app calculates approximate luminance as
`(38*R + 75*G + 15*B) >> 7`, thresholds at 128, and applies Floyd-Steinberg
error diffusion. Rendering all content, including text, to a 384-pixel-wide
canvas avoids relying on partially supported ESC/POS text commands.

## Read-only query commands

The app uses these commands after connecting:

| Query | Bytes | Expected response form |
| --- | --- | --- |
| Status/version/battery/DPI | `1E 47 03` | ASCII containing `SV=`, `VOLT=`, `DPI` |
| Serial number | `1D 67 39` | ASCII containing `sn:` |
| Product/factory ID | `1D 67 69` | ASCII containing `id:` |

These commands are not required to print when the model is already known to be
384 dots wide. The cloud authorization performed by the vendor Android app is
an app-side gate; no corresponding authentication, encryption, framing, or
checksum appears in the printer byte stream.

## Evidence and compatible open source

- [YHK Mini Printer](https://github.com/joshmcarthur/yhk-mini-printer) is an MIT
  Web Bluetooth implementation tested on YHK/WalkPrint-family printers. Its
  [protocol notes](https://github.com/joshmcarthur/yhk-mini-printer/blob/main/docs/protocol.md)
  document the same ISSC UUIDs, 384-dot ESC/POS raster format, and BLE pacing.
- [YHK-Cat-Thermal-Printer](https://github.com/abhigkar/YHK-Cat-Thermal-Printer)
  is an independently reverse-engineered Classic Bluetooth implementation for
  a WalkPrint-compatible YHK printer. Its Python code uses the same query,
  initialization, density, raster, and feed commands.
- The common cat-printer `AE30/AE01/AE02` protocol is a different device family
  and is not applicable to this target.

The vendor APK used for static inspection was HelloBlink 1.1.8 package
`com.efercro.helloblink`. The downloaded XAPK SHA-256 was
`d14e849c877b8826b90d6cf57eb46149c46ade7df8f0f6d45555e5df97811b6e`;
the extracted base APK SHA-256 was
`aa16063b7acd86d7915978d0d78591f9b7c7410e83fa61f5baa5c4b246604524`.
