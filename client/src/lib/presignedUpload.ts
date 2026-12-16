/**
 * iOS WKWebView-safe Cloudflare Edge Worker / R2 Uploader (`XMLHttpRequest`).
 *
 * - Files <= 50MB: materialized into an in-memory `Blob` and uploaded via single-shot
 *   `PUT /upload/direct?...` on `a7shop-edge-worker` (avoids iOS WKWebView dropping the
 *   temporary Files app handle after `ipaInspector.ts` reads it, and bypasses raw
 *   `*.r2.cloudflarestorage.com` preflight/network blocks).
 * - Files > 50MB (up to 2GB): automatically streams in 25MB chunks via R2 native
 *   Multipart Upload (`/upload/multipart/start` -> `/part` -> `/complete`) so we never
 *   exceed Cloudflare Workers' 100MB single-request body limit.
 */

const SINGLE_UPLOAD_MAX_BYTES = 50 * 1024 * 1024; // 50 MB
const MULTIPART_CHUNK_BYTES = 25 * 1024 * 1024; // 25 MB (R2 min part size is 5 MB)

function extractHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 48);
  }
}

function extractErrorSnippet(responseText: string): string {
  if (!responseText) return 'Empty response';
  try {
    const parsed = JSON.parse(responseText) as { error?: string; message?: string };
    if (parsed.error || parsed.message) return String(parsed.error || parsed.message);
  } catch {
    // Not JSON — check S3 XML or plain text
  }
  const codeMatch = responseText.match(/<Code>([^<]+)<\/Code>/i);
  const msgMatch = responseText.match(/<Message>([^<]+)<\/Message>/i);
  if (codeMatch || msgMatch) {
    return [codeMatch?.[1], msgMatch?.[1]].filter(Boolean).join(' — ');
  }
  return responseText.replace(/\s+/g, ' ').trim().slice(0, 140);
}

function xhrSend(params: {
  method: 'PUT' | 'POST';
  url: string;
  body?: Blob | string | null;
  contentType?: string;
  timeoutMs?: number;
  onProgress?: (loaded: number, total: number) => void;
}): Promise<{ status: number; responseText: string }> {
  const host = extractHost(params.url);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(params.method, params.url, true);
    xhr.timeout = params.timeoutMs ?? 5 * 60 * 1000;
    if (params.contentType) {
      xhr.setRequestHeader('Content-Type', params.contentType);
    }

    if (params.onProgress) {
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          params.onProgress?.(ev.loaded, ev.total);
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ status: xhr.status, responseText: xhr.responseText });
        return;
      }
      if (xhr.status === 0) {
        reject(new Error(`Upload blocked (CORS/Network) to ${host}`));
        return;
      }
      const detail = extractErrorSnippet(xhr.responseText || xhr.statusText);
      reject(new Error(`Upload HTTP ${xhr.status} (${host}): ${detail}`));
    };

    xhr.onerror = () => reject(new Error(`Upload blocked (CORS/Network) to ${host}`));
    xhr.onabort = () => reject(new Error(`Upload aborted to ${host}`));
    xhr.ontimeout = () => reject(new Error(`Upload timed out to ${host}`));

    xhr.send(params.body ?? null);
  });
}

export async function uploadFileToPresignedUrl(
  url: string,
  file: File,
  options?: {
    contentType?: string;
    onProgress?: (percent: number) => void;
    timeoutMs?: number;
  }
): Promise<void> {
  if (!url || url.includes('r2-presigned.a7shop.dev')) {
    options?.onProgress?.(100);
    return;
  }

  const resolvedType = options?.contentType || 'application/octet-stream';
  const isEdgeDirectUpload = url.includes('/upload/direct?');

  // Large files (> 50MB) use native R2 Multipart Upload in 25MB chunks via Edge Worker
  if (isEdgeDirectUpload && file.size > SINGLE_UPLOAD_MAX_BYTES) {
    const startUrl = url.replace('/upload/direct?', '/upload/multipart/start?');
    const startRes = await xhrSend({
      method: 'POST',
      url: startUrl,
      contentType: resolvedType,
      timeoutMs: 30_000,
    });
    const { uploadId } = JSON.parse(startRes.responseText) as { uploadId: string };
    if (!uploadId) {
      throw new Error('Could not initialize multipart upload on edge server.');
    }

    const totalSize = file.size;
    const totalParts = Math.ceil(totalSize / MULTIPART_CHUNK_BYTES);
    const completedParts: Array<{ partNumber: number; etag: string }> = [];

    for (let partIndex = 0; partIndex < totalParts; partIndex++) {
      const partNumber = partIndex + 1;
      const start = partIndex * MULTIPART_CHUNK_BYTES;
      const end = Math.min(totalSize, start + MULTIPART_CHUNK_BYTES);
      const slice = file.slice(start, end);
      const buf = await slice.arrayBuffer();
      const chunkBlob = new Blob([buf], { type: resolvedType });

      const partUrl =
        url.replace('/upload/direct?', '/upload/multipart/part?') +
        `&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`;

      const partRes = await xhrSend({
        method: 'PUT',
        url: partUrl,
        body: chunkBlob,
        contentType: resolvedType,
        timeoutMs: options?.timeoutMs ?? 5 * 60 * 1000,
        onProgress: (loaded) => {
          const uploadedSoFar = start + loaded;
          const pct = Math.min(99, Math.max(1, Math.round((uploadedSoFar / totalSize) * 100)));
          options?.onProgress?.(pct);
        },
      });

      const parsedPart = JSON.parse(partRes.responseText) as {
        partNumber: number;
        etag: string;
      };
      completedParts.push({ partNumber: parsedPart.partNumber, etag: parsedPart.etag });
    }

    const completeUrl =
      url.replace('/upload/direct?', '/upload/multipart/complete?') +
      `&uploadId=${encodeURIComponent(uploadId)}`;

    await xhrSend({
      method: 'POST',
      url: completeUrl,
      body: JSON.stringify({ parts: completedParts }),
      contentType: 'application/json',
      timeoutMs: 60_000,
    });

    options?.onProgress?.(100);
    return;
  }

  // Standard files (<= 50MB): materialize into Blob so iOS WKWebView keeps the payload alive
  let payload: Blob | File = file;
  if (file.size <= SINGLE_UPLOAD_MAX_BYTES) {
    try {
      const buf = await file.arrayBuffer();
      payload = new Blob([buf], { type: resolvedType });
    } catch {
      throw new Error(
        `Could not read "${file.name}" from iOS Files. Please select the file again.`
      );
    }
  }

  await xhrSend({
    method: 'PUT',
    url,
    body: payload,
    contentType: resolvedType,
    timeoutMs: options?.timeoutMs ?? 5 * 60 * 1000,
    onProgress: (loaded, total) => {
      const pct = Math.min(99, Math.max(1, Math.round((loaded / total) * 100)));
      options?.onProgress?.(pct);
    },
  });

  options?.onProgress?.(100);
}
