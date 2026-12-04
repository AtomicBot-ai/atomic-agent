import { describe, expect, it } from "vitest";

import { parseFstabMountPoints, readConfiguredMountPoints } from "./folder-mount-table.js";

describe("parseFstabMountPoints (ATO-3972)", () => {
  it("reads the second field of every entry and decodes octal escapes", () => {
    const text = [
      "# /etc/fstab: static file system information.",
      "",
      "UUID=1234  /               ext4  errors=remount-ro 0 1",
      "UUID=5678  /mnt/nas/       ext4  defaults,nofail   0 2",
      "LABEL=Data /media/My\\040Drive  exfat defaults     0 0",
      "/swapfile  none            swap  sw                0 0",
      "  # indented comment",
    ].join("\n");
    expect([...parseFstabMountPoints(text)]).toEqual(["/", "/mnt/nas", "/media/My Drive"]);
  });

  it("is empty when there is no table to read", async () => {
    const points = await readConfiguredMountPoints(async () => {
      throw Object.assign(new Error("no such file"), { code: "ENOENT" });
    });
    expect(points.size).toBe(0);
  });
});
