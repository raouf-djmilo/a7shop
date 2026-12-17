/**
 * Apple iOS `.mobileconfig` UDID Capture XML Builder, CMS/Plist Parser,
 * and Lightweight Apple Liquid Glass OTA Redirect HTML Templates.
 */

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Build a valid Apple Profile Service `.mobileconfig` XML payload
 * that prompts iOS Settings to POST device UDID, PRODUCT, and VERSION to `callbackUrl`.
 */
export function buildUdidMobileConfig(callbackUrl: string, uid: string): string {
  const payloadUuid = crypto.randomUUID().toUpperCase();
  const safeCallback = escapeXml(callbackUrl);
  const safeChallenge = escapeXml(`a7shop-udid-${uid}`);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <dict>
    <key>URL</key>
    <string>${safeCallback}</string>
    <key>Challenge</key>
    <string>${safeChallenge}</string>
    <key>DeviceAttributes</key>
    <array>
      <string>UDID</string>
      <string>PRODUCT</string>
      <string>VERSION</string>
      <string>SERIAL</string>
    </array>
  </dict>
  <key>PayloadOrganization</key>
  <string>A7SHOP iOS Developer Utility</string>
  <key>PayloadDisplayName</key>
  <string>A7SHOP UDID Verification</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
  <key>PayloadUUID</key>
  <string>${payloadUuid}</string>
  <key>PayloadIdentifier</key>
  <string>com.a7shop.profile.udid.${payloadUuid}</string>
  <key>PayloadDescription</key>
  <string>Safely reads your iPhone UDID to bind your A7SHOP Developer Signing Certificate. No settings are modified and this profile auto-removes immediately.</string>
  <key>PayloadType</key>
  <string>Profile Service</string>
</dict>
</plist>
`;
}

/**
 * Build a clean Apple WebClip `.mobileconfig` profile (works on all iOS versions
 * without any developer certificate or 7-day refresh).
 */
export function buildWebClipMobileConfig(opts: {
  label: string;
  url: string;
  identifier?: string;
}): string {
  const rootUuid = crypto.randomUUID().toUpperCase();
  const clipUuid = crypto.randomUUID().toUpperCase();
  const safeLabel = escapeXml(opts.label.slice(0, 40));
  const safeUrl = escapeXml(opts.url);
  const safeId = escapeXml(opts.identifier || 'com.a7shop.webclip.app');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>FullScreen</key>
      <true/>
      <key>IsRemovable</key>
      <true/>
      <key>Label</key>
      <string>${safeLabel}</string>
      <key>PayloadDescription</key>
      <string>Adds ${safeLabel} shortcut to your iPhone Home Screen.</string>
      <key>PayloadDisplayName</key>
      <string>${safeLabel}</string>
      <key>PayloadIdentifier</key>
      <string>${safeId}.${clipUuid}</string>
      <key>PayloadType</key>
      <string>com.apple.webClip.managed</string>
      <key>PayloadUUID</key>
      <string>${clipUuid}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>Precomposed</key>
      <true/>
      <key>URL</key>
      <string>${safeUrl}</string>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Installs the ${safeLabel} Home Screen shortcut (no certificate required).</string>
  <key>PayloadDisplayName</key>
  <string>${safeLabel}</string>
  <key>PayloadIdentifier</key>
  <string>${safeId}</string>
  <key>PayloadOrganization</key>
  <string>A7SHOP</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${rootUuid}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}

export interface ParsedDeviceAttributes {
  udid: string | null;
  product: string | null;
  deviceModel: string | null;
  version: string | null;
  serial: string | null;
}

const APPLE_MODEL_MAP: Record<string, string> = {
  'iPhone10,1': 'iPhone 8',
  'iPhone10,2': 'iPhone 8 Plus',
  'iPhone10,3': 'iPhone X',
  'iPhone10,4': 'iPhone 8',
  'iPhone10,5': 'iPhone 8 Plus',
  'iPhone10,6': 'iPhone X',
  'iPhone11,2': 'iPhone XS',
  'iPhone11,4': 'iPhone XS Max',
  'iPhone11,6': 'iPhone XS Max',
  'iPhone11,8': 'iPhone XR',
  'iPhone12,1': 'iPhone 11',
  'iPhone12,3': 'iPhone 11 Pro',
  'iPhone12,5': 'iPhone 11 Pro Max',
  'iPhone12,8': 'iPhone SE (2nd gen)',
  'iPhone13,1': 'iPhone 12 mini',
  'iPhone13,2': 'iPhone 12',
  'iPhone13,3': 'iPhone 12 Pro',
  'iPhone13,4': 'iPhone 12 Pro Max',
  'iPhone14,2': 'iPhone 13 Pro',
  'iPhone14,3': 'iPhone 13 Pro Max',
  'iPhone14,4': 'iPhone 13 mini',
  'iPhone14,5': 'iPhone 13',
  'iPhone14,6': 'iPhone SE (3rd gen)',
  'iPhone14,7': 'iPhone 14',
  'iPhone14,8': 'iPhone 14 Plus',
  'iPhone15,2': 'iPhone 14 Pro',
  'iPhone15,3': 'iPhone 14 Pro Max',
  'iPhone15,4': 'iPhone 15',
  'iPhone15,5': 'iPhone 15 Plus',
  'iPhone16,1': 'iPhone 15 Pro',
  'iPhone16,2': 'iPhone 15 Pro Max',
  'iPhone17,1': 'iPhone 16 Pro',
  'iPhone17,2': 'iPhone 16 Pro Max',
  'iPhone17,3': 'iPhone 16',
  'iPhone17,4': 'iPhone 16 Plus',
  'iPhone17,5': 'iPhone 16e',
  'iPhone18,1': 'iPhone 17 Pro',
  'iPhone18,2': 'iPhone 17 Pro Max',
  'iPhone18,3': 'iPhone 17',
  'iPhone18,4': 'iPhone 17 Air',
};

export function mapAppleProductToModel(product: string | null): string | null {
  if (!product) return null;
  return APPLE_MODEL_MAP[product] || product;
}

/**
 * Extract `<plist>...</plist>` from Apple's CMS/PKCS#7 DER-wrapped POST body
 * and parse UDID, PRODUCT, VERSION, and SERIAL attributes safely.
 */
export function extractAppleDeviceAttributes(rawBytes: ArrayBuffer): ParsedDeviceAttributes {
  const text = new TextDecoder('latin1').decode(rawBytes);
  const plistStart = text.indexOf('<?xml');
  const plistEnd = text.indexOf('</plist>');
  const xml =
    plistStart !== -1 && plistEnd !== -1
      ? text.slice(plistStart, plistEnd + '</plist>'.length)
      : text;

  const pick = (key: string): string | null => {
    const regex = new RegExp(`<key>\\s*${key}\\s*</key>\\s*<string>([^<]+)</string>`, 'i');
    const m = xml.match(regex);
    return m ? m[1].trim() : null;
  };

  const product = pick('PRODUCT');
  return {
    udid: pick('UDID'),
    product,
    deviceModel: mapAppleProductToModel(product),
    version: pick('VERSION'),
    serial: pick('SERIAL'),
  };
}

/**
 * Lightweight Apple-styled OTA install page triggering `itms-services://` in iOS Safari.
 */
export function buildOtaRedirectHtml(params: {
  jobUuid: string;
  manifestUrl: string;
  botUsername: string;
}): string {
  const itmsUrl = `itms-services://?action=download-manifest&url=${encodeURIComponent(
    params.manifestUrl
  )}`;
  const safeItms = escapeXml(itmsUrl);
  const safeJob = escapeXml(params.jobUuid.slice(0, 8));
  const safeBot = escapeXml(params.botUsername);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>A7SHOP — Install Signed iOS App</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif;
      background: radial-gradient(circle at 20% 10%, rgba(56,189,248,.22), transparent 55%),
                  radial-gradient(circle at 80% 80%, rgba(129,140,248,.2), transparent 55%), #050811;
      color: #f5f8ff;
    }
    .card {
      width: 100%; max-width: 390px; padding: 28px 24px; border-radius: 28px; text-align: center;
      background: rgba(20, 29, 48, 0.65); backdrop-filter: blur(24px) saturate(180%);
      -webkit-backdrop-filter: blur(24px) saturate(180%);
      border: 1px solid rgba(255,255,255,0.22);
      box-shadow: 0 24px 50px -16px rgba(0,0,0,0.7), inset 0 1px 0 rgba(255,255,255,0.4);
    }
    h1 { font-size: 20px; margin: 0 0 8px; letter-spacing: -0.02em; }
    p { font-size: 13.5px; color: rgba(215,228,255,0.72); line-height: 1.5; margin: 0 0 22px; }
    .btn {
      display: inline-block; width: 100%; box-sizing: border-box; padding: 14px 18px;
      border-radius: 999px; font-weight: 600; font-size: 15px; text-decoration: none;
      color: #04101d; background: linear-gradient(90deg, #7dd3fc, #38bdf8, #67e8f9);
      box-shadow: 0 10px 26px -8px rgba(56,189,248,0.8);
    }
    .sub { display: inline-block; margin-top: 14px; font-size: 12.5px; color: #7dd3fc; text-decoration: none; }
    .meta { margin-top: 18px; font-size: 11px; color: rgba(186,206,245,0.45); font-family: ui-monospace, monospace; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Ready to Install on iPhone</h1>
    <p>Tap below in <strong>iOS Safari</strong> to trigger Apple Over-The-Air installation. After tapping Install, return to your Home Screen to watch progress.</p>
    <a id="installBtn" class="btn" href="${safeItms}">Install Signed App</a>
    <a class="sub" href="https://t.me/${safeBot}">Return to A7 Pass in Telegram</a>
    <div class="meta">Build #${safeJob} • Auto-expires in 24h</div>
  </main>
  <script>
    setTimeout(function () {
      window.location.href = ${JSON.stringify(itmsUrl)};
    }, 350);
  </script>
</body>
</html>`;
}

/**
 * Apple Safari HTTPS bounce page for iOS custom URL schemes (`shortcuts://`, `clashmi://`,
 * `ashellmini://`, `sidestore://`). Telegram iOS WKWebView blocks non-HTTP(S) navigations
 * directly, so opening this HTTPS page via `Telegram.WebApp.openLink` hands off cleanly to Safari.
 */
export function buildBridgeLaunchHtml(params: {
  title: string;
  subtitle: string;
  buttonLabel: string;
  deepLink: string;
  botUsername: string;
  secondaryHref?: string;
  secondaryLabel?: string;
  hint?: string;
}): string {
  const safeTitle = escapeXml(params.title);
  const safeSub = escapeXml(params.subtitle);
  const safeBtn = escapeXml(params.buttonLabel);
  const safeHref = escapeXml(params.deepLink);
  const safeBot = escapeXml(params.botUsername);
  const safeHint = params.hint ? escapeXml(params.hint) : '';
  const secondaryBlock =
    params.secondaryHref && params.secondaryLabel
      ? `<a class="btn-sec" href="${escapeXml(params.secondaryHref)}">${escapeXml(params.secondaryLabel)}</a>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>A7 Pass — ${safeTitle}</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif;
      background: radial-gradient(circle at 20% 10%, rgba(56,189,248,.22), transparent 55%),
                  radial-gradient(circle at 80% 80%, rgba(16,185,129,.20), transparent 55%), #050811;
      color: #f5f8ff;
    }
    .card {
      width: 100%; max-width: 390px; padding: 28px 24px; border-radius: 28px; text-align: center;
      background: rgba(20, 29, 48, 0.72); backdrop-filter: blur(24px) saturate(180%);
      -webkit-backdrop-filter: blur(24px) saturate(180%);
      border: 1px solid rgba(255,255,255,0.22);
      box-shadow: 0 24px 50px -16px rgba(0,0,0,0.7), inset 0 1px 0 rgba(255,255,255,0.35);
    }
    h1 { font-size: 20px; margin: 0 0 8px; letter-spacing: -0.02em; }
    p { font-size: 13.5px; color: rgba(215,228,255,0.78); line-height: 1.5; margin: 0 0 20px; }
    .btn {
      display: block; width: 100%; box-sizing: border-box; padding: 14px 18px;
      border-radius: 999px; font-weight: 700; font-size: 15px; text-decoration: none;
      color: #04101d; background: linear-gradient(90deg, #34d399, #38bdf8);
      box-shadow: 0 10px 26px -8px rgba(56,189,248,0.75);
    }
    .btn-sec {
      display: block; width: 100%; box-sizing: border-box; margin-top: 10px; padding: 11px 16px;
      border-radius: 999px; font-weight: 600; font-size: 13px; text-decoration: none;
      color: #e2e8f0; background: rgba(255,255,255,0.09); border: 1px solid rgba(255,255,255,0.18);
    }
    .hint { margin-top: 14px; font-size: 11.5px; color: rgba(186,206,245,0.65); line-height: 1.45; }
    .sub { display: inline-block; margin-top: 14px; font-size: 12.5px; color: #7dd3fc; text-decoration: none; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${safeTitle}</h1>
    <p>${safeSub}</p>
    <a id="launchBtn" class="btn" href="${safeHref}">${safeBtn}</a>
    ${secondaryBlock}
    ${safeHint ? `<div class="hint">${safeHint}</div>` : ''}
    <a class="sub" href="https://t.me/${safeBot}">Return to A7 Pass in Telegram</a>
  </main>
  <script>
    setTimeout(function () {
      window.location.href = ${JSON.stringify(params.deepLink)};
    }, 80);
  </script>
</body>
</html>`;
}

/**
 * Confirmation HTML shown in iOS Safari after Apple Profile Service completes
 * `POST /udid/callback` -> `301` -> `/udid/complete`.
 * Auto-launches `https://t.me/<bot>?startapp=udid_<nonce>` and includes a 1-tap
 * button + `tg://resolve` fallback.
 */
export function buildUdidCompleteHtml(params: {
  nonce: string;
  udid: string;
  deviceModel: string | null;
  iosVersion: string | null;
  botUsername: string;
}): string {
  const safeUdid = escapeXml(params.udid);
  const safeModel = escapeXml(params.deviceModel || 'iPhone');
  const safeIos = params.iosVersion ? ` • iOS ${escapeXml(params.iosVersion.replace(/^iOS\s*/i, ''))}` : '';
  const startParam = `udid_${params.nonce}`;
  const httpsDeepLink = `https://t.me/${encodeURIComponent(params.botUsername)}?startapp=${encodeURIComponent(startParam)}`;
  const tgDeepLink = `tg://resolve?domain=${encodeURIComponent(params.botUsername)}&startapp=${encodeURIComponent(startParam)}`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>A7 Pass — Device Verified</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif;
      background: radial-gradient(circle at 30% 10%, rgba(52,211,153,.24), transparent 55%),
                  radial-gradient(circle at 80% 85%, rgba(56,189,248,.18), transparent 55%), #050811;
      color: #f5f8ff;
    }
    .card {
      width: 100%; max-width: 390px; padding: 28px 24px; border-radius: 28px; text-align: center;
      background: rgba(20, 29, 48, 0.68); backdrop-filter: blur(24px) saturate(180%);
      -webkit-backdrop-filter: blur(24px) saturate(180%);
      border: 1px solid rgba(255,255,255,0.24);
      box-shadow: 0 24px 50px -16px rgba(0,0,0,0.72), inset 0 1px 0 rgba(255,255,255,0.42);
    }
    .badge {
      display: inline-block; padding: 4px 12px; border-radius: 999px; margin-bottom: 12px;
      font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
      color: #34d399; background: rgba(52,211,153,0.16); border: 1px solid rgba(52,211,153,0.35);
    }
    h1 { font-size: 21px; margin: 0 0 6px; letter-spacing: -0.02em; }
    p { font-size: 13.5px; color: rgba(215,228,255,0.74); margin: 0 0 16px; line-height: 1.45; }
    code {
      display: block; padding: 12px; border-radius: 14px; margin-bottom: 20px;
      background: rgba(5, 8, 17, 0.72); border: 1px solid rgba(255,255,255,0.16);
      color: #7dd3fc; font-size: 11.5px; word-break: break-all; font-family: ui-monospace, monospace;
    }
    .btn {
      display: inline-block; width: 100%; box-sizing: border-box; padding: 14px 18px;
      border-radius: 999px; font-weight: 600; font-size: 15px; text-decoration: none;
      color: #04101d; background: linear-gradient(90deg, #6ee7b7, #34d399);
      box-shadow: 0 10px 26px -8px rgba(52,211,153,0.75);
    }
    .alt {
      display: inline-block; margin-top: 14px; font-size: 12.5px; color: #7dd3fc; text-decoration: none;
    }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Verified</span>
    <h1>${safeModel}${safeIos}</h1>
    <p>Your iPhone UDID was verified safely and is ready to sync inside A7 Pass.</p>
    <code>${safeUdid}</code>
    <a class="btn" href="${escapeXml(httpsDeepLink)}">Return to A7 Pass</a>
    <a class="alt" href="${escapeXml(tgDeepLink)}">Open directly in Telegram app</a>
  </main>
  <script>
    setTimeout(function () {
      window.location.href = ${JSON.stringify(httpsDeepLink)};
    }, 600);
  </script>
</body>
</html>`;
}
