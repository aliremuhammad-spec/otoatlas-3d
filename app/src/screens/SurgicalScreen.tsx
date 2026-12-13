import { useEffect, useState } from 'react';
import { Disclaimer } from '../components/Disclaimer';
import { SupervisionCredit } from '../components/SupervisionCredit';
import { useI18n } from '../i18n/I18nProvider';
import { listColourSpecimens, type ColourSpecimen } from '../surgical/loadColour';
import { isolate, type StructureState } from '../surgical/lut';
import { SurgicalCard } from '../surgical/SurgicalCard';
import { SurgicalOffline } from '../surgical/SurgicalOffline';
import { SurgicalStructures } from '../surgical/SurgicalStructures';
import { SurgicalView, type Pick, type ViewMode } from '../surgical/SurgicalView';
import { APPROACHES, MAGNIFICATIONS, clampStep, openingState, type Approach, type MicroscopeState } from '../surgical/microscope';
import type { Quality } from '../surgical/tier';

interface Props {
  onBack: () => void;
}

/**
 * The surgical view: its own screen with its own controls, reached from its own button on the home
 * screen. It shares nothing with the anatomical-model viewer except the packages it reads.
 */
export function SurgicalScreen({ onBack }: Props) {
  const { t } = useI18n();
  const [specimens, setSpecimens] = useState<readonly ColourSpecimen[] | null>(null);
  const [selected, setSelected] = useState<string>('');
  const [quality, setQuality] = useState<Quality>('auto');
  const [translucent, setTranslucent] = useState(false);
  const [cut, setCut] = useState(0);
  const [ao, setAo] = useState(true);
  const [structureState, setStructureState] = useState<StructureState>({ hidden: new Set(), tinted: false });
  const [labelsReady, setLabelsReady] = useState(false);
  /** Label value picked in the picture (0 = unlabelled tissue), or null when nothing is picked. */
  const [picked, setPicked] = useState<Pick | null>(null);
  const [view, setView] = useState<ViewMode>('free');
  const [scope, setScope] = useState<MicroscopeState>(() => openingState('transcanal'));

  useEffect(() => {
    let cancelled = false;
    void listColourSpecimens().then((found) => {
      if (cancelled) return;
      setSpecimens(found);
      setSelected(found[0]?.path ?? '');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const specimen = specimens?.find((s) => s.path === selected) ?? null;
  const tiers = specimen ? [...specimen.colour.tiers].filter((x) => x.onSite) : [];
  const fine = tiers.find((x) => Math.abs(x.spacingMm - 0.15) < 0.01);
  const standard = tiers.find((x) => Math.abs(x.spacingMm - 0.2) < 0.01);

  return (
    <div className="surgical" data-testid="surgical-screen">
      <header className="page__header">
        <button type="button" onClick={onBack}>
          {t('nav.back')}
        </button>
        <h1>{t('surgical.title')}</h1>
        {specimens && specimens.length > 0 && (
          <label className="specimen-select">
            <span>{t('surgical.specimenSelect')}</span>
            <select value={selected} onChange={(e) => {
                setSelected(e.target.value);
                setStructureState({ hidden: new Set(), tinted: false });
                setLabelsReady(false);
                setPicked(null);
                setScope((s) => openingState(s.approach));
              }} data-testid="surgical-specimen-select">
              {specimens.map((s) => (
                <option key={s.path} value={s.path}>
                  {s.id} · {t(s.side ? `surgical.side.${s.side}` : 'surgical.side.unknown')}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>
      <p className="note surgical__badge" data-testid="surgical-badge">
        {t('surgical.badge')}
      </p>
      {specimens === null && (
        <div className="viewer__stage viewer__stage--message" role="status">
          {t('surgical.checking')}
        </div>
      )}
      {specimens !== null && specimens.length === 0 && (
        <div className="viewer__stage viewer__stage--message" role="status" data-testid="surgical-empty">
          {t('surgical.noSpecimens')}
        </div>
      )}
      {specimen && (
        <>
          <div className="surgical__controls" role="group" aria-label={t('surgical.controls')}>
            <label>
              <span>{t('surgical.view')}</span>
              <select value={view} onChange={(e) => setView(e.target.value as ViewMode)} data-testid="surgical-view">
                <option value="free">{t('surgical.view.free')}</option>
                <option value="microscope">{t('surgical.view.microscope')}</option>
              </select>
            </label>
            {view === 'microscope' && (
              <>
                <label>
                  <span>{t('surgical.scope.approach')}</span>
                  <select
                    value={scope.approach}
                    onChange={(e) => setScope(openingState(e.target.value as Approach))}
                    data-testid="surgical-approach"
                  >
                    {APPROACHES.map((a) => (
                      <option key={a} value={a}>
                        {t(`surgical.scope.approach.${a}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="surgical__mag" role="group" aria-label={t('surgical.scope.magnification')}>
                  <button
                    type="button"
                    onClick={() => setScope((s) => ({ ...s, step: clampStep(s.step - 1) }))}
                    disabled={scope.step <= 0}
                    aria-label={t('surgical.scope.zoomOut')}
                    data-testid="surgical-mag-down"
                  >
                    −
                  </button>
                  <output data-testid="surgical-mag">{MAGNIFICATIONS[clampStep(scope.step)]}×</output>
                  <button
                    type="button"
                    onClick={() => setScope((s) => ({ ...s, step: clampStep(s.step + 1) }))}
                    disabled={scope.step >= MAGNIFICATIONS.length - 1}
                    aria-label={t('surgical.scope.zoomIn')}
                    data-testid="surgical-mag-up"
                  >
                    +
                  </button>
                </span>
                <button type="button" onClick={() => setScope((s) => openingState(s.approach))} data-testid="surgical-scope-reset">
                  {t('surgical.scope.reset')}
                </button>
              </>
            )}
            <label>
              <span>{t('surgical.mode')}</span>
              <select
                value={translucent ? 'translucent' : 'opaque'}
                onChange={(e) => setTranslucent(e.target.value === 'translucent')}
                data-testid="surgical-mode"
              >
                <option value="opaque">{t('surgical.mode.opaque')}</option>
                <option value="translucent">{t('surgical.mode.translucent')}</option>
              </select>
            </label>
            <label>
              <span>{t('surgical.quality')}</span>
              <select value={quality} onChange={(e) => setQuality(e.target.value as Quality)} data-testid="surgical-quality">
                <option value="auto">{t('surgical.quality.auto')}</option>
                {fine && <option value="fine">{t('surgical.quality.fine', { mm: fine.spacingMm })}</option>}
                {standard && <option value="standard">{t('surgical.quality.standard', { mm: standard.spacingMm })}</option>}
              </select>
            </label>
            <label>
              <span>{t('surgical.cut')}</span>
              <input
                type="range"
                min={0}
                max={0.6}
                step={0.02}
                value={cut}
                onChange={(e) => setCut(Number(e.target.value))}
                data-testid="surgical-cut"
              />
            </label>
            <label className="surgical__check">
              <span>
                <input type="checkbox" checked={ao} onChange={(e) => setAo(e.target.checked)} data-testid="surgical-ao" />{' '}
                {t('surgical.ao')}
              </span>
            </label>
          </div>
          <div className="surgical__body">
            <SurgicalView
              key={specimen.path}
              specimen={specimen}
              quality={quality}
              translucent={translucent}
              cut={cut}
              ao={ao}
              structures={structureState}
              onLabels={setLabelsReady}
              onPick={setPicked}
              picked={picked?.value ?? null}
              view={view}
              scope={scope}
              onScope={setScope}
            />
            {labelsReady && specimen.structures.length > 0 && (
              <div className="surgical__side">
                {picked !== null ? (
                  <SurgicalCard
                    structure={specimen.structures.find((s) => s.value === picked.value) ?? null}
                    offsetMm={picked.offsetMm}
                    onHide={(id) => {
                      setStructureState((st) => ({ ...st, hidden: new Set([...st.hidden, id]) }));
                      setPicked(null);
                    }}
                    onIsolate={(id) =>
                      setStructureState((st) => ({ ...st, hidden: isolate(specimen.structures.map((s) => s.id), id) }))
                    }
                    onClose={() => setPicked(null)}
                  />
                ) : (
                  <p className="note" data-testid="surgical-pick-hint">
                    {t('surgical.pick.hint')}
                  </p>
                )}
                <SurgicalStructures structures={specimen.structures} state={structureState} onChange={setStructureState} />
              </div>
            )}
          </div>
          <SurgicalOffline key={specimen.path} specimen={specimen} />
          {specimen.draft && <p className="note">{t('surgical.draft')}</p>}
        </>
      )}
      <Disclaimer />
      <footer className="page__footer">
        <SupervisionCredit variant="footer" />
      </footer>
    </div>
  );
}
