import {
  configurePrinterTransport,
  type PrinterDiagnostics,
  type PrinterJob,
  type PrinterTarget,
  type PrinterTransport,
} from "./client";

export const ISSC_SERVICE_UUID = "49535343-fe7d-4ae5-8fa9-9fafd205e455";
export const ISSC_TX_UUID = "49535343-8841-43f4-a8d4-ecbe34729bb3";
export const ISSC_RX_UUID = "49535343-1e4d-4bd9-ba61-23c647249616";

const CHUNK_SIZE = 182;
const CHUNK_DELAY_MS = 40;
const POST_RASTER_DELAY_MS = 250;
const FLUSH_DELAY_MS = 1500;
const DENSITY_VALUES = [12, 14, 15, 17, 18] as const;

type BluetoothCharacteristicLike = {
  uuid: string;
  properties: {
    write?: boolean;
    writeWithoutResponse?: boolean;
  };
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
    filters: Array<{ namePrefix?: string; services?: string[] }>;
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
  const header = new Uint8Array([
    0x1d, 0x49, 0xf0, DENSITY_VALUES[densityIndex],
    0x1d, 0x49, 0xf8, copies,
    0x1b, 0x40,
    0x1d, 0x76, 0x30, 0x00,
    raster.rowBytes & 0xff,
    (raster.rowBytes >> 8) & 0xff,
    raster.height & 0xff,
    (raster.height >> 8) & 0xff,
  ]);

  return concatBytes(header, raster.pixels);
}

export function buildHelloBlinkFeed(feedDots: number) {
  // The vendor app ends every normal job with four line feeds. Keep the UI's
  // feed setting meaningful while preserving that known-good default (96 / 24).
  return new Uint8Array(clamp(feedDots / 24, 1, 8)).fill(0x0a);
}

class HelloBlinkWebBluetoothTransport implements PrinterTransport {
  private device?: BluetoothDeviceLike;
  private writeCharacteristic?: BluetoothCharacteristicLike;
  private target?: PrinterTarget;
  private listeners = new Set<(diagnostics: PrinterDiagnostics) => void>();
  private connecting?: Promise<PrinterDiagnostics>;
  private listeningForDisconnect = false;

  private readonly handleDisconnect = () => {
    this.writeCharacteristic = undefined;
    this.emit("Printer went idle. It will reconnect before the next print.");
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
          filters: [
            {
              namePrefix: target.namePrefix ?? "HB-",
              services: [ISSC_SERVICE_UUID],
            },
          ],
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

    if (this.device.name && this.device.name !== target.name) {
      const selectedName = this.device.name;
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
      const receiveCharacteristic = await service.getCharacteristic(ISSC_RX_UUID);
      await receiveCharacteristic.startNotifications();
    } catch {
      // RX notifications are optional; the printer accepts unacknowledged jobs.
    }

    return this.emit("HB-6A43 connected over the ISSC print channel.");
  }

  async disconnect() {
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    this.writeCharacteristic = undefined;
    this.emit("Printer disconnected.");
  }

  private async write(data: Uint8Array) {
    const characteristic = this.writeCharacteristic;
    if (!characteristic || !this.device?.gatt?.connected) {
      throw new Error("The printer disconnected before the job started. Connect and try again.");
    }

    for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
      const chunk = data.slice(offset, offset + CHUNK_SIZE);
      if (
        characteristic.properties.writeWithoutResponse &&
        characteristic.writeValueWithoutResponse
      ) {
        await characteristic.writeValueWithoutResponse(chunk);
      } else if (characteristic.writeValueWithResponse) {
        await characteristic.writeValueWithResponse(chunk);
      } else if (characteristic.writeValue) {
        await characteristic.writeValue(chunk);
      } else {
        throw new Error("The browser cannot write to the printer's BLE channel.");
      }
      if (offset + CHUNK_SIZE < data.length) await wait(CHUNK_DELAY_MS);
    }
  }

  async print(job: PrinterJob) {
    if (!this.writeCharacteristic || !this.device?.gatt?.connected) {
      await this.connect(job.target);
    }

    const rasterCommand = buildHelloBlinkRasterCommand(job);
    await this.write(rasterCommand);
    await wait(POST_RASTER_DELAY_MS);
    await this.write(buildHelloBlinkFeed(job.options.feedDots));
    await wait(FLUSH_DELAY_MS);
    return {
      message: `${job.options.copies} ${job.options.copies === 1 ? "copy" : "copies"} sent to HB-6A43.`,
    };
  }
}

let registered = false;

export function registerHelloBlinkWebBluetooth() {
  if (registered) return;
  registered = true;
  configurePrinterTransport(new HelloBlinkWebBluetoothTransport());
}
