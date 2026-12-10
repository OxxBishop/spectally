import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMissingTicketDraft,
  buildRedlineSuggestion,
  proposeRedlineWording
} from '../src/core/actions.js';

const SAMPLE_SPEC = {
  pageId: '987654',
  title: 'Checkout Webhooks v2 PRD',
  url: 'https://acme-dev.atlassian.net/wiki/spaces/ENG/pages/987654/Checkout+Webhooks+v2+PRD'
};

const SAMPLE_REQ = {
  id: 'REQ-5',
  title: 'Webhook payload size MUST support up to 100 MB batch event envelopes',
  text: 'Webhook payload size MUST support up to 100 MB batch event envelopes.',
  sectionPath: ['Non-Functional Requirements'],
  sectionHeading: 'Non-Functional Requirements',
  sectionAnchor: 'non-functional-requirements',
  sectionUrl: `${SAMPLE_SPEC.url}#non-functional-requirements`,
  sourceType: 'bullet',
  normativeLevel: 'must'
};

test('buildRedlineSuggestion: always suggests via comment (autoEditPage=false) with citations and valid ADF payload', () => {
  const suggestion = buildRedlineSuggestion({
    spec: SAMPLE_SPEC,
    requirement: SAMPLE_REQ,
    drift: {
      issueKey: 'PAY-104',
      commentId: '10004',
      commentUrl: 'https://acme-dev.atlassian.net/browse/PAY-104?focusedCommentId=10004',
      summary: 'Comment caps payload at 25 MB instead of 100 MB.'
    },
    proposedText: 'Webhook payload size MUST support up to 25 MB batch event envelopes (per API Gateway cap).'
  });

  assert.equal(suggestion.mode, 'suggest_comment');
  assert.equal(suggestion.autoEditPage, false);
  assert.equal(suggestion.approvalRequired, true);
  assert.equal(suggestion.confluenceFooterCommentPayload.pageId, '987654');
  assert.equal(suggestion.confluenceFooterCommentPayload.body.representation, 'atlas_doc_format');

  const parsedAdf = JSON.parse(suggestion.confluenceFooterCommentPayload.body.value);
  assert.equal(parsedAdf.type, 'doc');
  assert.equal(parsedAdf.content[0].type, 'panel');

  assert.equal(suggestion.citations.length, 2);
  assert.ok(suggestion.markdownPreview.includes('REQ-5'));
  assert.ok(suggestion.markdownPreview.includes('PAY-104'));
  assert.ok(suggestion.markdownPreview.includes('25 MB'));
});

test('buildMissingTicketDraft: requires explicit confirmation before readyToCreate=true', () => {
  const unconfirmed = buildMissingTicketDraft({
    spec: SAMPLE_SPEC,
    requirement: SAMPLE_REQ,
    projectKey: 'pay',
    epicKey: 'PAY-100'
  });

  assert.equal(unconfirmed.status, 'confirmation_required');
  assert.equal(unconfirmed.readyToCreate, false);
  assert.equal(unconfirmed.requiresConfirmation, true);
  assert.ok(unconfirmed.confirmationPrompt.includes('PAY'));
  assert.equal(unconfirmed.jiraIssuePayload.fields.project.key, 'PAY');
  assert.equal(unconfirmed.jiraIssuePayload.fields.parent.key, 'PAY-100');
  assert.deepEqual(unconfirmed.jiraIssuePayload.fields.labels, ['spectally', 'req-5']);
  assert.ok(unconfirmed.jiraIssuePayload.fields.summary.startsWith('[REQ-5] '));

  const confirmed = buildMissingTicketDraft({
    spec: SAMPLE_SPEC,
    requirement: SAMPLE_REQ,
    projectKey: 'PAY',
    epicKey: 'PAY-100',
    confirmed: true
  });

  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.readyToCreate, true);
  assert.equal(confirmed.confirmationPrompt, null);
});

test('proposeRedlineWording (QA bug #2 regression): substitutes numeric divergence into requirement text instead of copying rationale', () => {
  const reworded = proposeRedlineWording({
    drift: {
      type: 'comment_contradiction_candidate',
      issueKey: 'SPECDRIFT-2',
      commentId: '84900',
      summary: 'Comment by QA on SPECDRIFT-2 may contradict FR-1: Numeric mismatch (size_kb): spec says "10 MB", comment says "2 MB"'
    },
    requirement: {
      id: 'FR-1',
      text: 'FR-1: Users MUST be able to export orders to CSV up to 10 MB (SPECDRIFT-2).'
    },
    commentCandidate: {
      signals: [{ kind: 'numeric_divergence', specValue: '10 MB', commentValue: '2 MB', dimension: 'size_kb' }]
    }
  });

  assert.equal(reworded, 'FR-1: Users MUST be able to export orders to CSV up to 2 MB (SPECDRIFT-2).');
  assert.ok(!reworded.includes('Comment by QA'), 'must propose updated requirement wording, not drift rationale');

  const droppedWording = proposeRedlineWording({
    drift: { type: 'status_mismatch', subtype: 'dropped_in_jira', issueKey: 'PAY-103' },
    requirement: { text: 'Merchants MUST be able to replay failed webhooks.' }
  });
  assert.equal(droppedWording, '[OUT OF SCOPE / DEFERRED per PAY-103] Merchants MUST be able to replay failed webhooks.');

  const creepWording = proposeRedlineWording({
    drift: { type: 'scope_creep', issueKey: 'SPECDRIFT-3' },
    issue: { summary: 'Add confetti animation to settings page' }
  });
  assert.equal(creepWording, 'Add requirement covering SPECDRIFT-3: Add confetti animation to settings page');
});
