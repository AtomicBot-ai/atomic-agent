/** The backend's `detail` / `error.message`, else the raw text, on one line. */
export function errorWords(text: string): string {
  try {
    const parsed = JSON.parse(text) as { detail?: unknown; error?: { message?: unknown } | unknown };
    if (typeof parsed.detail === "string") return parsed.detail.slice(0, 300);
    const message = (parsed.error as { message?: unknown } | undefined)?.message;
    if (typeof message === "string") return message.slice(0, 300);
  } catch {
    // not JSON
  }
  return text.replace(/\s+/g, " ").slice(0, 300);
}
