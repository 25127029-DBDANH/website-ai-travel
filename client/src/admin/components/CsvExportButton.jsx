import { Download, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { adminApi } from '../../lib/adminApi.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';

export default function CsvExportButton({ kind, params = {} }) {
  const { ta } = useAdminI18n();
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    setFeedback(null);
    try {
      const result = await adminApi.downloadExportCsv(kind, params);
      setFeedback({
        tone: 'success',
        text: ta('admin.exportSuccess', { filename: result.filename })
      });
    } catch {
      setFeedback({
        tone: 'error',
        text: ta('admin.exportError')
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={exporting}
        onClick={handleExport}
        className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-vn-rule bg-vn-paper-hi px-4 text-sm font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2 hover:bg-vn-paper active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {exporting ? (
          <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
        ) : (
          <Download className="h-4 w-4" aria-hidden="true" />
        )}
        <span>{exporting ? ta('admin.exporting') : ta('admin.exportCsv')}</span>
      </button>
      {feedback ? (
        <p
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={
            feedback.tone === 'error'
              ? 'text-xs font-medium text-vn-lacquer-deep'
              : 'text-xs font-medium text-vn-jade-ink'
          }
        >
          {feedback.text}
        </p>
      ) : null}
    </div>
  );
}
