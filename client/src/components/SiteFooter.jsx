import { Mail, Phone } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext.jsx';
import FooterLayout from './FooterLayout.jsx';

function ContactLinks() {
  const { t } = useI18n();
  const linkClass = 'flex min-h-11 min-w-11 flex-col items-start justify-center gap-1 rounded-xl border border-vn-paper/25 px-2 py-2 text-sm font-medium text-white hover:border-vn-paper lg:flex-row lg:items-center lg:justify-start lg:gap-1.5 lg:border-0 lg:p-0 lg:text-base lg:hover:underline';
  const iconClass = 'size-4 shrink-0 text-vn-lacquer-soft';

  return (
    <div className="min-w-0">
      <h2 className="text-base font-semibold text-white">{t('footer.contact')}</h2>
      <div className="mt-2 grid grid-cols-2 gap-2 lg:flex lg:flex-col lg:items-start lg:gap-1">
        <a href="mailto:phamgiah602@gmail.com" className={linkClass}>
          <Mail className={iconClass} aria-hidden="true" />
          <span className="[overflow-wrap:anywhere]">phamgiah602<wbr />@gmail.com</span>
        </a>
        <a href="tel:+840348940290" className={linkClass}>
          <Phone className={iconClass} aria-hidden="true" />
          <span>0348 940 290</span>
        </a>
      </div>
    </div>
  );
}

export default function SiteFooter() {
  const { t } = useI18n();

  return (
    <FooterLayout description={t('footer.note')} contact={<ContactLinks />}>
      <span>{t('footer.rights')}</span>
    </FooterLayout>
  );
}
