/**
 * Transport-neutral boundary between the editor and the printer protocol.
 *
 * The Web Bluetooth implementation registers itself with
 * `configurePrinterTransport`; the editor only supplies a packed monochrome
 * raster and print settings. This keeps canvas/image concerns out of the BLE
 * protocol code and makes a local daemon fallback possible without UI changes.
 */

export type PrinterTarget = {
  address: string;
  name: string;
  namePrefix?: string;
};

export type MonochromeRaster = {
  width: number;
  height: number;
  rowBytes: number;
  /** Row-major, MSB-first pixels. A set bit is black. */
  pixels: Uint8Array;
};

export type PrinterDiagnostics = {
  supported: boolean;
  connected: boolean;
  transport: string;
  deviceName?: string;
  address?: string;
  service?: string;
  characteristic?: string;
  detail?: string;
};

export type PrinterJob = {
  target: PrinterTarget;
  raster: MonochromeRaster;
  options: {
    density: number;
    copies: number;
    feedDots: number;
  };
};

export interface PrinterTransport {
  connect(target: PrinterTarget): Promise<PrinterDiagnostics>;
  diagnostics(): Promise<PrinterDiagnostics>;
  print(job: PrinterJob): Promise<{ message?: string }>;
  subscribe?(listener: (diagnostics: PrinterDiagnostics) => void): () => void;
  disconnect?(): Promise<void>;
}

let configuredTransport: PrinterTransport | undefined;
let transportSubscription: (() => void) | undefined;
const diagnosticListeners = new Set<(diagnostics: PrinterDiagnostics) => void>();

function announce(diagnostics: PrinterDiagnostics) {
  diagnosticListeners.forEach((listener) => listener(diagnostics));
}

export function configurePrinterTransport(transport: PrinterTransport) {
  transportSubscription?.();
  configuredTransport = transport;
  transportSubscription = transport.subscribe?.(announce);
}

function transport(): PrinterTransport {
  if (!configuredTransport) {
    throw new Error(
      "Direct printer support is still loading. Refresh the page, then connect again.",
    );
  }
  return configuredTransport;
}

export async function connectPrinter(target: PrinterTarget) {
  const diagnostics = await transport().connect(target);
  announce(diagnostics);
  return diagnostics;
}

export function getPrinterDiagnostics() {
  if (!configuredTransport) {
    const browserSupported =
      typeof navigator !== "undefined" && "bluetooth" in navigator;
    return Promise.resolve<PrinterDiagnostics>({
      supported: browserSupported,
      connected: false,
      transport: browserSupported ? "Web Bluetooth (not initialized)" : "Unavailable",
      detail: browserSupported
        ? "The direct Bluetooth transport has not been registered."
        : "Use Chrome or Edge on localhost to access Web Bluetooth.",
    });
  }
  return configuredTransport.diagnostics();
}

export function subscribePrinterDiagnostics(
  listener: (diagnostics: PrinterDiagnostics) => void,
) {
  diagnosticListeners.add(listener);
  void getPrinterDiagnostics().then(listener);
  return () => diagnosticListeners.delete(listener);
}

export async function sendPrintJob(job: PrinterJob) {
  const selectedTransport = transport();
  let diagnostics = await selectedTransport.diagnostics();

  // The printer drops its GATT session after a short idle period. Always make
  // the print boundary connection-safe so every transport handles that quirk
  // consistently and the editor does not need BLE-specific retry logic.
  if (!diagnostics.connected) {
    diagnostics = await selectedTransport.connect(job.target);
    announce(diagnostics);
  }

  return selectedTransport.print(job);
}

/** Converts RGBA pixels into the printer client's packed 1-bit format. */
export function rgbaToMonochromeRaster(
  width: number,
  height: number,
  rgba: ArrayLike<number>,
  useDithering: boolean,
): MonochromeRaster {
  if (rgba.length !== width * height * 4) {
    throw new Error("The pixel buffer does not match the artwork dimensions.");
  }

  const luminance = new Float32Array(width * height);

  for (let pixel = 0, source = 0; pixel < luminance.length; pixel += 1, source += 4) {
    const alpha = rgba[source + 3] / 255;
    const red = rgba[source] * alpha + 255 * (1 - alpha);
    const green = rgba[source + 1] * alpha + 255 * (1 - alpha);
    const blue = rgba[source + 2] * alpha + 255 * (1 - alpha);
    luminance[pixel] = red * 0.299 + green * 0.587 + blue * 0.114;
  }

  const rowBytes = Math.ceil(width / 8);
  const pixels = new Uint8Array(rowBytes * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const previous = luminance[index];
      const black = previous < 160;

      if (black) {
        pixels[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      }

      if (!useDithering) continue;
      const quantized = black ? 0 : 255;
      const error = previous - quantized;
      if (x + 1 < width) luminance[index + 1] += error * (7 / 16);
      if (y + 1 < height) {
        if (x > 0) luminance[index + width - 1] += error * (3 / 16);
        luminance[index + width] += error * (5 / 16);
        if (x + 1 < width) luminance[index + width + 1] += error * (1 / 16);
      }
    }
  }

  return { width, height, rowBytes, pixels };
}

/** Converts the visible canvas into the printer client's packed 1-bit format. */
export function canvasToMonochromeRaster(
  canvas: HTMLCanvasElement,
  useDithering: boolean,
): MonochromeRaster {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("The artwork could not be read from the canvas.");

  const { width, height } = canvas;
  return rgbaToMonochromeRaster(
    width,
    height,
    context.getImageData(0, 0, width, height).data,
    useDithering,
  );
}
