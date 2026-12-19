import { realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { workerKey, workerPrompt, worktreesDir } from "./project-workers.js";
import { listedWorkers, type WorkersData } from "./project-workers-store.js";
import type { Projects } from "./projects-store.js";

export function workerWorkspace(stateDir: string, stored: WorkersData, projects: Projects,
  groupId: string, sid: string, busy: (sid: string) => boolean) {
  const data = listedWorkers(stored, busy);
  const group = data.groups.find(g => g.id === groupId);
  const worker = group?.workers.find(w => w.sid === sid);
  if (!group || !worker || worker.status === "working" || busy(sid))
    throw Error("Only stopped, failed or completed workers can be inspected.");
  const project = projects.projects.find(p => p.id === group.projectId);
  if (!project || projects.chats[sid] !== project.id || (projects.chats[group.coordinatorSid] && projects.chats[group.coordinatorSid] !== project.id))
    throw Error("The worker and coordinator must still belong to the original project.");
  const key = workerKey(project.id,group.createdAt,group.workers.indexOf(worker)+1);
  const expected = resolve(worktreesDir(stateDir),key);
  try {
    const root = realpathSync(worker.root);
    const dir = realpathSync(worker.dir);
    if (resolve(worker.root) !== expected || root !== join(realpathSync(stateDir),"worktrees",key) ||
        (dir !== root && !dir.startsWith(root+sep)) || !statSync(dir).isDirectory()) throw Error();
  } catch { throw Error("The original worker copy is missing or has moved. Check its folder before continuing."); }
  return {data,group,worker,project};
}

export function recoveryPlan(...args: Parameters<typeof workerWorkspace>) {
  const {data,group,worker,project} = workerWorkspace(...args);
  if (worker.status === "done") throw Error("Only stopped or failed worker chats can resume.");
  const text = workerPrompt("Resume the previous task in this existing copy. Inspect the current changes and prior results first. Preserve completed work and do not repeat external actions.\n\n" + worker.task);
  Object.assign(worker,{status:"working",summary:"",endedAt:0});
  return {data,group,worker,project,text};
}
