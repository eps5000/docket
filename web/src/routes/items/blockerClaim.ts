import type { ItemDetailResponse } from '@docket/shared';

type Links = ItemDetailResponse['item']['links'];

/** Direct link evidence for a question or note claiming another ticket blocks work. */
export function blockerClaim(text: string, itemId: string, links: Links): string[] {
  if (!/\bblock(?:s|ed|ing|er)?\b/i.test(text)) return [];
  const ids = [...new Set(text.match(/\b[A-Z]{2,5}-\d+\b/g) ?? [])]
    .filter((id) => id !== itemId)
    .slice(0, 5);
  return ids.map((id) => {
    const incoming = links.blocked_by.find((l) => l.id === id);
    if (incoming) return `${id} blocks ${itemId} · ${incoming.reason || 'no reason given'}`;
    const outgoing = links.blocks.find((l) => l.id === id);
    if (outgoing) return `${itemId} blocks ${id} · ${outgoing.reason || 'no reason given'}`;
    const related = links.relates.find((l) => l.id === id);
    if (related) return `${id}: relates (doesn't block) · ${related.reason || 'no reason given'}`;
    return `${id}: no blocks link exists`;
  });
}
