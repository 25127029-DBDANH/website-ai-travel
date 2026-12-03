export function formatCatalogHeading(t, { totalPlaces, districts }) {
  const count = districts.length;
  return t('landing.zones.summary', {
    places: totalPlaces,
    districts: count,
    placeLabel: t(totalPlaces === 1 ? 'landing.zones.placeOne' : 'landing.zones.placeMany'),
    districtLabel: t(count === 1 ? 'landing.zones.districtOne' : 'landing.zones.districtMany')
  });
}

export function flapSequence(value) {
  return [String(value).replace(/\d/g, digit => String((Number(digit) + 9) % 10)), String(value)];
}
