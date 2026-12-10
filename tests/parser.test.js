import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConfluenceSpec } from '../src/core/parser.js';
import { extractExplicitReqIds } from '../src/core/text.js';
import {
  REAL_WORLD_ADF_PRD,
  REAL_WORLD_PAGE_URL
} from './fixtures/real-world-adf-prd.js';

test('parseConfluenceSpec (ADF): skips metadata table & background prose, anchors items with Title-Heading, classifies out-of-scope/deprecated', () => {
  const parsed = parseConfluenceSpec({
    pageId: '987654',
    title: 'Checkout Webhooks v2 PRD',
    url: REAL_WORLD_PAGE_URL,
    version: 12,
    body: REAL_WORLD_ADF_PRD
  });

  assert.equal(parsed.format, 'atlas_doc_format');
  assert.equal(parsed.pageId, '987654');
  assert.equal(parsed.version, 12);

  assert.ok(!parsed.requirements.some((r) => r.text.includes('Maya Chen')), 'metadata table must be skipped');
  assert.ok(!parsed.requirements.some((r) => r.text.includes('single cron worker')), 'background-only bullet must be skipped');

  const fr1 = parsed.requirements.find((r) => r.explicitIds.includes('FR-1'));
  assert.ok(fr1, 'FR-1 extracted');
  assert.equal(fr1.id, 'FR-1', 'explicit ID is preserved as stable primary ID');
  assert.equal(fr1.sectionAnchor, 'Functional-Requirements');
  assert.equal(fr1.sectionUrl, `${REAL_WORLD_PAGE_URL}#Functional-Requirements`);
  assert.equal(fr1.sourceType, 'table_row');
  assert.equal(fr1.scopeStatus, 'in_scope');
  assert.equal(fr1.normativeLevel, 'must');
  assert.deepEqual(fr1.mentionedIssueKeys, ['PAY-101']);

  const fr4 = parsed.requirements.find((r) => r.explicitIds.includes('FR-4'));
  assert.ok(fr4, 'FR-4 extracted');
  assert.equal(fr4.scopeStatus, 'deprecated');

  const xmlReq = parsed.requirements.find((r) => r.text.includes('XML soap callback'));
  assert.ok(xmlReq, 'struck-through requirement captured for reverse mismatch detection');
  assert.equal(xmlReq.scopeStatus, 'deprecated');

  const acItems = parsed.requirements.filter((r) => r.sourceType === 'acceptance_criteria');
  assert.equal(acItems.length, 2);
  assert.equal(acItems[0].sectionAnchor, 'Acceptance-Criteria');

  const smsReq = parsed.requirements.find((r) => r.text.includes('SMS fallback alerts'));
  assert.ok(smsReq);
  assert.equal(smsReq.scopeStatus, 'out_of_scope');
  assert.equal(smsReq.sectionAnchor, 'Out-of-Scope');

  assert.equal(parsed.outOfScopeCount, 3);
  assert.equal(parsed.activeCount, parsed.requirementCount - 3);
});

test('regression #1: expand/panel title scopes only its own children, pops cleanly, and does not mutate heading anchors', () => {
  const adf = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Functional Requirements' }] },
      {
        type: 'expand',
        attrs: { title: 'Out of Scope Ideas' },
        content: [
          {
            type: 'bulletList',
            content: [
              { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'GraphQL subscription streaming for webhooks.' }] }] }
            ]
          }
        ]
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Normal webhook delivery MUST enforce TLS 1.3.' }] }] }
        ]
      }
    ]
  };

  const parsed = parseConfluenceSpec({ pageId: '1', title: 'Expand Test', body: adf });
  const graphql = parsed.requirements.find((r) => r.text.includes('GraphQL'));
  const tls = parsed.requirements.find((r) => r.text.includes('TLS 1.3'));

  assert.ok(graphql);
  assert.equal(graphql.scopeStatus, 'out_of_scope');
  assert.equal(graphql.sectionAnchor, 'Functional-Requirements', 'expand title must not become a Confluence heading anchor');

  assert.ok(tls);
  assert.equal(tls.scopeStatus, 'in_scope', 'expand out-of-scope title must not leak to following siblings');
  assert.equal(tls.sectionAnchor, 'Functional-Requirements');
});

test('regression #2: EXPLICIT_REQ_ID_RE is case-sensitive with no space separator (no US-24 / SPEC-2 false links)', () => {
  assert.deepEqual(extractExplicitReqIds('Contact us 24 hours after spec 2 review and fr 3 check'), []);
  assert.deepEqual(extractExplicitReqIds('Covers US-24, SPEC-2, FR_3, and REQ-10.1'), ['US-24', 'SPEC-2', 'FR-3', 'REQ-10.1']);
});

test('regression #3: Cut-off Dates is in_scope, nested Open Questions is background, and Action/Impact columns are not Acceptance', () => {
  const md = [
    '## Functional Requirements',
    '| ID | Requirement | Action | Impact |',
    '| --- | --- | --- | --- |',
    '| FR-1 | Retry queue MUST honor backoff jitter. | Review logs | Low latency |',
    '',
    '### Cut-off Dates',
    '- Billing cut-off dates MUST lock at 23:59 UTC on month end.',
    '',
    '### Open Questions',
    '- Should we ask finance whether EU holidays shift invoicing?'
  ].join('\n');

  const parsed = parseConfluenceSpec({ title: 'Regex Edge Cases', body: md });

  const fr1 = parsed.requirements.find((r) => r.id === 'FR-1');
  assert.ok(fr1);
  assert.ok(!fr1.text.includes('Acceptance: Review logs'), '"Action" column must not match acceptance regex');
  assert.ok(!fr1.text.includes('Acceptance: Low latency'), '"Impact" column must not match acceptance regex');

  const cutoff = parsed.requirements.find((r) => r.text.includes('Billing cut-off dates'));
  assert.ok(cutoff, 'Cut-off Dates requirement extracted');
  assert.equal(cutoff.scopeStatus, 'in_scope', '"Cut-off Dates" must not match out-of-scope regex');

  const question = parsed.requirements.find((r) => r.text.includes('EU holidays'));
  assert.equal(question, undefined, 'child "Open Questions" under "Functional Requirements" must classify as background');
});

test('should-fix: preserves short requirements (SSO login, MFA), handles inlineCard attrs.data, and keeps IDs stable across edits', () => {
  const adf = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Requirements' }] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SSO login' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'MFA' }] }] },
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'Audit logs tracked in ' },
                  {
                    type: 'inlineCard',
                    attrs: {
                      data: {
                        url: 'https://acme-dev.atlassian.net/browse/SEC-77',
                        name: 'SEC-77 Audit Logging'
                      }
                    }
                  }
                ]
              }
            ]
          }
        ]
      }
    ]
  };

  const first = parseConfluenceSpec({ title: 'Auth', body: adf });
  assert.ok(first.requirements.some((r) => r.text === 'SSO login'), 'short "SSO login" preserved');
  assert.ok(first.requirements.some((r) => r.text === 'MFA'), 'short "MFA" preserved');
  const auditReq = first.requirements.find((r) => r.text.includes('Audit logs'));
  assert.ok(auditReq);
  assert.deepEqual(auditReq.mentionedIssueKeys, ['SEC-77']);
  assert.ok(auditReq.links.includes('https://acme-dev.atlassian.net/browse/SEC-77'));

  // Inserting a new bullet at the top must NOT shift existing stable IDs
  const edited = structuredClone(adf);
  edited.content[1].content.unshift({
    type: 'listItem',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hardware passkey enrollment' }] }]
  });
  const second = parseConfluenceSpec({ title: 'Auth', body: edited });
  const auditReqAfter = second.requirements.find((r) => r.text.includes('Audit logs'));
  assert.equal(auditReqAfter.id, auditReq.id, 'stable fingerprint-based REQ ID must not shift on top insertion');
});

test('parseConfluenceSpec (Storage XHTML): extracts headings, tables, task items, strikethroughs, and deduplicates anchors', () => {
  const storageHtml = `
    <ac:structured-macro ac:name="toc"></ac:structured-macro>
    <h2>1. Auth &amp; Sessions</h2>
    <ul>
      <li>Sessions MUST expire after 12 hours of inactivity (<a href="https://acme.atlassian.net/browse/SEC-42">SEC-42</a>).</li>
      <li><s>Allow passwordless telnet fallback for internal debugging.</s></li>
    </ul>
    <h2>2. Audit Trail</h2>
    <ac:task-list>
      <ac:task><ac:task-body>Emit immutable JSON audit events on every role escalation.</ac:task-body></ac:task>
    </ac:task-list>
    <h2>1. Auth &amp; Sessions</h2>
    <p>REQ-99: Duplicate heading anchor must deduplicate cleanly.</p>
  `;

  const parsed = parseConfluenceSpec({
    pageId: '555',
    title: 'Security Spec',
    url: 'https://acme.atlassian.net/wiki/spaces/SEC/pages/555/Security+Spec',
    body: storageHtml
  });

  assert.equal(parsed.format, 'storage');
  assert.equal(parsed.requirements.length, 4);

  const [r1, r2, r3, r4] = parsed.requirements;
  assert.deepEqual(r1.mentionedIssueKeys, ['SEC-42']);
  assert.equal(r1.sectionAnchor, '1-Auth-Sessions');
  assert.equal(r2.scopeStatus, 'deprecated');
  assert.equal(r3.sourceType, 'task_item');
  assert.equal(r3.sectionAnchor, '2-Audit-Trail');
  assert.equal(r4.sectionAnchor, '1-Auth-Sessions-1', 'duplicate heading anchor gets -1 suffix');
  assert.equal(r4.id, 'REQ-99');
});

test('regression Bug #5: parser ignores Approved/Suggested SpecDrift Redline callout panels even if sitting under Out of Scope', () => {
  const adf = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Functional Requirements' }] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'FR-1: Users MUST export CSV up to 10 MB (SPECDRIFT-2).' }] }] }
        ]
      },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Out of Scope' }] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PDF export formatting.' }] }] }
        ]
      },
      {
        type: 'panel',
        attrs: { panelType: 'info' },
        content: [
          { type: 'heading', attrs: { level: 4 }, content: [{ type: 'text', text: 'Approved SpecDrift Redline — FR-1' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Section: Functional Requirements | Requirement: FR-1' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Updated wording: FR-1: Users MUST export CSV up to 2 MB (SPECDRIFT-2).' }] }
        ]
      }
    ]
  };

  const parsed = parseConfluenceSpec({ pageId: '7274497', title: 'User Exports v1 PRD', body: adf });
  assert.equal(parsed.requirements.length, 2, 'must only extract FR-1 and Out of Scope PDF, never redline callout lines');
  assert.ok(!parsed.requirements.some((r) => r.id === 'FR-1-2' || r.id === 'FR-1-3'));
});
