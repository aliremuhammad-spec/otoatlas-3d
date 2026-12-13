import { useState } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import { displayName } from '../viewer/names';
import type { SurgicalStructure } from './loadColour';
import { isolate, type StructureState } from './lut';
import { filterStructures } from './search';

interface Props {
  structures: readonly SurgicalStructure[];
  state: StructureState;
  onChange: (next: StructureState) => void;
}

function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

/**
 * The structure list of the surgical screen: show or hide each structure of the label volume, keep only one,
 * or tint every structure with its atlas colour. It belongs to this screen; the viewer has its own list.
 */
export function SurgicalStructures({ structures, state, onChange }: Props) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState('');
  const ids = structures.map((s) => s.id);
  const matches = filterStructures(structures, query);
  const searching = query.trim().length > 0;
  const groups = new Map<string, { title: string; items: SurgicalStructure[] }>();
  for (const s of matches) {
    const key = s.group?.id ?? '';
    const entry = groups.get(key) ?? { title: s.group ? displayName(s.group.names, locale) : t('surgical.structures.other'), items: [] };
    entry.items.push(s);
    groups.set(key, entry);
  }
  const toggle = (id: string) => {
    const hidden = new Set(state.hidden);
    if (hidden.has(id)) hidden.delete(id);
    else hidden.add(id);
    onChange({ ...state, hidden });
  };

  return (
    <details className="surgical__structures" open data-testid="surgical-structures">
      <summary>{t('surgical.structures.title', { shown: structures.length - state.hidden.size, total: structures.length })}</summary>
      <div className="surgical__structures-actions">
        <button
          type="button"
          onClick={() => onChange({ ...state, hidden: new Set() })}
          disabled={state.hidden.size === 0}
          data-testid="surgical-show-all"
        >
          {t('surgical.structures.showAll')}
        </button>
        <label>
          <input
            type="checkbox"
            checked={state.tinted}
            onChange={(e) => onChange({ ...state, tinted: e.target.checked })}
            data-testid="surgical-tint"
          />{' '}
          {t('surgical.structures.tint')}
        </label>
      </div>
      <div className="surgical__structures-search">
        <label>
          <span className="visually-hidden">{t('surgical.structures.search')}</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('surgical.structures.search')}
            data-testid="surgical-search"
          />
        </label>
        {searching && matches.length > 0 && (
          <button
            type="button"
            onClick={() => {
              const keep = new Set(matches.map((s) => s.id));
              onChange({ ...state, hidden: new Set(ids.filter((id) => !keep.has(id))) });
            }}
            data-testid="surgical-isolate-matches"
          >
            {t('surgical.structures.isolateMatches', { count: matches.length })}
          </button>
        )}
      </div>
      {searching && matches.length === 0 && (
        <p className="surgical__structures-none" data-testid="surgical-search-none">
          {t('surgical.structures.noMatch')}
        </p>
      )}
      {[...groups.entries()].map(([key, g]) => (
        <section key={key} aria-label={g.title}>
          <h3>{g.title}</h3>
          <ul>
            {g.items.map((s) => {
              const name = displayName(s.names, locale);
              return (
                <li key={s.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!state.hidden.has(s.id)}
                      onChange={() => toggle(s.id)}
                      data-testid={`surgical-structure-${s.id}`}
                    />{' '}
                    <span className="surgical__swatch" style={{ background: hex(s.color) }} aria-hidden="true" />
                    {name}
                  </label>
                  <button
                    type="button"
                    onClick={() => onChange({ ...state, hidden: isolate(ids, s.id) })}
                    aria-label={t('surgical.structures.isolateOne', { name })}
                    data-testid={`surgical-isolate-${s.id}`}
                  >
                    {t('surgical.structures.isolate')}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </details>
  );
}
