export interface RankableItem {
  id: string;
  group: "Jobs" | "Go to" | "Actions";
  title: string;
  subtitle?: string;
  keywords?: string;
}

export function scoreMatch(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const t = text.toLowerCase();
  if (t === q) return 100;
  if (t.startsWith(q)) return 85;
  const wordIdx = t.indexOf(` ${q}`);
  if (wordIdx !== -1) return 75;
  const subIdx = t.indexOf(q);
  if (subIdx !== -1) return 60 - Math.min(20, subIdx);

  // Ordered subsequence fuzzy match.
  let qi = 0;
  let gaps = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++;
    } else if (qi > 0) {
      gaps++;
    }
  }
  if (qi < q.length) return 0;
  return Math.max(10, 40 - gaps);
}

export function rankPaletteItems<T extends RankableItem>(
  items: readonly T[],
  query: string,
): Array<{ group: T["group"]; items: Array<{ item: T; score: number }> }> {
  const q = query.trim();
  const scored = items
    .map((item) => {
      const score = q
        ? Math.max(
            scoreMatch(q, item.title),
            item.subtitle ? scoreMatch(q, item.subtitle) - 5 : 0,
            item.keywords ? scoreMatch(q, item.keywords) - 8 : 0,
          )
        : 1;
      return { item, score };
    })
    .filter((x) => x.score > 0);

  const grouped = new Map<T["group"], Array<{ item: T; score: number }>>();
  for (const entry of scored) {
    const list = grouped.get(entry.item.group) ?? [];
    list.push(entry);
    grouped.set(entry.item.group, list);
  }

  for (const list of grouped.values()) {
    list.sort((a, b) => b.score - a.score);
  }

  const order: Array<T["group"]> = ["Jobs", "Go to", "Actions"];
  return order
    .filter((g) => (grouped.get(g)?.length ?? 0) > 0)
    .map((group) => ({
      group,
      items: (grouped.get(group) ?? []).slice(0, group === "Jobs" ? (q ? 8 : 5) : 12),
    }))
    .sort((a, b) => {
      if (!q) return order.indexOf(a.group) - order.indexOf(b.group);
      const maxA = a.items[0]?.score ?? 0;
      const maxB = b.items[0]?.score ?? 0;
      return maxB - maxA;
    });
}
