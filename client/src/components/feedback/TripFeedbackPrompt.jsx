import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { draftKey, isEmptyDraft, readDraft } from '../../lib/feedback.js';
import { isSkipped, skipForever } from '../../lib/skip.js';
import FeedbackForm, { FeedbackThanks } from './FeedbackForm.jsx';
import ThankYouLetter from './ThankYouLetter.jsx';
import { useFeedbackText } from './useFeedbackText.js';

// Long enough to have looked at the plan, short enough to still be on the page.
const DWELL_MS = 12_000;

/** Small card after the last stop. It never covers the plan and never asks twice for one trip. */
export default function TripFeedbackPrompt({ tripId }) {
  const id = useId();
  const { tf } = useFeedbackText();
  const slot = useRef(null);
  const skipKey = `feedback:${tripId}`;
  const [phase, setPhase] = useState(() => {
    if (isSkipped(skipKey)) return 'closed';
    return isEmptyDraft(readDraft(draftKey('trip', tripId))) ? 'waiting' : 'open';
  });

  useEffect(() => {
    if (phase !== 'waiting') return undefined;
    let dwelled = false;
    let reachedEnd = false;
    const reveal = () => dwelled && reachedEnd && setPhase('open');
    const timer = setTimeout(() => {
      dwelled = true;
      reveal();
    }, DWELL_MS);
    const observer = new IntersectionObserver(([entry]) => {
      reachedEnd = entry.isIntersecting;
      reveal();
    });
    observer.observe(slot.current);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [phase]);

  function dismiss() {
    skipForever(skipKey);
    setPhase('closed');
    slot.current?.focus({ preventScroll: true });
  }

  return (
    <div ref={slot} tabIndex={-1} className="fb-slot">
      {phase === 'open' ? (
        <section className="fb-surface fb-card" aria-labelledby={`${id}-title`}>
          <div className="fb-head">
            <h2 id={`${id}-title`} className="fb-title">{tf('trip.title')}</h2>
            <ThankYouLetter />
            <button type="button" className="fb-close" onClick={dismiss} aria-label={tf('trip.dismiss')}>
              <X aria-hidden="true" />
            </button>
          </div>
          <FeedbackForm
            kind="trip"
            tripId={tripId}
            onSent={() => {
              skipForever(skipKey);
              setPhase('sent');
            }}
          />
        </section>
      ) : null}
      {phase === 'sent' ? (
        <section className="fb-surface fb-card">
          <FeedbackThanks>
            <ThankYouLetter />
          </FeedbackThanks>
        </section>
      ) : null}
    </div>
  );
}
