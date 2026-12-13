import { describe, expect, it } from 'vitest';
import type { SurgicalStructure } from './loadColour';
import { filterStructures } from './search';

const ossicles = { id: 'ossicles', names: { en: 'Ossicles', ar: 'العظيمات السمعية', latin: 'Ossicula auditus' } };
const structures: SurgicalStructure[] = [
  { id: 'malleus', value: 1, color: 0xffffff, group: ossicles, names: { en: 'Malleus', ar: 'المطرقة', latin: 'Malleus' } },
  { id: 'incus', value: 2, color: 0xffffff, group: ossicles, names: { en: 'Incus', ar: 'السندان', latin: 'Incus' } },
  { id: 'round_window', value: 3, color: 0xffffff, group: null, names: { en: 'Round window', ar: 'النافذة المستديرة', latin: 'Fenestra cochleae' } },
  { id: 'facial_nerve', value: 4, color: 0xffffff, group: null, names: { en: 'Facial nerve', ar: null, latin: null } },
];

const ids = (q: string) => filterStructures(structures, q).map((s) => s.id);

describe('filterStructures', () => {
  it('keeps every structure for an empty or blank query', () => {
    expect(ids('')).toHaveLength(4);
    expect(ids('   ')).toHaveLength(4);
  });
  it('matches English names case-insensitively and by part of a word', () => {
    expect(ids('MALL')).toEqual(['malleus']);
    expect(ids('window round')).toEqual(['round_window']);
  });
  it('matches Arabic names, ignoring diacritics and the hamza and ta marbuta forms', () => {
    expect(ids('السِندان')).toEqual(['incus']);
    expect(ids('المستديره')).toEqual(['round_window']);
  });
  it('matches Latin names and the group name', () => {
    expect(ids('fenestra')).toEqual(['round_window']);
    expect(ids('ossicles')).toEqual(['malleus', 'incus']);
    expect(ids('العظيمات')).toEqual(['malleus', 'incus']);
  });
  it('copes with a missing Arabic or Latin name', () => {
    expect(ids('facial')).toEqual(['facial_nerve']);
    expect(ids('zzz')).toEqual([]);
  });
});
