export const GOOGLE_CLIENT_ID = (
  typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_GOOGLE_CLIENT_ID || '' : ''
).trim();
const CLIENT_ID = GOOGLE_CLIENT_ID;
const SCRIPT_ID = 'google-identity-services';

export const hasGoogleSignIn = Boolean(CLIENT_ID);

let scriptPromise = null;
let initialized = false;
const credentialHandlers = new Set();

export function loadGoogleScript({ requireOauth2 = false } = {}) {
  const hasNeededApi = () =>
    requireOauth2
      ? Boolean(globalThis.window?.google?.accounts?.oauth2?.initTokenClient)
      : Boolean(globalThis.window?.google?.accounts?.id);

  if (hasNeededApi()) return Promise.resolve(globalThis.window.google);
  if (scriptPromise) {
    return scriptPromise.then((google) => {
      if (requireOauth2 && !google?.accounts?.oauth2?.initTokenClient) {
        scriptPromise = null;
        throw new Error('GOOGLE_SCRIPT_FAILED');
      }
      return google;
    });
  }

  scriptPromise = new Promise((resolve, reject) => {
    const existing = globalThis.document?.getElementById?.(SCRIPT_ID);
    if (existing) {
      existing.remove();
    }
    const script = globalThis.document.createElement('script');
    script.id = SCRIPT_ID;
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      const google = globalThis.window?.google;
      if (requireOauth2 && !google?.accounts?.oauth2?.initTokenClient) {
        scriptPromise = null;
        script.remove();
        reject(new Error('GOOGLE_SCRIPT_FAILED'));
        return;
      }
      resolve(google);
    };
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error('GOOGLE_SCRIPT_FAILED'));
    };
    globalThis.document.head.appendChild(script);
  });
  return scriptPromise;
}

export async function ensureGoogleIdentity() {
  if (!hasGoogleSignIn) throw new Error('GOOGLE_NOT_CONFIGURED');

  const google = await loadGoogleScript();
  if (!google?.accounts?.id) throw new Error('GOOGLE_SCRIPT_FAILED');

  if (!initialized) {
    google.accounts.id.initialize({
      client_id: CLIENT_ID,
      auto_select: false,
      cancel_on_tap_outside: true,
      callback: (response) => {
        const handlers = [...credentialHandlers];
        const handler = handlers[handlers.length - 1];
        if (response?.credential) handler?.(response.credential);
      }
    });
    initialized = true;
  }
  return google;
}

// Nhiều nút Google có thể cùng tồn tại (modal đăng nhập + xác nhận xóa tài khoản);
// GIS chỉ nhận một callback nên nút mount sau cùng sẽ nhận credential.
export function registerCredentialHandler(handler) {
  credentialHandlers.add(handler);
  return () => credentialHandlers.delete(handler);
}
