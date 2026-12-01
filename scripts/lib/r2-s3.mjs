#!/usr/bin/env node
// Pure Node AWS SigV4 S3/Cloudflare R2 helper for PostgreSQL backup & restore scripts.
import crypto from 'node:crypto';
import fs from 'node:fs';

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function signRequest({ method, url, accessKey, secretKey, region = 'auto', body = Buffer.alloc(0), contentType }) {
  const parsed = new URL(url);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const headers = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) {
    headers['content-type'] = contentType;
  }

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');
  const queryParams = [...parsed.searchParams.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalRequest = [method, parsed.pathname, queryParams, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

async function main() {
  const [cmd, arg1, arg2] = process.argv.slice(2);
  const endpoint = (process.env.S3_ENDPOINT ?? '').replace(/\/+$/, '');
  const bucket = process.env.S3_BUCKET ?? '';
  const accessKey = process.env.S3_ACCESS_KEY ?? '';
  const secretKey = process.env.S3_SECRET_KEY ?? '';
  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new Error('S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY are required.');
  }

  if (cmd === 'put') {
    const body = fs.readFileSync(arg1);
    const key = arg2.replace(/^\/+/, '');
    const url = `${endpoint}/${bucket}/${key}`;
    const headers = signRequest({ method: 'PUT', url, accessKey, secretKey, body, contentType: 'application/octet-stream' });
    const res = await fetch(url, { method: 'PUT', headers, body });
    if (!res.ok) throw new Error(`S3 PUT ${key} failed: ${res.status} ${await res.text()}`);
    console.log(`Uploaded ${key} (${body.byteLength} bytes)`);
    return;
  }

  if (cmd === 'get') {
    const key = arg1.replace(/^\/+/, '');
    const url = `${endpoint}/${bucket}/${key}`;
    const headers = signRequest({ method: 'GET', url, accessKey, secretKey });
    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) throw new Error(`S3 GET ${key} failed: ${res.status} ${await res.text()}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(arg2, buf);
    console.log(`Downloaded ${key} -> ${arg2} (${buf.byteLength} bytes)`);
    return;
  }

  if (cmd === 'list') {
    const prefix = (arg1 ?? '').replace(/^\/+/, '');
    const url = `${endpoint}/${bucket}?list-type=2&prefix=${encodeURIComponent(prefix)}`;
    const headers = signRequest({ method: 'GET', url, accessKey, secretKey });
    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) throw new Error(`S3 LIST failed: ${res.status} ${await res.text()}`);
    const xml = await res.text();
    const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]).sort();
    for (const k of keys) console.log(k);
    return;
  }

  throw new Error('Usage: r2-s3.mjs <put <file> <key> | get <key> <file> | list [prefix]>');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
