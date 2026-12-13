import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import type { ColourSpecimen } from './loadColour';
import { keepOffline, offlineStatus, type OfflineState } from './offline';

/** The button that keeps the open specimen on the device, and what is already kept. Surgical screen only. */
export function SurgicalOffline({ specimen }: { specimen: ColourSpecimen }) {
  const { t } = useI18n();
  const [state, setState] = useState<OfflineState>({ kind: 'checking' });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'checking' });
    offlineStatus(specimen)
      .then((s) => !cancelled && setState(s))
      .catch(() => !cancelled && setState({ kind: 'missing' }));
    return () => {
      cancelled = true;
    };
  }, [specimen]);

  const save = () => {
    setState({ kind: 'saving', done: 0, total: 1 });
    void keepOffline(specimen, (done, total) => setState({ kind: 'saving', done, total })).then(setState);
  };

  return (
    <div className="surgical__offline" data-testid="surgical-offline" data-state={state.kind}>
      {(state.kind === 'missing' || state.kind === 'failed') && (
        <button type="button" onClick={save} data-testid="surgical-offline-keep">
          {t('surgical.offline.keep')}
        </button>
      )}
      <p className="note" role="status" data-testid="surgical-offline-status">
        {state.kind === 'saving' && t('surgical.offline.saving', { done: state.done, total: state.total })}
        {state.kind === 'saved' && t(state.persisted ? 'surgical.offline.saved' : 'surgical.offline.savedMayClear')}
        {state.kind === 'failed' && t('surgical.offline.failed')}
        {state.kind === 'unsupported' && t('surgical.offline.unsupported')}
      </p>
    </div>
  );
}
