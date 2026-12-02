import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { defaults, clearDeviceData, normalize, readPreferences, writePreferences } from '../lib/preferences.js';
import { saveVehiclePreference, VEHICLE_CHANGE } from '../components/landing/dayRouteMapLogic.js';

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
    if (patch.defaultVehicle) {
      saveVehiclePreference(patch.defaultVehicle);
      return;
    }
    const next = { ...current.current, ...normalize({ ...current.current, ...patch }) };
    writePreferences(next);
    replace(next);
  }
  function clear() {
    const success = clearDeviceData();
    replace({ ...defaults, defaultVehicle: 'scooter' });
    return success;
  }
  useLayoutEffect(() => {
    const syncVehicle = event => replace({ ...current.current, defaultVehicle: event.detail });
    window.addEventListener(VEHICLE_CHANGE, syncVehicle);
    return () => window.removeEventListener(VEHICLE_CHANGE, syncVehicle);
  }, []);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.fontSize = prefs.fontSize;
    root.dataset.reducedMotion = prefs.reducedMotion;
    root.style.setProperty('--landing-bg-opacity', String(prefs.landingBgOpacity / 100));
    root.style.setProperty('--landing-bg-blur', prefs.landingBgBlur + 'px');
    root.style.setProperty('--landing-bg-scale', prefs.landingBgBlur ? '1.06' : '1');
  }, [prefs]);
  return <Context.Provider value={{ prefs, update, clear }}>{children}</Context.Provider>;
}
