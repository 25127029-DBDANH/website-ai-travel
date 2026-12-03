import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { VEHICLE_CHANGE } from '../components/landing/dayRouteMapLogic.js';
import { saveUserTileProvider } from '../lib/mapTiles.js';
import {
  clearDeviceData,
  defaults,
  normalize,
  PREFERENCE_GROUP_DEFAULTS,
  readPreferences,
  writePreferences
} from '../lib/preferences.js';

const Context = createContext(null);
export const usePreferences = () => useContext(Context);

export function PreferencesProvider({ children }) {
  const [prefs, setPrefs] = useState(readPreferences);
  const current = useRef(prefs);

  function replace(next) {
    current.current = next;
    setPrefs(next);
  }

  function update(patch) {
    if (!patch || typeof patch !== 'object') return;
    if (Object.keys(patch).length === 0) return;
    const next = normalize({ ...current.current, ...patch });
    writePreferences(next);
    if ('mapTileProvider' in patch) {
      saveUserTileProvider(next.mapTileProvider);
    }
    replace(next);
  }

  function resetGroup(groupId) {
    const groupDefaults = PREFERENCE_GROUP_DEFAULTS[groupId];
    if (!groupDefaults) return;
    update(groupDefaults);
  }

  function clear() {
    const success = clearDeviceData();
    saveUserTileProvider('auto');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(VEHICLE_CHANGE, { detail: 'scooter' }));
    }
    replace({ ...defaults });
    return success;
  }

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--landing-bg-opacity', String(prefs.landingBgOpacity / 100));
    root.style.setProperty('--landing-bg-blur', prefs.landingBgBlur + 'px');
    root.style.setProperty('--landing-bg-scale', prefs.landingBgBlur ? '1.06' : '1');
    saveUserTileProvider(prefs.mapTileProvider);
  }, [prefs]);

  return (
    <Context.Provider value={{ prefs, update, resetGroup, clear }}>
      {children}
    </Context.Provider>
  );
}
