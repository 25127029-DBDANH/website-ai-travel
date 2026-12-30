import { useEffect } from 'react';
import SiteFooter from '../components/SiteFooter.jsx';
import SiteHeader from '../components/SiteHeader.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { privacy } from '../i18n/privacyTranslations.js';

export default function PrivacyPage() {
  const { lang, t } = useI18n();
  const copy = privacy[lang] ?? privacy.en;
  useEffect(() => {
    const previous = document.title;
    document.title = copy.title + ' · Sài Gòn Guide';
    return () => { document.title = previous; };
  }, [copy]);
  const linkClass = 'inline-flex min-h-11 items-center text-vn-lacquer-deep underline underline-offset-4';
  return <div className="min-h-screen bg-vn-paper text-vn-ink">
    <SiteHeader />
    <main className="mx-auto max-w-3xl px-5 py-12 sm:px-8">
      <h1 className="text-2xl font-semibold">{copy.title}</h1>
      <time className="mt-3 block text-sm" dateTime="2026-12-30">{new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date('2026-12-30'))}</time>
      <p className="mt-6 leading-relaxed">{copy.intro}</p>
      {Object.entries(copy.sections).map(([key, [heading, body]]) => <section key={key} className="mt-8 border-t border-vn-rule pt-5">
        <h2 className="mb-2 text-xl font-semibold">{heading}</h2>
        {Array.isArray(body)
          ? <ul className="list-disc space-y-2 pl-5 leading-relaxed">{body.map((line) => <li key={line}>{line}</li>)}</ul>
          : <p className="leading-relaxed">{body}</p>}
        {key === 'calendar' && <div className="flex flex-col items-start">
          <a className={linkClass} href="https://myaccount.google.com/connections">{copy.revoke}</a>
          <a className={linkClass} href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>
        </div>}
      </section>)}
      <h2 className="mt-8 text-xl font-semibold">{t('footer.contact')}</h2>
      <a className={linkClass} href="mailto:phamgiah602@gmail.com">phamgiah602@gmail.com</a>
    </main>
    <SiteFooter />
  </div>;
}
