import { Mail, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useFeedbackText } from './useFeedbackText.js';

const PARAGRAPHS = ['thanks', 'who', 'ask', 'wish', 'bye'];
const CREASED = new Set(['who', 'wish']);
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const EASE_IN_OUT = 'cubic-bezier(0.77, 0, 0.175, 1)';
// A tap while the envelope opens plays the rest this much faster: no wait, and no jump.
const HURRY_RATE = 5;

/**
 * Envelope comes up, flap lifts, folded letter slides out and unfolds. The stylesheet already
 * describes the finished letter, so with reduced motion or without animate() it is just there.
 */
function playOpening({ back, flap, front, sheet }) {
  if (typeof sheet.animate !== 'function') return [];
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return [];

  const envelope = front.getBoundingClientRect();
  const width = sheet.offsetWidth;
  const height = sheet.offsetHeight;
  const scale = (envelope.width * 0.9) / width;
  const folded = Math.min(height, (envelope.height * 0.84) / scale);
  // The sheet and the envelope share one centre; the folded part sits just under the flap.
  const tucked = envelope.height * 0.1 - envelope.height / 2 + (height * scale) / 2;
  const raised = tucked - envelope.height * 0.78;
  const fold = `inset(0 0 ${height - folded}px 0)`;
  const at = (y) => `translateY(${y}px) scale(${scale})`;

  const rise = [{ opacity: 0, transform: 'translateY(48px)' }, { opacity: 1, transform: 'none' }];
  const leave = [
    { opacity: 1, transform: 'none' },
    { opacity: 1, transform: 'translateY(30vh)', offset: 0.6 },
    { opacity: 0, transform: 'translateY(55vh)' }
  ];
  const run = (element, frames, delay, duration, easing, fill = 'both') =>
    element.animate(frames, { delay, duration, easing, fill });

  return [
    ...[back, front].flatMap((part) => [
      run(part, rise, 0, 260, EASE_OUT, 'backwards'),
      run(part, [{ opacity: 1 }, { opacity: 1 }], 260, 740, 'linear', 'none'),
      run(part, leave, 1000, 420, 'ease-in', 'none')
    ]),
    run(flap, rise, 0, 260, EASE_OUT, 'backwards'),
    run(
      flap,
      [
        { opacity: 1, transform: 'rotateX(0deg)', zIndex: 5 },
        { opacity: 1, transform: 'rotateX(90deg)', zIndex: 5, offset: 0.5 },
        { opacity: 1, transform: 'rotateX(90deg)', zIndex: 1, offset: 0.5 },
        { opacity: 1, transform: 'rotateX(180deg)', zIndex: 1 }
      ],
      260,
      380,
      'ease-in-out',
      'none'
    ),
    run(
      flap,
      leave.map((frame) => ({
        ...frame,
        zIndex: 1,
        transform: frame.transform === 'none' ? 'rotateX(180deg)' : `${frame.transform} rotateX(180deg)`
      })),
      1000,
      420,
      'ease-in',
      'none'
    ),
    run(flap, [{ opacity: 1, transform: 'rotateX(180deg)', zIndex: 1 }, { opacity: 1, transform: 'rotateX(180deg)', zIndex: 1 }], 640, 360, 'linear', 'none'),
    run(sheet, [{ opacity: 0 }, { opacity: 0 }], 0, 270, 'linear', 'none'),
    run(
      sheet,
      [
        { transform: at(tucked), clipPath: fold, zIndex: 2 },
        { transform: at(raised), clipPath: fold, zIndex: 2 }
      ],
      600,
      400,
      EASE_IN_OUT,
      'backwards'
    ),
    run(
      sheet,
      [
        { transform: at(raised), clipPath: fold, zIndex: 4 },
        { transform: 'none', clipPath: 'inset(-40px)', zIndex: 4 }
      ],
      1000,
      480,
      EASE_OUT,
      'none'
    )
  ];
}

function EnvelopePart({ part, partRef }) {
  if (part === 'flap') {
    return (
      <div ref={partRef} className="fb-env fb-env-flap" aria-hidden="true">
        <svg viewBox="0 0 320 132">
          <path className="fb-env-paper" d="M4 1h312q5 2 1 6L171 125q-11 9-22 0L3 7Q-1 3 4 1Z" />
        </svg>
        <span className="fb-env-seal" />
      </div>
    );
  }
  return (
    <div ref={partRef} className={`fb-env fb-env-${part}`} aria-hidden="true">
      <svg viewBox="0 0 320 204">
        {part === 'back' ? (
          <rect className="fb-env-inside" x="0.5" y="0.5" width="319" height="203" rx="7" />
        ) : (
          <>
            <path className="fb-env-paper" d="M.5 7 149 121q11 8 22 0L319.500 7V196.500q0 7-7 7h-305q-7 0-7-7Z" />
            <path className="fb-env-fold" d="M3 201 138 113M317 201 182 113" />
          </>
        )}
      </svg>
    </div>
  );
}

/** Ben Thanh market's clock tower, drawn as a postage stamp. */
function Stamp() {
  return (
    <svg className="fb-letter-stamp" viewBox="0 0 56 66" aria-hidden="true">
      <rect className="fb-stamp-paper" x="1.500" y="1.500" width="53" height="63" />
      <rect className="fb-stamp-frame" x="6" y="6" width="44" height="54" />
      <path
        className="fb-stamp-ink"
        d="M9 54h38v-9H37V26h2v-3l-4-3v-4l-7-5-7 5v4l-4 3v3h2v19H9Zm15 0V44q4-5 8 0v10ZM28 24.500a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm0 2v3.500l2.500 1.500"
      />
    </svg>
  );
}

function Letter({ onClose }) {
  const { lang, tf } = useFeedbackText();
  const dialog = useRef(null);
  const back = useRef(null);
  const flap = useRef(null);
  const front = useRef(null);
  const sheet = useRef(null);
  const motion = useRef([]);
  const hurried = useRef(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element.open) element.showModal();
    sheet.current.focus({ preventScroll: true });
    motion.current = playOpening({
      back: back.current,
      flap: flap.current,
      front: front.current,
      sheet: sheet.current
    });
    return () => motion.current.forEach((animation) => animation.cancel());
  }, []);

  useEffect(() => {
    const lock = (locked) =>
      window.dispatchEvent(new CustomEvent('hcmc-scroll-lock', { detail: { locked } }));
    lock(true);
    return () => {
      // The feedback dialog underneath holds its own lock.
      if (!document.querySelector('.fb-dialog[open]')) lock(false);
    };
  }, []);

  function hurry() {
    const running = motion.current.filter((animation) => animation.playState === 'running');
    hurried.current = running.length > 0;
    running.forEach((animation) => animation.updatePlaybackRate?.(HURRY_RATE));
  }

  return (
    <dialog
      ref={dialog}
      className="fb-letter"
      aria-label={tf('letter.open')}
      data-lenis-prevent
      onClose={(event) => {
        // React bubbles "close" to the feedback dialog around this one, which would close too.
        event.stopPropagation();
        onClose();
      }}
      onPointerDown={hurry}
      onKeyDown={hurry}
    >
      <div
        className="fb-letter-stage"
        onClick={(event) => {
          // A tap beside the letter puts it away, unless that tap only hurried the envelope along.
          if (event.target === event.currentTarget && !hurried.current) dialog.current.close();
        }}
      >
        <EnvelopePart part="back" partRef={back} />
        <EnvelopePart part="flap" partRef={flap} />
        <article ref={sheet} tabIndex={-1} lang={lang} className="fb-letter-sheet">
          <button
            type="button"
            className="fb-letter-close"
            onClick={() => dialog.current.close()}
            aria-label={tf('letter.close')}
          >
            <X aria-hidden="true" />
          </button>
          <div className="fb-letter-page">
            <Stamp />
            <p className="fb-letter-greeting">{tf('letter.greeting')}</p>
            {PARAGRAPHS.map((name) => (
              <p key={name} className={CREASED.has(name) ? 'fb-letter-crease' : undefined}>
                {tf(`letter.${name}`)}
              </p>
            ))}
            <p className="fb-letter-sign">{tf('letter.sign')}</p>
          </div>
        </article>
        <EnvelopePart part="front" partRef={front} />
      </div>
    </dialog>
  );
}

export default function ThankYouLetter() {
  const { tf } = useFeedbackText();
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="fb-letter-open"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Mail aria-hidden="true" />
        {tf('letter.open')}
      </button>
      {open ? (
        <Letter
          onClose={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}
