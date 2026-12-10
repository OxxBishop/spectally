import { createHash } from 'node:crypto';

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'can',
  'could', 'do', 'does', 'done', 'each', 'for', 'from', 'get', 'has', 'have',
  'if', 'in', 'into', 'is', 'it', 'its', 'may', 'must', 'no', 'not', 'of',
  'on', 'only', 'or', 'our', 'per', 'shall', 'should', 'so', 'some', 'such',
  'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this',
  'to', 'under', 'up', 'use', 'using', 'via', 'was', 'we', 'were', 'what',
  'when', 'where', 'which', 'while', 'who', 'will', 'with', 'without', 'would',
  'all', 'any', 'also', 'allow', 'able', 'need', 'needs', 'support', 'system',
  'user', 'users', 'feature', 'page', 'ticket', 'issue', 'epic', 'spec', 'prd'
]);

// Case-sensitive with explicit '-' or '_' separator so prose like "Contact us 24 hours" or "spec 2" never matches.
const EXPLICIT_REQ_ID_RE = /\b((?:REQ|FR|NFR|AC|US|SPEC)[-_]\d+(?:\.\d+)?)\b/g;
const JIRA_KEY_RE = /\b([A-Z][A-Z0-9_]{1,15}-\d+)\b/g;
const STRICT_JIRA_KEY_RE = /^[A-Z][A-Z0-9_]{1,15}-\d+$/;
const URL_RE = /https?:\/\/[^\s<>)"']+/g;
const REQ_PREFIX_BLOCKLIST = new Set(['REQ', 'FR', 'NFR', 'AC', 'US', 'SPEC', 'HTTP', 'UTF', 'ISO', 'RFC', 'SHA', 'TLS', 'API', 'JSON', 'HTML', 'YAML', 'UUID', 'OAUTH', 'JWT']);

export function isValidJiraIssueKey(value) {
  return STRICT_JIRA_KEY_RE.test(String(value ?? '').trim());
}

export function normalizeWhitespace(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeSingleLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Generates a Confluence-faithful case-preserving heading anchor (Title-Heading shape),
 * e.g. "Non-Functional Requirements" -> "Non-Functional-Requirements".
 */
export function slugifyAnchor(headingText) {
  const cleaned = normalizeSingleLine(headingText)
    .replace(/[^A-Za-z0-9\s-]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'Section';
}

export function normalizeAnchorForComparison(anchor) {
  return String(anchor ?? '')
    .replace(/^#/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function stableFingerprint(parts) {
  const joined = (Array.isArray(parts) ? parts : [parts])
    .map((p) => normalizeSingleLine(p).toLowerCase())
    .join('|');
  return createHash('sha256').update(joined).digest('hex').slice(0, 12);
}

export function normalizeReqAlias(raw) {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[_ ]+/g, '-');
}

export function extractExplicitReqIds(text) {
  const found = new Set();
  const str = String(text ?? '');
  for (const match of str.matchAll(EXPLICIT_REQ_ID_RE)) {
    found.add(normalizeReqAlias(match[1]));
  }
  return [...found];
}

export function extractJiraIssueKeys(text, options = {}) {
  const found = new Set();
  const str = String(text ?? '');
  const allowedPrefixes = options.allowedProjectKeys
    ? new Set(options.allowedProjectKeys.map((k) => k.toUpperCase()))
    : null;

  for (const match of str.matchAll(JIRA_KEY_RE)) {
    const key = match[1];
    const prefix = key.split('-')[0];
    if (REQ_PREFIX_BLOCKLIST.has(prefix)) continue;
    if (allowedPrefixes && !allowedPrefixes.has(prefix)) continue;
    found.add(key);
  }
  return [...found];
}

export function extractUrls(text) {
  const found = new Set();
  for (const match of String(text ?? '').matchAll(URL_RE)) {
    found.add(match[0].replace(/[.,;:!?]+$/, ''));
  }
  return [...found];
}

export function tokenize(text) {
  const normalized = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!normalized) return [];
  return normalized
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !STOPWORDS.has(token) && !/^\d+$/.test(token));
}

export function buildBigrams(tokens) {
  const bigrams = [];
  for (let i = 0; i < tokens.length - 1; i += 1) {
    bigrams.push(`${tokens[i]}_${tokens[i + 1]}`);
  }
  return bigrams;
}

/**
 * Extracts normalized numeric quantities + units (e.g., "30s", "500 ms", "25 MB", "99.9%", "14 days").
 * Used deterministically to surface numeric contradictions between specs and Jira comments.
 */
export function extractQuantities(text) {
  const results = [];
  const str = String(text ?? '');
  const re = /\b(\d+(?:\.\d+)?)\s*(ms|msec|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|weeks?|kb|mb|gb|tb|%|percent|rpm|rps|qps|retries?|attempts?|items?|rows?|users?|mbps)\b/gi;
  for (const match of str.matchAll(re)) {
    const value = Number(match[1]);
    const rawUnit = match[2].toLowerCase();
    const canonical = canonicalizeQuantity(value, rawUnit);
    results.push({
      raw: match[0],
      value,
      rawUnit,
      dimension: canonical.dimension,
      baseValue: canonical.baseValue
    });
  }
  return results;
}

function canonicalizeQuantity(value, unit) {
  if (/^(ms|msec|milliseconds?)$/.test(unit)) return { dimension: 'duration_s', baseValue: value / 1000 };
  if (/^(s|sec|secs|seconds?)$/.test(unit)) return { dimension: 'duration_s', baseValue: value };
  if (/^(m|min|mins|minutes?)$/.test(unit)) return { dimension: 'duration_s', baseValue: value * 60 };
  if (/^(h|hr|hrs|hours?)$/.test(unit)) return { dimension: 'duration_s', baseValue: value * 3600 };
  if (/^(d|days?)$/.test(unit)) return { dimension: 'duration_s', baseValue: value * 86400 };
  if (/^(weeks?)$/.test(unit)) return { dimension: 'duration_s', baseValue: value * 604800 };
  if (unit === 'kb') return { dimension: 'size_kb', baseValue: value };
  if (unit === 'mb') return { dimension: 'size_kb', baseValue: value * 1024 };
  if (unit === 'gb') return { dimension: 'size_kb', baseValue: value * 1024 * 1024 };
  if (unit === 'tb') return { dimension: 'size_kb', baseValue: value * 1024 * 1024 * 1024 };
  if (unit === '%' || unit === 'percent') return { dimension: 'percent', baseValue: value };
  if (/^(rpm|rps|qps|mbps)$/.test(unit)) return { dimension: `rate_${unit}`, baseValue: value };
  return { dimension: unit.replace(/s$/, ''), baseValue: value };
}

export function decodeHtmlEntities(str) {
  return String(str ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}
