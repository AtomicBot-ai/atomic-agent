/**
 * What kind of file a name looks like, from its extension alone. The
 * starter suggestions read names and types only, never contents
 * (ATO-4566), so the extension is all there is to go on.
 */
export type FileCategory =
  | "pdf"
  | "image"
  | "spreadsheet"
  | "document"
  | "code"
  | "archive"
  | "installer"
  | "audio"
  | "video"
  | "other";

const BY_EXTENSION: Readonly<Record<string, FileCategory>> = {
  pdf: "pdf",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image",
  heic: "image", heif: "image", bmp: "image", tif: "image", tiff: "image",
  svg: "image", raw: "image", cr2: "image", nef: "image", arw: "image",
  csv: "spreadsheet", tsv: "spreadsheet", xls: "spreadsheet",
  xlsx: "spreadsheet", ods: "spreadsheet", numbers: "spreadsheet",
  doc: "document", docx: "document", odt: "document", rtf: "document",
  txt: "document", md: "document", pages: "document", epub: "document",
  ppt: "document", pptx: "document", key: "document", odp: "document",
  js: "code", mjs: "code", cjs: "code", ts: "code", tsx: "code", jsx: "code",
  py: "code", rb: "code", go: "code", rs: "code", java: "code", kt: "code",
  swift: "code", c: "code", h: "code", cpp: "code", hpp: "code", cs: "code",
  php: "code", sh: "code", ps1: "code", lua: "code", dart: "code",
  scala: "code", ipynb: "code", html: "code", css: "code", sql: "code",
  zip: "archive", rar: "archive", "7z": "archive", tar: "archive",
  gz: "archive", tgz: "archive", bz2: "archive", xz: "archive",
  dmg: "installer", pkg: "installer", exe: "installer", msi: "installer",
  deb: "installer", rpm: "installer", appimage: "installer", iso: "installer",
  mp3: "audio", wav: "audio", m4a: "audio", flac: "audio", ogg: "audio",
  aac: "audio",
  mp4: "video", mov: "video", mkv: "video", avi: "video", webm: "video",
  m4v: "video",
};

/** The category of `name`, by its last extension; `other` without one. */
export function classifyFileName(name: string): FileCategory {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "other";
  return BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? "other";
}

/**
 * Names that say "this folder is a code project": a manifest, a README,
 * a build file or a git checkout. Matched case-insensitively.
 */
const PROJECT_MARKERS: readonly string[] = [
  "package.json", "cargo.toml", "pyproject.toml", "setup.py",
  "requirements.txt", "go.mod", "pom.xml", "build.gradle",
  "build.gradle.kts", "gemfile", "composer.json", "makefile",
  "cmakelists.txt", "pubspec.yaml", "deno.json", "mix.exs", ".git",
];

/** Whether `name` marks a code project (see PROJECT_MARKERS, README.*, *.sln). */
export function isProjectMarker(name: string): boolean {
  const lower = name.toLowerCase();
  if (PROJECT_MARKERS.includes(lower)) return true;
  if (lower === "readme" || lower.startsWith("readme.")) return true;
  return lower.endsWith(".sln") || lower.endsWith(".xcodeproj");
}
