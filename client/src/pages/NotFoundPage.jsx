import { MapPin } from 'lucide-react';
import { Link } from 'react-router-dom';
import SiteFooter from '../components/SiteFooter.jsx';
import SiteHeader from '../components/SiteHeader.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';

export default function NotFoundPage() {
  const { t } = useI18n();

  return (
    <div className="flex min-h-screen flex-col bg-vn-paper">
      <SiteHeader />
      <main className="flex flex-1 items-center justify-center px-4 py-16">
        <div className="w-full max-w-md rounded-2xl border border-vn-rule bg-vn-paper-hi p-8 text-center">
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-vn-lacquer/10 text-vn-lacquer-deep">
            <MapPin className="h-7 w-7" />
          </span>
          <p className="mt-5 text-[10px] font-extrabold uppercase tracking-[0.22em] text-vn-muted">
            404
          </p>
          <h1 className="mt-2 font-serif text-xl font-bold text-vn-ink">
            {t('itinerary.notFound.title')}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-vn-ink-2">{t('itinerary.notFound.body')}</p>
          <Link to="/" className="btn-lacquer mt-6 !min-h-[44px] !px-6 !text-sm">
            {t('nav.backHome')}
          </Link>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
