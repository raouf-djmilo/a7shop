# Deploying A7SHOP Rust Signing Engine (`signing-engine/`)

The `signing-engine/` microservice compiles `a7shop-signing-engine` (Rust + Axum + Tokio + Cloudflare R2 streaming) alongside `zhlynn/zsign`, `openssl`, and Apple WWDR G3/G4/G6 intermediate certificates for live OCSP checks.

---

## 1. Required Environment Variables

| Variable | Value / Source |
|---|---|
| `HMAC_SECRET` | Exact 64-hex-char secret stored in `edge-worker` & `tgcloud` KV |
| `R2_ACCOUNT_ID` | `9d53bee504bc113989428ef1a74457f4` *(or pass `R2_ENDPOINT` directly)* |
| `R2_BUCKET` | `a7shop-ipas` |
| `R2_ACCESS_KEY_ID` | Cloudflare R2 API Token Access Key ID |
| `R2_SECRET_ACCESS_KEY` | Cloudflare R2 API Token Secret Access Key |
| `EDGE_PUBLIC_BASE_URL` | `https://a7shop-edge-worker.a7flowdzd.workers.dev` |
| `MAX_CONCURRENT_JOBS` | Optional (default `4` — bounded semaphore for predictable RAM) |
| `PORT` | Injected automatically by Google Cloud Run (default `8080`) |

---

## 2. Option A — Google Cloud Run ($0/Month Always-Free Optimized)

Configured specifically for **zero idle cost** and strict anti-surprise-bill guardrails (stays inside Google Cloud Run's Always-Free Tier — 2M requests, 180k vCPU-sec, 360k GiB-sec/month — for thousands of monthly signings):

```powershell
gcloud run deploy a7shop-signing-engine `
  --source ./signing-engine `
  --region us-central1 `
  --allow-unauthenticated `
  --memory 512Mi `
  --cpu 1 `
  --min-instances 0 `
  --max-instances 2 `
  --concurrency 4 `
  --cpu-throttling `
  --timeout 180 `
  --set-env-vars "HMAC_SECRET=<YOUR_HMAC>,R2_ACCOUNT_ID=9d53bee504bc113989428ef1a74457f4,R2_ACCESS_KEY_ID=<KEY>,R2_SECRET_ACCESS_KEY=<SECRET>,R2_BUCKET=a7shop-ipas,EDGE_PUBLIC_BASE_URL=https://a7shop-edge-worker.a7flowdzd.workers.dev,MAX_CONCURRENT_JOBS=4"
```

> `--allow-unauthenticated` only opens the Cloud Run IAM layer — every `/v1/*` route enforces constant-time **HMAC-SHA256** authentication (`X-A7-Timestamp` + `X-A7-Signature`) with a 300-second replay window.

Verify health:
```powershell
Invoke-RestMethod "https://<YOUR-CLOUD-RUN-URL>/health"
# Expected: { "ok": true, "service": "a7shop-signing-engine" }
```

---

## 3. Option B — Linux VPS with Docker

```bash
cp signing-engine/.env.example signing-engine/.env
# Fill secrets inside signing-engine/.env
docker build -t a7shop-signing-engine ./signing-engine
docker run -d --name a7shop-signer --restart unless-stopped \
  --env-file ./signing-engine/.env \
  -p 8080:8080 a7shop-signing-engine
```

---

## 4. Wire the Live Signing Engine into `tgcloud` KV

Run once in PowerShell from `A7SHOP/`:
```powershell
npx tgcloud run tasks/bootstrap_config "{signingEngineUrl:'https://<YOUR-CLOUD-RUN-URL>'}"
```
Expected output: `i bootstrap_config updated: [ 'signingEngineUrl' ]`.

### Optional: Green "Verified" Badge on `.mobileconfig` UDID Profiles
If you mount a valid domain SSL cert/key inside the Rust container (`PROFILE_CERT_PATH`, `PROFILE_KEY_PATH`, `PROFILE_CHAIN_PATH`), link it in Cloudflare Worker:
```powershell
"https://<YOUR-CLOUD-RUN-URL>/v1/profile/sign" | npx --prefix edge-worker wrangler secret put PROFILE_SIGNER_URL -c edge-worker/wrangler.toml
```

### Optional: Automated Certificate Provisioning (`CertProviderAdapter`)
Configure either a **Reseller API** or **App Store Connect `.p8` multi-account pool** via CLI:
```powershell
npx tgcloud run tasks/bootstrap_config "{certProviders:{active:'reseller',reseller:{baseUrl:'https://api.your-reseller.com',apiKey:'<KEY>'}}}"
```
