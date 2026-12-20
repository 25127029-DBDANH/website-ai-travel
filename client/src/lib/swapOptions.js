// T-216: phương án đổi điểm tìm sẵn (POST /ai/swap-prefetch, T-212) và nút "Thêm lựa chọn".
// Logic thuần, không React, để test bằng node:test.

// Giới hạn của SmartSwapRequest.exclude_place_ids ở backend: ≤ 300 id, mỗi id ≤ 64 ký tự.
export const MAX_EXCLUDE_IDS = 300;
const MAX_ID_LENGTH = 64;

export function placeIdOf(value) {
  return String(value?.place_id ?? '').trim();
}

function cleanId(value) {
  return String(value ?? '').trim();
}

/**
 * Nối `incoming` vào sau `current`. Bỏ phương án không có place_id, trùng nhau,
 * hoặc nằm trong `exclude` (điểm đang thay, các điểm khác của lịch).
 * Trả về danh sách đã gộp và những phương án thật sự được thêm.
 */
export function mergeSwapOptions(current = [], incoming = [], { exclude = [] } = {}) {
  const seen = new Set(Array.from(exclude ?? [], cleanId));
  const keep = (list) => {
    const kept = [];
    for (const option of Array.isArray(list) ? list : []) {
      const id = placeIdOf(option);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      kept.push(option);
    }
    return kept;
  };
  const merged = keep(current);
  const added = keep(incoming);
  return { merged: [...merged, ...added], added };
}

/** Phản hồi /ai/swap-prefetch → Map(place_id của điểm → { alternatives, source }). */
export function indexSwapPrefetch(response) {
  const byPlace = new Map();
  for (const entry of Array.isArray(response?.items) ? response.items : []) {
    const stopId = placeIdOf(entry);
    if (!stopId || byPlace.has(stopId)) continue;
    byPlace.set(stopId, {
      alternatives: mergeSwapOptions([], entry.alternatives, { exclude: [stopId] }).merged,
      source: entry.source === 'gemini' ? 'gemini' : 'fallback'
    });
  }
  return byPlace;
}

/** Phương án còn dùng được: bỏ chỗ đã nằm trong lịch (vd điểm khác vừa đổi sang chỗ đó). */
export function visibleSwapOptions(entry, tripPlaceIds = []) {
  if (!entry) return null;
  const { merged } = mergeSwapOptions([], entry.alternatives, { exclude: tripPlaceIds });
  return { ...entry, alternatives: merged };
}

/** place_id mọi điểm của lịch, kể cả điểm đã ghé: không gợi ý lại chỗ đã có trong lịch. */
export function tripPlaceIdsOf(items = []) {
  const ids = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const id = placeIdOf(item);
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * exclude_place_ids cho "Thêm lựa chọn": điểm đang thay, phương án đã hiện, rồi các điểm
 * khác của lịch. Cắt ở MAX_EXCLUDE_IDS, phần quan trọng (đã hiện) đứng trước.
 */
export function swapExcludeIds(item, shown = [], tripPlaceIds = []) {
  const ids = [];
  const seen = new Set();
  const push = (value) => {
    const id = cleanId(value);
    if (!id || id.length > MAX_ID_LENGTH || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  push(item?.place_id);
  for (const option of Array.isArray(shown) ? shown : []) push(option?.place_id);
  for (const id of Array.isArray(tripPlaceIds) ? tripPlaceIds : []) push(id);
  return ids.slice(0, MAX_EXCLUDE_IDS);
}

/** Lịch còn điểm chưa ghé thì mới cần tìm sẵn phương án đổi. */
export function hasSwappableStops(items = []) {
  return (Array.isArray(items) ? items : []).some((item) => item && !item.visited && placeIdOf(item));
}

/**
 * Chữ ký phần lịch quyết định phương án đổi: ngày, thứ tự, điểm, bữa, giờ ghé.
 * Chữ ký đổi (đổi điểm, bỏ điểm, sửa giờ…) thì tìm sẵn lại. Đã ghé, đã chốt, ảnh check-in
 * không làm đổi chữ ký nên không gọi thừa.
 */
export function swapItemsSignature(items = []) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => placeIdOf(item))
    .map((item) =>
      [
        item.day_number,
        item.order_index,
        placeIdOf(item),
        item.meal ?? '',
        item.activity_kind ?? '',
        item.start_time ?? '',
        item.end_time ?? ''
      ].join('~')
    )
    .join('|');
}

/**
 * Backend chỉ hỏi AI tối đa 1 lượt/30 giây cho mỗi lịch; điểm đổi trong lúc nghỉ lấy phương án từ
 * danh mục (source = fallback, ai_called = false). Khi đó nên hỏi lại 1 lần sau lượt nghỉ để AI chọn.
 */
export function needsAiFollowUp(response) {
  if (!response || response.ai_called || !Array.isArray(response.items)) return false;
  return response.items.some(
    (entry) => entry?.source !== 'gemini' && Array.isArray(entry?.alternatives) && entry.alternatives.length > 0
  );
}
