import {
  Camera,
  Check,
  Upload,
  X
} from 'lucide-react';
import { useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nContext.jsx';

export default function CheckinModal({ stop, onConfirm, onClose }) {
  const { t } = useI18n();
  const [photoData, setPhotoData] = useState(stop?.checkin_photo || null);
  const [note, setNote] = useState(stop?.checkin_note || '');
  const [saving, setSaving] = useState(false);

  const cameraInputRef = useRef(null);
  const fileInputRef = useRef(null);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      setPhotoData(event.target.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSave = () => {
    setSaving(true);
    onConfirm({
      photoUrl: photoData,
      note: note.trim()
    });
    setSaving(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-vn-ink/60 p-4 animate-fade-in">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-hi p-5 shadow-soft animate-scale-up">
        <div className="flex items-center justify-between border-b border-vn-rule pb-3">
          <div className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-xl bg-emerald-100 text-emerald-700 font-extrabold">
              <Camera className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h4 className="font-display text-base font-extrabold text-vn-ink">
                {t('companion.checkin.title')}
              </h4>
              <p className="text-[11px] font-semibold text-vn-muted">
                {stop?.place_name}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="grid h-8 w-8 place-items-center rounded-full bg-vn-paper-2 text-vn-muted hover:text-vn-ink-2"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {photoData ? (
            <div className="relative overflow-hidden rounded-2xl border border-emerald-300 bg-vn-paper-2">
              <img
                src={photoData}
                alt={t('companion.checkin.photoBadge')}
                className="max-h-60 w-full object-cover"
              />
              <button
                type="button"
                onClick={() => setPhotoData(null)}
                className="absolute right-2 top-2 rounded-full bg-vn-ink/85 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-vn-ink"
              >
                {t('companion.checkin.changePhoto')}
              </button>
              <div className="absolute bottom-2 left-2 flex items-center gap-1 rounded-lg bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white">
                <Check className="h-3 w-3" aria-hidden="true" />
                <span>{t('companion.checkin.photoAttached')}</span>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-vn-rule bg-vn-paper p-6 text-center">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-700">
                <Camera className="h-6 w-6" aria-hidden="true" />
              </div>
              <p className="mt-2 text-xs font-bold text-vn-ink">
                {t('companion.checkin.promptTitle')}
              </p>
              <p className="mt-1 text-[11px] text-vn-muted">
                {t('companion.checkin.promptHint')}
              </p>

              <div className="mt-4 flex flex-col sm:flex-row gap-2 justify-center">
                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 active:scale-[0.98]"
                >
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('companion.checkin.takeCamera')}</span>
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper-hi px-3.5 py-2 text-xs font-bold text-vn-ink-2 hover:bg-vn-paper-2 active:scale-[0.98]"
                >
                  <Upload className="h-3.5 w-3.5 text-vn-muted" aria-hidden="true" />
                  <span>{t('companion.checkin.uploadDevice')}</span>
                </button>
              </div>
            </div>
          )}

          <div>
            <label htmlFor="checkin-stop-note" className="label">
              {t('companion.checkin.noteLabel')}
            </label>
            <input
              id="checkin-stop-note"
              type="text"
              placeholder={t('companion.checkin.notePlaceholder')}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="input text-xs"
              maxLength={200}
            />
          </div>
        </div>

        <div className="mt-5 flex gap-2 border-t border-vn-rule pt-3">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary flex-1 !py-2.5 text-xs"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="btn flex-1 !py-2.5 bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            <span>{t('companion.checkin.save')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
