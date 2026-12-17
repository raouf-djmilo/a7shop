/**
 * Smart Code Splitter for Bulk Gift Cards / Subscriptions / License Keys
 * Supports:
 * 1. `auto`: Auto-detects `[code]`/`(code)` wrappers, first-example template extraction,
 *    newlines, commas, semicolons, or pipes (`|`).
 * 2. `template`: Uses the first code (or sample inside `[...]`) to build a segment pattern
 *    (e.g. `XXXXX-XXXXX-XXXXX-XXXXX-XXXXX` -> `[A-Za-z0-9]{5}-...`) and extracts every
 *    matching code across arbitrary pasted text blocks.
 * 3. `brackets`: Extracts every token wrapped in `[...]`, `(...)`, or `{...}`.
 * 4. `lines`: Splits cleanly by newline (`\n`).
 * 5. `comma`: Splits by `,`, `;`, or `|`.
 */

export type CodeSplitMode = 'auto' | 'lines' | 'comma' | 'brackets' | 'template';

export interface ParsedCodesResult {
  codes: string[];
  duplicatesRemoved: number;
  methodUsed: string;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPatternFromExample(example: string): RegExp | null {
  const trimmed = example.trim();
  if (!trimmed || trimmed.length < 4 || trimmed.length > 128) return null;

  // Split by non-alphanumeric separators (`-`, `_`, `:`, `.`) to preserve structure like 5-5-5-5-5
  const parts = trimmed.split(/([-_:.]+)/);
  let pattern = '';
  let hasAlphaNum = false;

  for (const part of parts) {
    if (!part) continue;
    if (/^[-_:.]+$/.test(part)) {
      pattern += escapeRegex(part);
    } else if (/^\d+$/.test(part)) {
      hasAlphaNum = true;
      pattern += `[0-9]{${part.length}}`;
    } else if (/^[A-Za-z0-9]+$/.test(part)) {
      hasAlphaNum = true;
      pattern += `[A-Za-z0-9]{${part.length}}`;
    } else {
      return null;
    }
  }

  if (!hasAlphaNum) return null;
  return new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, 'g');
}

function dedupeCodes(rawList: string[]): { codes: string[]; duplicatesRemoved: number } {
  const seen = new Set<string>();
  const codes: string[] = [];
  let duplicatesRemoved = 0;

  for (const item of rawList) {
    const clean = item.trim();
    if (!clean || clean.length > 2048) continue;
    if (seen.has(clean)) {
      duplicatesRemoved++;
      continue;
    }
    seen.add(clean);
    codes.push(clean);
  }
  return { codes, duplicatesRemoved };
}

export function parseSmartCodes(
  rawText: string,
  mode: CodeSplitMode = 'auto',
  sampleExample = ''
): ParsedCodesResult {
  const text = rawText.trim();
  if (!text) return { codes: [], duplicatesRemoved: 0, methodUsed: 'empty' };

  const extractWrapped = (input: string): string[] => {
    const matches: string[] = [];
    const rx = /(?:\[([^\[\]\r\n]+)\]|\(([^()\r\n]+)\)|\{([^{}\r\n]+)\})/g;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(input)) !== null) {
      const val = (m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (val) matches.push(val);
    }
    return matches;
  };

  if (mode === 'template') {
    const firstBracket = extractWrapped(text)[0];
    const seed = sampleExample.trim() || firstBracket || text.split(/\s+/)[0] || '';
    const rx = buildPatternFromExample(seed);
    if (rx) {
      const found = text.match(rx) || [];
      if (found.length > 0) {
        const res = dedupeCodes(found);
        return { ...res, methodUsed: `Pattern (${seed})` };
      }
    }
  }

  if (mode === 'brackets') {
    const wrapped = extractWrapped(text);
    const res = dedupeCodes(wrapped);
    return { ...res, methodUsed: 'Brackets' };
  }

  if (mode === 'comma') {
    const parts = text.split(/[,;|\r\n]+/);
    const res = dedupeCodes(parts);
    return { ...res, methodUsed: 'Comma / Pipe' };
  }

  if (mode === 'lines') {
    const parts = text.split(/\r?\n/);
    const res = dedupeCodes(parts);
    return { ...res, methodUsed: 'Line by Line' };
  }

  // Auto mode
  const wrapped = extractWrapped(text);
  if (wrapped.length >= 2) {
    const res = dedupeCodes(wrapped);
    return { ...res, methodUsed: 'Brackets' };
  }

  // Single bracketed example at the top (`[ABCDE-12345-...] ...list...`) -> infer pattern!
  if (wrapped.length === 1) {
    const cleanText = text.replace(/[\[\]()\{\}]/g, ' ');
    const rx = buildPatternFromExample(wrapped[0]);
    if (rx) {
      const found = cleanText.match(rx) || [];
      if (found.length > 0) {
        const res = dedupeCodes(found);
        return { ...res, methodUsed: `Example [${wrapped[0]}]` };
      }
    }
  }

  if (sampleExample.trim()) {
    const rx = buildPatternFromExample(sampleExample.trim());
    if (rx) {
      const found = text.match(rx) || [];
      if (found.length > 0) {
        const res = dedupeCodes(found);
        return { ...res, methodUsed: 'Pattern Match' };
      }
    }
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1 && /[,;|]/.test(lines[0])) {
    const res = dedupeCodes(lines[0].split(/[,;|]+/));
    return { ...res, methodUsed: 'Delimiter' };
  }

  // If user pasted many space-separated tokens on 1-2 lines (e.g. "CODE1 CODE2 CODE3...")
  if (lines.length <= 2) {
    const spaceTokens = text.split(/\s+/).filter(Boolean);
    if (spaceTokens.length >= 3) {
      const res = dedupeCodes(spaceTokens);
      return { ...res, methodUsed: 'Whitespace Split' };
    }
  }

  const res = dedupeCodes(lines);
  return { ...res, methodUsed: 'Line by Line' };
}
