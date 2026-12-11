// T-218 #9: a trip must start from real coordinates. District-level start points (the
// default "Quận 1, TP. Hồ Chí Minh", districts picked by the sentence parser, a quick
// setting) resolve locally to a district centre, so they never reach the backend without
// coordinates.

export const DISTRICT_CENTERS = Object.freeze({
  'Quận 1': Object.freeze({ lat: 10.7769, lng: 106.7009 }),
  'Quận 3': Object.freeze({ lat: 10.7844, lng: 106.6844 }),
  'Quận 5': Object.freeze({ lat: 10.754, lng: 106.6634 }),
  'Quận 10': Object.freeze({ lat: 10.7679, lng: 106.6668 }),
  'Quận 11': Object.freeze({ lat: 10.7629, lng: 106.643 }),
  'Bình Thạnh': Object.freeze({ lat: 10.8106, lng: 106.7091 }),
  'Thủ Đức': Object.freeze({ lat: 10.8494, lng: 106.7537 })
});

const NAMED_DISTRICTS = {
  'binh thanh': 'Bình Thạnh',
  'thu duc': 'Thủ Đức'
};

const CITY_SUFFIX_RE =
  /(?:\s+(?:tp|thanh pho|city))?\s+(?:ho chi minh(?: city)?|hcmc|hcm|sai gon|saigon)(?:\s+city)?$/;

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[.,;:()/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function districtForStartText(text) {
  let core = normalizeText(text);
  if (!core) return null;
  core = core.replace(CITY_SUFFIX_RE, '').trim();
  core = core.replace(/^(?:tp|thanh pho|city)\s+/, '').replace(/\s+(?:city|district)$/, '').trim();
  const numbered = /^(?:quan|q|district)\s*(\d{1,2})$/.exec(core);
  if (numbered) {
    const name = `Quận ${Number(numbered[1])}`;
    return DISTRICT_CENTERS[name] ? name : null;
  }
  const named = core.replace(/^(?:quan|district)\s+/, '');
  return NAMED_DISTRICTS[named] || null;
}

/** Coordinates for a district-level start text, or null for a street address. */
export function knownStartCoords(text) {
  const district = districtForStartText(text);
  const center = district ? DISTRICT_CENTERS[district] : null;
  return center ? { lat: center.lat, lng: center.lng } : null;
}
