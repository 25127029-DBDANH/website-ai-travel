import { useEffect, useMemo, useState } from 'react';
import { isGenericPhoto } from '../../lib/placeDetail.js';
import {
  displayPhotoSrc,
  hasRealPhoto,
  loadCatalogPlace,
  sizedPhotoUrl,
  stopPhotoCandidates,
  thumbnailSrcSet
} from '../../lib/itineraryPhoto.js';

const NO_FAILURES = [];

/**
 * Photo for a timeline card. Walks the stop's candidates (trip snapshot → stop gallery
 * → live catalog row) on every load error, and only asks the catalog (1 cached request
 * per place) when the stop has no working real photo left. Old trips may still store a stock
 * dish photo (/images/pho.jpg): it is never shown as if it were the venue.
 */
export function useStopPhoto(item) {
  const placeId = item?.place_id != null ? String(item.place_id) : '';
  const placeName = item?.place_name || '';
  const identity = `${placeId}|${placeName}|${item?.photo_url || ''}`;

  const [lookup, setLookup] = useState({ key: null, place: null });
  const [failures, setFailures] = useState({ key: null, urls: NO_FAILURES });

  const catalogPlace = lookup.key === identity ? lookup.place : null;
  const lookupDone = lookup.key === identity;
  const failedUrls = failures.key === identity ? failures.urls : NO_FAILURES;

  const candidates = useMemo(
    () => stopPhotoCandidates(item, catalogPlace),
    [item, catalogPlace]
  );
  const failed = useMemo(() => new Set(failedUrls), [failedUrls]);
  const needsLookup = !lookupDone && Boolean(placeId || placeName) && !hasRealPhoto(candidates, failed);

  useEffect(() => {
    if (!needsLookup) return undefined;
    let active = true;
    loadCatalogPlace({ place_id: placeId, place_name: placeName }).then((place) => {
      if (active) setLookup({ key: identity, place });
    });
    return () => {
      active = false;
    };
  }, [needsLookup, identity, placeId, placeName]);

  const url = candidates.find((candidate) => !failed.has(candidate) && !isGenericPhoto(candidate)) || null;

  const onError = () => {
    if (!url) return;
    setFailures((prev) => ({
      key: identity,
      urls: [...(prev.key === identity ? prev.urls : NO_FAILURES), url]
    }));
  };

  return {
    url,
    src: url ? displayPhotoSrc(sizedPhotoUrl(url, 480, 360)) : null,
    srcSet: url ? thumbnailSrcSet(url) : null,
    onError,
    catalogPlace
  };
}
