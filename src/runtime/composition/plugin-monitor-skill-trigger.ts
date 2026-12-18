import type { ToolDefinition, ToolRegistry } from "../../tools/tool-registry.js";

/**
 * The seam for plugin monitors declared `"when": "on-skill-invoke:<skill>"`
 * (ATO-3921): wraps `skill.view` (the agent loading a skill, our equivalent
 * of Claude Code's Skill tool) and `skill.run_script` (running one of its
 * scripts) on the registry, the way `trackSkillEdits` wraps the file tools,
 * and reports each call that did not fail with the session and the skill
 * name. The tools themselves are untouched; a failing observer never
 * changes the call's result.
 */

const SKILL_TOOLS = ["skill.view", "skill.run_script"] as const;
const WATCHED = new WeakSet<ToolDefinition>();

export type SkillInvokedListener = (
  session: { id: string; workingDir: string },
  skillName: string,
) => void;

export function watchSkillInvocations(
  registry: Pick<ToolRegistry, "has" | "get" | "register">,
  onInvoked: SkillInvokedListener,
): void {
  for (const name of SKILL_TOOLS) {
    if (!registry.has(name)) continue;
    const inner = registry.get(name);
    if (WATCHED.has(inner)) continue;
    const definition: ToolDefinition = {
      ...inner,
      async run(args, ctx) {
        const result = await inner.run(args, ctx);
        if (result.status === "error") return result;
        const skill = invokedSkillName(name, args, result.details);
        if (skill !== null) {
          try {
            onInvoked({ id: ctx.sessionId, workingDir: ctx.workingDir }, skill);
          } catch {
            // A monitor that cannot start must never change the tool call.
          }
        }
        return result;
      },
    };
    WATCHED.add(definition);
    registry.register(definition);
  }
}

/** The registered skill name: what `skill.view` loaded, or the skill a script ran from. */
function invokedSkillName(tool: string, args: Record<string, unknown>, details: unknown): string | null {
  if (tool === "skill.view") {
    const loaded = details && typeof details === "object" ? (details as Record<string, unknown>).skillLoaded : undefined;
    const name = loaded && typeof loaded === "object" ? (loaded as Record<string, unknown>).name : undefined;
    if (typeof name === "string" && name.length > 0) return name;
    return typeof args.name === "string" && args.name.length > 0 ? args.name : null;
  }
  return typeof args.skill === "string" && args.skill.length > 0 ? args.skill : null;
}
