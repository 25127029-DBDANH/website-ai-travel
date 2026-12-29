import { cn } from '../../lib/cn.js';

const TONE_CLASSES = {
  positive: 'border-vn-jade-soft bg-vn-jade-soft/45 text-vn-jade-ink',
  danger: 'border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep',
  warning: 'border-vn-saffron bg-vn-saffron-soft/60 text-vn-ink',
  neutral: 'border-vn-rule bg-vn-paper-2 text-vn-ink-2',
  accent: 'border-vn-lacquer bg-vn-lacquer text-white'
};

export default function StatusBadge({ tone = 'neutral', children, className = '' }) {
  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium leading-normal',
        TONE_CLASSES[tone] || TONE_CLASSES.neutral,
        className
      )}
    >
      {children}
    </span>
  );
}
