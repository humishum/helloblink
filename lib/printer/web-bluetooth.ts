import {
  configurePrinterTransport,
  rgbaToMonochromeRaster,
  type PrinterDiagnostics,
  type PrinterJob,
  type PrinterTarget,
  type PrinterTransport,
} from "./client";

export const ISSC_SERVICE_UUID = "49535343-fe7d-4ae5-8fa9-9fafd205e455";
export const ISSC_TX_UUID = "49535343-8841-43f4-a8d4-ecbe34729bb3";
export const ISSC_RX_UUID = "49535343-1e4d-4bd9-ba61-23c647249616";
export const ISSC_CONN_PARAM_UUID = "49535343-6daa-4d02-abf6-19569aca69fe";

const CHUNK_SIZE = 182;
const MIN_CHUNK_SIZE = 20;
const UNACKED_CHUNK_DELAY_MS = 40;
const POST_CONNECT_DELAY_MS = 250;
const POST_RASTER_DELAY_MS = 250;
const FLUSH_DELAY_MS = 1500;
const DENSITY_VALUES = [12, 14, 15, 17, 18] as const;
const ISSC_CONNECTION_PARAMS = new Uint8Array([
  0x06, 0x00, 0x10, 0x00, 0x00, 0x00, 0xf4, 0x01,
]);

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

/** Copy into a tight ArrayBuffer so Chrome cannot write leftover backing-store bytes. */
function standaloneBytes(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function isGattValueLengthError(error: unknown) {
  if (error instanceof DOMException && error.name === "InvalidModificationError") {
    return true;
  }
  if (!(error instanceof Error)) return false;
  return /invalid.*length|value too long|InvalidModificationError/i.test(error.message);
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

/** Build the exact unframed ESC/POS stream used by HelloBlink 1.1.8. */
export function buildHelloBlinkRasterCommand(job: PrinterJob) {
  const { raster } = job;
  if (raster.width !== 384 || raster.rowBytes !== 48) {
    throw new Error("HB-6A43 requires artwork that is exactly 384 pixels wide.");
  }
  if (raster.height < 1 || raster.height > 0xffff) {
    throw new Error("The artwork height is outside the printer's supported range.");
  }
  if (raster.pixels.length !== raster.rowBytes * raster.height) {
    throw new Error("The packed artwork data does not match its dimensions.");
  }

  const densityIndex = clamp(job.options.density, 1, 5) - 1;
  const copies = clamp(job.options.copies, 1, 5);
  // ESC @ first so the following vendor density is not wiped by reset.
  // Sending density then init is a common reason the head advances with heat off.
  const init = new Uint8Array([0x1b, 0x40]);
  const density = new Uint8Array([0x1d, 0x49, 0xf0, DENSITY_VALUES[densityIndex]]);
  const copyCommand =
    copies > 1 ? new Uint8Array([0x1d, 0x49, 0xf8, copies]) : new Uint8Array();
  const rasterHeader = new Uint8Array([
    0x1d, 0x76, 0x30, 0x00,
    raster.rowBytes & 0xff,
    (raster.rowBytes >> 8) & 0xff,
    raster.height & 0xff,
    (raster.height >> 8) & 0xff,
  ]);

  return concatBytes(init, density, copyCommand, rasterHeader, raster.pixels);
}

export function buildHelloBlinkFeed(feedDots: number) {
  // The vendor app ends every normal job with four line feeds. Keep the UI's
  // feed setting meaningful while preserving that known-good default (96 / 24).
  return new Uint8Array(clamp(feedDots / 24, 1, 8)).fill(0x0a);
}

export function countBlackBits(pixels: Uint8Array) {
  let bits = 0;
  for (const byte of pixels) {
    bits += bitCount(byte);
  }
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

export type HelloBlinkStatusResponse = {
  ascii: string;
  hex: string;
};

export type HelloBlinkDensityDiagnosticArm = "default" | "public25" | "current15";

const DENSITY_DIAGNOSTIC_HEIGHT = 64;
const FULL_HEIGHT_DIAGNOSTIC_HEIGHT = 384;
const PARTIAL_RASTER_ROWS = 192;
const PARTIAL_RASTER_WAIT_MS = 10_000;
const PACED_CHUNK_SIZE = 182;
const PACED_CHUNK_DELAY_MS = 40;
const TEST_PRINT_IMAGE_URL = "/test-print.png";

function densityDiagnosticRaster(height = DENSITY_DIAGNOSTIC_HEIGHT) {
  const rowBytes = 48;
  const pixels = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const bandRow = y % 64;
    for (let x = 0; x < 384; x += 1) {
      // Repeat a solid band and a striped band every 64 rows so long jobs
      // visibly prove delivery throughout the declared height.
      const black =
        bandRow < 16 ||
        (bandRow >= 32 && bandRow < 48 && Math.floor(x / 16) % 2 === 0);
      if (black) pixels[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return { width: 384, height, rowBytes, pixels };
}

function buildReferenceRasterCommand(height = FULL_HEIGHT_DIAGNOSTIC_HEIGHT) {
  const raster = densityDiagnosticRaster(height);
  const rasterHeader = new Uint8Array([
    0x1d, 0x76, 0x30, 0x00,
    raster.rowBytes & 0xff,
    (raster.rowBytes >> 8) & 0xff,
    raster.height & 0xff,
    (raster.height >> 8) & 0xff,
  ]);
  const rasterCommand = concatBytes(new Uint8Array([0x1b, 0x40]), rasterHeader, raster.pixels);
  const feed = concatBytes(
    new Uint8Array([0x1b, 0x64, 0x04]),
    buildHelloBlinkFeed(72),
  );
  return { raster, rasterCommand, command: concatBytes(rasterCommand, feed) };
}

async function loadTestPrintRaster() {
  const response = await fetch(TEST_PRINT_IMAGE_URL);
  if (!response.ok) {
    throw new Error(`Could not load the diagnostic image (${response.status}).`);
  }
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not decode the diagnostic image.");
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return rgbaToMonochromeRaster(
    canvas.width,
    canvas.height,
    context.getImageData(0, 0, canvas.width, canvas.height).data,
    false,
  );
}

async function buildReferenceTestPrintCommand() {
  const raster = await loadTestPrintRaster();
  if (raster.width !== 384) {
    throw new Error(`The diagnostic image must be 384 pixels wide, got ${raster.width}.`);
  }
  const rasterHeader = new Uint8Array([
    0x1d, 0x76, 0x30, 0x00,
    raster.rowBytes & 0xff,
    (raster.rowBytes >> 8) & 0xff,
    raster.height & 0xff,
    (raster.height >> 8) & 0xff,
  ]);
  const rasterCommand = concatBytes(new Uint8Array([0x1b, 0x40]), rasterHeader, raster.pixels);
  const feed = concatBytes(
    new Uint8Array([0x1b, 0x64, 0x04]),
    buildHelloBlinkFeed(72),
  );
  return { raster, rasterCommand, command: concatBytes(rasterCommand, feed) };
}

/** Builds the no-density command sequence used by the YHK reference project. */
export function buildHelloBlinkReferenceDiagnosticCommand(
  height = FULL_HEIGHT_DIAGNOSTIC_HEIGHT,
) {
  return buildReferenceRasterCommand(height);
}

/** Builds a short test band for comparing the printer's density command variants. */
export function buildHelloBlinkDensityDiagnosticCommand(
  arm: HelloBlinkDensityDiagnosticArm,
  height = DENSITY_DIAGNOSTIC_HEIGHT,
) {
  const raster = densityDiagnosticRaster(height);
  const density =
    arm === "default"
      ? new Uint8Array()
      : new Uint8Array([0x1d, 0x49, 0xf0, arm === "public25" ? 25 : 15]);
  const rasterHeader = new Uint8Array([
    0x1d, 0x76, 0x30, 0x00,
    raster.rowBytes & 0xff,
    (raster.rowBytes >> 8) & 0xff,
    raster.height & 0xff,
    (raster.height >> 8) & 0xff,
  ]);
  return {
    arm,
    raster,
    command: concatBytes(new Uint8Array([0x1b, 0x40]), density, rasterHeader, raster.pixels),
  };
}

export function summarizeHelloBlinkPayload(
  command: Uint8Array,
  raster: PrinterJob["raster"],
) {
  const prefixLength = command.length - raster.pixels.length;
  return {
    commandBytes: command.length,
    prefixHex: hexBytes(command.subarray(0, prefixLength)),
    firstRowHex: hexBytes(raster.pixels.subarray(0, raster.rowBytes)),
    lastRowHex: hexBytes(raster.pixels.subarray(raster.pixels.length - raster.rowBytes)),
    blackBits: countBlackBits(raster.pixels),
    xor: xorChecksum(raster.pixels),
    width: raster.width,
    height: raster.height,
    rowBytes: raster.rowBytes,
  };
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

class HelloBlinkWebBluetoothTransport implements PrinterTransport {
  private device?: BluetoothDeviceLike;
  private writeCharacteristic?: BluetoothCharacteristicLike;
  private receiveCharacteristic?: BluetoothCharacteristicLike;
  private receiveSetupError?: string;
  private target?: PrinterTarget;
  private listeners = new Set<(diagnostics: PrinterDiagnostics) => void>();
  private statusListeners = new Set<(response: HelloBlinkStatusResponse) => void>();
  private connecting?: Promise<PrinterDiagnostics>;
  private listeningForDisconnect = false;

  private readonly handleDisconnect = () => {
    this.writeCharacteristic = undefined;
    this.receiveCharacteristic = undefined;
    this.receiveSetupError = undefined;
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
    const connected = Boolean(
      this.device?.gatt?.connected && this.writeCharacteristic,
    );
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
      throw new Error(
        "Web Bluetooth is unavailable. Open this local app in Chrome or Edge.",
      );
    }

    if (!this.device && bluetooth.getDevices) {
      const permitted = await bluetooth.getDevices();
      this.device = permitted.find(
        (device) => device.name === target.name,
      );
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

    try {
      this.receiveSetupError = undefined;
      const receiveCharacteristic = await service.getCharacteristic(ISSC_RX_UUID);
      await receiveCharacteristic.startNotifications();
      receiveCharacteristic.addEventListener(
        "characteristicvaluechanged",
        this.handleNotification,
      );
      this.receiveCharacteristic = receiveCharacteristic;
    } catch (error) {
      this.receiveSetupError =
        error instanceof Error ? error.message : "Unknown RX notification setup failure.";
      console.warn("[hello-blink] RX notifications unavailable", error);
      // RX notifications are optional; the printer accepts unacknowledged jobs.
    }

    try {
      const connectionParams = await service.getCharacteristic(ISSC_CONN_PARAM_UUID);
      const payload = standaloneBytes(ISSC_CONNECTION_PARAMS);
      if (connectionParams.writeValueWithResponse) {
        await connectionParams.writeValueWithResponse(payload);
      } else if (connectionParams.writeValue) {
        await connectionParams.writeValue(payload);
      }
    } catch {
      // Connection-interval request is optional; printing still proceeds.
    }

    // Give the ISSC UART a moment after GATT setup. Immediate writes after
    // connect are a common reason the first job is silently ignored.
    await wait(POST_CONNECT_DELAY_MS);
    return this.emit("HB-6A43 connected over the ISSC print channel.");
  }

  async disconnect() {
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    this.writeCharacteristic = undefined;
    this.receiveCharacteristic = undefined;
    this.receiveSetupError = undefined;
    this.emit("Printer disconnected.");
  }

  private async writeChunk(
    characteristic: BluetoothCharacteristicLike,
    chunk: Uint8Array,
  ) {
    const payload = standaloneBytes(chunk);
    // Chrome on macOS often reports success for write-without-response while
    // CoreBluetooth drops the ATT commands. Prefer acknowledged writes; the
    // ISSC TX characteristic advertises both properties.
    if (characteristic.properties.write && characteristic.writeValueWithResponse) {
      await characteristic.writeValueWithResponse(payload);
      return true;
    }
    if (characteristic.properties.write && characteristic.writeValue) {
      await characteristic.writeValue(payload);
      return true;
    }
    if (
      characteristic.properties.writeWithoutResponse &&
      characteristic.writeValueWithoutResponse
    ) {
      await characteristic.writeValueWithoutResponse(payload);
      return false;
    }
    throw new Error("The browser cannot write to the printer's BLE channel.");
  }

  private async write(data: Uint8Array) {
    const characteristic = this.writeCharacteristic;
    if (!characteristic || !this.device?.gatt?.connected) {
      throw new Error("The printer disconnected before the job started. Connect and try again.");
    }

    let chunkSize = CHUNK_SIZE;
    for (let offset = 0; offset < data.length; ) {
      const chunk = data.slice(offset, offset + chunkSize);
      let acked = false;
      try {
        acked = await this.writeChunk(characteristic, chunk);
      } catch (error) {
        if (offset === 0 && chunkSize > MIN_CHUNK_SIZE && isGattValueLengthError(error)) {
          chunkSize = MIN_CHUNK_SIZE;
          continue;
        }
        throw error;
      }
      offset += chunk.length;
      // Acked writes already provide backpressure. Extra delay here can stall
      // GS v 0 long enough that the printer times out and burns empty rows.
      if (!acked) await wait(UNACKED_CHUNK_DELAY_MS);
    }
  }

  private async writePaced(data: Uint8Array) {
    const characteristic = this.writeCharacteristic;
    if (!characteristic || !this.device?.gatt?.connected) {
      throw new Error("The printer disconnected before the diagnostic started.");
    }

    for (let offset = 0; offset < data.length; offset += PACED_CHUNK_SIZE) {
      const chunk = data.slice(offset, offset + PACED_CHUNK_SIZE);
      await this.writeChunk(characteristic, chunk);
      // An ATT response acknowledges CoreBluetooth, not that the ISSC UART's
      // small receive buffer has drained. Pace every 20-byte diagnostic chunk.
      if (offset + chunk.length < data.length) await wait(PACED_CHUNK_DELAY_MS);
    }
  }

  private async writeReference(data: Uint8Array) {
    const characteristic = this.writeCharacteristic;
    if (!characteristic || !this.device?.gatt?.connected) {
      throw new Error("The printer disconnected before the reference diagnostic started.");
    }
    if (
      !characteristic.properties.writeWithoutResponse ||
      !characteristic.writeValueWithoutResponse
    ) {
      throw new Error("The printer does not expose the reference write-without-response path.");
    }

    for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
      const chunk = standaloneBytes(data.slice(offset, offset + CHUNK_SIZE));
      await characteristic.writeValueWithoutResponse(chunk);
      if (offset + chunk.length < data.length) await wait(UNACKED_CHUNK_DELAY_MS);
    }
    await wait(FLUSH_DELAY_MS);
  }

  private async writeReferenceAcknowledged(data: Uint8Array) {
    const characteristic = this.writeCharacteristic;
    if (!characteristic || !this.device?.gatt?.connected) {
      throw new Error("The printer disconnected before the acknowledged diagnostic started.");
    }
    if (!characteristic.properties.write) {
      throw new Error("The printer does not expose acknowledged writes.");
    }

    for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
      const chunk = standaloneBytes(data.slice(offset, offset + CHUNK_SIZE));
      if (characteristic.writeValueWithResponse) {
        await characteristic.writeValueWithResponse(chunk);
      } else if (characteristic.writeValue) {
        await characteristic.writeValue(chunk);
      } else {
        throw new Error("The browser cannot perform acknowledged BLE writes.");
      }
      if (offset + chunk.length < data.length) await wait(UNACKED_CHUNK_DELAY_MS);
    }
    await wait(FLUSH_DELAY_MS);
  }

  async queryStatus() {
    if (!this.receiveCharacteristic) {
      const detail = this.receiveSetupError ? ` (${this.receiveSetupError})` : "";
      throw new Error(`Printer status notifications are unavailable on this connection${detail}`);
    }

    return new Promise<HelloBlinkStatusResponse>(async (resolve, reject) => {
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

      try {
        await this.write(new Uint8Array([0x1e, 0x47, 0x03]));
      } catch (error) {
        window.clearTimeout(timeout);
        this.statusListeners.delete(onResponse);
        reject(error);
      }
    });
  }

  async printDensityDiagnostic(arm: HelloBlinkDensityDiagnosticArm) {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      throw new Error("Connect the printer before running the density diagnostic.");
    }

    const diagnostic = buildHelloBlinkDensityDiagnosticCommand(arm);
    const summary = summarizeHelloBlinkPayload(diagnostic.command, diagnostic.raster);
    console.info("[hello-blink] density diagnostic", { arm, ...summary });
    // The previous diagnostic ends with this feed. Repeat it before the next
    // band so sequential T2 arms remain visibly separated on one paper strip.
    await this.write(buildHelloBlinkFeed(96));
    await wait(POST_RASTER_DELAY_MS);
    await this.write(diagnostic.command);
    await wait(POST_RASTER_DELAY_MS);
    await this.write(buildHelloBlinkFeed(96));
    await wait(FLUSH_DELAY_MS);
    return { arm, ...summary };
  }

  async printFullHeightDiagnosticNoFeed(arm: HelloBlinkDensityDiagnosticArm) {
    return this.printHeightDiagnosticNoFeed(arm, FULL_HEIGHT_DIAGNOSTIC_HEIGHT);
  }

  async printHeightDiagnosticNoFeed(
    arm: HelloBlinkDensityDiagnosticArm,
    height: number,
  ) {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      throw new Error("Connect the printer before running the height diagnostic.");
    }
    if (!Number.isInteger(height) || height < 1 || height > FULL_HEIGHT_DIAGNOSTIC_HEIGHT) {
      throw new Error(`Diagnostic height must be an integer from 1 to ${FULL_HEIGHT_DIAGNOSTIC_HEIGHT}.`);
    }

    const diagnostic = buildHelloBlinkDensityDiagnosticCommand(
      arm,
      height,
    );
    const summary = summarizeHelloBlinkPayload(diagnostic.command, diagnostic.raster);
    console.info("[hello-blink] height diagnostic (no feed)", { arm, ...summary });
    await this.write(diagnostic.command);
    await wait(FLUSH_DELAY_MS);
    return { arm, ...summary };
  }

  async printHeightDiagnostic(
    arm: HelloBlinkDensityDiagnosticArm,
    height: number,
  ) {
    const result = await this.printHeightDiagnosticNoFeed(arm, height);
    await wait(POST_RASTER_DELAY_MS);
    await this.write(buildHelloBlinkFeed(96));
    await wait(FLUSH_DELAY_MS);
    return result;
  }

  async printPartialRasterTimeoutDiagnostic(arm: HelloBlinkDensityDiagnosticArm) {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      throw new Error("Connect the printer before running the partial-raster diagnostic.");
    }

    const fullDiagnostic = buildHelloBlinkDensityDiagnosticCommand(
      arm,
      FULL_HEIGHT_DIAGNOSTIC_HEIGHT,
    );
    const prefixLength = fullDiagnostic.command.length - fullDiagnostic.raster.pixels.length;
    const sentRows = PARTIAL_RASTER_ROWS;
    const command = fullDiagnostic.command.slice(
      0,
      prefixLength + fullDiagnostic.raster.rowBytes * sentRows,
    );
    console.info("[hello-blink] partial raster diagnostic (wait for timeout)", {
      arm,
      declaredRows: FULL_HEIGHT_DIAGNOSTIC_HEIGHT,
      sentRows,
      commandBytes: command.length,
      prefixHex: hexBytes(command.subarray(0, prefixLength)),
    });
    await this.write(command);
    await wait(PARTIAL_RASTER_WAIT_MS);
    return {
      arm,
      declaredRows: FULL_HEIGHT_DIAGNOSTIC_HEIGHT,
      sentRows,
      commandBytes: command.length,
    };
  }

  async printPacedFullHeightDiagnosticNoFeed(arm: HelloBlinkDensityDiagnosticArm) {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      throw new Error("Connect the printer before running the paced diagnostic.");
    }

    const diagnostic = buildHelloBlinkDensityDiagnosticCommand(
      arm,
      FULL_HEIGHT_DIAGNOSTIC_HEIGHT,
    );
    const summary = summarizeHelloBlinkPayload(diagnostic.command, diagnostic.raster);
    console.info("[hello-blink] paced full-height diagnostic (no feed)", {
      arm,
      chunkSize: PACED_CHUNK_SIZE,
      chunkDelayMs: PACED_CHUNK_DELAY_MS,
      ...summary,
    });
    await this.writePaced(diagnostic.command);
    await wait(FLUSH_DELAY_MS);
    return { arm, chunkSize: PACED_CHUNK_SIZE, chunkDelayMs: PACED_CHUNK_DELAY_MS, ...summary };
  }

  async printPacedFullHeightDiagnostic(arm: HelloBlinkDensityDiagnosticArm) {
    const result = await this.printPacedFullHeightDiagnosticNoFeed(arm);
    await wait(POST_RASTER_DELAY_MS);
    await this.write(buildHelloBlinkFeed(96));
    await wait(FLUSH_DELAY_MS);
    return result;
  }

  async printReferenceDiagnostic() {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      throw new Error("Connect the printer before running the reference diagnostic.");
    }

    const diagnostic = await buildReferenceTestPrintCommand();
    const summary = summarizeHelloBlinkPayload(diagnostic.rasterCommand, diagnostic.raster);
    console.info("[hello-blink] reference protocol diagnostic", {
      ...summary,
      image: "research/test-print.png",
      commandBytes: diagnostic.command.length,
      feedHex: hexBytes(diagnostic.command.subarray(diagnostic.rasterCommand.length)),
      writeMode: "withoutResponse",
      chunkSize: CHUNK_SIZE,
      chunkDelayMs: UNACKED_CHUNK_DELAY_MS,
    });
    await this.writeReference(diagnostic.command);
    return {
      ...summary,
      commandBytes: diagnostic.command.length,
      feedHex: hexBytes(diagnostic.command.subarray(diagnostic.rasterCommand.length)),
    };
  }

  async printAcknowledgedReferenceDiagnostic() {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      throw new Error("Connect the printer before running the acknowledged diagnostic.");
    }

    const diagnostic = await buildReferenceTestPrintCommand();
    const summary = summarizeHelloBlinkPayload(diagnostic.rasterCommand, diagnostic.raster);
    console.info("[hello-blink] acknowledged reference diagnostic", {
      ...summary,
      image: "research/test-print.png",
      commandBytes: diagnostic.command.length,
      feedHex: hexBytes(diagnostic.command.subarray(diagnostic.rasterCommand.length)),
      writeMode: "withResponse",
      chunkSize: CHUNK_SIZE,
      chunkDelayMs: UNACKED_CHUNK_DELAY_MS,
    });
    await this.writeReferenceAcknowledged(diagnostic.command);
    return {
      ...summary,
      commandBytes: diagnostic.command.length,
      feedHex: hexBytes(diagnostic.command.subarray(diagnostic.rasterCommand.length)),
    };
  }

  async print(job: PrinterJob) {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      await this.connect(job.target);
    }

    const rasterCommand = buildHelloBlinkRasterCommand(job);
    const summary = summarizeHelloBlinkPayload(rasterCommand, job.raster);
    console.info("[hello-blink] print payload", summary);
    if (typeof globalThis !== "undefined") {
      (globalThis as { __helloBlinkLastPrint?: unknown }).__helloBlinkLastPrint = {
        ...summary,
        command: rasterCommand,
      };
    }

    await this.write(rasterCommand);
    await wait(POST_RASTER_DELAY_MS);
    await this.write(buildHelloBlinkFeed(job.options.feedDots));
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

/** Prints a 64-row diagnostic band with one density variant. */
export async function printHelloBlinkDensityDiagnostic(arm: HelloBlinkDensityDiagnosticArm) {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printDensityDiagnostic(arm);
}

/** Prints a 384-row test job with no trailing line feeds for T3 measurement. */
export async function printHelloBlinkFullHeightDiagnosticNoFeed(
  arm: HelloBlinkDensityDiagnosticArm,
) {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printFullHeightDiagnosticNoFeed(arm);
}

/** Prints a complete diagnostic raster at a chosen height, with no feeds. */
export async function printHelloBlinkHeightDiagnosticNoFeed(
  arm: HelloBlinkDensityDiagnosticArm,
  height: number,
) {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printHeightDiagnosticNoFeed(arm, height);
}

/** Prints a complete diagnostic raster at a chosen height, then feeds paper. */
export async function printHelloBlinkHeightDiagnostic(
  arm: HelloBlinkDensityDiagnosticArm,
  height: number,
) {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printHeightDiagnostic(arm, height);
}

/** Declares 384 rows, sends 192, then waits 10 seconds without a trailing feed. */
export async function printHelloBlinkPartialRasterTimeoutDiagnostic(
  arm: HelloBlinkDensityDiagnosticArm,
) {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printPartialRasterTimeoutDiagnostic(arm);
}

/** Sends a 384-row test job as paced 20-byte chunks, with no trailing feeds. */
export async function printHelloBlinkPacedFullHeightDiagnosticNoFeed(
  arm: HelloBlinkDensityDiagnosticArm,
) {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printPacedFullHeightDiagnosticNoFeed(arm);
}

/** Sends a 384-row test as paced 182-byte/40-ms chunks, then feeds paper. */
export async function printHelloBlinkPacedFullHeightDiagnostic(
  arm: HelloBlinkDensityDiagnosticArm,
) {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printPacedFullHeightDiagnostic(arm);
}

/** Runs the reference YHK print sequence over write-without-response. */
export async function printHelloBlinkReferenceDiagnostic() {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printReferenceDiagnostic();
}

/** Runs the reference byte sequence using acknowledged BLE writes. */
export async function printHelloBlinkAcknowledgedReferenceDiagnostic() {
  if (!helloBlinkTransport) {
    throw new Error("The direct printer transport has not been registered.");
  }
  return helloBlinkTransport.printAcknowledgedReferenceDiagnostic();
}

export function registerHelloBlinkWebBluetooth() {
  if (registered) return;
  registered = true;
  helloBlinkTransport = new HelloBlinkWebBluetoothTransport();
  configurePrinterTransport(helloBlinkTransport);
  if (typeof globalThis !== "undefined") {
    (globalThis as { __helloBlinkQueryStatus?: typeof queryHelloBlinkStatus })
      .__helloBlinkQueryStatus = queryHelloBlinkStatus;
    (
      globalThis as {
        __helloBlinkPrintDensityDiagnostic?: typeof printHelloBlinkDensityDiagnostic;
      }
    ).__helloBlinkPrintDensityDiagnostic = printHelloBlinkDensityDiagnostic;
    (
      globalThis as {
        __helloBlinkPrintFullHeightDiagnosticNoFeed?: typeof printHelloBlinkFullHeightDiagnosticNoFeed;
      }
    ).__helloBlinkPrintFullHeightDiagnosticNoFeed =
      printHelloBlinkFullHeightDiagnosticNoFeed;
    (
      globalThis as {
        __helloBlinkPrintHeightDiagnosticNoFeed?: typeof printHelloBlinkHeightDiagnosticNoFeed;
      }
    ).__helloBlinkPrintHeightDiagnosticNoFeed = printHelloBlinkHeightDiagnosticNoFeed;
    (
      globalThis as {
        __helloBlinkPrintHeightDiagnostic?: typeof printHelloBlinkHeightDiagnostic;
      }
    ).__helloBlinkPrintHeightDiagnostic = printHelloBlinkHeightDiagnostic;
    (
      globalThis as {
        __helloBlinkPrintPartialRasterTimeoutDiagnostic?: typeof printHelloBlinkPartialRasterTimeoutDiagnostic;
      }
    ).__helloBlinkPrintPartialRasterTimeoutDiagnostic =
      printHelloBlinkPartialRasterTimeoutDiagnostic;
    (
      globalThis as {
        __helloBlinkPrintPacedFullHeightDiagnosticNoFeed?: typeof printHelloBlinkPacedFullHeightDiagnosticNoFeed;
      }
    ).__helloBlinkPrintPacedFullHeightDiagnosticNoFeed =
      printHelloBlinkPacedFullHeightDiagnosticNoFeed;
    (
      globalThis as {
        __helloBlinkPrintPacedFullHeightDiagnostic?: typeof printHelloBlinkPacedFullHeightDiagnostic;
      }
    ).__helloBlinkPrintPacedFullHeightDiagnostic =
      printHelloBlinkPacedFullHeightDiagnostic;
    (
      globalThis as {
        __helloBlinkPrintReferenceDiagnostic?: typeof printHelloBlinkReferenceDiagnostic;
      }
    ).__helloBlinkPrintReferenceDiagnostic = printHelloBlinkReferenceDiagnostic;
    (
      globalThis as {
        __helloBlinkPrintAcknowledgedReferenceDiagnostic?: typeof printHelloBlinkAcknowledgedReferenceDiagnostic;
      }
    ).__helloBlinkPrintAcknowledgedReferenceDiagnostic =
      printHelloBlinkAcknowledgedReferenceDiagnostic;
  }
}
