import {
  configurePrinterTransport,
  type PrinterDiagnostics,
  type PrinterJob,
  type PrinterTarget,
  type PrinterTransport,
} from "./client";

/**
 * Port of Cabalist/goodbye-blink's print format and BLE send path.
 * https://github.com/Cabalist/goodbye-blink
 *
 * The Python CLI is the source of truth. Web Bluetooth still needs the ISSC
 * UART UUIDs declared up front; Bleak discovers them by walking GATT.
 */

export const ISSC_SERVICE_UUID = "49535343-fe7d-4ae5-8fa9-9fafd205e455";
export const ISSC_TX_UUID = "49535343-8841-43f4-a8d4-ecbe34729bb3";
export const ISSC_RX_UUID = "49535343-1e4d-4bd9-ba61-23c647249616";

/**
 * ISSC UART write size. goodbye-blink uses 20-byte packets because Bleak
 * writes return immediately and would overrun the printer without tiny slices
 * plus a 30 ms sleep. Chrome Web Bluetooth is the opposite: each write already
 * takes tens of milliseconds, so the extra 20/30 pacing made the head stall
 * between one-row GS v 0 commands. 182 bytes is the characteristic's typical
 * payload and keeps several raster rows in flight per write.
 */
export const BLE_PACKET_SIZE = 182;
const MIN_PACKET_SIZE = 20;
/**
 * Floor for wall-clock time per 182-byte chunk. Chrome writes often already
 * take this long; we only sleep the remainder so a fast write cannot fill the
 * printer's UART faster than the head drains it (~4.5 KB/s).
 */
export const CHUNK_PACING_MS = 40;
/** goodbye_blink.ble.send_ble sleeps 1s after a print. */
const FLUSH_DELAY_MS = 1_000;
/** goodbye_blink.constants.MAX_PRINT_WIDTH */
export const MAX_PRINT_WIDTH = 576;

export const CMD_INIT = new Uint8Array([0x1b, 0x40]);
export const CMD_DENSITY_PREFIX = new Uint8Array([0x1d, 0x49, 0xf0]);
export const CMD_MULTI_COPY = new Uint8Array([0x1d, 0x49, 0xf8]);
export const CMD_RASTER = new Uint8Array([0x1d, 0x76, 0x30, 0x00]);
export const CMD_STATUS = new Uint8Array([0x1e, 0x47, 0x03]);
/** ASCII "LABELAT1" — advance to the next label. */
export const CMD_TAG_NEXT = new Uint8Array([0x4c, 0x41, 0x42, 0x45, 0x4c, 0x41, 0x54, 0x31]);

/**
 * Public density profile from goodbye_blink, stretched across the UI's 5 steps.
 * Python: light=20, medium=25, deep=30. Density 3 (the UI default) is medium.
 */
export const DENSITY_VALUES = [20, 22, 25, 27, 30] as const;

type BluetoothCharacteristicLike = EventTarget & {
  uuid: string;
  properties: {
    write?: boolean;
    writeWithoutResponse?: boolean;
  };
  value?: DataView;
  startNotifications(): Promise<BluetoothCharacteristicLike>;
  writeValue?(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
};

type BluetoothServiceLike = {
  getCharacteristic(uuid: string): Promise<BluetoothCharacteristicLike>;
};

type BluetoothServerLike = {
  connected: boolean;
  connect(): Promise<BluetoothServerLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<BluetoothServiceLike>;
};

type BluetoothDeviceLike = EventTarget & {
  id: string;
  name?: string;
  gatt?: BluetoothServerLike;
};

type BluetoothAccessLike = {
  getDevices?(): Promise<BluetoothDeviceLike[]>;
  requestDevice(options: {
    filters: Array<{ namePrefix?: string }>;
    optionalServices?: string[];
  }): Promise<BluetoothDeviceLike>;
};

function bluetoothAccess(): BluetoothAccessLike | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { bluetooth?: BluetoothAccessLike }).bluetooth;
}

function wait(milliseconds: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds));
}

function isGattValueLengthError(error: unknown) {
  if (error instanceof DOMException && error.name === "InvalidModificationError") {
    return true;
  }
  if (!(error instanceof Error)) return false;
  return /invalid.*length|value too long|InvalidModificationError/i.test(error.message);
}

/** Copy into a tight ArrayBuffer so Chrome cannot write leftover backing-store bytes. */
function standaloneBytes(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function concatBytes(...parts: Uint8Array[]) {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

function bitCount(byte: number) {
  let value = byte;
  let bits = 0;
  while (value) {
    bits += value & 1;
    value >>= 1;
  }
  return bits;
}

export function countBlackBits(pixels: Uint8Array) {
  let bits = 0;
  for (const byte of pixels) bits += bitCount(byte);
  return bits;
}

export function xorChecksum(bytes: Uint8Array) {
  let checksum = 0;
  for (const byte of bytes) checksum ^= byte;
  return checksum;
}

export function hexBytes(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function densityByte(density: number) {
  return DENSITY_VALUES[clamp(density, 1, 5) - 1];
}

/** Density, optional copies, then ESC @ — same order as goodbye_blink.raster. */
export function buildHelloBlinkPrefix(options: PrinterJob["options"]) {
  const copies = clamp(options.copies, 1, 255);
  const parts: Uint8Array[] = [
    CMD_DENSITY_PREFIX,
    new Uint8Array([densityByte(options.density)]),
  ];
  if (copies > 1) {
    parts.push(CMD_MULTI_COPY, new Uint8Array([copies]));
  }
  parts.push(CMD_INIT);
  return concatBytes(...parts);
}

/** One `GS v 0` command whose declared height is 1 row. */
export function buildHelloBlinkRasterLine(rowBytes: number, row: Uint8Array) {
  if (row.length !== rowBytes) {
    throw new Error("A raster row does not match the packed row width.");
  }
  return concatBytes(
    CMD_RASTER,
    new Uint8Array([rowBytes & 0xff, (rowBytes >> 8) & 0xff, 0x01, 0x00]),
    row,
  );
}

/**
 * Per-line command list from goodbye_blink.raster.build_print_commands:
 * prefix is glued onto the first line; LABELAT1 is glued onto the last.
 */
export function buildHelloBlinkPrintCommands(job: PrinterJob) {
  const { raster } = job;
  if (raster.width < 8 || raster.width > MAX_PRINT_WIDTH || raster.width % 8 !== 0) {
    throw new Error(`Print width must be a multiple of 8 between 8 and ${MAX_PRINT_WIDTH}.`);
  }
  if (raster.rowBytes !== raster.width / 8) {
    throw new Error("The packed row width does not match the artwork width.");
  }
  if (raster.height < 1 || raster.height > 0xffff) {
    throw new Error("The artwork height is outside the printer's supported range.");
  }
  if (raster.pixels.length !== raster.rowBytes * raster.height) {
    throw new Error("The packed artwork data does not match its dimensions.");
  }

  const prefix = buildHelloBlinkPrefix(job.options);
  const lines: Uint8Array[] = [];
  for (let row = 0; row < raster.height; row += 1) {
    const start = row * raster.rowBytes;
    lines.push(
      buildHelloBlinkRasterLine(
        raster.rowBytes,
        raster.pixels.subarray(start, start + raster.rowBytes),
      ),
    );
  }
  lines[0] = concatBytes(prefix, lines[0]);
  lines[lines.length - 1] = concatBytes(lines[lines.length - 1], CMD_TAG_NEXT);
  return { prefix, lines };
}

export function buildHelloBlinkPrintStream(job: PrinterJob) {
  const { prefix, lines } = buildHelloBlinkPrintCommands(job);
  return {
    prefix,
    lines,
    command: concatBytes(...lines),
  };
}

export function summarizeHelloBlinkPayload(command: Uint8Array, raster: PrinterJob["raster"]) {
  const prefixLength = command.length - raster.pixels.length - 8 * raster.height - CMD_TAG_NEXT.length;
  return {
    lines: raster.height,
    commandBytes: command.length,
    prefixHex: hexBytes(command.subarray(0, prefixLength + 8)),
    firstRowHex: hexBytes(raster.pixels.subarray(0, raster.rowBytes)),
    lastRowHex: hexBytes(raster.pixels.subarray(raster.pixels.length - raster.rowBytes)),
    blackBits: countBlackBits(raster.pixels),
    xor: xorChecksum(raster.pixels),
    width: raster.width,
    height: raster.height,
    rowBytes: raster.rowBytes,
  };
}

export type HelloBlinkStatusResponse = {
  ascii: string;
  hex: string;
};

class HelloBlinkWebBluetoothTransport implements PrinterTransport {
  private device?: BluetoothDeviceLike;
  private writeCharacteristic?: BluetoothCharacteristicLike;
  private receiveCharacteristic?: BluetoothCharacteristicLike;
  private receiveSetupError?: string;
  private writeWithoutResponse = false;
  private target?: PrinterTarget;
  private listeners = new Set<(diagnostics: PrinterDiagnostics) => void>();
  private statusListeners = new Set<(response: HelloBlinkStatusResponse) => void>();
  private connecting?: Promise<PrinterDiagnostics>;
  private listeningForDisconnect = false;

  private readonly handleDisconnect = () => {
    this.writeCharacteristic = undefined;
    this.receiveCharacteristic = undefined;
    this.receiveSetupError = undefined;
    this.writeWithoutResponse = false;
    this.emit("Printer went idle. It will reconnect before the next print.");
  };

  private readonly handleNotification = (event: Event) => {
    const value = (event.target as BluetoothCharacteristicLike | null)?.value;
    if (!value) return;

    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const response = {
      hex: hexBytes(bytes),
      ascii: new TextDecoder().decode(bytes),
    };
    console.info("[hello-blink] RX notification", response);
    this.statusListeners.forEach((listener) => listener(response));
  };

  private snapshot(detail?: string): PrinterDiagnostics {
    const supported = Boolean(bluetoothAccess());
    const connected = Boolean(this.device?.gatt?.connected && this.writeCharacteristic);
    return {
      supported,
      connected,
      transport: supported ? "Web Bluetooth" : "Unavailable",
      deviceName: this.device?.name ?? this.target?.name,
      address: this.target?.address,
      service: ISSC_SERVICE_UUID,
      characteristic: connected ? ISSC_TX_UUID : undefined,
      detail:
        detail ??
        (connected
          ? "Direct local BLE connection ready."
          : supported
            ? "Choose HB-6A43 to connect."
            : "Use Chrome or Edge on localhost; Safari and Firefox do not expose Web Bluetooth."),
    };
  }

  private emit(detail?: string) {
    const diagnostics = this.snapshot(detail);
    this.listeners.forEach((listener) => listener(diagnostics));
    return diagnostics;
  }

  subscribe(listener: (diagnostics: PrinterDiagnostics) => void) {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  async diagnostics() {
    return this.snapshot();
  }

  async connect(target: PrinterTarget) {
    if (this.connecting) return this.connecting;
    this.target = target;
    this.connecting = this.connectInternal(target).finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async connectInternal(target: PrinterTarget) {
    const bluetooth = bluetoothAccess();
    if (!bluetooth) {
      throw new Error("Web Bluetooth is unavailable. Open this local app in Chrome or Edge.");
    }

    if (!this.device && bluetooth.getDevices) {
      const permitted = await bluetooth.getDevices();
      this.device = permitted.find((device) => device.name === target.name);
    }

    if (!this.device) {
      try {
        this.device = await bluetooth.requestDevice({
          filters: [{ namePrefix: target.namePrefix ?? "HB-" }],
          optionalServices: [ISSC_SERVICE_UUID],
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === "NotFoundError") {
          throw new Error("No printer selected. Choose HB-6A43 in the Bluetooth prompt.");
        }
        if (error instanceof DOMException && error.name === "SecurityError") {
          throw new Error("Bluetooth access requires Chrome or Edge on localhost.");
        }
        throw error;
      }
    }

    if (this.device.name !== target.name) {
      const selectedName = this.device.name ?? "an unnamed Bluetooth device";
      this.device = undefined;
      throw new Error(`Selected ${selectedName}; choose ${target.name} instead.`);
    }
    if (!this.listeningForDisconnect) {
      this.device.addEventListener("gattserverdisconnected", this.handleDisconnect);
      this.listeningForDisconnect = true;
    }
    const server = this.device.gatt;
    if (!server) throw new Error("The selected printer does not expose a BLE GATT server.");

    const connectedServer = server.connected ? server : await server.connect();
    const service = await connectedServer.getPrimaryService(ISSC_SERVICE_UUID);
    const writeCharacteristic = await service.getCharacteristic(ISSC_TX_UUID);
    if (
      !writeCharacteristic.properties.writeWithoutResponse &&
      !writeCharacteristic.properties.write
    ) {
      throw new Error("HB-6A43 exposed its print channel, but it is not writable.");
    }
    this.writeCharacteristic = writeCharacteristic;
    this.writeWithoutResponse = Boolean(writeCharacteristic.properties.writeWithoutResponse);

    try {
      this.receiveSetupError = undefined;
      const receiveCharacteristic = await service.getCharacteristic(ISSC_RX_UUID);
      await receiveCharacteristic.startNotifications();
      receiveCharacteristic.addEventListener("characteristicvaluechanged", this.handleNotification);
      this.receiveCharacteristic = receiveCharacteristic;
    } catch (error) {
      this.receiveSetupError =
        error instanceof Error ? error.message : "Unknown RX notification setup failure.";
      console.warn("[hello-blink] RX notifications unavailable", error);
    }

    return this.emit("HB-6A43 connected over the ISSC print channel.");
  }

  async disconnect() {
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    this.writeCharacteristic = undefined;
    this.receiveCharacteristic = undefined;
    this.receiveSetupError = undefined;
    this.writeWithoutResponse = false;
    this.emit("Printer disconnected.");
  }

  /**
   * goodbye_blink.ble.find_characteristics prefers write-without-response,
   * then falls back to acknowledged writes.
   */
  private async writeChunk(chunk: Uint8Array) {
    const characteristic = this.writeCharacteristic;
    if (!characteristic) {
      throw new Error("The printer disconnected before the job started. Connect and try again.");
    }
    const payload = standaloneBytes(chunk);

    if (this.writeWithoutResponse && characteristic.writeValueWithoutResponse) {
      await characteristic.writeValueWithoutResponse(payload);
      return;
    }
    if (characteristic.properties.write && characteristic.writeValueWithResponse) {
      await characteristic.writeValueWithResponse(payload);
      return;
    }
    if (characteristic.properties.write && characteristic.writeValue) {
      await characteristic.writeValue(payload);
      return;
    }
    throw new Error("The browser cannot write to the printer's BLE channel.");
  }

  /**
   * Write the UART byte stream. Chunk boundaries are a BLE concern only; the
   * printer sees the same concatenated goodbye-blink commands either way.
   */
  private async writeCommands(commands: Uint8Array[]) {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      throw new Error("The printer disconnected before the job started. Connect and try again.");
    }

    const data = concatBytes(...commands);
    let chunkSize = BLE_PACKET_SIZE;
    for (let offset = 0; offset < data.length; ) {
      const chunkStartedAt = performance.now();
      const chunk = data.subarray(offset, offset + chunkSize);
      try {
        await this.writeChunk(chunk);
      } catch (error) {
        if (offset === 0 && chunkSize > MIN_PACKET_SIZE && isGattValueLengthError(error)) {
          chunkSize = MIN_PACKET_SIZE;
          continue;
        }
        throw error;
      }
      offset += chunk.length;
      if (offset < data.length) {
        const budget = (chunk.length * CHUNK_PACING_MS) / BLE_PACKET_SIZE;
        const remaining = budget - (performance.now() - chunkStartedAt);
        if (remaining > 0) await wait(remaining);
      }
    }
  }

  async queryStatus() {
    if (!this.receiveCharacteristic) {
      const detail = this.receiveSetupError ? ` (${this.receiveSetupError})` : "";
      throw new Error(`Printer status notifications are unavailable on this connection${detail}`);
    }

    return new Promise<HelloBlinkStatusResponse>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        this.statusListeners.delete(onResponse);
        reject(new Error("No status response received within 2 seconds."));
      }, 2_000);
      const onResponse = (response: HelloBlinkStatusResponse) => {
        window.clearTimeout(timeout);
        this.statusListeners.delete(onResponse);
        resolve(response);
      };
      this.statusListeners.add(onResponse);

      void this.writeCommands([CMD_STATUS]).catch((error) => {
        window.clearTimeout(timeout);
        this.statusListeners.delete(onResponse);
        reject(error);
      });
    });
  }

  async print(job: PrinterJob) {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      await this.connect(job.target);
    }

    const { prefix, lines, command } = buildHelloBlinkPrintStream(job);
    const summary = summarizeHelloBlinkPayload(command, job.raster);
    console.info("[hello-blink] print payload", {
      ...summary,
      prefixHex: hexBytes(prefix),
      packetSize: BLE_PACKET_SIZE,
      chunkPacingMs: CHUNK_PACING_MS,
      writeWithoutResponse: this.writeWithoutResponse,
    });
    if (typeof globalThis !== "undefined") {
      (globalThis as { __helloBlinkLastPrint?: unknown }).__helloBlinkLastPrint = {
        ...summary,
        command,
        lines: lines.length,
      };
    }

    await this.writeCommands(lines);
    await wait(FLUSH_DELAY_MS);
    return {
      message: `${job.options.copies} ${job.options.copies === 1 ? "copy" : "copies"} sent to HB-6A43. debug ${summary.height}x${summary.width} black=${summary.blackBits} xor=${summary.xor.toString(16).padStart(2, "0")} prefix=${summary.prefixHex} row0=${summary.firstRowHex}`,
    };
  }
}

let registered = false;
let helloBlinkTransport: HelloBlinkWebBluetoothTransport | undefined;

/** Sends `1E 47 03` and resolves with the next ISSC RX notification. */
export async function queryHelloBlinkStatus() {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.queryStatus();
}

export function registerHelloBlinkWebBluetooth() {
  if (registered) return;
  registered = true;
  helloBlinkTransport = new HelloBlinkWebBluetoothTransport();
  configurePrinterTransport(helloBlinkTransport);
  if (typeof globalThis !== "undefined") {
    (globalThis as { __helloBlinkQueryStatus?: typeof queryHelloBlinkStatus })
      .__helloBlinkQueryStatus = queryHelloBlinkStatus;
  }
}
