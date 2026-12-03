import { resolve } from "node:path";

/**
 * One read-modify-write at a time per index file, across every store
 * instance in this process (ATO-2789).
 *
 * `FileCheckpointStore` is created in several places (the tool catalog's
 * snapshot before an edit, chat deletion, each rollback, the restore
 * route), and each used to queue writes only among its own calls. Two
 * instances could then read the same `index.json`, change it, and the
 * second write would drop the first one's entry. The queue is keyed by
 * the resolved file path so every instance shares it. Same shape as the
 * per-file lock of `src/github/pr-autofix-store.ts`.
 */
const chains = new Map<string, Promise<unknown>>();

/** Run `task` after every earlier task on `file`, in arrival order. A failed task does not stop the next. */
export function serialiseIndexWrite<T>(file: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(file);
  const previous = chains.get(key) ?? Promise.resolve();
  const result = previous.then(task, task);
  const tail = result.catch(() => undefined);
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return result;
}
