import "./style.css";

import {
  cancelJob,
  createJob,
  fetchImage,
  fetchScenes,
  imageUrl,
  openEvents,
  type JobEvent,
  type JobRequest,
} from "./api.js";
import { formatNoise, formatPassLine, parseIntegerInput, parseSize } from "./format.js";
import { polylineAttribute, sparklinePoints } from "./sparkline.js";

/** Largest samples per pixel and pass accepted by the form. */
const MAX_SAMPLES_PER_PASS = 256;

/** Largest number of passes accepted by the form. */
const MAX_PASSES = 256;

/** Largest seed; the server accepts seeds in `[0, 2^32)`. */
const MAX_SEED = 0xffffffff;

/** Path depth of every render. */
const MAX_DEPTH = 8;

/** Scene selected when the server lists it. */
const DEFAULT_SCENE = "cornell";

/** Sparkline size in SVG user units; matches the `viewBox` in `index.html`. */
const SPARK_WIDTH = 240;
const SPARK_HEIGHT = 48;

/** The job the viewer is following. */
interface Run {
  readonly id: string;
  readonly request: JobRequest;
  /** Noise of every pass that has an estimate, in pass order. */
  readonly noise: number[];
  /** Image requests started so far; only the newest one may draw. */
  imageRequests: number;
  /** Closes the event stream of the job. */
  stopEvents: () => void;
}

/**
 * Returns the 2D drawing context of the canvas.
 *
 * @throws {Error} if the browser does not provide one.
 */
function requireContext(target: HTMLCanvasElement): CanvasRenderingContext2D {
  const drawing = target.getContext("2d");
  if (drawing === null) {
    throw new Error("2D canvas is not available");
  }
  return drawing;
}

/**
 * Returns the element that matches `selector`.
 *
 * @throws {Error} if the markup has no such element of the expected type.
 */
function query<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`viewer markup has no ${selector}`);
  }
  return element;
}

const form = query("#controls", HTMLFormElement);
const sceneSelect = query('[data-testid="scene"]', HTMLSelectElement);
const sizeSelect = query("#size", HTMLSelectElement);
const sppInput = query("#spp", HTMLInputElement);
const passesInput = query("#passes", HTMLInputElement);
const seedInput = query("#seed", HTMLInputElement);
const renderButton = query('[data-testid="render"]', HTMLButtonElement);
const cancelButton = query('[data-testid="cancel"]', HTMLButtonElement);
const canvas = query('[data-testid="canvas"]', HTMLCanvasElement);
const passLine = query('[data-testid="pass"]', HTMLElement);
const statusLine = query('[data-testid="status"]', HTMLElement);
const noiseLine = query("#noise-line", SVGPolylineElement);
const noiseValue = query("#noise-value", HTMLElement);
const downloadLink = query('[data-testid="download"]', HTMLAnchorElement);
const context = requireContext(canvas);

/** Job being followed, or the last one that ran. Images of a finished job stay on screen. */
let run: Run | undefined;

/** `true` once the server has listed at least one scene. */
let scenesReady = false;

/** Message of a caught value. */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "unexpected error";
}

/** Shows a message in the status line. */
function setStatus(text: string): void {
  statusLine.textContent = text;
}

/**
 * Enables the controls for the state of the viewer: form fields are locked while
 * a job is active, Cancel is available only for a job that has started.
 */
function setBusy(busy: boolean): void {
  for (const control of [sceneSelect, sizeSelect, sppInput, passesInput, seedInput]) {
    control.disabled = busy;
  }
  renderButton.disabled = busy || !scenesReady;
  cancelButton.disabled = !busy || run === undefined;
}

/** Reads the form, throwing a message that names the first invalid field. */
function readRequest(): JobRequest {
  const { width, height } = parseSize(sizeSelect.value);
  return {
    scene: sceneSelect.value,
    width,
    height,
    samplesPerPass: parseIntegerInput("samples per pass", sppInput.value, 1, MAX_SAMPLES_PER_PASS),
    passes: parseIntegerInput("passes", passesInput.value, 1, MAX_PASSES),
    maxDepth: MAX_DEPTH,
    seed: parseIntegerInput("seed", seedInput.value, 0, MAX_SEED),
  };
}

/** Draws the noise sparkline of a run. */
function drawNoise(noise: readonly number[]): void {
  const points = sparklinePoints(noise, SPARK_WIDTH, SPARK_HEIGHT);
  noiseLine.setAttribute("points", polylineAttribute(points));
}

/** Validates the form, creates a job and starts following it. */
async function startRender(): Promise<void> {
  let request: JobRequest;
  try {
    request = readRequest();
  } catch (error) {
    setStatus(errorText(error));
    return;
  }
  run = undefined;
  setBusy(true);
  setStatus("Starting…");
  try {
    const id = await createJob(request);
    beginRun(id, request);
  } catch (error) {
    setBusy(false);
    setStatus(errorText(error));
  }
}

/** Resets the canvas and the progress readouts, then follows the events of a new job. */
function beginRun(id: string, request: JobRequest): void {
  canvas.width = request.width;
  canvas.height = request.height;
  context.clearRect(0, 0, canvas.width, canvas.height);
  passLine.textContent = `pass 0/${request.passes}`;
  noiseValue.textContent = formatNoise(null);
  drawNoise([]);
  downloadLink.hidden = true;

  const next: Run = {
    id,
    request,
    noise: [],
    imageRequests: 0,
    stopEvents: () => undefined,
  };
  run = next;
  next.stopEvents = openEvents(id, {
    onEvent: (event) => {
      handleEvent(next, event);
    },
    onFailure: (message) => {
      finish(next, message);
    },
  });
  setBusy(true);
  setStatus("Rendering…");
}

/** Applies one event of the job to the viewer. */
function handleEvent(current: Run, event: JobEvent): void {
  switch (event.type) {
    case "pass":
      if (event.noise !== null) {
        current.noise.push(event.noise);
      }
      passLine.textContent = formatPassLine({
        pass: event.pass,
        passes: current.request.passes,
        spp: event.spp,
        ms: event.ms,
      });
      noiseValue.textContent = formatNoise(event.noise);
      drawNoise(current.noise);
      setStatus("Rendering…");
      void showLatestImage(current);
      return;
    case "done":
      finish(current, "Done");
      return;
    case "error":
      finish(current, `Error: ${event.message}`);
      return;
    case "cancelled":
      finish(current, "Cancelled");
      return;
  }
}

/** Ends the following of a job and shows the reason. */
function finish(current: Run, text: string): void {
  current.stopEvents();
  if (run === current) {
    setBusy(false);
    setStatus(text);
  }
}

/**
 * Downloads the latest PNG of a run and draws it. Only the newest request may
 * draw, so a slow older image cannot replace a newer one.
 */
async function showLatestImage(current: Run): Promise<void> {
  current.imageRequests += 1;
  const request = current.imageRequests;
  const isCurrent = (): boolean => run === current && request === current.imageRequests;
  try {
    const blob = await fetchImage(current.id);
    if (!isCurrent()) {
      return;
    }
    const bitmap = await createImageBitmap(blob);
    if (!isCurrent()) {
      bitmap.close();
      return;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    downloadLink.href = imageUrl(current.id);
    downloadLink.download = `raylab-${current.request.scene}-seed${current.request.seed}.png`;
    downloadLink.hidden = false;
  } catch (error) {
    if (run === current) {
      setStatus(errorText(error));
    }
  }
}

/** Fills the scene list from the server. */
async function loadScenes(): Promise<void> {
  try {
    const scenes = await fetchScenes();
    for (const scene of scenes) {
      const option = document.createElement("option");
      option.value = scene.id;
      option.textContent = `${scene.name} (${scene.primitives} primitives)`;
      sceneSelect.append(option);
    }
    scenesReady = scenes.length > 0;
    if (scenes.some((scene) => scene.id === DEFAULT_SCENE)) {
      sceneSelect.value = DEFAULT_SCENE;
    }
    setBusy(false);
    setStatus(scenesReady ? "Ready" : "The server lists no scenes");
  } catch (error) {
    setStatus(`Could not load scenes: ${errorText(error)}`);
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void startRender();
});

cancelButton.addEventListener("click", () => {
  if (run !== undefined) {
    cancelJob(run.id).catch((error: unknown) => {
      setStatus(errorText(error));
    });
  }
});

setBusy(false);
void loadScenes();
