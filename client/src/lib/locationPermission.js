const REMINDER_DELAY = 30_000;
const DISPLAY_TIME = 20_000;
const SESSION_LIMIT = 3;
const COUNT_KEY = 'hcmc_location_reminders';
export const MUTE_KEY = 'hcmc_location_muted';

function read(host, storage, key) {
  try { return host[storage].getItem(key); } catch { return null; }
}

function write(host, storage, key, value) {
  try { host[storage].setItem(key, String(value)); } catch { /* Use the in-memory choice. */ }
}

export function settingsPlatform({ userAgent, maxTouchPoints }) {
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(userAgent)) return 'android';
  return 'desktop';
}

function shouldRemind(permission, count, stopped) {
  return !stopped && count < SESSION_LIMIT && (permission === 'prompt' || permission === 'denied');
}

function permissionAfterError(status, error) {
  return status?.state ?? (error.code === 1 || error.name === 'SecurityError' ? 'denied' : 'prompt');
}

export function startLocationReminders(host, { show, canShow, isInteracting }) {
  let count = Number(read(host, 'sessionStorage', COUNT_KEY));
  if (!Number.isInteger(count) || count < 0) count = 0;
  let stopped = false;
  let status;
  let permission = 'prompt';
  let visible = false;
  let reminderTimer;
  let hideTimer;
  let requestId = 0;

  function dismiss() {
    host.clearTimeout(hideTimer);
    if (visible) show(null);
    visible = false;
  }

  function stop() {
    stopped = true;
    requestId++;
    dismiss();
    host.clearTimeout(reminderTimer);
    host.removeEventListener('storage', syncMute);
    if (status) status.onchange = null;
  }

  function syncMute(event) {
    if (event.key === MUTE_KEY && event.newValue === '1') stop();
  }

  function mute() {
    write(host, 'localStorage', MUTE_KEY, 1);
    stop();
  }

  function hideWhenIdle() {
    if (isInteracting()) hideTimer = host.setTimeout(hideWhenIdle, 3000);
    else dismiss();
  }

  function schedule() {
    host.clearTimeout(reminderTimer);
    if (!shouldRemind(permission, count, stopped)) return;
    reminderTimer = host.setTimeout(() => {
      if (read(host, 'localStorage', MUTE_KEY) === '1') return stop();
      if (canShow() && !visible) {
        count++;
        write(host, 'sessionStorage', COUNT_KEY, count);
        visible = true;
        show(permission);
        hideTimer = host.setTimeout(hideWhenIdle, DISPLAY_TIME);
      }
      schedule();
    }, REMINDER_DELAY);
  }

  function update(next) {
    permission = next;
    if (next === 'granted') return stop();
    if (visible) show(next);
    schedule();
  }

  function request() {
    if (stopped) return;
    if (status?.state === 'denied') {
      host.clearTimeout(hideTimer);
      show('settings');
      return;
    }
    // Keep the current toast actionable if a user-initiated retry fails.
    // Some browsers leave an ignored native prompt pending without a callback.
    schedule();
    const id = ++requestId;
    function failed(error) {
      if (id === requestId) update(permissionAfterError(status, error));
    }
    try {
      host.navigator.geolocation.getCurrentPosition(
        () => { if (!stopped) stop(); },
        failed,
        { enableHighAccuracy: false, maximumAge: 60_000, timeout: 10_000 }
      );
    } catch (error) {
      failed(error);
    }
  }

  async function start() {
    if (!host.isSecureContext || !host.navigator.geolocation?.getCurrentPosition ||
        read(host, 'localStorage', MUTE_KEY) === '1') return;
    host.addEventListener('storage', syncMute);
    let result;
    try { result = await host.navigator.permissions?.query({ name: 'geolocation' }); }
    catch { /* Older browsers only report permission through the position callbacks. */ }
    if (stopped) return;
    status = result;
    if (status) status.onchange = () => update(status.state);
    if (status && status.state !== 'prompt') update(status.state);
    else request();
  }

  // Let React StrictMode clean up its first effect before asking the browser.
  Promise.resolve().then(() => { if (!stopped) return start(); });
  return { request, dismiss, mute, stop };
}
