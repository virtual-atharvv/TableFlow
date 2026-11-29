import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const MAX_GUEST_MENU_JS_GZ_BYTES = 150 * 1024; // 153,600 B (§14 budget)
const nextDir = path.resolve(import.meta.dirname, '../apps/guest/.next');
const manifestPath = path.join(nextDir, 'app-build-manifest.json');

if (!fs.existsSync(manifestPath)) {
  console.error(`Missing Next.js app-build-manifest.json at ${manifestPath}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const routeChunks = manifest.pages?.['/t/[tableCode]/page'];
if (!Array.isArray(routeChunks) || routeChunks.length === 0) {
  console.error('Missing /t/[tableCode]/page entry in app-build-manifest.json');
  process.exit(1);
}

let totalRaw = 0;
let totalGz = 0;
for (const rel of routeChunks) {
  if (!rel.endsWith('.js')) {
    continue;
  }
  const fullPath = path.join(nextDir, rel);
  const buf = fs.readFileSync(fullPath);
  const gz = gzipSync(buf, { level: 9 }).byteLength;
  totalRaw += buf.byteLength;
  totalGz += gz;
  console.log(`${String(buf.byteLength).padStart(8)} raw  ${String(gz).padStart(8)} gz  ${rel}`);
}

console.log(
  `TOTAL /t/[tableCode]/page JS: ${totalRaw} raw bytes, ${totalGz} gz bytes (budget <= ${MAX_GUEST_MENU_JS_GZ_BYTES} gz bytes)`,
);

if (totalGz > MAX_GUEST_MENU_JS_GZ_BYTES) {
  console.error(
    `BUNDLE BUDGET EXCEEDED: ${totalGz} gz bytes > ${MAX_GUEST_MENU_JS_GZ_BYTES} gz bytes (150 KB)`,
  );
  process.exit(1);
}
