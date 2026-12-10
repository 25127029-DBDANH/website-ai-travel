import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ja from '../src/i18n/locales/ja.js';
import ko from '../src/i18n/locales/ko.js';
import zh from '../src/i18n/locales/zh.js';
import { translations } from '../src/i18n/translations.js';
import {
  CHECKIN_MAX_OUTPUT_BYTES,
  CHECKIN_QUALITY_STEPS,
  checkinTargetSize,
  encodeCheckinCanvas,
  isAllowedCheckinFile,
  MAX_CHECKIN_SOURCE_BYTES
} from '../src/lib/checkinPhoto.js';

// T-213: ảnh check-in nhận ảnh gốc lớn (≤ 20 MB) và tự thu nhỏ về khung 1920×1080 trước khi lưu.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('checkinTargetSize fits 1920×1080 by orientation, keeps the ratio and never upscales', () => {
  assert.deepEqual(checkinTargetSize(4000, 3000), { width: 1440, height: 1080 });
  assert.deepEqual(checkinTargetSize(3000, 4000), { width: 1080, height: 1440 });
  assert.deepEqual(checkinTargetSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(checkinTargetSize(4032, 3024), { width: 1440, height: 1080 });
  assert.deepEqual(checkinTargetSize(1920, 1080), { width: 1920, height: 1080 });
  assert.deepEqual(checkinTargetSize(3000, 3000), { width: 1080, height: 1080 });
  // Ảnh panorama: cạnh dài chạm 1920 trước.
  assert.deepEqual(checkinTargetSize(8000, 2000), { width: 1920, height: 480 });
  assert.equal(checkinTargetSize(0, 100), null);
  assert.equal(checkinTargetSize(Number.NaN, 100), null);
});

test('isAllowedCheckinFile accepts JPEG/PNG/WebP/GIF/HEIC, including HEIC with an empty MIME type', () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']) {
    assert.equal(isAllowedCheckinFile({ type, name: 'photo' }), true, type);
  }
  assert.equal(isAllowedCheckinFile({ type: '', name: 'IMG_0001.HEIC' }), true);
  assert.equal(isAllowedCheckinFile({ type: 'image/svg+xml', name: 'a.svg' }), false);
  assert.equal(isAllowedCheckinFile({ type: 'application/pdf', name: 'a.jpg' }), false);
  assert.equal(isAllowedCheckinFile({ type: '', name: 'notes.txt' }), false);
  assert.equal(isAllowedCheckinFile(null), false);
  assert.equal(MAX_CHECKIN_SOURCE_BYTES, 20 * 1024 * 1024);
});

function fakeCanvas(sizeFor, { webp = true } = {}) {
  const calls = [];
  return {
    calls,
    toBlob(callback, type, quality) {
      calls.push([type, quality]);
      // Trình duyệt không xuất được WebP trả về PNG (như Safari cũ).
      const outType = type === 'image/webp' && !webp ? 'image/png' : type;
      const blob = new Blob([new Uint8Array(sizeFor(outType, quality))], { type: outType });
      queueMicrotask(() => callback(blob));
    }
  };
}

test('encodeCheckinCanvas exports WebP at quality 0.82 when it is small enough', async () => {
  const canvas = fakeCanvas(() => 400 * 1024);
  const blob = await encodeCheckinCanvas(canvas);
  assert.equal(blob.type, 'image/webp');
  assert.deepEqual(canvas.calls, [['image/webp', 0.82]]);
});

test('encodeCheckinCanvas falls back to JPEG when the browser cannot export WebP', async () => {
  const canvas = fakeCanvas(() => 500 * 1024, { webp: false });
  const blob = await encodeCheckinCanvas(canvas);
  assert.equal(blob.type, 'image/jpeg');
  assert.deepEqual(canvas.calls, [['image/webp', 0.82], ['image/jpeg', 0.82]]);
});

test('encodeCheckinCanvas lowers the quality while the output is over 1 MB, then gives up', async () => {
  const canvas = fakeCanvas((type, quality) => (quality > 0.7 ? 1.5 * 1024 * 1024 : 700 * 1024));
  const blob = await encodeCheckinCanvas(canvas);
  assert.equal(blob.size, 700 * 1024);
  assert.ok(blob.size <= CHECKIN_MAX_OUTPUT_BYTES);
  assert.deepEqual(canvas.calls.map(([, quality]) => quality), [0.82, 0.72, 0.62]);

  const huge = fakeCanvas(() => 2 * 1024 * 1024);
  await assert.rejects(encodeCheckinCanvas(huge), (error) => error.code === 'output_too_large');
  assert.equal(huge.calls.length, CHECKIN_QUALITY_STEPS.length);
});

test('CheckinModal resizes through prepareCheckinPhoto, announces processing and accepts HEIC', () => {
  const modal = fs.readFileSync(path.join(ROOT, 'src/components/companion/CheckinModal.jsx'), 'utf8');
  assert.match(modal, /<p\s+role="status"/);
  // Nút chọn ảnh bị khoá lúc xử lý: lỗi thì focus quay lại đúng nút đó, kèm mô tả lỗi.
  assert.ok(modal.includes('pendingFocusRef.current = pickerTarget;'));
  assert.equal((modal.match(/aria-describedby=\{fileError \? fileErrorId : undefined\}/g) || []).length, 2);
  assert.ok(modal.includes("t('checkin.processingPhoto')"));
  assert.ok(modal.includes("t('checkin.decodeFailed')"));
  assert.equal((modal.match(/accept=\{CHECKIN_ACCEPT\}/g) || []).length, 2);
  // Không còn lưu nguyên ảnh gốc bằng FileReader.
  assert.doesNotMatch(modal, /readAsDataURL/);
  const lib = fs.readFileSync(path.join(ROOT, 'src/lib/checkinPhoto.js'), 'utf8');
  assert.match(lib, /createImageBitmap\(file, \{ imageOrientation: 'from-image' \}\)/);
});

test('check-in photo copy says 20 MB and names HEIC in all 5 languages', () => {
  const dicts = { en: translations.en, vi: translations.vi, ja, ko, zh };
  for (const [lang, dict] of Object.entries(dicts)) {
    assert.match(dict['checkin.fileTooLarge'], /20\s?MB/, lang);
    assert.match(dict['checkin.invalidType'], /HEIC/, lang);
    assert.match(dict['checkin.decodeFailed'], /HEIC/, lang);
    assert.ok(dict['checkin.processingPhoto'].trim(), lang);
    assert.equal(dict['checkin.readingPhoto'], undefined, lang);
  }
  assert.equal(translations.vi['checkin.processingPhoto'], 'Đang xử lý ảnh…');
});
