import { describe, expect, it } from "vitest";

import { findMountPoint, isUnmounted, type StatDevice } from "./folder-mount.js";

/** A fake filesystem: `/mnt/drive` is a separate volume when `mounted`. */
function devices(state: { mounted: boolean; driveDev: number }): StatDevice {
  return async (path) => {
    if (path === "/missing" || path.startsWith("/missing/")) throw new Error("ENOENT");
    if (state.mounted && (path === "/mnt/drive" || path.startsWith("/mnt/drive/"))) return state.driveDev;
    return 1;
  };
}

describe("findMountPoint", () => {
  it("finds the topmost folder still on the drive's device", async () => {
    const dev = devices({ mounted: true, driveDev: 7 });
    expect(await findMountPoint("/mnt/drive/photos/2026", dev)).toBe("/mnt/drive");
    expect(await findMountPoint("/mnt/drive", dev)).toBe("/mnt/drive");
  });

  it("is null on the system volume and for a path that cannot be read", async () => {
    const dev = devices({ mounted: true, driveDev: 7 });
    expect(await findMountPoint("/home/me/docs", dev)).toBeNull();
    expect(await findMountPoint("/missing/docs", dev)).toBeNull();
  });
});

describe("isUnmounted", () => {
  it("says unmounted when the mountpoint sits on its parent's device", async () => {
    const state = { mounted: true, driveDev: 7 };
    const dev = devices(state);
    expect(await isUnmounted("/mnt/drive", dev)).toBe(false);
    state.mounted = false;
    expect(await isUnmounted("/mnt/drive", dev)).toBe(true);
  });

  // Comparing the stored st_dev would call a remounted drive "gone" when
  // it comes back under a new device number.
  it("treats a remount with a new device number as mounted", async () => {
    const state = { mounted: true, driveDev: 7 };
    const dev = devices(state);
    const mountPoint = await findMountPoint("/mnt/drive/photos", dev);
    state.driveDev = 9;
    expect(await isUnmounted(mountPoint!, dev)).toBe(false);
  });

  it("leaves a missing mountpoint to the walk (not unmounted)", async () => {
    expect(await isUnmounted("/missing", devices({ mounted: false, driveDev: 7 }))).toBe(false);
  });
});
