import { Check, Plus, Star } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  buildFeedbackPayload,
  COMMENT_MAX,
  draftKey,
  ISSUE_CODES,
  isEmptyDraft,
  normalizeDraft,
  OTHER_MAX,
  readDraft,
  REUSE_CODES,
  saveDraft,
  submitFeedback
} from '../../lib/feedback.js';
import './feedback.css';
import { useFeedbackText } from './useFeedbackText.js';

const SLOW_NOTICE_MS = 5000;
const STARS = [1, 2, 3, 4, 5];

// A request keeps running when the visitor closes the form. Reopening it joins that request
// instead of sending the same words twice.
const inFlight = new Map();

function sendOnce(key, payload) {
  if (!inFlight.has(key)) {
    inFlight.set(
      key,
      submitFeedback(payload)
        .then((result) => {
          saveDraft(key, normalizeDraft(null));
          return result;
        })
        .finally(() => inFlight.delete(key))
    );
  }
  return inFlight.get(key);
}

export default function FeedbackForm({ kind = 'general', tripId = null, onSent }) {
  const id = useId();
  const { lang, tf } = useFeedbackText();
  const { user } = useAuth();
  const { pathname } = useLocation();
  const key = draftKey(kind, tripId);

  const [draft, setDraft] = useState(() => readDraft(key));
  const [sending, setSending] = useState(() => inFlight.has(key));
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState(null);
  const [wait, setWait] = useState(0);
  const alive = useRef(true);
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;

  const follow = useCallback((request) => {
    setSending(true);
    setError(null);
    request
      .then(() => alive.current && onSentRef.current?.())
      .catch((failure) => {
        if (!alive.current) return;
        setError({ reason: failure.reason ?? 'server', seconds: failure.retryAfter });
        setWait(failure.retryAfter ?? 0);
        setSending(false);
      });
  }, []);

  useEffect(() => {
    alive.current = true;
    if (inFlight.has(key)) follow(inFlight.get(key));
    return () => {
      alive.current = false;
    };
  }, [key, follow]);

  useEffect(() => {
    if (!sending) {
      setSlow(false);
      return undefined;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [sending]);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setWait((left) => left - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  function update(patch) {
    if (sending) return;
    const next = { ...draft, ...patch };
    setDraft(next);
    saveDraft(key, next);
    if (error?.reason === 'empty') setError(null);
  }

  function toggleIssue(code) {
    update({
      issues: draft.issues.includes(code)
        ? draft.issues.filter((item) => item !== code)
        : ISSUE_CODES.filter((item) => item === code || draft.issues.includes(item))
    });
  }

  function handleSubmit(event) {
    event.preventDefault();
    if (sending || wait > 0) return;
    if (isEmptyDraft(draft)) {
      setError({ reason: 'empty' });
      return;
    }
    follow(sendOnce(key, buildFeedbackPayload({ kind, tripId, draft, pathname, lang })));
  }

  const isTrip = kind === 'trip';
  const showDetails = !isTrip || Boolean(draft.rating);
  const left = COMMENT_MAX - draft.comment.length;
  const otherLeft = OTHER_MAX - draft.other.length;
  const retry = error && error.reason !== 'empty';

  return (
    <form className="fb-form" onSubmit={handleSubmit} aria-busy={sending} noValidate>
      <fieldset className="fb-field">
        <legend className={isTrip ? 'fb-sr' : 'fb-label'}>{tf(`rating.${kind}`)}</legend>
        <div className="fb-stars">
          <div className="fb-stars-row">
            {STARS.map((value) => (
              <label key={value} className={`fb-star${draft.rating >= value ? ' is-on' : ''}`}>
                <input
                  type="radio"
                  name={`${id}-rating`}
                  value={value}
                  checked={draft.rating === value}
                  onChange={() => update({ rating: value })}
                />
                <Star aria-hidden="true" />
                <span className="fb-sr">
                  {tf('rating.star', { n: value, word: tf(`rating.${kind}.${value}`) })}
                </span>
              </label>
            ))}
          </div>
          <span className="fb-star-word" aria-hidden="true">
            {draft.rating ? tf(`rating.${kind}.${draft.rating}`) : ''}
          </span>
        </div>
      </fieldset>

      {showDetails ? (
        <>
          <fieldset className="fb-field">
            <legend className="fb-label">
              {tf('issues.label')} <span className="fb-hint">{tf('issues.hint')}</span>
            </legend>
            <div className="fb-chips">
              {ISSUE_CODES.map((code) => {
                const checked = draft.issues.includes(code);
                const Icon = checked ? Check : Plus;
                return (
                  <label key={code} className={`fb-chip${checked ? ' is-on' : ''}`}>
                    <input type="checkbox" checked={checked} onChange={() => toggleIssue(code)} />
                    <Icon aria-hidden="true" />
                    <span>{tf(`issue.${code}`)}</span>
                  </label>
                );
              })}
            </div>
            {draft.issues.includes('other') ? (
              <div className="fb-other">
                <label className="fb-label" htmlFor={`${id}-other`}>
                  {tf('other.label')} <span className="fb-hint">{tf('optional')}</span>
                </label>
                <textarea
                  id={`${id}-other`}
                  className="fb-text"
                  rows={2}
                  maxLength={OTHER_MAX}
                  readOnly={sending}
                  value={draft.other}
                  placeholder={tf('other.placeholder')}
                  onChange={(event) => update({ other: event.target.value })}
                />
                {otherLeft <= 100 ? <p className="fb-hint">{tf('comment.left', { count: otherLeft })}</p> : null}
              </div>
            ) : null}
          </fieldset>

          {isTrip ? (
            <fieldset className="fb-field">
              <legend className="fb-label">{tf('reuse.label')}</legend>
              <div className="fb-reuse">
                {REUSE_CODES.map((code) => (
                  <label key={code} className={`fb-chip${draft.reuse === code ? ' is-on' : ''}`}>
                    <input
                      type="radio"
                      name={`${id}-reuse`}
                      value={code}
                      checked={draft.reuse === code}
                      onChange={() => update({ reuse: code })}
                    />
                    <span>{tf(`reuse.${code}`)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}

          <div className="fb-field">
            <label className="fb-label" htmlFor={`${id}-comment`}>
              {tf('comment.label')} <span className="fb-hint">{tf('optional')}</span>
            </label>
            <textarea
              id={`${id}-comment`}
              className="fb-text"
              rows={3}
              maxLength={COMMENT_MAX}
              readOnly={sending}
              value={draft.comment}
              placeholder={tf(`comment.${kind}`)}
              aria-describedby={`${id}-privacy`}
              onChange={(event) => update({ comment: event.target.value })}
            />
            {left <= 100 ? <p className="fb-hint">{tf('comment.left', { count: left })}</p> : null}
          </div>

          <p id={`${id}-privacy`} className="fb-privacy">
            {tf('privacy')}
            {user ? ` ${tf('privacy.account')}` : ''}
          </p>

          <div className="fb-actions">
            <p role="alert" className="fb-error">
              {error ? tf(`error.${error.reason}`, { seconds: error.seconds ?? 60 }) : ''}
            </p>
            <p role="status" className="fb-status">
              {sending && slow ? tf('slow') : ''}
            </p>
            {/* aria-disabled keeps keyboard focus on the button while the request runs. */}
            <button type="submit" className="fb-submit" aria-disabled={sending || wait > 0}>
              {sending ? tf('sending') : retry ? tf('resend') : tf('submit')}
              {!sending && wait > 0 ? <span aria-hidden="true"> ({wait})</span> : null}
            </button>
          </div>
        </>
      ) : null}
    </form>
  );
}

export function FeedbackThanks({ children = null }) {
  const { tf } = useFeedbackText();
  const heading = useRef(null);

  // The submit button is gone by now: move focus here so keyboard and screen reader users land on the result.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="fb-thanks">
      <p ref={heading} tabIndex={-1} className="fb-title">{tf('thanks.title')}</p>
      <p className="fb-intro">{tf('thanks.body')}</p>
      {children}
    </div>
  );
}
