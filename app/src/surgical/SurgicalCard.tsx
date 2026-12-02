import { useI18n } from '../i18n/I18nProvider';
import { displayName, latinLine } from '../viewer/names';
import type { SurgicalStructure } from './loadColour';
import { LABEL_SEARCH_MM } from './pick';

interface Props {
  /** The picked structure, or null for tissue that has no structure label. */
  structure: SurgicalStructure | null;
  /** Distance from the point clicked to the label used, mm; above 0.25 mm the tissue clicked has no label itself. */
  offsetMm: number;
  onHide: (id: string) => void;
  onIsolate: (id: string) => void;
  onClose: () => void;
}

/**
 * What was picked in the surgical picture. Built for this screen only: the anatomical viewer has its own card.
 */
export function SurgicalCard({ structure, offsetMm, onHide, onIsolate, onClose }: Props) {
  const { t, locale } = useI18n();
  const name = structure ? displayName(structure.names, locale) : t('surgical.pick.unlabelled');
  const latin = structure ? latinLine(structure.names, locale) : null;
  return (
    <section className="surgical__card" aria-label={t('surgical.pick.title')} data-testid="surgical-card">
      <header>
        {structure && (
          <span className="surgical__swatch" style={{ background: `#${structure.color.toString(16).padStart(6, '0')}` }} aria-hidden="true" />
        )}
        <h2 data-testid="surgical-card-name">{name}</h2>
        <button type="button" onClick={onClose} aria-label={t('surgical.pick.close')} data-testid="surgical-card-close">
          ×
        </button>
      </header>
      {latin && (
        <p className="surgical__card-latin" lang="la">
          {latin}
        </p>
      )}
      {structure && offsetMm > LABEL_SEARCH_MM && (
        <p className="note" data-testid="surgical-card-nearest">
          {t('surgical.pick.nearest', { mm: Math.round(offsetMm * 10) / 10 })}
        </p>
      )}
      {structure?.group && <p>{t('surgical.pick.group', { group: displayName(structure.group.names, locale) })}</p>}
      {structure ? (
        <div className="surgical__card-actions">
          <button type="button" onClick={() => onHide(structure.id)} data-testid="surgical-card-hide">
            {t('surgical.pick.hide')}
          </button>
          <button type="button" onClick={() => onIsolate(structure.id)} data-testid="surgical-card-isolate">
            {t('surgical.structures.isolate')}
          </button>
        </div>
      ) : (
        <p className="note">{t('surgical.pick.unlabelledNote')}</p>
      )}
      <p className="note">{t('surgical.pick.note')}</p>
    </section>
  );
}
