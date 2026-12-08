export type QuotaGroup = {
  name: string;
  limits: { label: string; remaining: string; percent: number | null; resetsAt: string | null }[];
};

export function parseAgyUsage(text: string): { groups: QuotaGroup[]; hasOtherLines: boolean } {
  const groups = new Map<string, QuotaGroup>();
  let hasOtherLines = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/\t+| {2,}/).map(value => value.trim());
    const [name, label, remaining, reset] = fields;
    if (fields.length !== 4 || !name || !label || !remaining || !/\d/.test(remaining)) {
      hasOtherLines = true;
      continue;
    }
    const match = /^(\d+(?:\.\d+)?)\s*%$/.exec(remaining);
    const percent = match ? Number(match[1]) : null;
    const time = reset && /^\d{4}-\d{2}-\d{2}T\S+$/.test(reset) ? Date.parse(reset) : NaN;
    let group = groups.get(name);
    if (!group) { group = { name, limits: [] }; groups.set(name, group); }
    group.limits.push({ label, remaining, percent: percent !== null && percent <= 100 ? percent : null, resetsAt: Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : null });
  }
  return { groups: [...groups.values()], hasOtherLines };
}
