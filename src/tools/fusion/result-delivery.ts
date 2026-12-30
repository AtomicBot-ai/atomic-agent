import { randomUUID } from "node:crypto";
import { link, lstat, open, readFile, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ResultWrite } from "../tool-registry.js";
import { judgeFile } from "./advisor-verification.js";

type Candidate = {
  proposal: string;
  content: string;
  committed: () => Promise<void>;
};

/**
 * Single attempt. No handle or candidate bytes in events or checkpoints.
 * The file tool supplies the closure only after its ordinary approval path.
 */
export class ResultDelivery implements ResultWrite {
  private readonly target: string;
  private candidate: Candidate | undefined;
  private consumed = false;

  constructor(
    private readonly root: string,
    private readonly output: string,
    private readonly proposedValue: (text: string) => string | undefined,
    private readonly current: () => Promise<boolean>,
  ) {
    this.target = resolve(root, output);
  }

  prepare(target: string, proposal: string): string {
    const name = relative(this.root, target);
    if (this.consumed || this.candidate || target !== this.target || !name ||
        isAbsolute(name) || name.split(sep).join("/") !== this.output ||
        name.split(sep).some(n => n.startsWith(".") || /^(node_modules|__pycache__|credentials?\.json|secrets?\.json)$/i.test(n)) ||
        /[\u0000-\u001f:*?<>|]/.test(name) || proposal.length > 4096)
      throw Error("Invalid or repeated verified result destination");
    const approved = this.proposedValue(proposal);
    if (!approved) throw Error("Read the requested inputs and propose a single valid result");
    return approved;
  }

  hold(target: string, proposal: string, content: string, committed: Candidate["committed"]) {
    if (this.prepare(target, proposal) !== content) throw Error("Result changed during approval");
    this.candidate = { proposal, content, committed };
  }
  acceptsReply(text: unknown) {
    return !this.pending || text === this.candidate!.content;
  }
  get corrected() { return !!this.candidate && this.candidate.content !== this.candidate.proposal; }
  get pending() { return !!this.candidate && !this.consumed; }
  bytes(name: string) {
    return name === this.output && this.pending ? Buffer.from(this.candidate!.content) : undefined;
  }
  approvedFor(hash: string | undefined, digest: (text: string) => string) {
    return this.pending && hash === digest(this.candidate!.proposal) ? this.candidate!.content : undefined;
  }
  reset() {
    this.candidate = undefined;
    this.consumed = false;
  }

  async publish(allowed: () => boolean): Promise<boolean> {
    if (!this.pending || !allowed()) return false;
    this.consumed = true;
    const c = this.candidate!;
    const parent = dirname(this.target);
    const tmp = join(parent, ".atomic-" + randomUUID() + ".tmp");
    let owned: { dev: number; ino: number } | undefined;
    const sameFile = async () => {
      const now = await lstat(tmp);
      return owned && now.isFile() && now.ino === owned.ino && now.dev === owned.dev;
    };
    try {
      // No creation through a relocated parent. Never overwrite an existing
      // file, including one created during model latency.
      const canonical = async () => relative(await realpath(this.root), await realpath(parent)) === relative(this.root, parent);
      if (!await canonical() || !await this.current() || !allowed()) return false;
      const fd = await open(tmp, "wx", 0o600);
      try {
        owned = await fd.stat();
        await fd.writeFile(c.content, "utf8");
        await fd.sync();
        const file = await fd.stat();
        const named = await lstat(tmp);
        if (!named.isFile() || named.nlink !== 1 || named.ino !== file.ino ||
            named.dev !== file.dev || named.size !== Buffer.byteLength(c.content)) return false;
      } finally { await fd.close(); }
      if (!await canonical() || !await this.current() || !await sameFile() ||
          !(await readFile(tmp)).equals(Buffer.from(c.content)) || !allowed()) return false;
      // The final name appears in one no-clobber operation. An unsupported
      // filesystem leaves the task on hold; there is no overwrite fallback.
      await link(tmp, this.target);
      if (!await sameFile()) return false;
      await unlink(tmp);
      owned = undefined;
      await c.committed();
      return (await judgeFile(this.root, this.output))?.equals(Buffer.from(c.content)) === true;
    } catch { return false; }
    finally {
      if (owned && await sameFile().catch(() => false)) await unlink(tmp).catch(() => undefined);
    }
  }
}
