# A7 Pass (`A7SHOP`) — Master Context for Google AI Studio & Antigravity

Use this file as **System Instructions** or attach it at the start of any **Google AI Studio** session when working on `github.com/raouf-djmilo/a7shop`.

---

## 1. Live Production Architecture

| Layer | Folder | Hosting / Runtime | Live Endpoint |
| --- | --- | --- | --- |
| **Telegram Mini App UI** | `client/` | React 19 + Vite 6 + Tailwind v4 + Motion (`tgcloud` static) | `https://app9236479976.tgcloud.ai/` |
| **Telegram Bot + SQLite API** | `tgcloud/` | `@tgcloud/cli` Serverless V8 + SQLite (`schema.js`) | Telegram `@A7Pass_bot` (`TGCLOUD_TOKEN`) |
| **Edge Proxy + R2 Storage** | `edge-worker/` | Cloudflare Workers (Hono + R2 `a7shop-ipas`) | `https://a7shop-edge-worker.a7flowdzd.workers.dev` |
| **On-Device Free Engine** | `a7store/` | Python 3 inside iOS `a-Shell mini` (`v1.5.6`) | `GET /free/a7store.tar.gz` (hosted in R2) |
| **Cloud iOS Signer & Patcher** | `signing-engine/` | Rust (`axum`) + `zsign` + `ar`/`tar` on Render Docker | `https://a7shop-signing-engine.onrender.com` |

---

## 2. Database Schema (`tgcloud/schema.js`)
Tables (SQLite with `PRAGMA foreign_keys = OFF`):
- `users` — Telegram users, roles (`customer` | `admin`), iOS UDID/model/version, cert status, referral points.
- `products` — Store catalog (`price_stars >= 0`, categories, `fulfillment_type`: `local_stock` | `supplier_api` | `ios_cert_queue` | `digital_asset`, JSON `metadata`).
- `inventory` — FIFO stock pool of gift/license codes (`key_hash` SHA-256 unique).
- `orders` — Checkout ledger (`telegram_stars` | `paypal` | `free_claim`, `amount >= 0`, `delivered_payload`).
- `signing_jobs` — Cloud OTA signing pipeline (`vault` | `byoc` | `managed_*`).
- `user_certificates` — Encrypted Cert Vault (`.p12` + `.mobileprovision` in R2, AES-GCM encrypted password).
- `cert_suppliers`, `cert_orders`, `repo_apps`, `referrals`, `promo_codes`, `promo_redemptions`.
- `patcher_platforms`, `patcher_tweaks` — Modular App Patcher Studio (7 platforms: YouTube, YouTube Music, Spotify, Instagram, Facebook, TikTok, Snapchat + `.dylib`/`.deb` tweaks).

---

## 3. Hard Platform Rules (MUST NEVER VIOLATE)

1. **`tgcloud/` V8 Isolate Constraints**:
   - **NEVER** use `.references()` or `foreignKey()` in `tgcloud/schema.js` (throws on deploy).
   - **NEVER** delete columns/tables directly from `tgcloud/schema.js` (only add new tables/columns or `.deprecated()`).
   - **NEVER** use `setTimeout` inside `tgcloud/` modules.
   - Always include `.js` extension on all relative imports inside `tgcloud/`.
2. **Cloudflare Worker & `a-Shell mini` Constraints**:
   - Every Python `urllib` request to `*.workers.dev` MUST send Safari iOS `User-Agent` + `Accept: */*` (default `Python-urllib` gets blocked `403` by Cloudflare WAF).
   - **NEVER** put `?`, `&`, or `=` unquoted in commands sent to `a-Shell mini` (`ios_system` treats `?` as a filename wildcard and exits with `status 1`). Use clean path routes like `/free/boot/:token` and `/free/setup/:token`.
   - **NEVER** start an infinite interactive loop (`serve()`) inside Shortcuts `Execute Long Command` — always exit cleanly (`0`) in <1s for setup handoffs or when tasks complete, otherwise `a-Shell mini` locks permanently with `"Another long command is already running"`.
   - R2 uploads use `wrangler r2 object put ... --remote` (always pass `--remote`).
   - `streamR2IpaWithRange` MUST return `200` on normal `GET`/`HEAD` and `206` ONLY when `Range` header is present.
3. **iOS Security Honesty**:
   - Non-jailbroken iOS (`AMFI + FairPlay`) never permits modifying App Store binaries in-place.
   - Real deep patching on Free accounts works via **`LiveContainer` (`house_arrest` AFC)** in `a7store/baristore/lcpatcher.py`:
     - `/Documents/Applications/<App>.app/` (`Info.plist`, `LCAppInfo.plist`, `LCAppIconLight.png`, `LCAppIconDark.png`, `.bundle` resources)
     - `/Documents/Tweaks/a7pass-<slug>/` (`.dylib` & `.framework` extracted via pure-Python `ar` + `tarfile`)
     - `LCAppInfo.plist` keys: `LCTweakFolder`, `dontInjectTweakLoader: False`, `dontLoadTweakLoader: False`.
4. **UI Design Standard (`client/`)**:
   - Clean Apple Liquid Glass aesthetic, `#007AFF` primary blue, centered `.liquid-glass-modal` sheets.
   - **NO neon glows, NO neon badges, NO cluttered text blocks**.
   - Keep `client/src/data/platformIcons.json` lazy-loaded via dynamic `import()`.

---

## 4. Hybrid Workflow: Antigravity (PC) ↔ Google AI Studio (Mobile / Web)

### Working on Mobile / Web (AI Studio + GitHub)
1. Open **`https://aistudio.google.com/`**, load this file (`AI_STUDIO_CONTEXT.md`) + optionally `dist-context/a7shop-aistudio-bundle.md` (generated via `npm run pack:aistudio`).
2. Edit code directly in GitHub Web, **GitHub Codespaces** (pre-configured in `.devcontainer/devcontainer.json`), or AI Studio GitHub sync.
3. Push commits to `main` on `github.com/raouf-djmilo/a7shop`:
   - **GitHub Actions (`.github/workflows/deploy.yml`)** automatically verifies (`tsc`, `vite build`, `py_compile`) AND deploys:
     - `a7store/` → Cloudflare R2 (`free/a7store.tar.gz`)
     - `edge-worker/` → Cloudflare Workers (`wrangler deploy`)
     - `client/` + `tgcloud/` → `tgcloud push --force` + `tgcloud migrate --yes`
   - **Render** automatically rebuilds & deploys `signing-engine/`!

### Returning to PC (Antigravity)
1. Tell Antigravity: **`git pull origin main`** to sync every change made on mobile/AI Studio.
2. Run `npm run pack:aistudio` anytime before leaving your PC to refresh your AI Studio snapshot bundle.

### Required GitHub Repository Secrets (1-Time Setup in GitHub → Settings → Secrets → Actions)
- `CLOUDFLARE_API_TOKEN` — Cloudflare API token with **Workers Scripts: Edit** + **Workers R2 Storage: Edit**
- `CLOUDFLARE_ACCOUNT_ID` — Your Cloudflare Account ID
- `TGCLOUD_TOKEN` — Your **`tgcloud` Serverless CLI Access Token** (format **`app9236479976:<secret>`**, from `@BotFather → your bot → Serverless → CLI Access → Access token`, NOT the regular Bot API token)
