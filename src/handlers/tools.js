import { randomBytes, randomUUID } from 'node:crypto';
import {
  buildCoverageMatrix,
  buildMissingTicketDraft,
  buildRedlineSuggestion
} from '../core/index.js';
import {
  adfCode,
  adfHeading,
  adfLink,
  adfPanel,
  adfParagraph,
  adfStrong,
  adfText,
  extractAdfInlineInfo
} from '../core/adf.js';
import { isValidJiraIssueKey, normalizeAnchorForComparison, normalizeReqAlias } from '../core/text.js';
import {
  discoverLinkedJiraWork,
  resolveAndParseSpec
} from '../atlassian/discovery.js';
import {
  constantTimeEqual,
  consumeServerDraft,
  createServerDraft
} from './drafts.js';

const PENDING_REDLINE_PREFIX = 'specdrift:redline:';
const PAGE_REDLINE_INDEX_PREFIX = 'specdrift:page-redlines:';
const REDLINE_INDEX_CAP = 50;

/**
 * Tool 1: get-spec-coverage-matrix
 * Deterministic Confluence PRD -> anchored requirements + Jira coverage matrix & drift JSON.
 */
export async function handleGetSpecCoverageMatrix({ client, payload = {} }) {
  const { parsedSpec, siteOrigin } = await resolveAndParseSpec(client, {
    pageId: payload.pageId,
    pageUrl: payload.pageUrl,
    pageTitle: payload.pageTitle
  });

  const { epic, issues, discoveryMethod, truncation, siteBaseUrl } = await discoverLinkedJiraWork(client, {
    parsedSpec,
    epicKey: payload.epicKey ?? null,
    maxIssues: payload.maxIssues ?? 500,
    siteOrigin
  });

  const analysis = buildCoverageMatrix({
    spec: parsedSpec,
    epic,
    issues,
    options: { siteBaseUrl: siteBaseUrl ?? siteOrigin ?? client.siteUrl ?? null }
  });

  return {
    ...analysis,
    discoveryMethod,
    truncation
  };
}

/**
 * Tool 2: get-drift-evidence
 * Deep evidence drill-down for a specific requirement ID (or alias) and/or Jira issueKey,
 * returning verbatim Jira comments + section anchors for Rovo semantic review or IDE inspection.
 */
export async function handleGetDriftEvidence({ client, payload = {} }) {
  const { parsedSpec, siteOrigin } = await resolveAndParseSpec(client, {
    pageId: payload.pageId,
    pageUrl: payload.pageUrl,
    pageTitle: payload.pageTitle
  });

  const { epic, issues, discoveryMethod, truncation, siteBaseUrl } = await discoverLinkedJiraWork(client, {
    parsedSpec,
    epicKey: payload.epicKey ?? null,
    maxIssues: payload.maxIssues ?? 500,
    siteOrigin
  });

  const analysis = buildCoverageMatrix({
    spec: parsedSpec,
    epic,
    issues,
    options: { siteBaseUrl: siteBaseUrl ?? siteOrigin ?? client.siteUrl ?? null }
  });

  const targetReqAlias = payload.requirementId ? normalizeReqAlias(payload.requirementId) : null;
  const targetIssueKey = payload.issueKey ? String(payload.issueKey).trim().toUpperCase() : null;

  const matchedRequirement = targetReqAlias
    ? findRequirementByAlias(analysis.requirements, targetReqAlias)
    : null;

  const targetReqId = matchedRequirement?.id ?? null;

  const matchingRows = analysis.matrix.rows.filter((row) => {
    if (targetReqId && row.requirementId !== targetReqId) return false;
    if (targetIssueKey && !row.cells.some((c) => c.issueKey === targetIssueKey)) return false;
    return true;
  });

  const relevantIssueKeys = new Set();
  if (targetIssueKey) relevantIssueKeys.add(targetIssueKey);
  for (const row of matchingRows) {
    for (const cell of row.cells) relevantIssueKeys.add(cell.issueKey);
  }

  const rawIssueByKey = new Map(issues.map((i) => [String(i.key).toUpperCase(), i]));
  const issueDetails = [...relevantIssueKeys]
    .map((key) => {
      const normalized = analysis.issues.find((i) => i.key === key);
      const raw = rawIssueByKey.get(key);
      if (!normalized) return null;
      const rawComments = Array.isArray(raw?.comments)
        ? raw.comments
        : Array.isArray(raw?.fields?.comment?.comments)
          ? raw.fields.comment.comments
          : [];
      return {
        ...normalized,
        comments: rawComments.map((c, idx) => ({
          id: String(c.id ?? `${key}-c${idx + 1}`),
          author: typeof c.author === 'object' ? (c.author?.displayName ?? 'Unknown') : (c.author ?? 'Unknown'),
          created: c.created ?? null,
          body: typeof c.body === 'string' ? c.body : extractPlainBody(c.body),
          url: normalized.url ? `${normalized.url}?focusedCommentId=${c.id ?? idx + 1}` : null
        }))
      };
    })
    .filter(Boolean);

  const matchingDrifts = analysis.drifts.filter((d) => {
    if (targetReqId && d.requirementId && d.requirementId !== targetReqId) return false;
    if (targetIssueKey && d.issueKey && d.issueKey !== targetIssueKey) return false;
    if (targetReqId && !d.requirementId) return false;
    if (targetIssueKey && !d.issueKey) return false;
    return true;
  });

  const matchingCandidates = analysis.commentReviewCandidates.filter((c) => {
    if (targetReqId && c.requirementId !== targetReqId) return false;
    if (targetIssueKey && c.issueKey !== targetIssueKey) return false;
    return true;
  });

  return {
    schemaVersion: analysis.schemaVersion,
    discoveryMethod,
    truncation,
    spec: analysis.spec,
    epic: analysis.epic,
    filter: {
      requirementId: targetReqId ?? payload.requirementId ?? null,
      issueKey: targetIssueKey
    },
    requirement: matchedRequirement,
    matrixRows: matchingRows,
    issues: issueDetails,
    drifts: matchingDrifts,
    commentReviewCandidates: matchingCandidates
  };
}

/**
 * Tool 3: suggest-confluence-redline
 * Two-step server-draft-bound confirmation:
 * - Step 1 (no draftId/confirmNonce): returns full markdownPreview + server-issued draftId & confirmNonce
 *   with ZERO Confluence writes.
 * - Step 2 (valid draftId + confirmNonce matching exact payload hash): posts the reviewable Confluence
 *   footer comment and stores a pending-approval record with an approvalNonce.
 * NEVER silently edits the Confluence PRD body.
 */
export async function handleSuggestConfluenceRedline({ client, storage, payload = {}, now }) {
  const { parsedSpec } = await resolveAndParseSpec(client, {
    pageId: payload.pageId,
    pageUrl: payload.pageUrl,
    pageTitle: payload.pageTitle
  });

  const targetReqAlias = payload.requirementId ? normalizeReqAlias(payload.requirementId) : null;
  const requirement = targetReqAlias
    ? findRequirementByAlias(parsedSpec.requirements, targetReqAlias)
    : null;

  const issueKey = payload.issueKey ? String(payload.issueKey).trim().toUpperCase() : null;
  const commentId = payload.commentId ? String(payload.commentId).trim() : null;
  const citationUrl = payload.citationUrl ? String(payload.citationUrl).trim() : null;

  const suggestion = buildRedlineSuggestion({
    spec: parsedSpec,
    requirement,
    drift: {
      requirementId: requirement?.id ?? payload.requirementId ?? 'UNMAPPED',
      issueKey,
      commentId,
      commentUrl: citationUrl,
      summary: payload.rationale ?? null
    },
    proposedText: payload.proposedText,
    rationale: payload.rationale,
    citationUrl,
    citationLabel: payload.citationLabel ?? issueKey ?? null
  });

  const canonicalPayload = {
    pageId: parsedSpec.pageId,
    requirementId: suggestion.requirementId,
    issueKey,
    commentId,
    citationUrl,
    rationale: String(payload.rationale ?? '').trim(),
    proposedText: String(payload.proposedText ?? '').trim()
  };

  const hasConfirmationTokens = Boolean(payload.draftId || payload.confirmNonce);
  if (!hasConfirmationTokens) {
    const draft = await createServerDraft({
      storage,
      kind: 'redline-comment',
      canonicalPayload,
      now
    });

    return {
      posted: false,
      status: 'confirmation_required',
      mode: suggestion.mode,
      autoEditPage: false,
      approvalRequired: true,
      draftId: draft.draftId,
      confirmNonce: draft.confirmNonce,
      expiresAt: draft.expiresAt,
      pageId: parsedSpec.pageId,
      requirementId: suggestion.requirementId,
      sectionHeading: suggestion.sectionHeading,
      currentText: requirement?.text ?? null,
      proposedText: canonicalPayload.proposedText,
      rationale: canonicalPayload.rationale,
      citations: suggestion.citations,
      markdownPreview: suggestion.markdownPreview,
      confirmationPrompt: `Preview ready. To post this suggested redline as a footer comment on "${parsedSpec.title}", re-call suggest-confluence-redline with draftId="${draft.draftId}" and confirmNonce="${draft.confirmNonce}".`
    };
  }

  await consumeServerDraft({
    storage,
    kind: 'redline-comment',
    draftId: payload.draftId,
    confirmNonce: payload.confirmNonce,
    expectedCanonicalPayload: canonicalPayload,
    now
  });

  const createdComment = await client.createConfluenceFooterComment({
    pageId: parsedSpec.pageId,
    adf: suggestion.adf
  });

  const suggestionId = `redline-${randomUUID().slice(0, 8)}`;
  const approvalNonce = randomBytes(16).toString('hex');
  const basePageVersion = parsedSpec.version !== null && parsedSpec.version !== undefined
    ? Number(parsedSpec.version)
    : null;
  const record = {
    suggestionId,
    approvalNonce,
    status: 'pending_approval',
    pageId: parsedSpec.pageId,
    pageTitle: parsedSpec.title,
    basePageVersion,
    requirementId: suggestion.requirementId,
    sectionHeading: suggestion.sectionHeading,
    sectionAnchor: suggestion.sectionAnchor,
    proposedText: canonicalPayload.proposedText,
    rationale: canonicalPayload.rationale || null,
    citations: suggestion.citations,
    footerCommentId: createdComment?.id ? String(createdComment.id) : null,
    createdAt: new Date(now ? now() : Date.now()).toISOString()
  };

  if (storage?.set) {
    await storage.set(`${PENDING_REDLINE_PREFIX}${suggestionId}`, record);
    if (storage.get && parsedSpec.pageId) {
      const idxKey = `${PAGE_REDLINE_INDEX_PREFIX}${parsedSpec.pageId}`;
      const existing = await storage.get(idxKey);
      const prevIds = Array.isArray(existing) ? existing : (existing?.ids ?? []);
      const prevTotal = Array.isArray(existing) ? existing.length : Number(existing?.totalCount ?? prevIds.length);
      const isNew = !prevIds.includes(suggestionId);
      const totalCount = isNew ? prevTotal + 1 : prevTotal;
      const updatedIds = [suggestionId, ...prevIds.filter((id) => id !== suggestionId)].slice(0, REDLINE_INDEX_CAP);
      await storage.set(idxKey, {
        ids: updatedIds,
        totalCount,
        cap: REDLINE_INDEX_CAP,
        truncated: totalCount > updatedIds.length
      });
    }
  }

  return {
    posted: true,
    suggestionId,
    approvalNonce,
    basePageVersion,
    mode: suggestion.mode,
    autoEditPage: false,
    approvalRequired: true,
    status: 'suggested_comment_posted',
    pageId: parsedSpec.pageId,
    footerCommentId: record.footerCommentId,
    requirementId: suggestion.requirementId,
    citations: suggestion.citations,
    markdownPreview: suggestion.markdownPreview,
    pendingRedline: { ...record, isStale: false }
  };
}

/**
 * Resolve a valid standard (non-subtask, non-Epic) Jira issue type for `projectKey`.
 * Preference order: explicit caller `requestedType` (if valid in project) -> Story -> Task -> first standard type.
 * Falls back cleanly if the client does not expose project metadata or the lookup fails.
 */
export async function resolveProjectIssueType(client, projectKey, requestedType = null) {
  const requested = requestedType ? String(requestedType).trim() : '';
  const fallback = requested || 'Story';
  if (!client?.getJiraProjectIssueTypes) {
    return fallback;
  }

  let issueTypes;
  try {
    issueTypes = await client.getJiraProjectIssueTypes(projectKey);
  } catch {
    return fallback;
  }

  if (!Array.isArray(issueTypes) || issueTypes.length === 0) {
    return fallback;
  }

  const standard = issueTypes.filter((it) => {
    if (!it || !it.name) return false;
    if (it.subtask === true) return false;
    if (typeof it.hierarchyLevel === 'number' && it.hierarchyLevel !== 0) return false;
    if (String(it.name).trim().toLowerCase() === 'epic') return false;
    return true;
  });

  if (standard.length === 0) {
    return fallback;
  }

  const findByName = (name) =>
    standard.find((it) => String(it.name).trim().toLowerCase() === String(name).trim().toLowerCase());

  if (requested) {
    const exact = findByName(requested);
    if (exact) return exact.name;
  }

  const story = findByName('Story');
  if (story) return story.name;

  const task = findByName('Task');
  if (task) return task.name;

  return standard[0].name;
}

/**
 * Tool 4: create-missing-jira-ticket
 * Two-step server-draft-bound confirmation:
 * - Step 1 (no draftId/confirmNonce): returns draft preview + server-issued draftId & confirmNonce
 *   with ZERO Jira writes (ignores any bare `confirmed` boolean).
 * - Step 2 (valid draftId + confirmNonce matching exact payload hash): creates the Jira issue
 *   and attaches a Confluence remote link back to the requirement's section anchor.
 */
export async function handleCreateMissingJiraTicket({ client, storage, payload = {}, now }) {
  const { parsedSpec, siteOrigin } = await resolveAndParseSpec(client, {
    pageId: payload.pageId,
    pageUrl: payload.pageUrl,
    pageTitle: payload.pageTitle
  });

  const targetReqAlias = normalizeReqAlias(payload.requirementId ?? '');
  const requirement = findRequirementByAlias(parsedSpec.requirements, targetReqAlias);
  if (!requirement) {
    throw new Error(`Requirement "${payload.requirementId}" was not found in "${parsedSpec.title}".`);
  }

  let epicKey = null;
  if (payload.epicKey) {
    const normalizedEpic = String(payload.epicKey).trim().toUpperCase();
    if (!isValidJiraIssueKey(normalizedEpic)) {
      throw new Error(`Invalid Jira epicKey "${payload.epicKey}". Expected format like PROJ-123.`);
    }
    epicKey = normalizedEpic;
  }

  let projectKey = payload.projectKey ? String(payload.projectKey).trim().toUpperCase() : null;
  if (!projectKey && epicKey) {
    projectKey = epicKey.split('-')[0];
  }
  if (!projectKey || !/^[A-Z][A-Z0-9_]{1,15}$/.test(projectKey)) {
    throw new Error('Provide a valid Jira projectKey (or epicKey) to draft the missing Jira ticket.');
  }

  const issueType = await resolveProjectIssueType(client, projectKey, payload.issueType);
  const draftPayload = buildMissingTicketDraft({
    spec: parsedSpec,
    requirement,
    projectKey,
    epicKey,
    issueType,
    confirmed: false
  });

  const canonicalPayload = {
    pageId: parsedSpec.pageId,
    requirementId: requirement.id,
    projectKey,
    epicKey,
    issueType,
    summary: draftPayload.jiraIssuePayload.fields.summary
  };

  const hasConfirmationTokens = Boolean(payload.draftId || payload.confirmNonce);
  if (!hasConfirmationTokens) {
    const serverDraft = await createServerDraft({
      storage,
      kind: 'create-ticket',
      canonicalPayload,
      now
    });

    return {
      created: false,
      status: 'confirmation_required',
      readyToCreate: false,
      requiresConfirmation: true,
      requirementId: requirement.id,
      issueType,
      draftId: serverDraft.draftId,
      confirmNonce: serverDraft.confirmNonce,
      expiresAt: serverDraft.expiresAt,
      confirmationPrompt: `${draftPayload.confirmationPrompt} Re-call create-missing-jira-ticket with draftId="${serverDraft.draftId}" and confirmNonce="${serverDraft.confirmNonce}" to confirm.`,
      jiraIssuePayload: draftPayload.jiraIssuePayload
    };
  }

  await consumeServerDraft({
    storage,
    kind: 'create-ticket',
    draftId: payload.draftId,
    confirmNonce: payload.confirmNonce,
    expectedCanonicalPayload: canonicalPayload,
    now
  });

  const created = await client.createJiraIssue(draftPayload.jiraIssuePayload);
  const createdKey = created?.key ?? null;

  if (createdKey && (requirement.sectionUrl || parsedSpec.url) && client.addJiraRemoteLink) {
    try {
      await client.addJiraRemoteLink(createdKey, {
        url: requirement.sectionUrl ?? parsedSpec.url,
        title: `${parsedSpec.title} — ${requirement.id} (${requirement.sectionHeading})`
      });
    } catch {
      // Non-fatal: ticket was already created with full ADF link in description
    }
  }

  const resolvedBase = client.siteUrl ?? siteOrigin;
  return {
    created: true,
    status: 'created',
    requirementId: requirement.id,
    issueKey: createdKey,
    issueId: created?.id ?? null,
    issueType,
    issueUrl: createdKey && resolvedBase
      ? `${String(resolvedBase).replace(/\/$/, '')}/browse/${createdKey}`
      : null,
    summary: draftPayload.jiraIssuePayload.fields.summary
  };
}

/**
 * Tool 5: approve-pending-redline
 * Human-confirmed approval of a previously suggested redline comment.
 * Requires the exact server-issued `suggestionId` + `approvalNonce` and performs a
 * version-locked (`version.number + 1`) cited callout update to the Confluence page body.
 */
export async function handleApprovePendingRedline({ client, storage, payload = {}, now }) {
  const suggestionId = String(payload.suggestionId ?? '').trim();
  const approvalNonce = String(payload.approvalNonce ?? '').trim();
  if (!suggestionId || !approvalNonce) {
    throw new Error('Both suggestionId and approvalNonce are required to approve and apply a pending redline.');
  }
  if (!storage?.get || !storage?.set) {
    throw new Error('Storage adapter is required to approve pending redlines.');
  }

  const key = `${PENDING_REDLINE_PREFIX}${suggestionId}`;
  const record = await storage.get(key);
  if (!record) {
    throw new Error(`Pending redline "${suggestionId}" not found.`);
  }
  if (!constantTimeEqual(approvalNonce, record.approvalNonce)) {
    throw new Error(`Invalid approvalNonce for pending redline "${suggestionId}".`);
  }
  if (record.status === 'approved') {
    return { alreadyApproved: true, suggestionId: record.suggestionId, status: record.status, appliedVersion: record.appliedVersion };
  }

  const page = await client.getConfluencePage(record.pageId);
  const currentVersion = Number(page.version?.number ?? 1);
  if (
    record.basePageVersion !== null &&
    record.basePageVersion !== undefined &&
    currentVersion !== Number(record.basePageVersion)
  ) {
    throw new Error(
      `Stale redline: Confluence page "${page.title ?? record.pageTitle}" changed from version ${record.basePageVersion} to version ${currentVersion} since this redline was suggested. Re-scan the page and create a fresh redline suggestion before applying.`
    );
  }
  const rawAdf = page.body?.atlas_doc_format?.value;
  if (!rawAdf) {
    throw new Error('Target Confluence page does not expose atlas_doc_format body for safe version-locked update.');
  }

  const doc = typeof rawAdf === 'string' ? JSON.parse(rawAdf) : structuredClone(rawAdf);
  const citation = record.citations?.find((c) => c.kind === 'jira_evidence');

  const approvedBlock = adfPanel('info', [
    adfHeading(4, `Approved SpecTally Redline — ${record.requirementId}`),
    adfParagraph([
      adfStrong('Section: '),
      adfText(record.sectionHeading),
      adfText(' | '),
      adfStrong('Requirement: '),
      adfCode(record.requirementId)
    ]),
    adfParagraph([adfStrong('Updated wording: '), adfText(record.proposedText)]),
    ...(citation
      ? [adfParagraph([adfStrong('Evidence: '), adfLink(citation.label, citation.url)])]
      : [])
  ]);

  doc.content = insertBlockInTargetSection(doc.content ?? [], approvedBlock, {
    sectionHeading: record.sectionHeading,
    sectionAnchor: record.sectionAnchor
  });

  const updated = await client.updateConfluencePage({
    pageId: record.pageId,
    title: page.title ?? record.pageTitle,
    nextVersionNumber: currentVersion + 1,
    adfBody: doc,
    versionMessage: `Approved SpecTally redline ${record.requirementId} (${suggestionId})`
  });

  const approvedRecord = {
    ...record,
    status: 'approved',
    approvedAt: new Date(now ? now() : Date.now()).toISOString(),
    appliedVersion: updated?.version?.number ?? currentVersion + 1
  };
  await storage.set(key, approvedRecord);

  return {
    suggestionId: approvedRecord.suggestionId,
    status: approvedRecord.status,
    pageId: approvedRecord.pageId,
    requirementId: approvedRecord.requirementId,
    appliedVersion: approvedRecord.appliedVersion,
    approvedAt: approvedRecord.approvedAt
  };
}

/**
 * Lists pending and recently approved redline suggestions for a specific Confluence page,
 * including explicit truncation metadata and staleness flags against currentPageVersion.
 */
export async function handleListPendingRedlines({ storage, payload = {} }) {
  const pageId = String(payload.pageId ?? '').trim();
  const currentPageVersion = payload.currentPageVersion !== null && payload.currentPageVersion !== undefined
    ? Number(payload.currentPageVersion)
    : null;
  if (!pageId || !storage?.get) {
    return { items: [], shownCount: 0, totalCount: 0, cap: REDLINE_INDEX_CAP, truncated: false };
  }

  const idxKey = `${PAGE_REDLINE_INDEX_PREFIX}${pageId}`;
  const rawIndex = await storage.get(idxKey);
  const ids = Array.isArray(rawIndex) ? rawIndex : (rawIndex?.ids ?? []);
  const totalCount = Array.isArray(rawIndex) ? rawIndex.length : Number(rawIndex?.totalCount ?? ids.length);
  const cap = Array.isArray(rawIndex) ? REDLINE_INDEX_CAP : Number(rawIndex?.cap ?? REDLINE_INDEX_CAP);
  const truncated = totalCount > ids.length || Boolean(rawIndex?.truncated);

  const items = [];
  for (const id of ids) {
    const rec = await storage.get(`${PENDING_REDLINE_PREFIX}${id}`);
    if (!rec) continue;
    const isStale = Boolean(
      rec.status === 'pending_approval' &&
      rec.basePageVersion !== null &&
      rec.basePageVersion !== undefined &&
      currentPageVersion !== null &&
      Number(rec.basePageVersion) !== currentPageVersion
    );
    items.push({ ...rec, isStale });
  }

  return {
    items,
    shownCount: items.length,
    totalCount,
    cap,
    truncated
  };
}

/**
 * Inserts an approved redline callout at the end of the target requirement's own section
 * (immediately before the next heading at equal or higher level), rather than blindly
 * appending to the end of the document (where it could land under "Out of Scope").
 */
function insertBlockInTargetSection(blocks, blockToInsert, { sectionHeading, sectionAnchor }) {
  const list = [...blocks];
  const targetAnchor = normalizeAnchorForComparison(sectionAnchor || sectionHeading || '');
  const targetHeading = String(sectionHeading ?? '').trim().toLowerCase();
  if (!targetAnchor && !targetHeading) {
    list.push(blockToInsert);
    return list;
  }

  let matchedIdx = -1;
  let matchedLevel = 6;
  for (let i = 0; i < list.length; i += 1) {
    const node = list[i];
    if (node?.type !== 'heading') continue;
    const text = extractAdfInlineInfo(node).text;
    const anchor = normalizeAnchorForComparison(text);
    if (
      (targetAnchor && anchor === targetAnchor) ||
      (targetHeading && text.toLowerCase() === targetHeading)
    ) {
      matchedIdx = i;
      matchedLevel = Number(node.attrs?.level ?? 2);
      break;
    }
  }

  if (matchedIdx < 0) {
    list.push(blockToInsert);
    return list;
  }

  // Advance until the next heading at equal or higher level (smaller or equal heading number)
  let insertAt = list.length;
  for (let i = matchedIdx + 1; i < list.length; i += 1) {
    const node = list[i];
    if (node?.type === 'heading' && Number(node.attrs?.level ?? 2) <= matchedLevel) {
      insertAt = i;
      break;
    }
  }

  list.splice(insertAt, 0, blockToInsert);
  return list;
}

function findRequirementByAlias(requirements, alias) {
  return requirements.find(
    (r) =>
      normalizeReqAlias(r.id) === alias ||
      (r.explicitIds ?? []).some((a) => normalizeReqAlias(a) === alias) ||
      `REQ-${r.ordinal}` === alias
  ) ?? null;
}

function extractPlainBody(adfBody) {
  if (!adfBody) return '';
  if (typeof adfBody === 'string') return adfBody;
  const parts = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (n.type === 'text' && n.text) parts.push(n.text);
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  walk(adfBody);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}
