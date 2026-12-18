import type { AtomicAgentConfig } from "../config/index.js";
import { DEFAULT_OCR_LANGUAGES } from "../tools/os/read-document/extractors/ocr-engine.js";
import {
  tesseractDataDir,
  tesseractDataHint,
  tesseractDataStatus,
  type TesseractDataStatus,
} from "../tools/os/media-text/tesseract-data.js";
import {
  isTesseractInstalled,
  tesseractInstallCommand,
  tesseractLocation,
  type TesseractLocation,
} from "../tools/os/media-text/tesseract-package.js";
import type { DoctorFinding } from "./doctor-checks.js";

/**
 * ATO-2502: the offline OCR engine for scanned PDFs in My files is an
 * optional package that the release does not ship, so doctor lists it the
 * way Claude Code's doctor lists a missing optional tool: one line, what
 * it is for, the exact command that installs it. Read-only and offline:
 * a `require.resolve` and two file sizes. A served vision model also reads
 * scans; doctor does not probe for one, so the line says so instead.
 */
export interface OcrProbes {
  location: () => TesseractLocation;
  installed: (location: TesseractLocation) => boolean;
  data: (dir: string, languages: readonly string[]) => TesseractDataStatus;
}

export const REAL_OCR_PROBES: OcrProbes = {
  location: () => tesseractLocation(),
  installed: (location) => isTesseractInstalled(location),
  data: (dir, languages) => tesseractDataStatus(dir, languages),
};

export function checkScanOcr(
  cfg: Pick<AtomicAgentConfig, "paths" | "vision">,
  probes: OcrProbes = REAL_OCR_PROBES,
): DoctorFinding {
  const location = probes.location();
  const installed = probes.installed(location);
  const data = probes.data(tesseractDataDir(cfg.paths.localModelsDataDir), DEFAULT_OCR_LANGUAGES);
  const dataHint = tesseractDataHint(data);
  if (installed && dataHint === undefined) {
    return { check: "ocr", status: "ok", message: "offline OCR for scanned PDFs (tesseract.js, rus+eng) is ready" };
  }
  const steps = [
    ...(installed ? [] : [`install it with ${tesseractInstallCommand(location)}`]),
    ...(dataHint === undefined ? [] : [dataHint]),
  ].join(", then ");
  const missing = installed ? "its language data is not downloaded" : "tesseract.js is not installed";
  const indexing = cfg.vision.enabled && cfg.vision.indexFiles === true;
  return {
    check: "ocr",
    // Only a problem while My files reads scans; otherwise it is a note.
    status: indexing ? "warn" : "ok",
    message:
      `offline OCR for scanned PDFs is off (${missing}); scans in My files are read only by a vision model served ` +
      `on this computer or the local network. To read them offline, ${steps}`,
  };
}
