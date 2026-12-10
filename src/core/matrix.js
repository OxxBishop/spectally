import { adfToPlainText } from './adf.js';
import { proposeRedlineWording } from './actions.js';
import {
  buildBigrams,
  extractExplicitReqIds,
  extractQuantities,
  extractUrls,
  normalizeAnchorForComparison,
  normalizeReqAlias,
  normalizeSingleLine,
  tokenize
} from './text.js';

const STRONG_RELATIONS = new Set([
  'explicit_req_ref',
  'spec_mentions_issue',
  'remote_link_anchor',
  'jira_issue_link'
]);

const DROPPED_STATUS_RE = /^(won'?t do|won'?t fix|cancel(?:led|ed)|declined|rejected|obsolete|dropped|not doing|closed\s*-\s*won'?t\s*(?:do|fix))$/i;
const DROPPED_RESOLUTION_RE = /^(won'?t do|won'?t fix|cancel(?:led|ed)|declined|rejected|obsolete|cannot reproduce|duplicate)$/i;

const CONTRADICTION_PHRASES = [
  { id: 'switched_or_changed', re: /\b(changed to|switched to|switching to|replaced with|instead of|rather than|moving from|moved to)\b/i },
  { id: 'descoped_or_dropped', re: /\b(descop(?:ed|ing)|dropping|dropped|cut from|cutting|won'?t support|will not support|not supporting|no longer support|not implementing|skipping|postponed|deferred to)\b/i },
  { id: 'decision_override', re: /\b(decided to|agreed to|override|overriding|contradicts?|deviat(?:e|ing|ion)|new limit|limit is now|capped at|reduced to|increased to|bumped to|lowered to)\b/i },
  { id: 'hard_negation_change', re: /\b(actually we|actually,? (?:use|only|skip|drop)|per (?:eng|engineering|backend|security|arch|pm)|update:? we)\b/i }
];

/**
 * Normalizes a Jira issue from either raw Jira REST API v3 shape or flat shape.
 */
export function normalizeJiraIssue(raw, siteBaseUrl = null) {
  const fields = raw.fields ?? raw;
  const key = String(raw.key ?? fields.key ?? '').toUpperCase();
  const summary = normalizeSingleLine(fields.summary ?? '');
  const description = adfToPlainText(fields.description ?? '');

  const statusObj = typeof fields.status === 'object' && fields.status !== null ? fields.status : null;
  const status = normalizeSingleLine(statusObj?.name ?? fields.status ?? 'Unknown');
  const statusCategory = normalizeSingleLine(
    statusObj?.statusCategory?.name ?? fields.statusCategory ?? inferStatusCategory(status)
  );

  const resolutionObj = typeof fields.resolution === 'object' && fields.resolution !== null ? fields.resolution : null;
  const resolution = normalizeSingleLine(resolutionObj?.name ?? fields.resolution ?? '') || null;

  const issueTypeObj = typeof fields.issuetype === 'object' && fields.issuetype !== null ? fields.issuetype : null;
  const issueType = normalizeSingleLine(issueTypeObj?.name ?? fields.issueType ?? 'Task');

  const labels = Array.isArray(fields.labels) ? fields.labels.map(String) : [];

  const rawComments = Array.isArray(raw.comments)
    ? raw.comments
    : Array.isArray(fields.comment?.comments)
      ? fields.comment.comments
      : [];

  const url = raw.url
    ? String(raw.url)
    : siteBaseUrl && key
      ? `${String(siteBaseUrl).replace(/\/$/, '')}/browse/${key}`
      : null;

  const comments = rawComments.map((c, idx) => {
    const id = String(c.id ?? `${key}-c${idx + 1}`);
    const body = adfToPlainText(c.body ?? '');
    const author = normalizeSingleLine(
      typeof c.author === 'object' ? (c.author?.displayName ?? c.author?.name ?? 'Unknown') : (c.author ?? 'Unknown')
    );
    const commentUrl = c.url
      ? String(c.url)
      : url
        ? `${url}?focusedCommentId=${id}`
        : null;
    return {
      id,
      author,
      created: c.created ?? null,
      body,
      url: commentUrl
    };
  });

  const rawRemoteLinks = Array.isArray(raw.remoteLinks)
    ? raw.remoteLinks
    : Array.isArray(fields.remoteLinks)
      ? fields.remoteLinks
      : [];
  const remoteLinks = rawRemoteLinks
    .map((rl) => ({
      url: String(rl.url ?? rl.object?.url ?? ''),
      title: normalizeSingleLine(rl.title ?? rl.object?.title ?? '')
    }))
    .filter((rl) => rl.url);

  const rawIssueLinks = Array.isArray(raw.issueLinks)
    ? raw.issueLinks
    : Array.isArray(fields.issuelinks)
      ? fields.issuelinks
      : [];
  const issueLinks = rawIssueLinks
    .map((il) => ({
      type: normalizeSingleLine(il.type?.name ?? il.type ?? 'relates to'),
      key: String(il.key ?? il.outwardIssue?.key ?? il.inwardIssue?.key ?? '').toUpperCase()
    }))
    .filter((il) => il.key);

  const isDropped = DROPPED_STATUS_RE.test(status) || Boolean(resolution && DROPPED_RESOLUTION_RE.test(resolution));
  const isDuplicate = Boolean(resolution && /^duplicate$/i.test(resolution));

  return {
    key,
    summary,
    description,
    status,
    statusCategory,
    resolution,
    issueType,
    labels,
    comments,
    remoteLinks,
    issueLinks,
    url,
    isDropped,
    isDuplicate
  };
}

function inferStatusCategory(status) {
  if (/done|closed|resolved|complete|shipped/i.test(status)) return 'Done';
  if (/in progress|in review|dev|testing|qa|blocked/i.test(status)) return 'In Progress';
  return 'To Do';
}

/**
 * Builds the deterministic requirement x Jira coverage matrix, drift list,
 * and pre-filtered comment contradiction candidates for Rovo review.
 *
 * @param {object} input
 * @param {object} input.spec Output of parseConfluenceSpec()
 * @param {object} [input.epic] Optional epic metadata { key, summary, url }
 * @param {Array<object>} input.issues Jira issues (raw REST v3 or normalized)
 * @param {object} [input.options]
 */
export function buildCoverageMatrix(input) {
  const spec = input.spec;
  const options = input.options ?? {};
  const lexicalThreshold = options.lexicalThreshold ?? 0.30;
  const siteBaseUrl = options.siteBaseUrl ?? deriveSiteBaseUrl(input.epic?.url ?? spec?.url);

  const epicKey = input.epic?.key ? String(input.epic.key).toUpperCase() : null;
  const allNormalized = (input.issues ?? [])
    .map((raw) => normalizeJiraIssue(raw, siteBaseUrl))
    .filter((issue) => issue.key);

  // Exclude the parent Epic itself from child-issue tracing if it was included in the list.
  const issues = allNormalized.filter((issue) => issue.key !== epicKey && issue.issueType.toLowerCase() !== 'epic');
  const requirements = spec?.requirements ?? [];

  const idf = buildIdfMap(requirements);

  // Maps: reqId -> Map<issueKey, LinkRecord>
  const reqToIssues = new Map(requirements.map((r) => [r.id, new Map()]));
  const issueToReqs = new Map(issues.map((i) => [i.key, new Map()]));

  const addLink = (reqId, issueKey, signal) => {
    const existingReqMap = reqToIssues.get(reqId);
    const existingIssueMap = issueToReqs.get(issueKey);
    if (!existingReqMap || !existingIssueMap) return;

    const prev = existingReqMap.get(issueKey);
    if (!prev) {
      const record = {
        requirementId: reqId,
        issueKey,
        relation: signal.relation,
        confidence: signal.confidence,
        evidence: [signal.evidence]
      };
      existingReqMap.set(issueKey, record);
      existingIssueMap.set(reqId, record);
    } else {
      if (signal.confidence > prev.confidence) {
        prev.confidence = signal.confidence;
        prev.relation = signal.relation;
      }
      if (!prev.evidence.includes(signal.evidence)) {
        prev.evidence.push(signal.evidence);
      }
    }
  };

  // Precompute alias lookup for requirements
  const reqByAlias = new Map();
  for (const req of requirements) {
    reqByAlias.set(normalizeReqAlias(req.id), req);
    for (const alias of req.explicitIds ?? []) {
      reqByAlias.set(normalizeReqAlias(alias), req);
    }
  }

  // Pass 1: Explicit links (REQ-n references, spec mentions Jira key, remote links with anchors)
  for (const req of requirements) {
    for (const mentionedKey of req.mentionedIssueKeys ?? []) {
      if (issueToReqs.has(mentionedKey)) {
        addLink(req.id, mentionedKey, {
          relation: 'spec_mentions_issue',
          confidence: 0.98,
          evidence: `Spec ${req.id} (${req.sectionHeading}) explicitly references ${mentionedKey}`
        });
      }
    }
  }

  for (const issue of issues) {
    const searchable = [
      issue.summary,
      issue.description,
      issue.labels.join(' '),
      ...issue.comments.map((c) => c.body)
    ].join('\n');

    // 1a. Explicit REQ-n / FR-n / AC-n mentions in Jira issue
    for (const alias of extractExplicitReqIds(searchable)) {
      const matchedReq = reqByAlias.get(alias);
      if (matchedReq) {
        addLink(matchedReq.id, issue.key, {
          relation: 'explicit_req_ref',
          confidence: 1.0,
          evidence: `Jira ${issue.key} explicitly references ${alias}`
        });
      }
    }

    // 1b. Remote links / description URLs pointing to the Confluence spec page (and optional #anchor)
    const issueUrls = [
      ...issue.remoteLinks.map((rl) => rl.url),
      ...extractUrls(issue.description),
      ...issue.comments.flatMap((c) => extractUrls(c.body))
    ];

    let linksToSpecPage = false;
    const matchedAnchors = new Set();
    for (const u of issueUrls) {
      if (urlMatchesSpecPage(u, spec)) {
        linksToSpecPage = true;
        const hashIdx = u.indexOf('#');
        if (hashIdx >= 0) {
          matchedAnchors.add(normalizeAnchorForComparison(u.slice(hashIdx + 1)));
        }
      }
    }

    if (matchedAnchors.size > 0) {
      const anchoredReqs = requirements.filter((req) =>
        matchedAnchors.has(normalizeAnchorForComparison(req.sectionAnchor))
      );
      if (anchoredReqs.length === 1) {
        const req = anchoredReqs[0];
        addLink(req.id, issue.key, {
          relation: 'remote_link_anchor',
          confidence: 0.92,
          evidence: `Jira ${issue.key} links directly to spec section #${req.sectionAnchor}`
        });
      } else if (anchoredReqs.length > 1) {
        // Multi-requirement section: disambiguate within the anchored section via lexical overlap
        // so a section link doesn't falsely cover unrelated or deprecated sibling requirements.
        const scoredInSection = anchoredReqs
          .map((req) => ({ req, ...scoreLexicalOverlap(req, issue, idf) }))
          .filter((s) => s.score >= 0.15 && s.matchedTerms.length >= 1)
          .sort((a, b) => b.score - a.score);

        if (scoredInSection.length > 0) {
          const best = scoredInSection[0].score;
          const narrowed = scoredInSection.filter((s, idx) => idx < 2 && s.score >= best * 0.75);
          for (const match of narrowed) {
            addLink(match.req.id, issue.key, {
              relation: 'remote_link_anchor',
              confidence: Number(Math.min(0.95, 0.8 + match.score * 0.15).toFixed(2)),
              evidence: `Jira ${issue.key} links to #${match.req.sectionAnchor} and matches ${match.req.id} (terms: ${match.matchedTerms.slice(0, 4).join(', ')})`
            });
          }
        } else {
          for (const req of anchoredReqs.filter((r) => r.scopeStatus === 'in_scope')) {
            addLink(req.id, issue.key, {
              relation: 'remote_link_anchor_section',
              confidence: 0.6,
              evidence: `Jira ${issue.key} links to multi-item spec section #${req.sectionAnchor}`
            });
          }
        }
      }
    }

    // Pass 1.5 (deferred after Pass 1 completes for all issues): see Jira issueLinks propagation below.
    issue._linksToSpecPage = linksToSpecPage;
  }

  // Pass 1.5: Jira issueLinks propagation — if issue B links to issue A and A has a strong
  // requirement link, trace B to A's requirement(s) via `jira_issue_link`.
  for (const issue of issues) {
    if (issueToReqs.get(issue.key).size > 0) continue;
    for (const il of issue.issueLinks ?? []) {
      const targetLinks = issueToReqs.get(il.key);
      if (!targetLinks || targetLinks.size === 0) continue;
      for (const linkRec of targetLinks.values()) {
        if (!STRONG_RELATIONS.has(linkRec.relation)) continue;
        addLink(linkRec.requirementId, issue.key, {
          relation: 'jira_issue_link',
          confidence: 0.78,
          evidence: `Jira ${issue.key} links (${il.type}) to ${il.key}, which traces to ${linkRec.requirementId}`
        });
      }
    }
  }

  // Pass 2: Deterministic lexical fallback for issues still without an explicit or issueLink trace.
  // Marked as weak/suggested coverage rather than verified coverage.
  for (const issue of issues) {
    const linksToSpecPage = Boolean(issue._linksToSpecPage);
    if (issueToReqs.get(issue.key).size === 0) {
      const scored = [];
      for (const req of requirements) {
        const lex = scoreLexicalOverlap(req, issue, idf);
        const minScore = linksToSpecPage ? Math.max(0.20, lexicalThreshold - 0.10) : lexicalThreshold;
        if (lex.score >= minScore && lex.matchedTerms.length >= 2) {
          scored.push({ req, ...lex });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      if (scored.length > 0) {
        const bestScore = scored[0].score;
        const topMatches = scored.filter((s, idx) => idx < 2 && s.score >= bestScore * 0.8);
        for (const match of topMatches) {
          const confidence = Number(Math.min(0.72, (linksToSpecPage ? 0.55 : 0.42) + match.score * 0.3).toFixed(2));
          addLink(match.req.id, issue.key, {
            relation: linksToSpecPage ? 'remote_link_page_lexical' : 'lexical_match',
            confidence,
            evidence: `Deterministic lexical overlap (${Math.round(match.score * 100)}%, terms: ${match.matchedTerms.slice(0, 5).join(', ')})`
          });
        }
      }
    }
  }

  // Build matrix rows, drifts, and comment review candidates
  const issueByKey = new Map(issues.map((i) => [i.key, i]));
  const drifts = [];
  const commentReviewCandidates = [];
  let coveredRequirements = 0;
  let suggestedRequirements = 0;

  const matrixRows = requirements.map((req) => {
    const links = [...reqToIssues.get(req.id).values()].sort((a, b) => b.confidence - a.confidence);
    const linkedIssues = links.map((l) => issueByKey.get(l.issueKey)).filter(Boolean);
    const activeLinks = links.filter((l) => {
      const iss = issueByKey.get(l.issueKey);
      return iss && !iss.isDropped;
    });
    const activeLinkedIssues = linkedIssues.filter((i) => !i.isDropped);
    const droppedLinkedIssues = linkedIssues.filter((i) => i.isDropped);

    let coverageStatus = 'covered';
    if (req.scopeStatus === 'in_scope') {
      if (linkedIssues.length === 0) {
        coverageStatus = 'gap';
        drifts.push({
          id: `DRIFT-GAP-${req.id}`,
          type: 'requirement_gap',
          severity: req.normativeLevel === 'must' ? 'high' : 'medium',
          requirementId: req.id,
          sectionHeading: req.sectionHeading,
          sectionAnchor: req.sectionAnchor,
          sectionUrl: req.sectionUrl,
          issueKey: null,
          summary: `${req.id} ("${req.title}") has no linked Jira ticket.`,
          evidence: [
            `Requirement is in_scope (${req.normativeLevel}) under "${req.sectionPath.join(' > ') || spec.title}".`,
            'Zero Jira issues matched via REQ IDs, links, mentions, issueLinks, or lexical overlap.'
          ],
          suggestedAction: 'create_ticket'
        });
      } else if (activeLinkedIssues.length === 0 && droppedLinkedIssues.length > 0) {
        coverageStatus = 'status_mismatch';
        const droppedKeys = droppedLinkedIssues.map((i) => `${i.key} (${i.status}${i.resolution ? `/${i.resolution}` : ''})`).join(', ');
        const driftObj = {
          id: `DRIFT-STATUS-${req.id}`,
          type: 'status_mismatch',
          subtype: 'dropped_in_jira',
          severity: 'high',
          requirementId: req.id,
          sectionHeading: req.sectionHeading,
          sectionAnchor: req.sectionAnchor,
          sectionUrl: req.sectionUrl,
          issueKey: droppedLinkedIssues[0].key,
          summary: `${req.id} is still in scope in Confluence, but all mapped Jira ticket(s) are dropped: ${droppedKeys}.`,
          evidence: [
            `Spec ${req.id} scopeStatus is in_scope.`,
            `Mapped Jira issue(s) dropped/cancelled: ${droppedKeys}.`
          ],
          suggestedAction: 'suggest_redline'
        };
        driftObj.proposedWording = proposeRedlineWording({ drift: driftObj, requirement: req, issue: droppedLinkedIssues[0] });
        drifts.push(driftObj);
      } else {
        const hasVerifiedLink = activeLinks.some((l) => STRONG_RELATIONS.has(l.relation));
        if (hasVerifiedLink) {
          coverageStatus = 'covered';
          coveredRequirements += 1;
        } else {
          coverageStatus = 'suggested';
          suggestedRequirements += 1;
        }
      }
    } else {
      // out_of_scope or deprecated in Confluence
      if (activeLinkedIssues.length > 0) {
        coverageStatus = 'status_mismatch';
        for (const activeIssue of activeLinkedIssues) {
          const driftObj = {
            id: `DRIFT-STATUS-${req.id}-${activeIssue.key}`,
            type: 'status_mismatch',
            subtype: 'active_for_out_of_scope_req',
            severity: 'high',
            requirementId: req.id,
            sectionHeading: req.sectionHeading,
            sectionAnchor: req.sectionAnchor,
            sectionUrl: req.sectionUrl,
            issueKey: activeIssue.key,
            summary: `${activeIssue.key} (${activeIssue.status}) is active in Jira, but ${req.id} is marked ${req.scopeStatus} in Confluence.`,
            evidence: [
              `Spec ${req.id} scopeStatus is ${req.scopeStatus} under "${req.sectionPath.join(' > ')}".`,
              `Jira ${activeIssue.key} ("${activeIssue.summary}") is currently ${activeIssue.status}.`
            ],
            suggestedAction: 'suggest_redline'
          };
          driftObj.proposedWording = proposeRedlineWording({ drift: driftObj, requirement: req, issue: activeIssue });
          drifts.push(driftObj);
        }
      } else {
        coverageStatus = 'out_of_scope';
      }
    }

    // Pre-filter Jira comments on mapped issues for contradiction review (deterministic -> Rovo)
    for (const issue of linkedIssues) {
      const candidates = findCommentContradictionCandidates(req, issue);
      for (const candidate of candidates) {
        commentReviewCandidates.push(candidate);
        if (candidate.highSignal) {
          const driftObj = {
            id: `DRIFT-COMMENT-${req.id}-${issue.key}-${candidate.commentId}`,
            type: 'comment_contradiction_candidate',
            severity: candidate.hasNumericDivergence ? 'high' : 'medium',
            requirementId: req.id,
            sectionHeading: req.sectionHeading,
            sectionAnchor: req.sectionAnchor,
            sectionUrl: req.sectionUrl,
            issueKey: issue.key,
            commentId: candidate.commentId,
            commentUrl: candidate.commentUrl,
            verifiedByRovo: false,
            summary: `Comment by ${candidate.author} on ${issue.key} may contradict ${req.id}: ${candidate.signalSummary}`,
            evidence: [
              `Spec ${req.id}: "${truncate(req.text, 160)}"`,
              `Jira ${issue.key} comment #${candidate.commentId}: "${truncate(candidate.body, 180)}"`,
              ...candidate.signals.map((s) => s.detail)
            ],
            suggestedAction: 'suggest_redline'
          };
          driftObj.proposedWording = proposeRedlineWording({
            drift: driftObj,
            requirement: req,
            commentCandidate: candidate,
            issue
          });
          drifts.push(driftObj);
        }
      }
    }

    return {
      requirementId: req.id,
      requirementTitle: req.title,
      sectionPath: req.sectionPath,
      sectionAnchor: req.sectionAnchor,
      scopeStatus: req.scopeStatus,
      coverageStatus,
      cells: links.map((l) => {
        const issue = issueByKey.get(l.issueKey);
        return {
          issueKey: l.issueKey,
          issueSummary: issue?.summary ?? '',
          issueStatus: issue?.status ?? 'Unknown',
          isDropped: Boolean(issue?.isDropped),
          relation: l.relation,
          strength: STRONG_RELATIONS.has(l.relation) ? 'verified' : 'weak',
          confidence: l.confidence,
          evidence: l.evidence
        };
      })
    };
  });

  // Scope creep: active Epic tickets tracing to zero requirements
  const unmappedIssues = [];
  for (const issue of issues) {
    const mapped = issueToReqs.get(issue.key);
    if (mapped.size === 0) {
      unmappedIssues.push({
        key: issue.key,
        summary: issue.summary,
        status: issue.status,
        statusCategory: issue.statusCategory,
        isDropped: issue.isDropped,
        url: issue.url
      });
      if (!issue.isDropped) {
        const inFlightOrDone = issue.statusCategory === 'In Progress' || issue.statusCategory === 'Done';
        const driftObj = {
          id: `DRIFT-CREEP-${issue.key}`,
          type: 'scope_creep',
          severity: inFlightOrDone ? 'high' : 'medium',
          requirementId: null,
          sectionHeading: null,
          sectionAnchor: null,
          sectionUrl: spec?.url ?? null,
          issueKey: issue.key,
          summary: `${issue.key} ("${issue.summary}") traces to no requirement in "${spec?.title ?? 'the spec'}".`,
          evidence: [
            `Jira ${issue.key} is ${issue.status} (${issue.statusCategory}) with no matching REQ-n, spec link, or lexical requirement overlap.`
          ],
          suggestedAction: 'suggest_redline'
        };
        driftObj.proposedWording = proposeRedlineWording({ drift: driftObj, issue });
        drifts.push(driftObj);
      }
    }
  }

  // Sort drifts: high severity first, then status_mismatch -> comment_contradiction_candidate -> requirement_gap -> scope_creep
  const severityOrder = { high: 0, medium: 1, low: 2 };
  const typeOrder = {
    status_mismatch: 0,
    comment_contradiction_candidate: 1,
    requirement_gap: 2,
    scope_creep: 3
  };
  drifts.sort((a, b) =>
    (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9) ||
    (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9) ||
    a.id.localeCompare(b.id)
  );

  const activeReqCount = requirements.filter((r) => r.scopeStatus === 'in_scope').length;
  const coveragePercent = activeReqCount === 0 ? 100 : Math.round((coveredRequirements / activeReqCount) * 100);
  const includingSuggestedPercent = activeReqCount === 0
    ? 100
    : Math.round(((coveredRequirements + suggestedRequirements) / activeReqCount) * 100);

  const gapCount = drifts.filter((d) => d.type === 'requirement_gap').length;
  const scopeCreepCount = drifts.filter((d) => d.type === 'scope_creep').length;
  const statusMismatchCount = drifts.filter((d) => d.type === 'status_mismatch').length;
  const commentCandidateCount = commentReviewCandidates.length;

  const penalty = gapCount * 10 + statusMismatchCount * 15 + scopeCreepCount * 8 + commentReviewCandidates.filter((c) => c.highSignal).length * 10;
  const healthScore = Math.max(0, 100 - penalty);

  return {
    schemaVersion: '1.0.0',
    spec: {
      pageId: spec?.pageId ?? null,
      title: spec?.title ?? 'Untitled Spec',
      version: spec?.version ?? null,
      url: spec?.url ?? null,
      requirementCount: requirements.length,
      activeCount: activeReqCount,
      outOfScopeCount: requirements.length - activeReqCount
    },
    epic: {
      key: epicKey,
      summary: input.epic?.summary ?? null,
      url: input.epic?.url ?? null,
      issueCount: issues.length
    },
    summary: {
      coveragePercent,
      includingSuggestedPercent,
      coveredRequirements,
      suggestedRequirements,
      activeRequirements: activeReqCount,
      gapCount,
      scopeCreepCount,
      statusMismatchCount,
      commentCandidateCount,
      totalDrifts: drifts.length,
      healthScore
    },
    requirements,
    issues: issues.map((i) => ({
      key: i.key,
      summary: i.summary,
      status: i.status,
      statusCategory: i.statusCategory,
      resolution: i.resolution,
      issueType: i.issueType,
      isDropped: i.isDropped,
      url: i.url,
      commentCount: i.comments.length
    })),
    matrix: {
      rows: matrixRows,
      unmappedIssues
    },
    drifts,
    commentReviewCandidates
  };
}

function buildIdfMap(requirements) {
  const df = new Map();
  const totalDocs = Math.max(1, requirements.length);
  for (const req of requirements) {
    const terms = new Set([
      ...tokenize(req.text),
      ...tokenize(req.sectionHeading)
    ]);
    for (const term of terms) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  const idf = new Map();
  for (const [term, count] of df.entries()) {
    idf.set(term, Math.log((totalDocs + 1) / (count + 0.5)) + 1);
  }
  return idf;
}

function scoreLexicalOverlap(req, issue, idf) {
  const reqTokens = [...new Set([...tokenize(req.text), ...tokenize(req.sectionHeading)])];
  const issueTokens = [...new Set([...tokenize(issue.summary), ...tokenize(issue.description), ...tokenize(issue.labels.join(' '))])];
  if (reqTokens.length === 0 || issueTokens.length === 0) {
    return { score: 0, matchedTerms: [] };
  }

  const issueSet = new Set(issueTokens);
  const summarySet = new Set(tokenize(issue.summary));

  let matchedWeight = 0;
  let reqWeight = 0;
  let issueWeight = 0;
  const matchedTerms = [];

  for (const t of reqTokens) {
    const w = idf.get(t) ?? 1;
    reqWeight += w;
    if (issueSet.has(t)) {
      const summaryBoost = summarySet.has(t) ? 1.25 : 1.0;
      matchedWeight += w * summaryBoost;
      matchedTerms.push(t);
    }
  }
  for (const t of issueTokens) {
    issueWeight += idf.get(t) ?? 1;
  }

  // Bigram bonus for multi-word domain phrases (e.g. "rate_limit", "token_refresh", "audit_log")
  const reqBigrams = new Set(buildBigrams(tokenize(`${req.sectionHeading} ${req.text}`)));
  const issueBigrams = buildBigrams(tokenize(`${issue.summary} ${issue.description}`));
  let bigramMatches = 0;
  for (const bg of new Set(issueBigrams)) {
    if (reqBigrams.has(bg)) bigramMatches += 1;
  }

  const denom = Math.sqrt(reqWeight * issueWeight) || 1;
  const score = Math.min(1, (matchedWeight / denom) + bigramMatches * 0.12);
  return { score, matchedTerms };
}

function findCommentContradictionCandidates(req, issue) {
  const candidates = [];
  const reqQuantities = extractQuantities(req.text);

  for (const comment of issue.comments) {
    if (!comment.body || comment.body.length < 12) continue;

    const signals = [];
    let hasDecisionPhrase = false;
    for (const pattern of CONTRADICTION_PHRASES) {
      const m = comment.body.match(pattern.re);
      if (m) {
        hasDecisionPhrase = true;
        signals.push({
          kind: pattern.id,
          match: m[0],
          detail: `Comment contains change/decision signal "${m[0]}"`
        });
      }
    }

    // Numeric / unit divergence detection (e.g. spec: 100 MB vs comment: 25 MB, or 500ms vs 5s)
    const commentQuantities = extractQuantities(comment.body);
    let hasNumericDivergence = false;
    for (const rq of reqQuantities) {
      for (const cq of commentQuantities) {
        if (rq.dimension === cq.dimension && rq.baseValue !== cq.baseValue) {
          hasNumericDivergence = true;
          signals.push({
            kind: 'numeric_divergence',
            specValue: rq.raw,
            commentValue: cq.raw,
            dimension: rq.dimension,
            detail: `Numeric mismatch (${rq.dimension}): spec says "${rq.raw}", comment says "${cq.raw}"`
          });
        }
      }
    }

    if (signals.length > 0) {
      const highSignal = hasNumericDivergence || signals.length >= 2 || signals.some((s) => s.kind === 'descoped_or_dropped' || s.kind === 'switched_or_changed');
      candidates.push({
        requirementId: req.id,
        requirementTitle: req.title,
        requirementText: req.text,
        sectionHeading: req.sectionHeading,
        sectionAnchor: req.sectionAnchor,
        sectionUrl: req.sectionUrl,
        issueKey: issue.key,
        issueSummary: issue.summary,
        issueUrl: issue.url,
        commentId: comment.id,
        commentUrl: comment.url,
        author: comment.author,
        created: comment.created,
        body: comment.body,
        signals,
        hasNumericDivergence,
        hasDecisionPhrase,
        highSignal,
        signalSummary: signals.map((s) => s.detail).join('; '),
        needsRovoReview: true
      });
    }
  }

  return candidates;
}

function urlMatchesSpecPage(url, spec) {
  if (!url || !spec) return false;
  const baseUrl = url.split('#')[0].split('?')[0].replace(/\/$/, '');
  if (spec.url) {
    const specBase = spec.url.split('#')[0].split('?')[0].replace(/\/$/, '');
    if (baseUrl.toLowerCase() === specBase.toLowerCase()) return true;
  }
  if (spec.pageId) {
    const pageIdRe = new RegExp(`(?:/pages/|pageId=)${escapeRegExp(String(spec.pageId))}(?:\\b|/|#|$)`);
    if (pageIdRe.test(url)) return true;
  }
  return false;
}

function deriveSiteBaseUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function truncate(str, max) {
  const s = normalizeSingleLine(str);
  return s.length <= max ? s : `${s.slice(0, max - 3).trimEnd()}...`;
}
