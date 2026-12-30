import { detectPlatform } from './externalApps.js';

export const IN_APP_PATTERNS = [
  { id: 'zalo', name: 'Zalo', re: /\bZalo\b/i },
  { id: 'messenger', name: 'Messenger', re: /\b(?:Messenger|FB_IAB\/MESSENGER|Orca-Android)\b/i },
  { id: 'facebook', name: 'Facebook', re: /\b(?:FBAN|FBAV|FB_IAB)\b/i },
  { id: 'instagram', name: 'Instagram', re: /\bInstagram\b/i },
  { id: 'tiktok', name: 'TikTok', re: /\b(?:TikTok|BytedanceWebview|musical_ly)\b/i },
  { id: 'line', name: 'LINE', re: /\bLine\//i },
  { id: 'wechat', name: 'WeChat', re: /\bMicroMessenger\b/i },
  { id: 'kakaotalk', name: 'KakaoTalk', re: /\bKAKAOTALK\b/i },
  { id: 'threads', name: 'Threads', re: /\bBarcelona\b/i }
];

/**
 * Detect embedded in-app browsers (Zalo, Messenger, Facebook, Instagram, TikTok, etc.)
 * and Android WebViews (`; wv)`) where Google OAuth popups and native print are blocked.
 */
export function detectInAppBrowser({
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0
} = {}) {
  const ua = typeof userAgent === 'string' ? userAgent.trim() : '';
  const platform = detectPlatform(ua, maxTouchPoints);
  const recommendedBrowser = platform === 'ios' || platform === 'mac' ? 'Safari' : 'Chrome';

  for (const entry of IN_APP_PATTERNS) {
    if (entry.re.test(ua)) {
      return {
        isInApp: true,
        reason: 'in_app_browser',
        appId: entry.id,
        appName: entry.name,
        platform,
        recommendedBrowser
      };
    }
  }

  if (/;\s*wv\)/i.test(ua) && /android/i.test(ua)) {
    return {
      isInApp: true,
      reason: 'android_webview',
      appId: 'webview',
      appName: '',
      platform,
      recommendedBrowser: 'Chrome'
    };
  }

  return {
    isInApp: false,
    reason: null,
    appId: null,
    appName: '',
    platform,
    recommendedBrowser
  };
}
