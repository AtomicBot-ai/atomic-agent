import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { SplashBanner } from "../chat/splash-banner.js";
import type { StarterSuggestionsResult } from "../../starter-suggestions/index.js";
import type { StarterSuggestionsView } from "./starter-suggestions-actions.js";

function strip(value: string): string {
  return value.replace(/\[[0-9;]*m/g, "").replace(/\]8;;[^]*/g, "");
}

const VIEW: StarterSuggestionsView = {
  dir: "/w/Downloads",
  folderName: "Downloads",
  specific: true,
  items: [
    { id: "sort-files", kind: "sort", title: "Sort the 214 files in Downloads", prompt: "p1", source: "folder" },
    { id: "summarise-pdfs", kind: "pdf", title: "Summarise the 12 PDFs here", prompt: "p2", source: "folder" },
    { id: "summarise-folder", kind: "folder", title: "Summarise this folder", prompt: "p3", source: "folder" },
  ],
};

describe("SplashBanner starter suggestions (ATO-4566)", () => {
  it("draws the three numbered tasks above the slash tips", () => {
    const { lastFrame } = render(
      <SplashBanner size={{ columns: 96, rows: 40 }} workingDir="/w/Downloads" suggestions={VIEW} />,
    );
    const frame = strip(lastFrame() ?? "");
    expect(frame).toContain("Try in Downloads");
    expect(frame).toContain("1  Sort the 214 files in Downloads");
    expect(frame).toContain("3  Summarise this folder");
    expect(frame.indexOf("Summarise this folder")).toBeLessThan(frame.indexOf("/help"));
  });

  it("never draws suggestions built for another folder", () => {
    const { lastFrame } = render(
      <SplashBanner size={{ columns: 96, rows: 40 }} workingDir="/w/other" suggestions={VIEW} />,
    );
    expect(strip(lastFrame() ?? "")).not.toContain("Try in Downloads");
  });

  it("builds them on mount for the session's folder, and reports them shown once", async () => {
    const dispatch = vi.fn();
    const result: StarterSuggestionsResult = {
      dir: "/w/Downloads",
      folderName: "Downloads",
      specific: true,
      suggestions: [...VIEW.items],
    };
    const load = vi.fn(async () => result);
    const shown = vi.fn();
    const { rerender } = render(
      <SplashBanner
        size={{ columns: 96, rows: 40 }}
        workingDir="/w/Downloads"
        dispatch={dispatch}
        loadSuggestions={load}
        onSuggestionsShown={shown}
      />,
    );
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalled());
    expect(load).toHaveBeenCalledWith("/w/Downloads");
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      type: "starter_suggestions_loaded",
      view: { dir: "/w/Downloads", specific: true },
    });
    expect(shown).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i += 1) {
      rerender(
        <SplashBanner
          size={{ columns: 96, rows: 40 }}
          workingDir="/w/Downloads"
          dispatch={dispatch}
          loadSuggestions={load}
          suggestions={VIEW}
          onSuggestionsShown={shown}
        />,
      );
    }
    await vi.waitFor(() => expect(shown).toHaveBeenCalledTimes(1));
  });
});
