import {
  Camera,
  Check,
  Copy,
  Download,
  RefreshCw,
  X
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { localeTag, useI18n } from '../../i18n/I18nContext.jsx';
import { assetUrl } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { formatVnd } from '../../lib/format.js';
import { displayPhotoSrc, loadCatalogPlace, sizedPhotoUrl, stopPhotoCandidates } from '../../lib/itineraryPhoto.js';
import { isGenericPhoto, namesMatch } from '../../lib/placeDetail.js';
import { resolvePlaceVisualSpec } from '../../lib/placePhotoFallback.js';
import PlacePhotoFallback from '../place/PlacePhotoFallback.jsx';

export default function TripRecapModal({ trip, items = [], onClose }) {
  const { lang, t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [photoOffset, setPhotoOffset] = useState(0);
  const [failedUrls, setFailedUrls] = useState(() => new Set());
  // Ảnh lấy lại từ danh mục cho điểm có link đã chết: id thẻ -> các URL thử lần lượt.
  const [recoveredUrls, setRecoveredUrls] = useState(() => new Map());
  const cardRef = useRef(null);

  const markUrlFailed = (url) => {
    if (!url) return;
    setFailedUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };

  const dayCount = Number(trip?.days) || 1;
  const placeCount = items.length;
  const memberCount = Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4);

  // Tính toán chi phí chính xác theo nhóm
  const activitiesCost = items.reduce((sum, it) => sum + Number(it.estimated_cost || 0), 0) * memberCount;
  const transitCost = items.reduce((sum, it) => {
    const fare = Number(it.transit_info?.estimated_fare_vnd || 0);
    return it.transit_info?.mode === 'grab_bike' ? sum + fare * memberCount : sum + fare;
  }, 0);
  const totalCost = activitiesCost + transitCost;
  const foodCount = items.filter((it) => it.category === 'food' || it.category === 'cafe').length;
  const visitedCount = items.filter((it) => it.visited).length;

  // Thu thập danh sách ảnh (ưu tiên ảnh check-in thật của người dùng)
  const allPhotoCandidates = useMemo(() => {
    const list = [];
    // 1. Ảnh check-in thật do người dùng chụp/upload
    items.forEach((it) => {
      if (it.checkin_photo) {
        list.push({
          id: `checkin-${it.place_id}`,
          place_name: it.place_name,
          district: it.district || 'TP.HCM',
          url: it.checkin_photo,
          isUserPhoto: true,
          visited: true,
          time: it.checkin_time || it.time_slot
        });
      }
    });

    // 2. Ảnh địa điểm đã check-in ghé thăm
    items.forEach((it) => {
      if (it.visited && !it.checkin_photo) {
        const cleanUrl = it.photo_url && !isGenericPhoto(it.photo_url) ? assetUrl(it.photo_url) : null;
        list.push({
          ...it,
          id: `visited-${it.place_id || it.order_index}`,
          place_name: it.place_name,
          district: it.district || 'TP.HCM',
          url: cleanUrl,
          isUserPhoto: false,
          visited: true,
          time: it.time_slot
        });
      }
    });

    // 3. Các địa điểm còn lại trong lịch trình
    items.forEach((it) => {
      if (!it.visited && !it.checkin_photo) {
        const cleanUrl = it.photo_url && !isGenericPhoto(it.photo_url) ? assetUrl(it.photo_url) : null;
        list.push({
          ...it,
          id: `stop-${it.place_id || it.order_index}`,
          place_name: it.place_name,
          district: it.district || 'TP.HCM',
          url: cleanUrl,
          isUserPhoto: false,
          visited: false,
          time: it.time_slot
        });
      }
    });

    // Nếu lịch ít hơn 4 điểm thì bù thẻ địa điểm danh thắng có ảnh tự lưu (không dùng ảnh món ăn chung giả làm ảnh quán).
    const fallbacks = [
      { id: 'fb-1', place_name: 'Dinh Độc Lập', category: 'culture', district: 'Quận 1', url: '/images/independence-palace.jpg', visited: true },
      { id: 'fb-2', place_name: 'Nhà thờ Đức Bà Sài Gòn', category: 'culture', district: 'Quận 1', url: '/images/notre-dame.jpg', visited: true },
      { id: 'fb-3', place_name: 'Bảo tàng Chứng tích Chiến tranh', category: 'culture', district: 'Quận 3', url: '/images/trip-war-remnants.jpg', visited: true },
      { id: 'fb-4', place_name: 'Chợ Bến Thành', category: 'shopping', district: 'Quận 1', url: '/images/ben_thanh.jpeg', visited: true }
    ];

    // Không bù lại điểm đã có trong lịch (hai thẻ Dinh Độc Lập cạnh nhau).
    const extras = fallbacks.filter((extra) => !list.some((photo) => namesMatch(photo.place_name, extra.place_name)));
    return list.length >= 4 ? list : [...list, ...extras.slice(0, 4 - list.length)];
  }, [items]);

  // Chọn 4 ảnh hiển thị theo offset (người dùng có thể shuffle đổi 4 ảnh khác)
  const pickedPhotos = useMemo(() => {
    const total = allPhotoCandidates.length;
    if (total <= 4) return allPhotoCandidates.slice(0, 4);
    const start = photoOffset % total;
    const selected = [];
    for (let i = 0; i < 4; i++) {
      selected.push(allPhotoCandidates[(start + i) % total]);
    }
    return selected;
  }, [allPhotoCandidates, photoOffset]);

  const currentPhotos = useMemo(
    () =>
      pickedPhotos.map((photo) => {
        if (photo.url && !failedUrls.has(photo.url)) return photo;
        const url = (recoveredUrls.get(photo.id) || []).find((candidate) => !failedUrls.has(candidate)) || null;
        return { ...photo, url };
      }),
    [pickedPhotos, failedUrls, recoveredUrls]
  );

  // Lịch cũ có thể lưu link ảnh đã chết: hỏi danh mục một lần cho mỗi điểm để dùng ảnh tự lưu.
  useEffect(() => {
    const missing = pickedPhotos.filter(
      (photo) =>
        !photo.isUserPhoto && (!photo.url || failedUrls.has(photo.url)) && !recoveredUrls.has(photo.id)
    );
    if (missing.length === 0) return undefined;
    let active = true;
    Promise.all(
      missing.map((photo) =>
        loadCatalogPlace(photo).then((place) => [
          photo.id,
          stopPhotoCandidates({}, place)
            .filter((url) => !isGenericPhoto(url))
            .map((url) => displayPhotoSrc(sizedPhotoUrl(url, 800, 600)))
        ])
      )
    ).then((entries) => {
      if (active) setRecoveredUrls((prev) => new Map([...prev, ...entries]));
    });
    return () => {
      active = false;
    };
  }, [pickedPhotos, failedUrls, recoveredUrls]);

  const handleShufflePhotos = () => {
    setPhotoOffset((prev) => prev + 1);
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  // VẼ PHOTOBOOK CAO CẤP VÀ TẢI VỀ DƯỚI DẠNG FILE PNG NÉT CĂNG
  const handleDownloadPhotobook = () => {
    setDownloading(true);

    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1080;
      canvas.height = 1480;
      const ctx = canvas.getContext('2d');

      // 1. Nền phẳng màu sáng
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, 1080, 1480);

      // Đường viền khung đơn giản
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.strokeRect(32, 32, 1016, 1416);

      // 2. Header Photobook
      ctx.textAlign = 'center';

      ctx.fillStyle = '#2563eb';
      ctx.font = 'bold 18px "Be Vietnam Pro", sans-serif';
      ctx.fillText('SÀI GÒN GUIDE · TP.HCM', 540, 95);

      ctx.fillStyle = '#0f172a';
      ctx.font = '800 42px "Be Vietnam Pro", sans-serif';
      ctx.fillText('TỔNG KẾT CHUYẾN ĐI TP.HCM', 540, 155);

      ctx.fillStyle = '#475569';
      ctx.font = '20px "Be Vietnam Pro", sans-serif';
      const tripSub = `${trip?.title || 'Lịch trình TP.HCM'} · ${dayCount} ngày · ${memberCount} người`;
      ctx.fillText(tripSub, 540, 195);

      // 3. Tải và vẽ 4 ảnh ngay ngắn lên Canvas
      const positions = [
        { x: 80, y: 240, w: 430, h: 360 },
        { x: 570, y: 240, w: 430, h: 360 },
        { x: 80, y: 640, w: 430, h: 360 },
        { x: 570, y: 640, w: 430, h: 360 }
      ];

      const loadImg = (url) =>
        new Promise((resolve) => {
          if (!url) {
            resolve(null);
            return;
          }
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = url;
        });

      Promise.all(currentPhotos.map((p) => loadImg(p.url))).then((loadedImgs) => {
        currentPhotos.forEach((photo, idx) => {
          const pos = positions[idx];
          ctx.save();
          ctx.translate(pos.x, pos.y);

          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#e2e8f0';
          ctx.lineWidth = 2;
          ctx.fillRect(0, 0, pos.w, pos.h);
          ctx.strokeRect(0, 0, pos.w, pos.h);

          const img = loadedImgs[idx];
          if (img) {
            ctx.drawImage(img, 14, 14, pos.w - 28, pos.h - 88);
          } else {
            const spec = resolvePlaceVisualSpec(photo, 'vi');
            ctx.fillStyle = '#F4EEE2';
            ctx.fillRect(14, 14, pos.w - 28, pos.h - 88);
            ctx.strokeStyle = '#D6CBB8';
            ctx.lineWidth = 2;
            ctx.strokeRect(24, 24, pos.w - 48, pos.h - 108);
            ctx.textAlign = 'center';
            ctx.fillStyle = '#8E2A20';
            ctx.font = 'bold 22px "Be Vietnam Pro", sans-serif';
            ctx.fillText(spec.label, pos.w / 2, (pos.h - 88) / 2 + 20);
          }

          ctx.textAlign = 'left';
          ctx.fillStyle = '#0f172a';
          ctx.font = 'bold 20px "Be Vietnam Pro", sans-serif';
          ctx.fillText(photo.place_name, 16, pos.h - 44);

          ctx.fillStyle = '#64748b';
          ctx.font = '15px "Be Vietnam Pro", sans-serif';
          ctx.fillText(`${photo.district}`, 16, pos.h - 18);

          ctx.restore();
        });

        // 4. Thống kê hành trình
        const statsY = 1090;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(80, statsY, 920, 120, 16);
        ctx.fill();
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 22px "Be Vietnam Pro", sans-serif';
        const statsText = `${placeCount} điểm dừng  ·  ${foodCount} quán ăn & cà phê  ·  ${formatVnd(totalCost, 'vi')} (${memberCount} người)`;
        ctx.fillText(statsText, 540, statsY + 54);

        ctx.fillStyle = '#475569';
        ctx.font = '17px "Be Vietnam Pro", sans-serif';
        ctx.fillText(`Đã check-in ${visitedCount}/${placeCount} điểm trong lịch trình`, 540, statsY + 92);

        // 5. Footer
        ctx.fillStyle = '#64748b';
        ctx.font = '14px "Be Vietnam Pro", sans-serif';
        ctx.fillText(`Sài Gòn Guide © ${new Date().getFullYear()} · TP. Hồ Chí Minh`, 540, 1370);

        // Download PNG
        const link = document.createElement('a');
        link.download = `photobook-saigon-${trip?.id || 'kyniem'}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
        setDownloading(false);
      });
    } catch (e) {
      console.error(e);
      setDownloading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-vn-ink/70 p-3 sm:p-4 animate-fade-in">
      <div className="flex max-h-[94vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-hi shadow-soft animate-scale-up text-vn-ink">
        {/* Header Modal Bar */}
        <div className="flex items-center justify-between border-b border-vn-rule bg-vn-paper px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-vn-lacquer-deep" />
            <h3 className="font-display text-sm font-extrabold text-vn-ink">
              {t('companion.recap.title')}
            </h3>
          </div>

          <div className="flex items-center gap-2">
            {allPhotoCandidates.length > 4 && (
              <button
                type="button"
                onClick={handleShufflePhotos}
                className="inline-flex items-center gap-1 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 py-1 text-xs font-bold text-vn-ink-2 hover:bg-vn-paper-2 active:scale-95 transition-colors"
                title={t('companion.recap.swapPhotosAria')}
              >
                <RefreshCw className="h-3.5 w-3.5 text-vn-lacquer-deep" />
                <span className="hidden sm:inline">{t('companion.recap.swapPhotos')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              className="grid h-8 w-8 place-items-center rounded-full bg-vn-paper-2 text-vn-ink-2 hover:bg-vn-paper-2 active:scale-95"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* NỘI DUNG TỔNG KẾT ẢNH */}
        <div className="scrollbar-thin flex-1 overflow-y-auto p-4 sm:p-6">
          <div
            ref={cardRef}
            className="mx-auto rounded-2xl border border-vn-rule bg-vn-paper p-5 sm:p-6"
          >
            <div className="text-center">
              <h2 className="font-display text-xl font-extrabold tracking-tight text-vn-ink sm:text-2xl">
                {trip?.title || t('companion.recap.defaultTripTitle')}
              </h2>
              <p className="mt-1 text-xs font-medium text-vn-ink-2 sm:text-sm">
                {t('common.days', { count: dayCount })} · {t('companion.recap.travelers', { count: memberCount })}
              </p>
            </div>

            {/* Lưới 4 ảnh ngay ngắn */}
            <div className="mt-5 grid grid-cols-2 gap-4">
              {currentPhotos.map((photo, index) => (
                <div
                  key={photo.id || index}
                  className="group overflow-hidden rounded-xl border border-vn-rule bg-vn-paper-hi p-2.5"
                >
                  <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-vn-paper-2">
                    {photo.url && !failedUrls.has(photo.url) ? (
                      <img
                        src={photo.url}
                        alt={photo.place_name}
                        width="320"
                        height="240"
                        loading="lazy"
                        decoding="async"
                        onError={() => markUrlFailed(photo.url)}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <PlacePhotoFallback place={photo} variant="card" className="h-full w-full" />
                    )}

                    {photo.isUserPhoto && (
                      <span className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white">
                        <Camera className="h-3 w-3" />
                        <span>{t('companion.checkin.photoBadge')}</span>
                      </span>
                    )}
                  </div>

                  <div className="mt-2.5">
                    <h4 className="line-clamp-1 font-display text-xs font-bold text-vn-ink sm:text-sm">
                      {photo.place_name}
                    </h4>
                    <p className="mt-0.5 text-[11px] font-medium text-vn-muted">
                      {photo.district}
                      {photo.time ? ` · ${photo.time}` : ''}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            {/* Thống kê thực tế */}
            <div className="mt-5 grid grid-cols-2 gap-2.5 text-center sm:grid-cols-4">
              <div className="rounded-xl border border-vn-rule bg-vn-paper-hi p-2.5">
                <span className="block text-[10px] font-bold uppercase text-vn-muted">
                  {t('companion.recap.stopsLabel')}
                </span>
                <span className="font-display text-sm font-extrabold text-vn-ink">
                  {t('itinerary.stops', { count: placeCount })}
                </span>
              </div>
              <div className="rounded-xl border border-vn-rule bg-vn-paper-hi p-2.5">
                <span className="block text-[10px] font-bold uppercase text-vn-muted">
                  {t('companion.recap.foodLabel')}
                </span>
                <span className="font-display text-sm font-extrabold text-vn-ink">
                  {t('companion.recap.spotsCount', { count: foodCount })}
                </span>
              </div>
              <div className="rounded-xl border border-vn-rule bg-vn-paper-hi p-2.5">
                <span className="block text-[10px] font-bold uppercase text-vn-muted">
                  {t('companion.recap.costForGroup', { count: memberCount })}
                </span>
                <span className="block truncate font-display text-xs font-extrabold text-vn-lacquer-deep sm:text-sm">
                  {formatVnd(totalCost, lang)}
                </span>
              </div>
              <div className="rounded-xl border border-vn-rule bg-vn-paper-hi p-2.5">
                <span className="block text-[10px] font-bold uppercase text-vn-muted">
                  {t('companion.recap.checkedInLabel')}
                </span>
                <span className="font-display text-sm font-extrabold text-emerald-700">
                  {visitedCount}/{placeCount}
                </span>
              </div>
            </div>

            {/* Footer */}
            <div className="mt-5 flex items-center justify-between border-t border-vn-rule pt-3 text-[11px] text-vn-muted">
              <span className="font-semibold text-vn-ink-2">Sài Gòn Guide · TP.HCM</span>
              <span>{new Date().toLocaleDateString(localeTag(lang))}</span>
            </div>
          </div>
        </div>

        {/* NÚT HÀNH ĐỘNG DƯỚI CHÂN MODAL */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-vn-rule bg-vn-paper p-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyLink}
              className="btn-secondary !px-3.5 !py-2.5 text-xs"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4 text-vn-muted" />}
              <span>
                {copied ? t('companion.recap.linkCopied') : t('companion.recap.copyLink')}
              </span>
            </button>
          </div>

          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadPhotobook}
              disabled={downloading}
              className="btn-primary !px-5 !py-2.5 text-xs font-bold"
            >
              <Download className="h-4 w-4" />
              <span>
                {downloading ? t('companion.recap.exportingPng') : t('companion.recap.downloadPng')}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
