import { it, expect } from "vitest";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { nativeListing } from "./forgeworks-listing.js";
import { osFsListTool } from "../tools/os/fs/fs-list.js";

const tools = {has: () => true};
function shell(cmd: string, extra = {}) {
  return {kind:"single" as const,calls:[{tool:"os.shell.run",args:{cmd,...extra}}]};
}
it("lists recovery candidates with the native tool only", async () => {
  const dir = await mkdtemp(join(tmpdir(),"forgeworks-"));
  try {
    const folder = join(dir,"Factorio-Mods","Tests");
    await mkdir(folder,{recursive:true});
    for (const n of ["FOI-recovery51","FOI-recovery33","FOI-recovery50"]) await mkdir(join(folder,n));
    const line = "set -e; cd "+folder+" && ls -d FOI-recovery5* | sort";
    for (const request of [shell("bash -lc '"+line+"'"),shell("bash",{args:["-lc",line]}),shell(line)]) {
      const result = await nativeListing(request,dir,tools);
      const call = result.calls[0]!;
      expect(call.tool).toBe("os.fs.list");
      const output = await osFsListTool.run(call.args,{workingDir:dir,stepIndex:0,sessionId:"test",signal:new AbortController().signal});
      expect(output.summary).toMatch(/FOI-recovery50[\s\S]*FOI-recovery51/);
      expect(output.summary).not.toContain("FOI-recovery33");
    }
    await symlink(folder,join(dir,"link"));
    const linked = shell("cd link && ls -d FOI*");
    expect(await nativeListing(linked,dir,tools)).toBe(linked);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
it("preserves shell admission for other operations and disabled tools", async () => {
  const dir = process.cwd();
  const simple = shell("ls -d FOI*");
  expect(await nativeListing(simple,dir,{has:n => n!=="os.fs.list"})).toBe(simple);
  const batch = {kind:"batch" as const,calls:[...simple.calls,...simple.calls]};
  expect(await nativeListing(batch,dir,tools)).toBe(batch);
  for (const r of [shell("cd /tmp && ls -d FOI*"),shell("cd ../ && ls -d FOI*"),
    shell("ls -d FOI* > output"),shell("ls -d FOI* | sort; touch x"),shell("ls -d $(pwd)"),
    shell("ls -d FOI*",{background:true}),shell("bash",{args:["-lc","ls -d FOI*","more"]}),
    shell("bash -lc 'ls -d FOI*' && echo more"),shell("ls -d FOI*\nls"),shell("rm -f *.o")])
    expect(await nativeListing(r,dir,tools)).toBe(r);
});
