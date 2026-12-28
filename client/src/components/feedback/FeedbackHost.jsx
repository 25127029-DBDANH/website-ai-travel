import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { OPEN_FEEDBACK_EVENT } from '../../lib/feedbackEntry.js';
import Toast from '../Toast.jsx';

// Lives in the first bundle, so it stays small: the form, its copy and styles load on first use.
export default function FeedbackHost() {
  const { t } = useI18n();
  const [Dialog, setDialog] = useState(null);
  const [failed, setFailed] = useState(false);
  const returnFocus = useRef(null);

  useEffect(() => {
    let alive = true;
    function open(event) {
      returnFocus.current = event.detail?.returnFocus ?? null;
      setFailed(false);
      // A plain import() (not React.lazy) so that a failed download can be tried again.
      import('./FeedbackDialog.jsx').then(
        (module) => alive && setDialog(() => module.default),
        () => alive && setFailed(true)
      );
    }
    window.addEventListener(OPEN_FEEDBACK_EVENT, open);
    return () => {
      alive = false;
      window.removeEventListener(OPEN_FEEDBACK_EVENT, open);
    };
  }, []);

  const clearFailed = useCallback(() => setFailed(false), []);

  return (
    <>
      {Dialog ? <Dialog returnFocus={returnFocus.current} onClose={() => setDialog(null)} /> : null}
      <Toast message={failed ? t('feedback.loadError') : ''} onClose={clearFailed} />
    </>
  );
}
