import {
  adfBulletList,
  adfCode,
  adfDoc,
  adfHeading,
  adfLink,
  adfPanel,
  adfParagraph,
  adfStrong,
  adfText
} from './adf.js';
import { normalizeSingleLine } from './text.js';

/**
 * Builds a suggest-only Confluence redline payload (posted as a reviewable
 * footer comment, NEVER silently overwriting the PRD body).
 */
export function buildRedlineSuggestion(input) {
  const {
    spec,
    requirement = null,
    drift = null,
    proposedText,
    rationale,
    citationUrl = null,
    citationLabel = null
  } = input ?? {};

  if (!spec?.pageId && !spec?.title) {
    throw new Error('buildRedlineSuggestion requires spec metadata (pageId or title).');
  }
  const cleanProposed = normalizeSingleLine(proposedText ?? '');
  if (!cleanProposed) {
    throw new Error('buildRedlineSuggestion requires non-empty proposedText.');
  }

  const reqId = requirement?.id ?? drift?.requirementId ?? 'UNMAPPED';
  const sectionHeading = requirement?.sectionHeading ?? drift?.sectionHeading ?? spec.title;
  const sectionAnchor = requirement?.sectionAnchor ?? drift?.sectionAnchor ?? null;
  const sectionUrl = requirement?.sectionUrl ?? drift?.sectionUrl ?? spec.url ?? null;
  const currentText = requirement?.text ?? null;
  const resolvedCitationUrl = citationUrl ?? drift?.commentUrl ?? null;
  const resolvedCitationLabel = citationLabel
    ?? (drift?.issueKey && drift?.commentId
      ? `${drift.issueKey} (comment #${drift.commentId})`
      : drift?.issueKey ?? 'Jira evidence');
  const cleanRationale = normalizeSingleLine(
    rationale ?? drift?.summary ?? 'Detected spec drift against linked Jira work.'
  );

  const evidenceBullets = [
    [
      adfStrong('Target Requirement: '),
      adfCode(reqId),
      adfText(` — Section: ${sectionHeading}`),
      ...(sectionUrl ? [adfText(' ('), adfLink(`#${sectionAnchor ?? 'spec'}`, sectionUrl), adfText(')')] : [])
    ],
    [
      adfStrong('Citation: '),
      resolvedCitationUrl
        ? adfLink(resolvedCitationLabel, resolvedCitationUrl)
        : adfText(resolvedCitationLabel)
    ],
    [adfStrong('Rationale: '), adfText(cleanRationale)]
  ];

  const panelContent = [
    adfHeading(4, `SpecTally Suggested Redline — ${reqId}`),
    adfParagraph([
      adfText('This is a '),
      adfStrong('human-reviewable suggestion'),
      adfText('. SpecTally does not auto-edit Confluence PRDs; accept or edit the page manually if approved.')
    ]),
    adfBulletList(evidenceBullets)
  ];

  if (currentText) {
    panelContent.push(
      adfParagraph([adfStrong('Current spec wording: '), adfText(currentText)])
    );
  }
  panelContent.push(
    adfParagraph([adfStrong('Proposed redline: '), adfText(cleanProposed)])
  );

  const adf = adfDoc([adfPanel('warning', panelContent)]);

  const markdownLines = [
    `### SpecTally Suggested Redline — \`${reqId}\``,
    '> **Suggest-only:** Review and accept before updating the PRD body.',
    '',
    `- **Section:** ${sectionHeading}${sectionUrl ? ` ([#${sectionAnchor ?? 'spec'}](${sectionUrl}))` : ''}`,
    `- **Citation:** ${resolvedCitationUrl ? `[${resolvedCitationLabel}](${resolvedCitationUrl})` : resolvedCitationLabel}`,
    `- **Rationale:** ${cleanRationale}`
  ];
  if (currentText) {
    markdownLines.push(`- **Current spec wording:** ${currentText}`);
  }
  markdownLines.push(`- **Proposed redline:** ${cleanProposed}`);

  return {
    mode: 'suggest_comment',
    autoEditPage: false,
    approvalRequired: true,
    requirementId: reqId,
    sectionHeading,
    sectionAnchor,
    citations: [
      ...(sectionUrl ? [{ kind: 'confluence_requirement', label: `${reqId} (#${sectionAnchor ?? 'spec'})`, url: sectionUrl }] : []),
      ...(resolvedCitationUrl ? [{ kind: 'jira_evidence', label: resolvedCitationLabel, url: resolvedCitationUrl }] : [])
    ],
    confluenceFooterCommentPayload: {
      pageId: spec.pageId ? String(spec.pageId) : null,
      body: {
        representation: 'atlas_doc_format',
        value: JSON.stringify(adf)
      }
    },
    adf,
    markdownPreview: markdownLines.join('\n')
  };
}

/**
 * Builds a Jira ticket draft for an uncovered requirement.
 * Enforces explicit confirmation: never returns readyToCreate=true unless confirmed===true.
 */
export function buildMissingTicketDraft(input) {
  const {
    spec,
    requirement,
    projectKey,
    epicKey = null,
    issueType = 'Story',
    confirmed = false
  } = input ?? {};

  if (!requirement?.id || !requirement?.text) {
    throw new Error('buildMissingTicketDraft requires a parsed requirement with id and text.');
  }
  const cleanProjectKey = String(projectKey ?? '').trim().toUpperCase();
  if (!cleanProjectKey) {
    throw new Error('buildMissingTicketDraft requires projectKey.');
  }

  const summary = buildTicketSummary(requirement);
  const labels = ['spectally', requirement.id.toLowerCase()];
  const sectionRef = requirement.sectionPath?.length
    ? requirement.sectionPath.join(' > ')
    : requirement.sectionHeading ?? spec?.title ?? 'Spec';

  const descriptionBlocks = [
    adfHeading(3, `Traced Requirement: ${requirement.id}`),
    adfParagraph([
      adfStrong('Confluence Spec: '),
      spec?.url
        ? adfLink(spec.title ?? 'Confluence Spec', requirement.sectionUrl ?? spec.url)
        : adfText(spec?.title ?? 'Confluence Spec')
    ]),
    adfParagraph([adfStrong('Section: '), adfText(sectionRef)]),
    adfParagraph([adfStrong('Requirement Text: '), adfText(requirement.text)]),
    adfBulletList([
      [adfStrong('Requirement ID: '), adfCode(requirement.id)],
      [adfStrong('Normative Level: '), adfText(requirement.normativeLevel ?? 'info')],
      [adfStrong('Source Type: '), adfText(requirement.sourceType ?? 'bullet')]
    ])
  ];

  const fields = {
    project: { key: cleanProjectKey },
    issuetype: { name: issueType },
    summary,
    description: adfDoc(descriptionBlocks),
    labels
  };
  if (epicKey) {
    fields.parent = { key: String(epicKey).toUpperCase() };
  }

  const isConfirmed = confirmed === true;
  return {
    status: isConfirmed ? 'confirmed' : 'confirmation_required',
    readyToCreate: isConfirmed,
    requiresConfirmation: true,
    requirementId: requirement.id,
    confirmationPrompt: isConfirmed
      ? null
      : `Confirm creating Jira ${issueType} in project ${cleanProjectKey}${epicKey ? ` under epic ${epicKey}` : ''}: "${summary}"`,
    jiraIssuePayload: { fields }
  };
}

function buildTicketSummary(requirement) {
  const prefix = `[${requirement.id}] `;
  const title = normalizeSingleLine(requirement.title || requirement.text);
  const withoutDupPrefix = title.replace(new RegExp(`^\\[?${requirement.id}\\]?\\s*[:\\-]?\\s*`, 'i'), '');
  const combined = `${prefix}${withoutDupPrefix}`;
  return combined.length <= 120 ? combined : `${combined.slice(0, 117).trimEnd()}...`;
}

/**
 * Deterministically proposes replacement Confluence spec wording for a drift item
 * (never copying the raw drift rationale as if it were requirement text).
 */
export function proposeRedlineWording({ drift, requirement = null, commentCandidate = null, issue = null } = {}) {
  const reqText = normalizeSingleLine(requirement?.text ?? '');

  if (drift?.type === 'comment_contradiction_candidate') {
    const signals = commentCandidate?.signals ?? [];
    const numSignals = signals.filter((s) => s.kind === 'numeric_divergence' && s.specValue && s.commentValue);
    if (reqText && numSignals.length > 0) {
      let updated = reqText;
      for (const sig of numSignals) {
        const escaped = String(sig.specValue).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        updated = updated.replace(new RegExp(escaped, 'i'), String(sig.commentValue));
      }
      return updated;
    }
    if (reqText) {
      const ref = drift.issueKey ? `${drift.issueKey}${drift.commentId ? ` #${drift.commentId}` : ''}` : 'Jira comment';
      return `${reqText} (Updated per ${ref})`;
    }
  }

  if (drift?.type === 'status_mismatch') {
    const ref = drift.issueKey ? ` per ${drift.issueKey}` : '';
    if (drift.subtype === 'dropped_in_jira') {
      return `[OUT OF SCOPE / DEFERRED${ref}] ${reqText || drift.summary || ''}`.trim();
    }
    if (drift.subtype === 'active_for_out_of_scope_req') {
      return `[MOVED IN SCOPE${ref}] ${reqText || drift.summary || ''}`.trim();
    }
  }

  if (drift?.type === 'scope_creep') {
    const summary = normalizeSingleLine(issue?.summary ?? '');
    if (drift.issueKey && summary) {
      return `Add requirement covering ${drift.issueKey}: ${summary}`;
    }
  }

  return reqText || normalizeSingleLine(drift?.summary ?? '');
}

