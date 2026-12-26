// Only entries explicitly retained by the project editor enter this store.
const categories = ["observation", "fix", "avoid", "convention"] as const;
export type Lesson = { kind: typeof categories[number]; text: string; enabled: boolean };

export function cleanLessons(input: unknown): Lesson[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 100) throw Error("Save up to 100 lessons per project.");
  const seen = new Set<string>();
  return input.map(entry => {
    if (!entry || !categories.includes(entry.kind) || typeof entry.text !== "string" ||
        !entry.text.trim() || entry.text.length > 1200 || entry.text.includes("\0"))
      throw Error("Each lesson needs a category and up to 1,200 characters.");
    const text = entry.text.trim();
    const key = text.replace(/\s+/g," ").toLowerCase();
    if (seen.has(key)) throw Error("Duplicate project lesson.");
    seen.add(key);
    return {kind:entry.kind, text, enabled:entry.enabled === true};
  });
}

const common = new Set("the and with that for this from how what can you use are into please should have".split(" "));
export function relevantLessons(lessons: Lesson[], query: string): string[] {
  const tokens = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.filter(t=>!common.has(t)));
  const terms = tokens(query.slice(0,8192));
  const resume = /^(?:continue\s+)?(?:cont(?:inue)?|max batch|resume|go)[.!]?$/i.test(query.trim());
  const ranked = lessons.filter(l=>l.enabled).map((lesson,index)=>{
    const words = tokens(lesson.text);
    let score = 0;
    for (const t of terms) if (words.has(t)) score++;
    return {lesson,index,score};
  }).filter(r=>r.score || r.lesson.kind === "convention" || (resume && ["fix","avoid"].includes(r.lesson.kind)))
    .sort((a,b)=>b.score-a.score || b.index-a.index);
  const result: string[] = [];
  let left = 2600;
  for (const {lesson} of ranked) {
    const line = JSON.stringify({projectLesson:lesson.kind,text:lesson.text});
    if (line.length > left) continue;
    result.push(line);
    left -= line.length + 1;
    if (result.length === 3) break;
  }
  return result;
}
