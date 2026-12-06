import { useEffect, useRef, useState } from 'react';
import { startLocationReminders } from '../lib/locationPermission.js';

export function useLocationPermission(toastRef) {
  const [reminder, setReminder] = useState(null);
  const previousFocus = useRef(null);
  const controls = useRef(null);

  useEffect(() => {
    controls.current = startLocationReminders(window, {
      show(next) {
        if (!next && toastRef.current?.contains(document.activeElement)) {
          previousFocus.current?.focus?.({ preventScroll: true });
        }
        setReminder(next);
      },
      canShow: () => !document.hidden && !document.querySelector('dialog[open], [aria-modal="true"]'),
      isInteracting: () => toastRef.current?.contains(document.activeElement) ||
        (window.matchMedia('(hover: hover)').matches && toastRef.current?.matches(':hover'))
    });
    return () => controls.current.stop();
  }, [toastRef]);

  return { reminder, controls, previousFocus };
}
