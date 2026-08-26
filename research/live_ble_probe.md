# Live BLE probe: HB-6A43

Probe date: 2026-08-26 (macOS 14.1, Apple Silicon)

All device operations in this probe were read-only: passive scans, one GATT
connection, service/characteristic/descriptor discovery, and descriptor reads.
No characteristic writes were made and notifications were not enabled.

## Host and adapter

- `uname -a` reports Darwin 23.1.0 / arm64.
- `sw_vers` reports macOS 14.1 (23B2073).
- `ioreg -r -c IOBluetoothHCIController -l` reports a built-in, active,
  connected `IOBluetoothHCIController` and the `AppleBluetoothModule`.
- CoreBluetooth reports `poweredOn`, authorization `allowedAlways` (raw 3).
- `system_profiler SPBluetoothDataType -detailLevel full` returned no controller
  dictionary even though IOKit and CoreBluetooth both confirmed the adapter.

## Target identification

Command (after compiling `research/ble_scan.swift`):

```sh
/tmp/hello-blink-probe/ble_scan 25 49535343-FE7D-4AE5-8FA9-9FAFD205E455
```

Result:

```text
adapter state=poweredOn authorization=3
scan start seconds=25
found id=B0143FDC-9B62-201A-1656-2416206E3417 name=HB-6A43 localName=HB-6A43 rssi=-52 connectable=1 txPower=- services=49535343-FE7D-4AE5-8FA9-9FAFD205E455 overflow=- solicited=- manufacturer=0000260001036a43 serviceData=-
scan stop
```

The manufacturer payload contains a two-byte `0000` company field followed by
the exact target address bytes `26 00 01 03 6a 43`. macOS `bluetoothd` logs also
independently identify this peripheral as public address
`26:00:01:03:6A:43`, name `HB-6A43`, BLE 5.1.

## GATT inventory

Command (after compiling `research/ble_gatt.swift`):

```sh
/tmp/hello-blink-probe/ble_gatt B0143FDC-9B62-201A-1656-2416206E3417
```

Result:

```text
connected id=B0143FDC-9B62-201A-1656-2416206E3417 name=HB-6A43
service 49535343-FE7D-4AE5-8FA9-9FAFD205E455 primary=true
characteristic 49535343-1E4D-4BD9-BA61-23C647249616 notify
characteristic 49535343-6DAA-4D02-ABF6-19569ACA69FE write
characteristic 49535343-8841-43F4-A8D4-ECBE34729BB3 writeWithoutResponse,write
characteristic 49535343-ACA3-481C-91EC-D85E28A60318 write,notify
descriptor 49535343-1E4D-4BD9-BA61-23C647249616 2902 value=0
descriptor 49535343-ACA3-481C-91EC-D85E28A60318 2902 value=0
```

There are no characteristics advertising the `read` property. CCCD value `0`
means both notification streams were disabled during the probe.

The system log reports an unpaired, unencrypted connection and negotiated ATT
MTU 527. The printer remotely disconnected the idle link after about 17 seconds,
so an application should write promptly and reconnect/retry when needed.

## Nearby device deliberately excluded

A different device advertised manufacturer bytes ending in ASCII `RW-BLE` and
exposed service `1910` / characteristics `2B11` (write) and `2B10` (notify).
System logs map it to public address `C0:F8:53:25:77:43`; it is not the requested
printer and should not be selected by the application.
