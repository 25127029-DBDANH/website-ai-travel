// A batch may straddle two rounds (50 places, four frames). Finish the old
// round first and keep the previous four places off screen for the whole draw.
export function drawHeroPhotos(pool, {
  seen = new Set(), failed = new Set(), active = [], ready = [], random = Math.random
} = {}) {
  const working = pool.filter(photo => !failed.has(photo.no));
  const unavailable = new Set([...active, ...ready].map(photo => photo.no));
  const groups = new Set(ready.map(photo => photo.group));
  const photos = [];
  const nextSeen = new Set(seen);

  while (ready.length + photos.length < 4) {
    if (working.every(photo => nextSeen.has(photo.no))) nextSeen.clear();
    const candidates = working.filter(photo => !unavailable.has(photo.no) && !nextSeen.has(photo.no));
    if (!candidates.length) break;
    const diverse = candidates.filter(photo => !groups.has(photo.group));
    const choices = diverse.length ? diverse : candidates;
    const photo = choices[Math.floor(random() * choices.length)];
    photos.push(photo);
    unavailable.add(photo.no);
    groups.add(photo.group);
    nextSeen.add(photo.no);
  }
  return { photos, seen: nextSeen };
}
