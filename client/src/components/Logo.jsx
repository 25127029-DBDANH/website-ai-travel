import { useI18n } from '../i18n/I18nContext.jsx';
import { cn } from '../lib/cn.js';

export default function Logo({ compact = false, className }) {
  const { t } = useI18n();

  return (
    <span className={cn('inline-flex min-w-0 max-w-full shrink-0 items-center', className)}>
      <img
        src="/brand/option-1.svg"
        alt={t('brand.name')}
        width="320"
        height="82"
        className={cn('h-auto', compact ? 'w-[88px] min-[23.75em]:w-28' : 'w-32 sm:w-40')}
      />
    </span>
  );
}
