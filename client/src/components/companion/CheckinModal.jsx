import {
  Camera,
  Check,
  Loader2,
  Upload,
  X
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { useI18n } from '../../i18n/I18nContext.jsx';
import {
  CHECKIN_ACCEPT,
  isAllowedCheckinFile,
  MAX_CHECKIN_SOURCE_BYTES,
  prepareCheckinPhoto
} from '../../lib/checkinPhoto.js';

export default function CheckinModal({ stop, readOnly = false, onConfirm, onClose }) {
  const { t } = useI18n();
  const titleId = useId();
  const noteInputId = useId();
  const fileErrorId = useId();
  const [photoData, setPhotoData] = useState(stop?.checkin_photo || null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [note, setNote] = useState(stop?.checkin_note || '');
  const [fileError, setFileError] = useState('');
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);

  const panelRef = useRef(null);
  const closeBtnRef = useRef(null);
  const cameraInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const cameraBtnRef = useRef(null);
  const uploadBtnRef = useRef(null);
  const saveBtnRef = useRef(null);
  const pendingFocusRef = useRef(null);
  const readSeqRef = useRef(0);

  useFocusTrap({
    active: Boolean(stop),
    containerRef: panelRef,
    onClose,
    initialFocusRef: closeBtnRef
  });

  // Nút đang có focus bị khoá lúc xử lý ảnh, hoặc biến mất khi khung chọn ↔ ảnh xem trước đổi chỗ,
  // nên focus rơi về body. Đưa focus tới bước kế tiếp: Lưu khi xử lý xong; nút chọn ảnh khi lỗi
  // hoặc khi bấm Đổi ảnh.
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target || reading) return;
    pendingFocusRef.current = null;
    const refs = { save: saveBtnRef, camera: cameraBtnRef, upload: uploadBtnRef };
    refs[target]?.current?.focus();
  }, [photoData, reading]);

  // T-213: nhận ảnh gốc tới 20 MB rồi thu nhỏ về ≤ 1920×1080 trước khi lưu vào lịch trình.
  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    // Ảnh lỗi thì trả focus về đúng nút đã mở hộp chọn ảnh để chọn lại.
    const pickerTarget = e.target === cameraInputRef.current ? 'camera' : 'upload';
    // Reset input value so picking the same file again still fires onChange.
    e.target.value = '';
    if (readOnly || !file) return;

    if (!isAllowedCheckinFile(file)) {
      setFileError(t('checkin.invalidType'));
      return;
    }
    if (file.size > MAX_CHECKIN_SOURCE_BYTES) {
      setFileError(t('checkin.fileTooLarge'));
      return;
    }

    const seq = ++readSeqRef.current;
    setFileError('');
    setReading(true);
    try {
      const dataUrl = await prepareCheckinPhoto(file);
      if (readSeqRef.current !== seq) return;
      pendingFocusRef.current = 'save';
      setPreviewFailed(false);
      setPhotoData(dataUrl);
    } catch {
      if (readSeqRef.current !== seq) return;
      pendingFocusRef.current = pickerTarget;
      setFileError(t('checkin.decodeFailed'));
    } finally {
      if (readSeqRef.current === seq) setReading(false);
    }
  };

  const handleSave = async () => {
    if (readOnly || saving || reading || !onConfirm) return;
    setSaving(true);
    try {
      await onConfirm({
        photoUrl: photoData,
        note: note.trim()
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 animate-fade-in"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-5 shadow-soft outline-none animate-scale-up"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-xl bg-emerald-100 text-emerald-700 font-extrabold">
              <Camera className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h4 id={titleId} className="font-display text-base font-extrabold text-vn-ink">
                {t('companion.checkin.title')}
              </h4>
              <p className="text-[11px] font-semibold text-vn-muted">
                {stop?.place_name}
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="grid h-11 w-11 sm:h-9 sm:w-9 place-items-center rounded-full bg-slate-100 text-slate-500 hover:text-slate-700"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {photoData && !previewFailed ? (
            <div className="relative overflow-hidden rounded-2xl border border-emerald-300 bg-vn-paper-2">
              <img
                src={photoData}
                alt={t('checkin.photoAlt')}
                width="400"
                height="240"
                onError={() => setPreviewFailed(true)}
                className="max-h-60 w-full object-cover"
              />
              {!readOnly ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    readSeqRef.current += 1;
                    pendingFocusRef.current = 'upload';
                    setReading(false);
                    setPhotoData(null);
                  }}
                  className="absolute right-2 top-2 rounded-full bg-slate-900/85 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('companion.checkin.changePhoto')}
                </button>
              ) : null}
              <div className="absolute bottom-2 left-2 flex items-center gap-1 rounded-lg bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white">
                <Check className="h-3 w-3" />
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

              {/* 2 Nút: Chụp camera & Tải thư viện */}
              {!readOnly ? (
                <div className="mt-4 flex flex-col sm:flex-row gap-2 justify-center">
                  {/* 1. Mở camera chụp trực tiếp */}
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept={CHECKIN_ACCEPT}
                    capture="environment"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <button
                    ref={cameraBtnRef}
                    type="button"
                    disabled={saving || reading}
                    aria-describedby={fileError ? fileErrorId : undefined}
                    onClick={() => cameraInputRef.current?.click()}
                    className="inline-flex min-h-11 sm:min-h-9 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    <span>{t('companion.checkin.takeCamera')}</span>
                  </button>

                  {/* 2. Tải ảnh từ thư viện */}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={CHECKIN_ACCEPT}
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <button
                    ref={uploadBtnRef}
                    type="button"
                    disabled={saving || reading}
                    aria-describedby={fileError ? fileErrorId : undefined}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex min-h-11 sm:min-h-9 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5 text-slate-500" />
                    <span>{t('companion.checkin.uploadDevice')}</span>
                  </button>
                </div>
              ) : null}
              {!readOnly ? (
                // Vùng status luôn có sẵn để trình đọc màn hình đọc được; chỉ chiếm chỗ khi đang xử lý.
                <p
                  role="status"
                  className={`flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-800${reading ? ' mt-3 min-h-5' : ''}`}
                >
                  {reading ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      <span>{t('checkin.processingPhoto')}</span>
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>
          )}

          {fileError ? (
            <p id={fileErrorId} role="alert" className="text-xs font-semibold text-rose-700">
              {fileError}
            </p>
          ) : null}

          {/* Ô nhập cảm nghĩ nhanh */}
          <div>
            <label htmlFor={noteInputId} className="label">
              {t('companion.checkin.noteLabel')}
            </label>
            {readOnly ? (
              <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                {note || (t('companion.checkin.noNote'))}
              </p>
            ) : (
              <input
                id={noteInputId}
                type="text"
                placeholder={t('companion.checkin.notePlaceholder')}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="input text-base sm:text-xs"
                maxLength={200}
              />
            )}
          </div>
        </div>

        <div className="mt-5 flex gap-2 border-t border-vn-rule pt-3">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary flex-1 !py-2.5 text-xs"
          >
            {readOnly ? t('common.close') : t('common.cancel')}
          </button>
          {!readOnly ? (
            <button
              ref={saveBtnRef}
              type="button"
              onClick={handleSave}
              disabled={saving || reading}
              className="btn flex-1 !py-2.5 bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              <span>
                {reading
                  ? t('checkin.processingPhoto')
                  : t('companion.checkin.save')}
              </span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
