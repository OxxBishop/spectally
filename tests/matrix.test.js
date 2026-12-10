import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSpecDrift } from '../src/core/index.js';
import {
  REAL_WORLD_ADF_PRD,
  REAL_WORLD_EPIC,
  REAL_WORLD_JIRA_ISSUES,
  REAL_WORLD_PAGE_URL
} from './fixtures/real-world-adf-prd.js';

test('analyzeSpecDrift: detects gaps, scope creep, both status mismatches, and numeric comment contradictions on realistic ADF PRD', () => {
  const result = analyzeSpecDrift({
    spec: {
      pageId: '987654',
      title: 'Checkout Webhooks v2 PRD',
      url: REAL_WORLD_PAGE_URL,
      version: 12,
      body: REAL_WORLD_ADF_PRD
    },
    epic: REAL_WORLD_EPIC,
    issues: REAL_WORLD_JIRA_ISSUES
  });

  assert.equal(result.schemaVersion, '1.0.0');
  assert.equal(result.epic.key, 'PAY-100');
  assert.equal(result.epic.issueCount, 6);
  assert.ok(!result.issues.some((i) => i.key === 'PAY-100'));

  // 1. FR-1 covered by PAY-101 via explicit spec mention + FR-1 ref
  const fr1Row = result.matrix.rows.find((r) => r.requirementId === 'FR-1');
  assert.equal(fr1Row.coverageStatus, 'covered');
  assert.equal(fr1Row.cells[0].issueKey, 'PAY-101');
  assert.equal(fr1Row.cells[0].strength, 'verified');
  assert.equal(fr1Row.cells[0].confidence, 1);

  // 1b. PAY-104 links to #non-functional-requirements (lowercase) and matches case-preserving #Non-Functional-Requirements
  //     and disambiguates ONLY to 100 MB (not 500 ms or deprecated XML)
  const req5Row = result.matrix.rows.find((r) => r.requirementTitle.includes('100 MB'));
  const req6Row = result.matrix.rows.find((r) => r.requirementTitle.includes('500 ms'));
  const req7Row = result.matrix.rows.find((r) => r.requirementTitle.includes('XML soap'));
  assert.equal(req5Row.cells.some((c) => c.issueKey === 'PAY-104' && c.relation === 'remote_link_anchor'), true);
  assert.equal(req6Row.cells.some((c) => c.issueKey === 'PAY-104'), false);
  assert.equal(req7Row.cells.some((c) => c.issueKey === 'PAY-104'), false);

  // 2. FR-3 mapped to PAY-103 (Won't Do) -> status_mismatch (dropped_in_jira)
  const droppedDrift = result.drifts.find(
    (d) => d.type === 'status_mismatch' && d.subtype === 'dropped_in_jira' && d.issueKey === 'PAY-103'
  );
  assert.ok(droppedDrift);
  assert.equal(droppedDrift.severity, 'high');

  // 3. Out-of-scope SMS fallback mapped to active PAY-105 -> status_mismatch (active_for_out_of_scope_req)
  const reverseMismatch = result.drifts.find(
    (d) => d.type === 'status_mismatch' && d.subtype === 'active_for_out_of_scope_req' && d.issueKey === 'PAY-105'
  );
  assert.ok(reverseMismatch);

  // 4. PAY-106 -> scope_creep
  const creepDrift = result.drifts.find((d) => d.type === 'scope_creep' && d.issueKey === 'PAY-106');
  assert.ok(creepDrift);
  assert.equal(creepDrift.severity, 'high');

  // 5. Gaps exist
  const gapDrifts = result.drifts.filter((d) => d.type === 'requirement_gap');
  assert.ok(gapDrifts.length >= 1);

  // 6. Comment contradiction candidates
  const pay102Candidate = result.commentReviewCandidates.find(
    (c) => c.issueKey === 'PAY-102' && c.commentId === '10002'
  );
  assert.ok(pay102Candidate);
  assert.equal(pay102Candidate.hasNumericDivergence, true);

  const pay104Candidate = result.commentReviewCandidates.find(
    (c) => c.issueKey === 'PAY-104' && c.commentId === '10004'
  );
  assert.ok(pay104Candidate);
  assert.equal(pay104Candidate.hasNumericDivergence, true);

  assert.equal(result.summary.scopeCreepCount, 1);
  assert.equal(result.summary.statusMismatchCount, 2);
});

test('should-fix: lexical-only matches report coverageStatus="suggested" (weak), not verified "covered"', () => {
  const md = [
    '## Functional Requirements',
    '- OAuth refresh tokens MUST rotate on every token exchange and revoke prior families on reuse.',
    '- Export compliance audit logs in NDJSON format with SHA-256 checksums.'
  ].join('\n');

  const result = analyzeSpecDrift({
    spec: { pageId: '777', title: 'Auth & Compliance', body: md },
    issues: [
      {
        key: 'AUTH-11',
        summary: 'Rotate OAuth refresh tokens on exchange and detect reuse',
        description: 'Revokes token family whenever a rotated refresh token is replayed.',
        status: 'In Progress',
        statusCategory: 'In Progress'
      }
    ]
  });

  const row1 = result.matrix.rows[0];
  const row2 = result.matrix.rows[1];
  assert.equal(row1.coverageStatus, 'suggested', 'lexical-only match must be reported as suggested, not covered');
  assert.equal(row1.cells[0].issueKey, 'AUTH-11');
  assert.equal(row1.cells[0].relation, 'lexical_match');
  assert.equal(row1.cells[0].strength, 'weak');
  assert.equal(row2.coverageStatus, 'gap');

  assert.equal(result.summary.coveragePercent, 0, 'verified coveragePercent must not be inflated by weak lexical links');
  assert.equal(result.summary.includingSuggestedPercent, 50);
  assert.equal(result.summary.suggestedRequirements, 1);
  assert.equal(result.summary.gapCount, 1);
  assert.equal(result.summary.scopeCreepCount, 0);
});

test('should-fix: Jira issueLinks propagate coverage from a verified ticket to linked implementation tickets', () => {
  const md = [
    '## Requirements',
    '- FR-1: Webhook deliveries MUST include an HMAC-SHA256 signature header.'
  ].join('\n');

  const result = analyzeSpecDrift({
    spec: { pageId: '900', title: 'Webhooks', body: md },
    issues: [
      {
        key: 'PAY-1',
        summary: 'FR-1: HMAC-SHA256 webhook signing',
        status: 'In Progress',
        statusCategory: 'In Progress'
      },
      {
        key: 'PAY-2',
        summary: 'Provision KMS signing key rotation job',
        status: 'To Do',
        statusCategory: 'To Do',
        issueLinks: [{ type: 'Blocks', key: 'PAY-1' }]
      }
    ]
  });

  const row = result.matrix.rows[0];
  assert.equal(row.coverageStatus, 'covered');
  assert.ok(row.cells.some((c) => c.issueKey === 'PAY-2' && c.relation === 'jira_issue_link'));
  assert.equal(result.summary.scopeCreepCount, 0, 'linked dependency ticket must not be falsely flagged as scope creep');
});

test('analyzeSpecDrift: duplicate dropped ticket alongside an active replacement ticket does NOT raise false status_mismatch', () => {
  const md = [
    '## Requirements',
    '- REQ-1: Rate limiter MUST enforce 1000 rpm per tenant API key.'
  ].join('\n');

  const result = analyzeSpecDrift({
    spec: { pageId: '888', title: 'Gateway Limits', body: md },
    issues: [
      {
        key: 'GW-1',
        summary: 'REQ-1: Tenant rate limiter',
        status: 'Closed',
        resolution: 'Duplicate'
      },
      {
        key: 'GW-2',
        summary: 'REQ-1: Implement Redis sliding-window tenant rate limiter',
        status: 'In Progress',
        statusCategory: 'In Progress'
      }
    ]
  });

  assert.equal(result.matrix.rows[0].coverageStatus, 'covered');
  assert.equal(result.summary.statusMismatchCount, 0);
  assert.equal(result.summary.coveragePercent, 100);
});
