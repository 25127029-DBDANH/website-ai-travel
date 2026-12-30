import { WifiOff } from 'lucide-react';
import { Component } from 'react';
import { useLocation } from 'react-router-dom';
import { useI18n } from '../i18n/I18nContext.jsx';
import SiteHeader from './SiteHeader.jsx';

class RouteErrorBoundaryInner extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
    this.handleOnline = this.handleOnline.bind(this);
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidMount() {
    window.addEventListener('online', this.handleOnline);
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.pathname !== this.props.pathname) {
      this.setState({ hasError: false });
    }
  }

  componentWillUnmount() {
    window.removeEventListener('online', this.handleOnline);
  }

  handleOnline() {
    if (this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    const { t } = this.props;
    return (
      <div className="min-h-screen bg-vn-paper">
        <SiteHeader />
        <main className="mx-auto mt-12 flex max-w-md flex-col items-center rounded-3xl border border-vn-rule bg-vn-paper-hi p-8 text-center shadow-card sm:mt-16">
          <span className="grid h-14 w-14 place-items-center rounded-2xl bg-amber-100 text-amber-900">
            <WifiOff className="h-6 w-6" aria-hidden="true" />
          </span>
          <h1 className="mt-4 text-xl font-bold text-vn-ink">
            {t('offline.chunkError.title')}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-vn-ink-2">
            {t('offline.chunkError.body')}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn-primary mt-6 text-sm"
          >
            {t('common.retry')}
          </button>
        </main>
      </div>
    );
  }
}

export default function RouteErrorBoundary({ children }) {
  const { pathname } = useLocation();
  const { t } = useI18n();
  return (
    <RouteErrorBoundaryInner pathname={pathname} t={t}>
      {children}
    </RouteErrorBoundaryInner>
  );
}
