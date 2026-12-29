import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { warmBackend } from '../../lib/api.js';
import FeedbackForm, { FeedbackThanks } from './FeedbackForm.jsx';
import ThankYouLetter from './ThankYouLetter.jsx';
import { useFeedbackText } from './useFeedbackText.js';

export default function FeedbackDialog({ returnFocus = null, onClose }) {
  const id = useId();
  const { tf } = useFeedbackText();
  const dialog = useRef(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    if (!element.open) element.showModal();
    // Wake the server while the visitor types, so sending rarely has to wait.
    warmBackend();
    window.dispatchEvent(new CustomEvent('hcmc-scroll-lock', { detail: { locked: true } }));
    return () => {
      window.dispatchEvent(new CustomEvent('hcmc-scroll-lock', { detail: { locked: false } }));
    };
  }, []);

  const close = () => dialog.current?.close();

  return (
    <dialog
      ref={dialog}
      className="fb-surface fb-dialog"
      aria-labelledby={`${id}-title`}
      data-lenis-prevent
      onClose={() => {
        onClose();
        if (returnFocus?.isConnected) returnFocus.focus();
      }}
    >
      <div className="fb-head">
        <h2 id={`${id}-title`} className="fb-title">{tf('dialog.title')}</h2>
        <ThankYouLetter />
        <button type="button" className="fb-close" onClick={close} aria-label={tf('close')}>
          <X aria-hidden="true" />
        </button>
      </div>
      <div className="fb-body">
        {sent ? (
          <FeedbackThanks>
            <button type="button" className="fb-submit" onClick={close}>{tf('close')}</button>
          </FeedbackThanks>
        ) : (
          <>
            <p className="fb-intro">{tf('dialog.intro')}</p>
            <FeedbackForm onSent={() => setSent(true)} />
          </>
        )}
      </div>
    </dialog>
  );
}
