import { pathToFileURL } from "node:url";

export function isDirectEntry(moduleUrl: string, entry: string | undefined) {
  return !!entry && pathToFileURL(entry).href === moduleUrl;
}
