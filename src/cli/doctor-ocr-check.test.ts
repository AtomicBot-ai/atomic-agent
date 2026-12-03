import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { AtomicAgentConfig } from "../config/index.js";
import { tesseractDataStatus, type TesseractDataStatus } from "../tools/os/media-text/tesseract-data.js";
import { checkScanOcr, type OcrProbes } from "./doctor-ocr-check.js";

// ATO-2502: doctor names the missing optional OCR engine and how to install it.
type Cfg = Pick<AtomicAgentConfig, "paths" | "vision">;

function cfg(indexFiles: boolean): Cfg {
  return {
    paths: { localModelsDataDir: "/models" },
    vision: { enabled: true, autoDetect: true, maxImageBytes: 1024, maxImagesPerCall: 4, indexFiles },
  } as unknown as Cfg;
}

const DATA_DIR = join("/models", "tesseract", "4.0.0_best_int");
const noData = (dir: string, languages: readonly string[]): TesseractDataStatus => tesseractDataStatus(dir, languages);
const allData = (dir: string): TesseractDataStatus => ({ dir, missing: [], unknown: [], missingBytes: 0 });

function probes(installed: boolean, data: OcrProbes["data"]): OcrProbes {
  return { location: () => ({ root: "/opt/atomic-agent", sea: true }), installed: () => installed, data };
}

describe("checkScanOcr", () => {
  it("warns with the install line and the data step while My files reads scans", () => {
    expect(checkScanOcr(cfg(true), probes(false, noData))).toEqual({
      check: "ocr",
      status: "warn",
      message:
        "offline OCR for scanned PDFs is off (tesseract.js is not installed); scans in My files are read only by a vision model " +
        "served on this computer or the local network. To read them offline, install it with " +
        'npm install --no-save --prefix "/opt/atomic-agent" tesseract.js@7.0.0, then put rus.traineddata.gz and eng.traineddata.gz ' +
        `(5.6 MB, @tesseract.js-data 4.0.0_best_int) in ${DATA_DIR}`,
    });
  });

  it("is a note, not a warning, while vision.indexFiles is off", () => {
    expect(checkScanOcr(cfg(false), probes(false, noData)).status).toBe("ok");
  });

  it("names only the data step when the package is there", () => {
    const finding = checkScanOcr(cfg(true), probes(true, noData));
    expect(finding.message).toMatch(/\(its language data is not downloaded\)/);
    expect(finding.message).not.toMatch(/npm install/);
  });

  it("says it is ready when the package and the data are there", () => {
    expect(checkScanOcr(cfg(true), probes(true, allData))).toEqual({
      check: "ocr",
      status: "ok",
      message: "offline OCR for scanned PDFs (tesseract.js, rus+eng) is ready",
    });
  });
});
