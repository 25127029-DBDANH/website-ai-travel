// T-213: ảnh check-in được lưu dạng data URL base64 trong itinerary_json của trip, nên phải thu nhỏ
// phía client trước khi lưu. Nhận ảnh gốc tới 20 MB, thu về khung cạnh dài ≤ 1920 và cạnh ngắn ≤ 1080
// (giữ tỉ lệ, không phóng to ảnh nhỏ), xuất WebP (hoặc JPEG nếu trình duyệt không xuất được WebP)
// chất lượng 0.82, mục tiêu ≤ ~600 KB; còn > 1 MB thì hạ chất lượng thêm.

export const MAX_CHECKIN_SOURCE_BYTES = 20 * 1024 * 1024;
export const CHECKIN_MAX_LONG_EDGE = 1920;
export const CHECKIN_MAX_SHORT_EDGE = 1080;
export const CHECKIN_MAX_OUTPUT_BYTES = 1024 * 1024;
export const CHECKIN_QUALITY_STEPS = [0.82, 0.72, 0.62, 0.52, 0.42];

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']);
const ALLOWED_EXTENSION = /\.(?:jpe?g|png|webp|gif|heic|heif)$/i;
export const CHECKIN_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.heic,.heif';

export class CheckinPhotoError extends Error {
  constructor(code) {
    super(code);
    this.name = 'CheckinPhotoError';
    this.code = code;
  }
}

// Một số hệ điều hành để trống file.type với ảnh HEIC, khi đó xét theo đuôi tệp.
export function isAllowedCheckinFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  if (type) return ALLOWED_TYPES.has(type);
  return ALLOWED_EXTENSION.test(String(file.name || ''));
}

// Kích thước đích: thu nhỏ theo tỉ lệ để vừa khung 1920×1080 theo chiều ảnh, không phóng to.
export function checkinTargetSize(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const scale = Math.min(1, CHECKIN_MAX_LONG_EDGE / Math.max(w, h), CHECKIN_MAX_SHORT_EDGE / Math.min(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

// Xuất ảnh, hạ dần chất lượng tới khi ≤ 1 MB. Trình duyệt không hỗ trợ WebP trả về kiểu khác → JPEG.
export async function encodeCheckinCanvas(canvas) {
  let type = 'image/webp';
  for (const quality of CHECKIN_QUALITY_STEPS) {
    let blob = await canvasToBlob(canvas, type, quality);
    if (blob && blob.type !== type && type === 'image/webp') {
      type = 'image/jpeg';
      blob = await canvasToBlob(canvas, type, quality);
    }
    if (!blob) throw new CheckinPhotoError('encode_failed');
    if (blob.size <= CHECKIN_MAX_OUTPUT_BYTES) return blob;
  }
  throw new CheckinPhotoError('output_too_large');
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new CheckinPhotoError('decode_failed'));
    };
    img.src = url;
  });
}

// createImageBitmap xoay ảnh theo EXIF; trình duyệt cũ không nhận tuỳ chọn này hoặc không giải mã được
// thì thử thẻ <img> (cũng xoay theo EXIF). Cả hai đều lỗi (vd HEIC trên Chrome) → decode_failed.
async function decodeCheckinImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // thử cách dưới
    }
  }
  return loadImageElement(file);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new CheckinPhotoError('encode_failed'));
    reader.readAsDataURL(blob);
  });
}

// Đầu vào là tệp đã qua isAllowedCheckinFile và giới hạn MAX_CHECKIN_SOURCE_BYTES. Trả về data URL.
export async function prepareCheckinPhoto(file) {
  const source = await decodeCheckinImage(file);
  try {
    const size = checkinTargetSize(source.naturalWidth || source.width, source.naturalHeight || source.height);
    if (!size) throw new CheckinPhotoError('decode_failed');
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new CheckinPhotoError('encode_failed');
    // Nền trắng: vùng trong suốt của PNG không thành màu đen khi xuất JPEG.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, size.width, size.height);
    return await blobToDataUrl(await encodeCheckinCanvas(canvas));
  } finally {
    source.close?.();
  }
}
