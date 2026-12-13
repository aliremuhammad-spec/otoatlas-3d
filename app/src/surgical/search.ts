import { normaliseForSearch } from '../topics/topics';
import type { SurgicalStructure } from './loadColour';

/**
 * Structures whose English, Arabic or Latin name, or group name, contains every word of the query.
 * Arabic diacritics and hamza forms are ignored, as in the topics search. An empty query keeps them all.
 */
export function filterStructures(structures: readonly SurgicalStructure[], query: string): SurgicalStructure[] {
  const words = normaliseForSearch(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...structures];
  return structures.filter((s) => {
    const names = [s.names, s.group?.names].flatMap((n) => (n ? [n.en, n.ar ?? '', n.latin ?? ''] : []));
    const hay = normaliseForSearch(`${names.join(' ')} ${s.id.replace(/_/g, ' ')}`);
    return words.every((w) => hay.includes(w));
  });
}
