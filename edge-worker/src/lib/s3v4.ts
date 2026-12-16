/**
 * Zero-dependency AWS Signature Version 4 Presigner for Cloudflare R2.
 * Runs natively on Web Crypto (`crypto.subtle`) in <1ms inside Cloudflare Workers.
 */

import { bytesToHex, hmacSha256Raw, sha256Hex } from './crypto';

export interface R2PresignOptions {
  accountId: string;
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
  objectKey: string;
  method: 'PUT' | 'GET';
  expiresInSec?: number;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeObjectPath(bucket: string, key: string): string {
  const cleanKey = key.replace(/^\/+/, '');
  const segments = [bucket, ...cleanKey.split('/')].map(encodeRfc3986);
  return `/${segments.join('/')}`;
}

export async function createR2PresignedUrl(opts: R2PresignOptions): Promise<string> {
  const accountId = String(opts.accountId || '').trim();
  const bucketName = String(opts.bucketName || '').trim();
  const accessKeyId = String(opts.accessKeyId || '').trim();
  const secretAccessKey = String(opts.secretAccessKey || '').trim();

  if (!accountId || !bucketName || !accessKeyId || !secretAccessKey) {
    throw new Error('Missing Cloudflare R2 S3 credentials (accountId/bucket/keys).');
  }

  const expires = Math.min(86400, Math.max(60, Math.floor(opts.expiresInSec ?? 900)));
  const region = 'auto';
  const service = 's3';
  const host = `${accountId}.r2.cloudflarestorage.com`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''); // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8); // YYYYMMDD
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const canonicalUri = encodeObjectPath(bucketName, opts.objectKey);

  // Sign ONLY `host` so iOS WKWebView never triggers SignatureDoesNotMatch if it alters Content-Type
  const queryEntries: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expires)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  queryEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const canonicalQuery = queryEntries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const canonicalHeaders = `host:${host}\n`;
  const signedHeaders = 'host';
  const payloadHash = 'UNSIGNED-PAYLOAD';

  const canonicalRequest = [
    opts.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = await hmacSha256Raw(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256Raw(kDate, region);
  const kService = await hmacSha256Raw(kRegion, service);
  const kSigning = await hmacSha256Raw(kService, 'aws4_request');
  const signature = bytesToHex(await hmacSha256Raw(kSigning, stringToSign));

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
