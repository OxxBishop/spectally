import { parseConfluenceSpec } from '../core/parser.js';
import { adfToPlainText } from '../core/adf.js';
import { extractJiraIssueKeys, extractUrls, isValidJiraIssueKey } from '../core/text.js';

/**
 * Extracts a numeric Confluence page ID from either a raw ID or a Confluence URL.
 */
export function extractPageIdFromInput({ pageId, pageUrl }) {
  if (pageId && /^\d+$/.test(String(pageId).trim())) {
    return String(pageId).trim();
  }
  const candidate = String(pageUrl ?? pageId ?? '').trim();
  if (!candidate) return null;

  const pathMatch = candidate.match(/\/pages\/(\d+)(?:\/|$|\?|#)/);
  if (pathMatch) return pathMatch[1];

  const queryMatch = candidate.match(/[?&]pageId=(\d+)/);
  if (queryMatch) return queryMatch[1];

  return null;
}

/**
 * Derives the Atlassian site origin (e.g. https://site.atlassian.net) from client.siteUrl,
 * Confluence page._links.base, pageUrl, or a Jira issue's `self` URL when Forge MCP context
 * omits `context.siteUrl`.
 */
export function deriveSiteOrigin(...candidates) {
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const u = new URL(String(raw));
      return `${u.protocol}//${u.host}`;
    } catch {
      // ignore non-URL candidates
    }
  }
  return null;
}

/**
 * Resolves a Confluence page from pageId, pageUrl, or pageTitle,
 * and parses it deterministically into anchored REQ-n requirements.
 */
export async function resolveAndParseSpec(client, { pageId, pageUrl, pageTitle } = {}) {
  let resolvedId = extractPageIdFromInput({ pageId, pageUrl });

  if (!resolvedId && pageTitle) {
    const matches = await client.searchConfluencePages(String(pageTitle).trim(), { limit: 5 });
    if (!matches || matches.length === 0) {
      throw new Error(`No Confluence page found matching title "${pageTitle}".`);
    }
    const exact = matches.find(
      (p) => String(p.title ?? '').toLowerCase() === String(pageTitle).trim().toLowerCase()
    );
    resolvedId = String((exact ?? matches[0]).id);
  }

  if (!resolvedId) {
    throw new Error('Provide a Confluence pageId, pageUrl, or pageTitle.');
  }

  const page = await client.getConfluencePage(resolvedId);
  const adfValue = page.body?.atlas_doc_format?.value;
  const storageValue = page.body?.storage?.value;
  const format = adfValue ? 'atlas_doc_format' : 'storage';
  const body = adfValue ?? storageValue ?? '';

  const siteUrl = deriveSiteOrigin(client.siteUrl, page._links?.base, page.url, pageUrl) ?? '';
  const webui = page._links?.webui ?? '';
  const fullUrl = page.url
    ?? (siteUrl && webui
      ? `${siteUrl}${webui.startsWith('/wiki') ? webui : `/wiki${webui}`}`
      : pageUrl ?? null);

  const parsedSpec = parseConfluenceSpec({
    pageId: String(page.id ?? resolvedId),
    title: page.title ?? pageTitle ?? 'Untitled Spec',
    url: fullUrl,
    version: page.version?.number ?? null,
    format,
    body
  });

  return { page, parsedSpec, siteOrigin: siteUrl || null };
}

/**
 * Auto-discovers linked Jira Epic & child issues for a Confluence PRD.
 * Works on real judge sites with or without an explicit epicKey.
 */
export async function discoverLinkedJiraWork(client, { parsedSpec, epicKey = null, maxIssues = 500, siteOrigin = null } = {}) {
  const effectiveSiteUrl = deriveSiteOrigin(client.siteUrl, siteOrigin, parsedSpec?.url);
  let resolvedEpicKey = null;
  if (epicKey !== null && epicKey !== undefined && String(epicKey).trim() !== '') {
    const normalized = String(epicKey).trim().toUpperCase();
    if (!isValidJiraIssueKey(normalized)) {
      throw new Error(`Invalid Jira epicKey "${epicKey}". Expected format like PROJ-123.`);
    }
    resolvedEpicKey = normalized;
  }
  let epic = null;
  const issueMap = new Map();

  // Collect keys explicitly mentioned anywhere in the parsed requirements
  const specMentionedKeys = new Set();
  for (const req of parsedSpec?.requirements ?? []) {
    for (const k of req.mentionedIssueKeys ?? []) specMentionedKeys.add(k);
    for (const link of req.links ?? []) {
      for (const k of extractJiraIssueKeys(link)) specMentionedKeys.add(k);
    }
  }

  // If no epicKey was provided, infer it from mentioned Jira keys (either an Epic itself or a child's parent Epic)
  if (!resolvedEpicKey && specMentionedKeys.size > 0) {
    const keysToProbe = [...specMentionedKeys].slice(0, 10);
    const probed = await mapWithConcurrency(keysToProbe, 4, async (key) => {
      try {
        return await client.getJiraIssue(key);
      } catch {
        return null;
      }
    });

    for (const issue of probed.filter(Boolean)) {
      issueMap.set(issue.key, issue);
      const typeName = String(issue.fields?.issuetype?.name ?? '').toLowerCase();
      if (typeName === 'epic' && !resolvedEpicKey) {
        resolvedEpicKey = issue.key;
        epic = buildEpicMeta(issue, effectiveSiteUrl ?? deriveSiteOrigin(issue.self));
      } else if (!resolvedEpicKey && issue.fields?.parent?.key) {
        const parentType = String(issue.fields.parent.fields?.issuetype?.name ?? '').toLowerCase();
        if (!parentType || parentType === 'epic') {
          resolvedEpicKey = issue.fields.parent.key;
        }
      }
    }
  }

  // Fetch Epic + all child issues (paginated) if we have a validated epicKey
  let issuesTruncated = false;
  if (resolvedEpicKey) {
    if (!isValidJiraIssueKey(resolvedEpicKey)) {
      throw new Error(`Invalid Jira epicKey "${resolvedEpicKey}". Expected format like PROJ-123.`);
    }
    if (!epic) {
      try {
        const epicIssue = await client.getJiraIssue(resolvedEpicKey);
        epic = buildEpicMeta(epicIssue, effectiveSiteUrl ?? deriveSiteOrigin(epicIssue?.self));
      } catch {
        epic = {
          key: resolvedEpicKey,
          summary: null,
          url: effectiveSiteUrl ? `${effectiveSiteUrl}/browse/${resolvedEpicKey}` : null
        };
      }
    }

    let searchRes = await paginatedJqlSearch(client, `parent = "${resolvedEpicKey}" ORDER BY created ASC`, maxIssues);
    if (searchRes.issues.length === 0) {
      searchRes = await paginatedJqlSearch(client, `"Epic Link" = "${resolvedEpicKey}" ORDER BY created ASC`, maxIssues);
    }
    issuesTruncated = searchRes.truncated;
    for (const child of searchRes.issues) {
      issueMap.set(child.key, child);
    }
  }

  // Also ensure any Jira keys explicitly mentioned in the spec are fetched
  const missingMentioned = [...specMentionedKeys].filter((k) => !issueMap.has(k) && k !== resolvedEpicKey);
  if (missingMentioned.length > 0) {
    const fetched = await mapWithConcurrency(missingMentioned.slice(0, 15), 4, async (key) => {
      try {
        return await client.getJiraIssue(key);
      } catch {
        return null;
      }
    });
    for (const issue of fetched.filter(Boolean)) {
      issueMap.set(issue.key, issue);
    }
  }

  // Enrich discovered issues with remote links (Confluence page + #anchor tracing)
  const issues = [...issueMap.values()].filter((i) => i.key !== resolvedEpicKey);
  await mapWithConcurrency(issues, 5, async (issue) => {
    if (Array.isArray(issue.remoteLinks)) return;
    try {
      issue.remoteLinks = await client.getJiraRemoteLinks(issue.key);
    } catch {
      issue.remoteLinks = [];
    }
  });

  const resolvedSiteBaseUrl = effectiveSiteUrl
    ?? deriveSiteOrigin(epic?.url, ...issues.map((i) => i.self));

  if (epic && !epic.url && resolvedSiteBaseUrl) {
    epic = { ...epic, url: `${resolvedSiteBaseUrl}/browse/${epic.key}` };
  }

  return {
    epic,
    issues,
    siteBaseUrl: resolvedSiteBaseUrl,
    truncation: {
      truncated: issuesTruncated,
      issuesTruncated,
      fetchedIssues: issues.length,
      maxIssues
    },
    discoveryMethod: epicKey
      ? 'explicit_epic'
      : resolvedEpicKey
        ? 'inferred_epic_from_spec'
        : issues.length > 0
          ? 'spec_mentioned_issues'
          : 'none_found'
  };
}

async function paginatedJqlSearch(client, jql, maxTotal = 500) {
  const pageSize = 50;
  const collected = [];
  let nextPageToken = null;
  let truncated = false;
  const maxPages = Math.max(1, Math.ceil(maxTotal / pageSize));

  for (let page = 0; page < maxPages && collected.length < maxTotal; page += 1) {
    let response;
    try {
      response = await client.searchJiraIssues(jql, {
        maxResults: Math.min(pageSize, maxTotal - collected.length),
        maxTotal,
        nextPageToken
      });
    } catch {
      break;
    }

    if (Array.isArray(response)) {
      if (response.length > maxTotal) truncated = true;
      collected.push(...response);
      break;
    }

    const batch = Array.isArray(response?.issues) ? response.issues : [];
    collected.push(...batch);
    if (response?.truncated === true) {
      truncated = true;
      break;
    }
    const hasMore = Boolean(response?.nextPageToken) && response?.isLast !== true && batch.length > 0;
    if (!hasMore) {
      break;
    }
    if (collected.length >= maxTotal || page + 1 >= maxPages) {
      truncated = true;
      break;
    }
    nextPageToken = response.nextPageToken;
  }

  return {
    issues: collected.slice(0, maxTotal),
    truncated
  };
}

function buildEpicMeta(issue, siteUrl) {
  return {
    key: issue.key,
    summary: issue.fields?.summary ?? null,
    url: issue.url ?? (siteUrl ? `${String(siteUrl).replace(/\/$/, '')}/browse/${issue.key}` : null)
  };
}

/**
 * Reverse auto-discovery for the Jira Issue Panel:
 * Given a Jira Epic or child Story/Task key, discovers its linked Confluence PRD via
 * (1) explicit pageOverride (pageId, URL, or title),
 * (2) Jira remoteLinks on the issue, parent Epic, or Epic children,
 * (3) Confluence URLs embedded in the issue/Epic description,
 * (4) Confluence CQL text search mentioning the Epic or its child keys.
 */
export async function discoverConfluenceSpecForJiraIssue(client, { issueKey, pageOverride = null } = {}) {
  const normalizedKey = String(issueKey ?? '').trim().toUpperCase();
  if (!isValidJiraIssueKey(normalizedKey)) {
    throw new Error(`Invalid Jira issueKey "${issueKey}". Expected format like PROJ-123.`);
  }

  const issue = await client.getJiraIssue(normalizedKey);
  const issueType = String(issue?.fields?.issuetype?.name ?? 'Task');
  const issueSummary = String(issue?.fields?.summary ?? '');
  const isEpic = issueType.toLowerCase() === 'epic';

  let epicKey = isEpic ? normalizedKey : null;
  const focusedIssueKey = isEpic ? null : normalizedKey;
  if (!epicKey && issue?.fields?.parent?.key && isValidJiraIssueKey(issue.fields.parent.key)) {
    const parentType = String(issue.fields.parent.fields?.issuetype?.name ?? '').toLowerCase();
    if (!parentType || parentType === 'epic') {
      epicKey = String(issue.fields.parent.key).toUpperCase();
    }
  }

  // 1. Explicit page override (ID, URL, or title)
  const cleanOverride = String(pageOverride ?? '').trim();
  if (cleanOverride) {
    const directId = extractPageIdFromInput({ pageId: cleanOverride, pageUrl: cleanOverride });
    if (directId) {
      return {
        epicKey,
        focusedIssueKey,
        issueKey: normalizedKey,
        issueSummary,
        issueType,
        pageId: directId,
        prdDiscoveryMethod: 'manual_override'
      };
    }
    if (client.searchConfluencePages) {
      const matches = await client.searchConfluencePages(cleanOverride, { limit: 5 });
      if (matches?.length > 0) {
        const exact = matches.find((p) => String(p.title ?? '').toLowerCase() === cleanOverride.toLowerCase());
        return {
          epicKey,
          focusedIssueKey,
          issueKey: normalizedKey,
          issueSummary,
          issueType,
          pageId: String((exact ?? matches[0]).id),
          prdDiscoveryMethod: 'manual_title_search'
        };
      }
    }
    throw new Error(`Could not find Confluence page matching "${cleanOverride}".`);
  }

  // 2. Inspect remote links on current issue and parent Epic
  const keysToInspect = [...new Set([normalizedKey, ...(epicKey ? [epicKey] : [])])];
  for (const key of keysToInspect) {
    let rls = [];
    try {
      rls = (await client.getJiraRemoteLinks(key)) ?? [];
    } catch {
      rls = [];
    }
    for (const rl of rls) {
      const url = rl?.url ?? rl?.object?.url ?? '';
      const pid = extractPageIdFromInput({ pageUrl: url });
      if (pid) {
        return {
          epicKey,
          focusedIssueKey,
          issueKey: normalizedKey,
          issueSummary,
          issueType,
          pageId: pid,
          prdDiscoveryMethod: 'jira_remote_link'
        };
      }
    }
  }

  // 3. Check Confluence URLs embedded in issue (or parent Epic) description
  const issuesForDesc = [issue];
  if (epicKey && epicKey !== normalizedKey) {
    try {
      const epicIssue = await client.getJiraIssue(epicKey);
      if (epicIssue) issuesForDesc.push(epicIssue);
    } catch {
      // non-fatal
    }
  }
  for (const iss of issuesForDesc) {
    const descText = adfToPlainText(iss?.fields?.description ?? '');
    for (const url of extractUrls(descText)) {
      const pid = extractPageIdFromInput({ pageUrl: url });
      if (pid) {
        return {
          epicKey,
          focusedIssueKey,
          issueKey: normalizedKey,
          issueSummary,
          issueType,
          pageId: pid,
          prdDiscoveryMethod: 'jira_description_link'
        };
      }
    }
  }

  // 4. Inspect child issues of the Epic (remote links + candidate keys for CQL mention search)
  const mentionKeys = new Set(keysToInspect);
  if (epicKey) {
    let searchRes = await paginatedJqlSearch(client, `parent = "${epicKey}" ORDER BY created ASC`, 25);
    if (searchRes.issues.length === 0) {
      searchRes = await paginatedJqlSearch(client, `"Epic Link" = "${epicKey}" ORDER BY created ASC`, 25);
    }
    for (const child of searchRes.issues.slice(0, 8)) {
      if (isValidJiraIssueKey(child.key)) mentionKeys.add(child.key);
      let childRls = Array.isArray(child.remoteLinks) ? child.remoteLinks : [];
      if (childRls.length === 0) {
        try {
          childRls = (await client.getJiraRemoteLinks(child.key)) ?? [];
        } catch {
          childRls = [];
        }
      }
      for (const rl of childRls) {
        const url = rl?.url ?? rl?.object?.url ?? '';
        const pid = extractPageIdFromInput({ pageUrl: url });
        if (pid) {
          return {
            epicKey,
            focusedIssueKey,
            issueKey: normalizedKey,
            issueSummary,
            issueType,
            pageId: pid,
            prdDiscoveryMethod: 'epic_child_remote_link'
          };
        }
      }
    }
  }

  // 5. Confluence CQL text mention search (ranks PRD/Spec titled or labeled pages first)
  if (client.searchConfluenceByCql) {
    const safeKeys = [...mentionKeys].filter(isValidJiraIssueKey).slice(0, 6);
    if (safeKeys.length > 0) {
      const clauses = safeKeys.map((k) => `text ~ "${k}"`).join(' OR ');
      try {
        const pages = await client.searchConfluenceByCql(`type = page AND (${clauses})`, { limit: 10 });
        const bestPage = pickBestSpecCandidate(pages);
        if (bestPage?.id) {
          return {
            epicKey,
            focusedIssueKey,
            issueKey: normalizedKey,
            issueSummary,
            issueType,
            pageId: String(bestPage.id),
            prdDiscoveryMethod: 'confluence_cql_mention'
          };
        }
      } catch {
        // non-fatal
      }
    }
  }

  return {
    epicKey,
    focusedIssueKey,
    issueKey: normalizedKey,
    issueSummary,
    issueType,
    pageId: null,
    prdDiscoveryMethod: 'none_found'
  };
}

function pickBestSpecCandidate(pages) {
  if (!Array.isArray(pages) || pages.length === 0) return null;
  const scored = pages
    .filter((p) => p?.id)
    .map((page, index) => {
      const title = String(page.title ?? '');
      const rawLabels = page.metadata?.labels?.results ?? page.labels ?? [];
      const labels = Array.isArray(rawLabels)
        ? rawLabels.map((l) => String(typeof l === 'object' ? (l.name ?? l.label ?? '') : l).toLowerCase())
        : [];
      let score = 0;
      if (/\b(prd|product requirements?|spec(?:ification)?|requirements?)\b/i.test(title)) score += 10;
      else if (/\b(rfc|design doc|tech(?:nical)? design|architecture)\b/i.test(title)) score += 6;
      if (labels.some((l) => /^(prd|spec|specification|requirements?)$/.test(l))) score += 8;
      if (/\b(meeting notes?|standup|retro(?:spective)?|changelog|weekly)\b/i.test(title)) score -= 5;
      return { page, score, index };
    });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored[0]?.page ?? null;
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => run());
  await Promise.all(runners);
  return results;
}
