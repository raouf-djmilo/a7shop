#!/usr/bin/env node
/**
 * Generates a clean, secret-free single-file codebase snapshot for Google AI Studio:
 *   npm run pack:aistudio -> dist-context/a7shop-aistudio-bundle.md
 *
 * Upload `dist-context/a7shop-aistudio-bundle.md` directly into Google AI Studio
 * whenever you switch from Antigravity (PC) to AI Studio (Web/Mobile).
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'dist-context');
const OUT_FILE = path.join(OUT_DIR, 'a7shop-aistudio-bundle.md');

const INCLUDED_FILES = [
  'AI_STUDIO_CONTEXT.md',
  'package.json',
  'tgcloud.jsonc',
  'tgcloud/schema.js',
  'tgcloud/lib/patcher-defaults.js',
  'tgcloud/endpoints/getPatcherCatalog.js',
  'tgcloud/endpoints/adminManagePatcher.js',
  'tgcloud/endpoints/buildPatchedApp.js',
  'edge-worker/wrangler.toml',
  'edge-worker/src/index.ts',
  'a7store/baristore/__init__.py',
  'a7store/baristore/daemon.py',
  'a7store/baristore/lcpatcher.py',
  'a7store/baristore/main.py',
  'signing-engine/Dockerfile',
  'signing-engine/src/main.rs',
  'signing-engine/src/signer.rs',
  'client/src/types/domain.ts',
  'client/src/lib/serverlessClient.ts',
  'client/src/components/AppPatcherStudio.tsx',
  'client/src/components/AdminPatcherPanel.tsx',
  'client/src/views/SignerView.tsx',
  'client/src/views/StoreView.tsx',
  'client/src/views/AdminView.tsx',
];

const LANG_BY_EXT = {
  '.ts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
  '.json': 'json',
  '.jsonc': 'jsonc',
  '.py': 'python',
  '.rs': 'rust',
  '.toml': 'toml',
  '.md': 'markdown',
  '.yml': 'yaml',
  '.yaml': 'yaml',
};

const parts = [
  `# A7 Pass (A7SHOP) — Google AI Studio Snapshot`,
  `Generated: ${new Date().toISOString()}`,
  `Repo: https://github.com/raouf-djmilo/a7shop`,
  '',
];

let includedCount = 0;
for (const rel of INCLUDED_FILES) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const content = fs.readFileSync(full, 'utf8');
  const ext = path.extname(rel).toLowerCase();
  const lang = LANG_BY_EXT[ext] || (path.basename(rel) === 'Dockerfile' ? 'dockerfile' : '');
  parts.push(`## FILE: \`${rel}\``);
  parts.push(`\`\`\`${lang}`);
  parts.push(content.trimEnd());
  parts.push('```');
  parts.push('');
  includedCount++;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const finalText = parts.join('\n');
fs.writeFileSync(OUT_FILE, finalText, 'utf8');

const kb = (Buffer.byteLength(finalText, 'utf8') / 1024).toFixed(1);
console.log(`Packed ${includedCount} files into ${path.relative(ROOT, OUT_FILE)} (${kb} KB)`);
