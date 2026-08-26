"use client";

import {
  ChangeEvent,
  DragEvent,
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  canvasToMonochromeRaster,
  connectPrinter,
  getPrinterDiagnostics,
  sendPrintJob,
  subscribePrinterDiagnostics,
  type PrinterDiagnostics,
} from "@/lib/printer/client";
import { registerHelloBlinkWebBluetooth } from "@/lib/printer/web-bluetooth";

const PRINTER_ADDRESS = "26:00:01:03:6A:43";
const PRINTER_NAME = "HB-6A43";

const FORMATS = [
  { id: "note", label: "Note", width: 384, height: 512 },
  { id: "square", label: "Square", width: 384, height: 384 },
  { id: "strip", label: "Long strip", width: 384, height: 720 },
] as const;

type Tool = "pen" | "eraser";
type JobState = "idle" | "sending" | "success" | "error";
type DeviceState = "checking" | "online" | "offline";

function canvasPoint(
  canvas: HTMLCanvasElement,
  event: ReactPointerEvent<HTMLCanvasElement>,
) {
  const bounds = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - bounds.left) / bounds.width) * canvas.width,
    y: ((event.clientY - bounds.top) / bounds.height) * canvas.height,
  };
}

function drawDataUrl(
  canvas: HTMLCanvasElement,
  dataUrl: string,
  onDone?: () => void,
) {
  const image = new Image();
  image.onload = () => {
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    onDone?.();
  };
  image.src = dataUrl;
}

export default function Home() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isDrawing = useRef(false);
  const resizeSource = useRef<string | null>(null);
  const [format, setFormat] = useState<(typeof FORMATS)[number]>(FORMATS[0]);
  const [tool, setTool] = useState<Tool>("pen");
  const [brushSize, setBrushSize] = useState(8);
  const [history, setHistory] = useState<string[]>([]);
  const [preview, setPreview] = useState("");
  const [fileName, setFileName] = useState("Untitled print");
  const [density, setDensity] = useState(3);
  const [copies, setCopies] = useState(1);
  const [dither, setDither] = useState(true);
  const [jobState, setJobState] = useState<JobState>("idle");
  const [deviceState, setDeviceState] = useState<DeviceState>("offline");
  const [message, setMessage] = useState("Connect to HB-6A43 to start printing.");
  const [diagnostics, setDiagnostics] = useState<PrinterDiagnostics>({
    supported: true,
    connected: false,
    transport: "Web Bluetooth",
    deviceName: PRINTER_NAME,
    address: PRINTER_ADDRESS,
    service: "ISSC Transparent UART",
    detail: "Waiting for browser permission.",
  });
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    registerHelloBlinkWebBluetooth();
    return subscribePrinterDiagnostics((details) => {
      setDiagnostics(details);
      setDeviceState(details.connected ? "online" : "offline");
      if (!details.connected && details.detail) {
        setMessage(details.detail);
      }
    });
  }, []);

  const syncPreview = useCallback(() => {
    const canvas = canvasRef.current;
    if (canvas) setPreview(canvas.toDataURL("image/png"));
  }, []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = format.width;
    canvas.height = format.height;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);

    if (resizeSource.current) {
      drawDataUrl(canvas, resizeSource.current, syncPreview);
      resizeSource.current = null;
    } else {
      syncPreview();
    }
  }, [format, syncPreview]);

  const remember = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const snapshot = canvas.toDataURL("image/png");
    setHistory((items) => [...items.slice(-19), snapshot]);
  }, []);

  const setDrawingStyle = useCallback(() => {
    const context = canvasRef.current?.getContext("2d");
    if (!context) return null;
    context.globalCompositeOperation = "source-over";
    context.strokeStyle = tool === "pen" ? "#161513" : "#ffffff";
    context.fillStyle = tool === "pen" ? "#161513" : "#ffffff";
    context.lineWidth = brushSize;
    context.lineCap = "round";
    context.lineJoin = "round";
    return context;
  }, [brushSize, tool]);

  const beginStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    remember();
    isDrawing.current = true;
    const point = canvasPoint(canvas, event);
    const context = setDrawingStyle();
    if (!context) return;
    context.beginPath();
    context.arc(point.x, point.y, brushSize / 2, 0, Math.PI * 2);
    context.fill();
    context.beginPath();
    context.moveTo(point.x, point.y);
  };

  const continueStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !isDrawing.current) return;
    event.preventDefault();
    const point = canvasPoint(canvas, event);
    const context = setDrawingStyle();
    if (!context) return;
    context.lineTo(point.x, point.y);
    context.stroke();
  };

  const endStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing.current) return;
    isDrawing.current = false;
    canvasRef.current?.releasePointerCapture(event.pointerId);
    syncPreview();
  };

  const placeImage = useCallback(
    (file: File) => {
      if (!file.type.startsWith("image/")) {
        setJobState("error");
        setMessage("Choose a PNG, JPEG, WebP, or other image file.");
        return;
      }

      const canvas = canvasRef.current;
      if (!canvas) return;
      const sourceUrl = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        remember();
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return;
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);

        const padding = 18;
        const scale = Math.min(
          (canvas.width - padding * 2) / image.width,
          (canvas.height - padding * 2) / image.height,
        );
        const width = image.width * scale;
        const height = image.height * scale;
        const x = (canvas.width - width) / 2;
        const y = (canvas.height - height) / 2;
        context.filter = "grayscale(1) contrast(1.12)";
        context.drawImage(image, x, y, width, height);
        context.filter = "none";
        setFileName(file.name.replace(/\.[^.]+$/, "") || "Uploaded print");
        setJobState("idle");
        setMessage("Image placed. Draw over it or tune it before printing.");
        syncPreview();
        URL.revokeObjectURL(sourceUrl);
      };
      image.onerror = () => {
        URL.revokeObjectURL(sourceUrl);
        setJobState("error");
        setMessage("That image could not be opened.");
      };
      image.src = sourceUrl;
    },
    [remember, syncPreview],
  );

  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) placeImage(file);
    event.target.value = "";
  };

  const transformCanvas = (kind: "rotate" | "flip" | "zoomIn" | "zoomOut") => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    remember();
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    copy.getContext("2d")?.drawImage(canvas, 0, 0);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.translate(canvas.width / 2, canvas.height / 2);

    if (kind === "rotate") {
      const scale = Math.min(canvas.width / canvas.height, canvas.height / canvas.width);
      context.rotate(Math.PI / 2);
      context.scale(scale, scale);
    } else if (kind === "flip") {
      context.scale(-1, 1);
    } else {
      const scale = kind === "zoomIn" ? 1.12 : 0.88;
      context.scale(scale, scale);
    }

    context.drawImage(copy, -canvas.width / 2, -canvas.height / 2);
    context.setTransform(1, 0, 0, 1, 0, 0);
    syncPreview();
  };

  const toggleInvert = () => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !context) return;
    remember();
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data[i] = 255 - pixels.data[i];
      pixels.data[i + 1] = 255 - pixels.data[i + 1];
      pixels.data[i + 2] = 255 - pixels.data[i + 2];
    }
    context.putImageData(pixels, 0, 0);
    syncPreview();
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    remember();
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    setFileName("Untitled print");
    setJobState("idle");
    setMessage("Fresh canvas ready.");
    syncPreview();
  };

  const undo = () => {
    const canvas = canvasRef.current;
    const snapshot = history.at(-1);
    if (!canvas || !snapshot) return;
    drawDataUrl(canvas, snapshot, syncPreview);
    setHistory((items) => items.slice(0, -1));
  };

  const changeFormat = (id: string) => {
    const next = FORMATS.find((item) => item.id === id);
    const canvas = canvasRef.current;
    if (!next || !canvas || next.id === format.id) return;
    resizeSource.current = canvas.toDataURL("image/png");
    setFormat(next);
    setHistory([]);
  };

  const checkPrinter = async () => {
    setDeviceState("checking");
    setMessage("Choose HB-6A43 in the browser Bluetooth prompt…");
    try {
      const result = await connectPrinter({
        address: PRINTER_ADDRESS,
        name: PRINTER_NAME,
        namePrefix: "HB-",
      });
      setDiagnostics(result);
      setDeviceState(result.connected ? "online" : "offline");
      setMessage(result.connected ? `${result.deviceName ?? PRINTER_NAME} is connected and ready.` : result.detail ?? "Printer was not found nearby.");
    } catch (error) {
      const details = await getPrinterDiagnostics();
      setDiagnostics(details);
      setDeviceState("offline");
      setMessage(error instanceof Error ? error.message : "The printer could not be connected.");
    }
  };

  const print = async () => {
    const canvas = canvasRef.current;
    if (!canvas || jobState === "sending") return;
    setJobState("sending");
    setDeviceState("checking");
    setMessage("Confirming the Bluetooth connection and sending your print…");

    try {
      const raster = canvasToMonochromeRaster(canvas, dither);
      const result = await sendPrintJob({
        target: {
          address: PRINTER_ADDRESS,
          name: PRINTER_NAME,
          namePrefix: "HB-",
        },
        raster,
        options: { density, copies, feedDots: 96 },
      });
      setJobState("success");
      setDeviceState("online");
      setMessage(result.message ?? "Print sent successfully.");
    } catch (error) {
      setJobState("error");
      setMessage(error instanceof Error ? error.message : "The print could not be sent.");
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) placeImage(file);
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#workspace" aria-label="Blink local studio home">
          <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
          <span>Blink <em>studio</em></span>
        </a>
        <div className="device-pill">
          <span className={`status-dot ${deviceState}`} aria-hidden="true" />
          <span className="device-copy">
            <b>{deviceState === "online" ? `${PRINTER_NAME} ready` : deviceState === "checking" ? "Connecting…" : PRINTER_NAME}</b>
            <small>{PRINTER_ADDRESS}</small>
          </span>
          <button className="quiet-button" type="button" onClick={checkPrinter}>{deviceState === "online" ? "Recheck" : "Connect"}</button>
        </div>
      </header>

      <section className="intro">
        <div>
          <p className="eyebrow">Private, local, yours</p>
          <h1>Make something<br /><span>worth printing.</span></h1>
        </div>
        <p className="intro-copy">
          Sketch, drop in a photo, and send it straight to your pocket printer—without the vendor app.
        </p>
      </section>

      <section className="workspace" id="workspace">
        <aside className="panel tools-panel" aria-label="Drawing tools">
          <div className="panel-heading">
            <span className="step-number">01</span>
            <div><p>CREATE</p><h2>Your artwork</h2></div>
          </div>

          <div className="field-group">
            <p className="group-label">Canvas size</p>
            <div className="format-grid">
              {FORMATS.map((item) => (
                <button
                  className={format.id === item.id ? "active" : ""}
                  key={item.id}
                  onClick={() => changeFormat(item.id)}
                  type="button"
                >
                  <span className={`paper-icon ${item.id}`} aria-hidden="true" />
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <p className="group-label">Draw</p>
            <div className="tool-row">
              <button className={`tool-button ${tool === "pen" ? "active" : ""}`} onClick={() => setTool("pen")} type="button">
                <span className="tool-symbol">╱</span> Pen
              </button>
              <button className={`tool-button ${tool === "eraser" ? "active" : ""}`} onClick={() => setTool("eraser")} type="button">
                <span className="tool-symbol eraser-symbol" /> Eraser
              </button>
            </div>
            <div className="range-label"><span>Brush size</span><output>{brushSize}px</output></div>
            <input aria-label="Brush size" className="range" min="2" max="32" onChange={(event) => setBrushSize(Number(event.target.value))} type="range" value={brushSize} />
          </div>

          <div className="field-group">
            <p className="group-label">Adjust</p>
            <div className="adjust-grid">
              <button type="button" onClick={() => transformCanvas("rotate")}><span>↻</span>Rotate</button>
              <button type="button" onClick={() => transformCanvas("flip")}><span>↔</span>Flip</button>
              <button type="button" onClick={() => transformCanvas("zoomOut")}><span>−</span>Smaller</button>
              <button type="button" onClick={() => transformCanvas("zoomIn")}><span>+</span>Larger</button>
              <button type="button" onClick={toggleInvert}><span>◐</span>Invert</button>
              <button type="button" disabled={!history.length} onClick={undo}><span>↶</span>Undo</button>
            </div>
          </div>
        </aside>

        <section className="canvas-stage" aria-label="Artwork canvas">
          <div className="stage-topline">
            <div><span className="live-dot" /> LIVE CANVAS</div>
            <span>{format.width} × {format.height}px</span>
          </div>
          <div
            className={`canvas-wrap ${isDragging ? "dragging" : ""}`}
            onDragEnter={() => setIsDragging(true)}
            onDragLeave={() => setIsDragging(false)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={handleDrop}
          >
            <canvas
              aria-label="Drawing surface"
              onPointerCancel={endStroke}
              onPointerDown={beginStroke}
              onPointerMove={continueStroke}
              onPointerUp={endStroke}
              ref={canvasRef}
              style={{ aspectRatio: `${format.width} / ${format.height}` }}
            />
            {isDragging && <div className="drop-overlay">Drop to place image</div>}
          </div>
          <div className="stage-actions">
            <input accept="image/*" className="visually-hidden" onChange={handleFile} ref={fileRef} type="file" />
            <button className="upload-button" onClick={() => fileRef.current?.click()} type="button"><span>＋</span> Upload image</button>
            <button className="clear-button" onClick={clearCanvas} type="button">Clear canvas</button>
          </div>
          <p className="stage-hint">Draw with mouse, finger, or pen · Drop images anywhere on the canvas</p>
        </section>

        <aside className="panel print-panel" aria-label="Print settings">
          <div className="panel-heading">
            <span className="step-number">02</span>
            <div><p>PRINT</p><h2>Ready to roll</h2></div>
          </div>

          <div className="receipt-preview">
            <div className="receipt-paper">
              {/* Canvas previews are local data URLs and cannot use an image optimizer. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {preview && <img alt="Monochrome print preview" src={preview} />}
            </div>
            <div className="receipt-shadow" />
          </div>

          <div className="job-name">
            <span>Print name</span>
            <input aria-label="Print name" onChange={(event) => setFileName(event.target.value)} value={fileName} />
          </div>

          <div className="setting-line">
            <div><b>Density</b><small>How dark it prints</small></div>
            <div className="density-buttons" aria-label="Print density">
              {[1, 2, 3, 4, 5].map((level) => (
                <button aria-label={`Density ${level}`} className={density === level ? "active" : ""} key={level} onClick={() => setDensity(level)} type="button" />
              ))}
            </div>
          </div>

          <div className="setting-line">
            <div><b>Dithering</b><small>Smoother photo shades</small></div>
            <button aria-pressed={dither} className={`switch ${dither ? "on" : ""}`} onClick={() => setDither((value) => !value)} type="button"><span /></button>
          </div>

          <div className="setting-line">
            <div><b>Copies</b><small>One at a time</small></div>
            <div className="stepper">
              <button aria-label="Decrease copies" disabled={copies === 1} onClick={() => setCopies((value) => Math.max(1, value - 1))} type="button">−</button>
              <output>{copies}</output>
              <button aria-label="Increase copies" disabled={copies === 5} onClick={() => setCopies((value) => Math.min(5, value + 1))} type="button">+</button>
            </div>
          </div>

          <div className={`notice ${jobState}`} role="status">
            <span aria-hidden="true">{jobState === "success" ? "✓" : jobState === "error" ? "!" : "i"}</span>
            <p>{message}</p>
          </div>

          <details className="diagnostics">
            <summary>Connection details</summary>
            <dl>
              <div><dt>Device</dt><dd>{diagnostics.deviceName ?? PRINTER_NAME}</dd></div>
              <div><dt>Transport</dt><dd>{diagnostics.transport}</dd></div>
              <div><dt>Service</dt><dd>{diagnostics.service ?? "Waiting for connection"}</dd></div>
              {diagnostics.characteristic && <div><dt>Write target</dt><dd>{diagnostics.characteristic}</dd></div>}
              {diagnostics.detail && <div><dt>Status</dt><dd>{diagnostics.detail}</dd></div>}
            </dl>
          </details>

          <button className="print-button" disabled={jobState === "sending"} onClick={print} type="button">
            <span>{jobState === "sending" ? "Sending…" : "Print now"}</span>
            <span className="print-arrow">→</span>
          </button>
          <p className="local-note"><span>⌁</span> Nothing is uploaded. Your artwork stays local.</p>
        </aside>
      </section>

      <footer>
        <span>Blink studio · Local edition</span>
        <span>Made for tiny prints and big ideas.</span>
      </footer>
    </main>
  );
}
