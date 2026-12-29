import { useI18n } from '../../i18n/I18nContext.jsx';
import { cn } from '../../lib/cn.js';
import { resolvePlaceVisualSpec } from '../../lib/placePhotoFallback.js';

function MotifSvg({ motif, className }) {
  const common = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.85,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    className
  };

  switch (motif) {
    case 'noodle':
      return (
        <svg {...common}>
          <path d="M4 12h16a8 8 0 0 1-16 0Z" />
          <path d="M9 19h6" />
          <path d="M7 5l12-2M7 8l12-1" />
          <path d="M10 9v3M13 8.5v3.5" />
        </svg>
      );
    case 'baguette':
      return (
        <svg {...common}>
          <path d="M5.5 18.5c-1.8-1.8-1.4-5.4 1.8-8.6l2.6-2.6c3.2-3.2 6.8-3.6 8.6-1.8 1.8 1.8 1.4 5.4-1.8 8.6l-2.6 2.6c-3.2 3.2-6.8 3.6-8.6 1.8Z" />
          <path d="M9 12l3 3M11.5 9.5l3 3M14 7l2.5 2.5" />
        </svg>
      );
    case 'rice':
      return (
        <svg {...common}>
          <path d="M4 13h16a8 8 0 0 1-16 0Z" />
          <path d="M6.5 13a5.5 4.2 0 0 1 11 0" />
          <path d="M9 20h6M16.5 6.5l3-2.5" />
        </svg>
      );
    case 'seafood':
      return (
        <svg {...common}>
          <path d="M6.5 12c2.5-4 8.5-4.5 12.5-1-4 3.5-10 3-12.5-1Z" />
          <path d="M6.5 12 3 9.5v5L6.5 12Z" />
          <circle cx="15.5" cy="11.3" r="0.8" fill="currentColor" />
        </svg>
      );
    case 'hotpot':
      return (
        <svg {...common}>
          <path d="M5 13h14l-1.2 5.2a2 2 0 0 1-2 1.5H8.2a2 2 0 0 1-2-1.5L5 13Z" />
          <path d="M3 13h2M19 13h2" />
          <path d="M9.5 9c0-1.5 1.2-2.2 1.2-3.5M14 9c0-1.5 1.2-2.2 1.2-3.5" />
        </svg>
      );
    case 'sushi':
      return (
        <svg {...common}>
          <circle cx="8.5" cy="14" r="5" />
          <circle cx="8.5" cy="14" r="1.8" />
          <path d="M14.5 17.5a4.8 4.8 0 1 0-1.2-8.6M12 5.5 21 3M13 8l8-2.5" />
        </svg>
      );
    case 'steamer':
      return (
        <svg {...common}>
          <ellipse cx="12" cy="8" rx="7.5" ry="3" />
          <path d="M4.5 8v4c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V8" />
          <path d="M4.5 12v4c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-4" />
          <circle cx="10" cy="8" r="0.8" fill="currentColor" />
          <circle cx="14" cy="8" r="0.8" fill="currentColor" />
        </svg>
      );
    case 'sweet':
      return (
        <svg {...common}>
          <path d="M7 11h10l-1.4 8a2 2 0 0 1-2 1.6h-3.2a2 2 0 0 1-2-1.6L7 11Z" />
          <path d="M7.5 11a4.5 3.8 0 0 1 9 0" />
          <path d="M15 4.5 13.5 8" />
        </svg>
      );
    case 'cake':
      return (
        <svg {...common}>
          <path d="M4 14l8-4 8 4v5H4v-5Z" />
          <path d="M4 16.5h16M12 6v4" />
          <circle cx="12" cy="5" r="1" />
        </svg>
      );
    case 'leaf':
      return (
        <svg {...common}>
          <path d="M6 18C6 10 11 5 19 5c0 8-5 13-13 13Z" />
          <path d="M6 18c3.5-3.5 7-6 11-8" />
        </svg>
      );
    case 'coffee':
      return (
        <svg {...common}>
          <path d="M5 10h11v5a4.5 4.5 0 0 1-4.5 4.5h-2A4.5 4.5 0 0 1 5 15v-5Z" />
          <path d="M16 11h2a2 2 0 0 1 0 4h-2" />
          <path d="M4 19.5h13M8.5 6.5v1.5M12.5 5.5v2.5" />
        </svg>
      );
    case 'tea':
      return (
        <svg {...common}>
          <path d="M7 9h10l-1.2 10.2a1.6 1.6 0 0 1-1.6 1.4H9.8a1.6 1.6 0 0 1-1.6-1.4L7 9Z" />
          <path d="M6 9h12M13.5 3.5 12 9" />
          <circle cx="10" cy="17" r="0.8" fill="currentColor" />
          <circle cx="13.5" cy="17.2" r="0.8" fill="currentColor" />
        </svg>
      );
    case 'temple':
      return (
        <svg {...common}>
          <path d="M3.5 10.5c3-1 5.8-3 8.5-6 2.7 3 5.5 5 8.5 6" />
          <path d="M6 10.5v8.5M18 10.5v8.5M4 19h16" />
          <path d="M10 19v-4.5a2 2 0 0 1 4 0V19" />
        </svg>
      );
    case 'museum':
    case 'heritage':
      return (
        <svg {...common}>
          <path d="M3.5 9.5 12 4.5l8.5 5H3.5Z" />
          <path d="M6 9.5v8.5M10 9.5v8.5M14 9.5v8.5M18 9.5v8.5M3.5 18.5h17" />
        </svg>
      );
    case 'stage':
      return (
        <svg {...common}>
          <rect x="3.5" y="5" width="17" height="14" rx="2" />
          <path d="M3.5 9c3 0 4.5-2 4.5-4M20.5 9c-3 0-4.5-2-4.5-4M7.5 19v-3.5a4.5 4.5 0 0 1 9 0V19" />
        </svg>
      );
    case 'trees':
      return (
        <svg {...common}>
          <path d="M12 4 7 11h3.5L8 15.5h8L13.5 11H17L12 4Z" />
          <path d="M12 15.5V20M8.5 20h7" />
        </svg>
      );
    case 'market':
      return (
        <svg {...common}>
          <path d="M4 9.5 5.8 5h12.4L20 9.5" />
          <path d="M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0" />
          <path d="M5.5 11.5V19h13v-7.5M9.5 19v-4.5h5V19" />
        </svg>
      );
    case 'book':
      return (
        <svg {...common}>
          <path d="M12 6.5c-2-1.3-4.8-1.5-7.5-1v12c2.7-.5 5.5-.3 7.5 1 2-1.3 4.8-1.5 7.5-1v-12c-2.7-.5-5.5-.3-7.5 1Z" />
          <path d="M12 6.5v12" />
        </svg>
      );
    case 'bag':
      return (
        <svg {...common}>
          <path d="M6 8.5h12l-1 11H7l-1-11Z" />
          <path d="M9 8.5V7a3 3 0 0 1 6 0v1.5" />
        </svg>
      );
    case 'film':
      return (
        <svg {...common}>
          <rect x="3.5" y="5" width="17" height="14" rx="2" />
          <path d="M7.5 5v14M16.5 5v14M3.5 9.5h4M3.5 14.5h4M16.5 9.5h4M16.5 14.5h4" />
        </svg>
      );
    case 'mic':
      return (
        <svg {...common}>
          <rect x="9" y="3.5" width="6" height="10" rx="3" />
          <path d="M6 10.5a6 6 0 0 0 12 0M12 16.5V20M9 20h6" />
        </svg>
      );
    case 'cocktail':
      return (
        <svg {...common}>
          <path d="M5 5.5h14l-7 7.5-7-7.5Z" />
          <path d="M12 13v6.5M8.5 19.5h7M14.5 3.5l2 2" />
        </svg>
      );
    case 'compass':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
          <path d="m15.2 8.8-2 4.4-4.4 2 2-4.4 4.4-2Z" />
        </svg>
      );
    case 'ticket':
      return (
        <svg {...common}>
          <path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V8Z" />
          <path d="M10 6v12" strokeDasharray="2 2.5" />
        </svg>
      );
    case 'utensils':
    default:
      return (
        <svg {...common}>
          <path d="M6.5 4.5v5a2.5 2.5 0 0 0 5 0v-5M9 4.5v15" />
          <path d="M16.5 4.5c-1.8 2-2 5.5-2 8h2v7" />
        </svg>
      );
  }
}

export default function PlacePhotoFallback({
  place,
  variant = 'card',
  title = '',
  subtitle = '',
  note = '',
  className
}) {
  const { lang } = useI18n();
  const spec = resolvePlaceVisualSpec(place, lang);
  const { tone, motif, label } = spec;

  if (variant === 'compact') {
    return (
      <div
        aria-hidden="true"
        data-photo-fallback={spec.kind}
        className={cn(
          'grid place-items-center overflow-hidden border',
          tone.surface,
          tone.frame,
          className
        )}
      >
        <span
          className={cn(
            'grid h-8 w-8 place-items-center rounded-lg border',
            tone.emblem
          )}
        >
          <MotifSvg motif={motif} className="h-4 w-4" />
        </span>
      </div>
    );
  }

  if (variant === 'hero') {
    return (
      <div
        data-photo-fallback={spec.kind}
        className={cn(
          'relative flex h-full w-full flex-col items-center justify-center gap-2 overflow-hidden px-4 text-center',
          tone.surface,
          tone.pattern,
          className
        )}
      >
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-2.5 rounded-xl border border-dashed opacity-70',
            tone.frame
          )}
        />
        <span
          aria-hidden="true"
          className={cn(
            'relative grid h-12 w-12 place-items-center rounded-2xl border',
            tone.emblem
          )}
        >
          <MotifSvg motif={motif} className="h-6 w-6" />
        </span>
        <span
          className={cn(
            'relative inline-flex max-w-full items-center truncate rounded-full border px-2.5 py-0.5 text-[11px] font-bold tracking-wide',
            tone.pill
          )}
        >
          {label}
        </span>
        {note ? (
          <span className="relative text-xs font-medium text-vn-ink-2">{note}</span>
        ) : null}
      </div>
    );
  }

  // variant === 'card' (timeline card, marquee, trip cover, recap, companion)
  return (
    <div
      data-photo-fallback={spec.kind}
      className={cn(
        'relative flex h-full w-full flex-col items-center justify-center gap-1.5 overflow-hidden p-2.5 text-center',
        tone.surface,
        tone.pattern,
        className
      )}
    >
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-1.5 rounded-lg border opacity-75',
          tone.frame
        )}
      />
      <span
        aria-hidden="true"
        className={cn(
          'relative grid aspect-square h-[30%] max-h-16 min-h-9 shrink-0 place-items-center rounded-xl border',
          tone.emblem
        )}
      >
        <MotifSvg motif={motif} className="h-1/2 w-1/2" />
      </span>
      <span
        className={cn(
          'relative max-w-[92%] truncate rounded-full border px-2 py-0.5 text-[10px] font-bold leading-tight',
          tone.pill
        )}
      >
        {label}
      </span>
      {title ? (
        <div className="relative min-w-0 max-w-[92%]">
          <p className="truncate font-display text-xs font-bold text-vn-ink">{title}</p>
          {subtitle ? (
            <p className="truncate text-[10px] font-semibold text-vn-muted">{subtitle}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
