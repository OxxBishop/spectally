import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanelHandlers } from '../src/resolvers/panel.js';
import { discoverConfluenceSpecForJiraIssue } from '../src/atlassian/discovery.js';
import {
  REAL_WORLD_ADF_PRD,
  REAL_WORLD_JIRA_ISSUES,
  REAL_WORLD_SITE_URL
} from './fixtures/real-world-adf-prd.js';

function createPanelMocks() {
  const storageMap = new Map();
  const storage = {
    async get(k) { return storageMap.get(k); },
    async set(k, v) { storageMap.set(k, v); }
  };

  let pageVersion = 12;
  let currentAdf = structuredClone(REAL_WORLD_ADF_PRD);
  const footerComments = [];
  const createdIssues = [];
  const pageUpdates = [];
  let issueCounter = 300;

  const issuesByKey = new Map(
    REAL_WORLD_JIRA_ISSUES.map((raw) => {
      const cloned = structuredClone(raw);
      if (cloned.key !== 'PAY-100') {
        cloned.fields.parent = { key: 'PAY-100', fields: { issuetype: { name: 'Epic' } } };
      }
      return [cloned.key, cloned];
    })
  );

  const client = {
    siteUrl: REAL_WORLD_SITE_URL,
    async getConfluencePage(pageId) {
      return {
        id: String(pageId),
        title: 'Checkout Webhooks v2 PRD',
        version: { number: pageVersion },
        _links: { webui: `/spaces/ENG/pages/${pageId}/Checkout+Webhooks+v2+PRD` },
        body: { atlas_doc_format: { value: JSON.stringify(currentAdf) } }
      };
    },
    async listConfluenceSpaces() {
      return [{ id: 'SPACE-SD', key: 'SPECDRIFT', name: 'SpecDrift', type: 'global' }];
    },
    async createConfluencePage({ spaceId, title, adfBody }) {
      return {
        id: '999001',
        spaceId,
        title,
        _links: { webui: '/spaces/SPECDRIFT/pages/999001/Demo' },
        body: { atlas_doc_format: { value: JSON.stringify(adfBody) } }
      };
    },
    async createConfluenceFooterComment({ pageId, adf }) {
      const c = { id: `fc-${footerComments.length + 1}`, pageId, adf };
      footerComments.push(c);
      return c;
    },
    async updateConfluencePage({ pageId, title, nextVersionNumber, adfBody, versionMessage }) {
      pageVersion = nextVersionNumber;
      currentAdf = adfBody;
      pageUpdates.push({ pageId, title, nextVersionNumber, adfBody, versionMessage });
      return { id: pageId, version: { number: nextVersionNumber } };
    },
    async getJiraIssue(key) {
      return structuredClone(issuesByKey.get(String(key).toUpperCase()));
    },
    async getJiraRemoteLinks(key) {
      return structuredClone(issuesByKey.get(String(key).toUpperCase())?.remoteLinks ?? []);
    },
    async searchJiraIssues() {
      return [...issuesByKey.values()].filter((i) => i.key !== 'PAY-100').map((i) => structuredClone(i));
    },
    async listJiraProjects() {
      return [{ key: 'SPECDRIFT', name: 'SpecDrift' }];
    },
    async createJiraIssue(payload) {
      issueCounter += 1;
      const key = `${payload.fields.project.key}-${issueCounter}`;
      createdIssues.push({ key, payload });
      return { id: String(issueCounter), key };
    },
    async addJiraComment() { return { id: 'c-1' }; },
    async addJiraRemoteLink() { return { id: 'rl-1' }; }
  };

  const handlers = createPanelHandlers({
    createClient: () => client,
    storage
  });

  return { handlers, footerComments, createdIssues, pageUpdates };
}

test('panelResolver: loads page coverage matrix, posts redline comment into per-page pending index, and approves in 1 click', async () => {
  const { handlers, footerComments, pageUpdates } = createPanelMocks();

  // 1. Load panel state using Confluence extension context content.id
  const initial = await handlers.getPanelState({
    payload: {},
    context: { siteUrl: REAL_WORLD_SITE_URL, extension: { content: { id: '987654' } } }
  });
  assert.equal(initial.analysis.spec.pageId, '987654');
  assert.equal(initial.analysis.epic.key, 'PAY-100');
  assert.equal(initial.pendingRedlines.length, 0);

  // 2. Preview & confirm redline comment
  const preview = await handlers.previewRedline({
    payload: {
      pageId: '987654',
      requirementId: 'REQ-5',
      issueKey: 'PAY-104',
      rationale: 'Gateway cap is now 25 MB.',
      proposedText: 'Webhook payload size MUST support up to 25 MB batch event envelopes.'
    }
  });
  assert.equal(preview.posted, false);
  assert.equal(footerComments.length, 0);

  const posted = await handlers.confirmRedline({
    payload: {
      pageId: '987654',
      requirementId: 'REQ-5',
      issueKey: 'PAY-104',
      rationale: 'Gateway cap is now 25 MB.',
      proposedText: 'Webhook payload size MUST support up to 25 MB batch event envelopes.',
      draftId: preview.draftId,
      confirmNonce: preview.confirmNonce
    }
  });
  assert.equal(posted.posted, true);
  assert.equal(footerComments.length, 1);
  assert.ok(posted.pendingRedline, 'confirmRedline must return pendingRedline for instant optimistic UI update');
  assert.equal(posted.pendingRedline.status, 'pending_approval');

  // 2b. Fast KVS-only getPendingRedlines resolver returns the new suggestion without full Jira scan
  const fastList = await handlers.getPendingRedlines({
    payload: { pageId: '987654', currentPageVersion: 12 }
  });
  assert.equal(fastList.pendingRedlines.length, 1);
  assert.equal(fastList.pendingRedlines[0].isStale, false);

  // 3. Reloading panel state lists the newly suggested redline under pendingRedlines
  const afterSuggest = await handlers.getPanelState({
    payload: { pageId: '987654' }
  });
  assert.equal(afterSuggest.pendingRedlines.length, 1);
  assert.equal(afterSuggest.pendingRedlines[0].status, 'pending_approval');

  // 4. 1-click Approve & Apply Redline updates Confluence page version 12 -> 13
  const approved = await handlers.approveRedline({
    payload: {
      suggestionId: afterSuggest.pendingRedlines[0].suggestionId,
      approvalNonce: afterSuggest.pendingRedlines[0].approvalNonce
    }
  });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.appliedVersion, 13);
  assert.equal(pageUpdates.length, 1);

  // 5. Bug #5 regression: re-scanning after Approve & Apply must NOT parse the redline callout
  //    as phantom requirements or degrade coverage/health, AND the callout must sit under its own
  //    target section (before "Out of Scope"), not at page end under "Out of Scope".
  const afterApprove = await handlers.getPanelState({ payload: { pageId: '987654' } });
  assert.equal(afterApprove.analysis.spec.requirementCount, initial.analysis.spec.requirementCount, 'approved redline panel must not add phantom requirements');
  assert.equal(afterApprove.analysis.summary.statusMismatchCount, initial.analysis.summary.statusMismatchCount, 'approved redline panel must not create false status mismatches');
  assert.equal(afterApprove.analysis.summary.healthScore, initial.analysis.summary.healthScore, 'approved redline panel must not degrade health score');

  const updatedBlocks = pageUpdates[0].adfBody.content;
  const panelIdx = updatedBlocks.findIndex((b) => b.type === 'panel' && JSON.stringify(b).includes('Approved SpecTally Redline'));
  const outOfScopeIdx = updatedBlocks.findIndex((b) => b.type === 'heading' && JSON.stringify(b).includes('Out of Scope'));
  assert.ok(panelIdx > 0, 'approved redline panel inserted');
  assert.ok(panelIdx < outOfScopeIdx, 'approved redline panel must be placed under its own section before Out of Scope');
});

test('panelResolver: previews and creates missing Jira ticket and empty-site demo seed', async () => {
  const { handlers, createdIssues } = createPanelMocks();

  const ticketPreview = await handlers.previewTicket({
    payload: { pageId: '987654', requirementId: 'REQ-6', epicKey: 'PAY-100', projectKey: 'PAY' }
  });
  assert.equal(ticketPreview.created, false);

  const ticketCreated = await handlers.confirmTicket({
    payload: {
      pageId: '987654',
      requirementId: 'REQ-6',
      epicKey: 'PAY-100',
      projectKey: 'PAY',
      draftId: ticketPreview.draftId,
      confirmNonce: ticketPreview.confirmNonce
    }
  });
  assert.equal(ticketCreated.created, true);
  assert.equal(ticketCreated.issueKey, 'PAY-301');

  const seedPreview = await handlers.previewSeed({ payload: {} });
  assert.equal(seedPreview.seeded, false);
  assert.equal(seedPreview.projectKey, 'SPECDRIFT');

  const seeded = await handlers.confirmSeed({
    payload: {
      spaceId: seedPreview.spaceId,
      projectKey: seedPreview.projectKey,
      draftId: seedPreview.draftId,
      confirmNonce: seedPreview.confirmNonce
    }
  });
  assert.equal(seeded.seeded, true);
  assert.equal(createdIssues.length, 7); // 1 missing ticket + 1 demo Epic + 5 demo children
});

test('panelResolver regression: handles no linked epic cleanly without crashing', async () => {
  const storageMap = new Map();
  const storage = {
    async get(k) { return storageMap.get(k); },
    async set(k, v) { storageMap.set(k, v); }
  };

  const client = {
    siteUrl: REAL_WORLD_SITE_URL,
    async getConfluencePage(pageId) {
      return {
        id: String(pageId),
        title: 'Standalone Unlinked PRD',
        version: { number: 3 },
        _links: { webui: `/spaces/ENG/pages/${pageId}/Standalone` },
        body: {
          atlas_doc_format: {
            value: JSON.stringify({
              type: 'doc',
              version: 1,
              content: [
                { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Requirements' }] },
                {
                  type: 'bulletList',
                  content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'API MUST enforce TLS 1.3.' }] }] }
                  ]
                }
              ]
            })
          }
        }
      };
    },
    async searchJiraIssues() { return []; },
    async getJiraRemoteLinks() { return []; }
  };

  const handlers = createPanelHandlers({ createClient: () => client, storage });
  const state = await handlers.getPanelState({ payload: { pageId: '501' } });

  assert.equal(state.analysis.epic.key, null);
  assert.equal(state.analysis.discoveryMethod, 'none_found');
  assert.equal(state.analysis.summary.gapCount, 1);
  assert.equal(state.analysis.summary.coveragePercent, 0);
  assert.equal(state.analysis.truncation.truncated, false);
});

test('panelResolver regression: handles a PRD with zero requirements cleanly', async () => {
  const storageMap = new Map();
  const storage = {
    async get(k) { return storageMap.get(k); },
    async set(k, v) { storageMap.set(k, v); }
  };

  const client = {
    siteUrl: REAL_WORLD_SITE_URL,
    async getConfluencePage(pageId) {
      return {
        id: String(pageId),
        title: 'Empty Draft Page',
        version: { number: 1 },
        _links: { webui: `/spaces/ENG/pages/${pageId}/Empty` },
        body: {
          atlas_doc_format: {
            value: JSON.stringify({
              type: 'doc',
              version: 1,
              content: [
                { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Background' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Initial notes before requirements are written.' }] }
              ]
            })
          }
        }
      };
    },
    async searchJiraIssues() { return []; },
    async getJiraRemoteLinks() { return []; }
  };

  const handlers = createPanelHandlers({ createClient: () => client, storage });
  const state = await handlers.getPanelState({ payload: { pageId: '502' } });

  assert.equal(state.analysis.spec.requirementCount, 0);
  assert.equal(state.analysis.matrix.rows.length, 0);
  assert.equal(state.analysis.summary.coveragePercent, 100);
  assert.equal(state.pendingRedlinesMeta.truncated, false);
});

test('panelResolver regression: paginates epic with >50 issues and reports truncated=true when issue cap is hit', async () => {
  const storageMap = new Map();
  const storage = {
    async get(k) { return storageMap.get(k); },
    async set(k, v) { storageMap.set(k, v); }
  };

  const all65 = Array.from({ length: 65 }, (_, idx) => ({
    key: `BIG-${idx + 2}`,
    fields: {
      summary: `REQ-1 child task ${idx + 2}`,
      issuetype: { name: 'Task' },
      status: { name: 'In Progress', statusCategory: { name: 'In Progress' } }
    }
  }));

  const client = {
    siteUrl: REAL_WORLD_SITE_URL,
    async getConfluencePage(pageId) {
      return {
        id: String(pageId),
        title: 'Large Epic PRD',
        version: { number: 4 },
        _links: { webui: `/spaces/ENG/pages/${pageId}/Large` },
        body: {
          atlas_doc_format: {
            value: JSON.stringify({
              type: 'doc',
              version: 1,
              content: [
                { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Requirements' }] },
                {
                  type: 'bulletList',
                  content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'REQ-1: Process all batch jobs reliably.' }] }] }
                  ]
                }
              ]
            })
          }
        }
      };
    },
    async getJiraIssue(key) {
      return { key, fields: { summary: 'Big Epic', issuetype: { name: 'Epic' } } };
    },
    async searchJiraIssues(jql, { nextPageToken }) {
      if (!nextPageToken) {
        return { issues: all65.slice(0, 50), nextPageToken: 'p2', isLast: false };
      }
      return { issues: all65.slice(50), nextPageToken: null, isLast: true };
    },
    async getJiraRemoteLinks() { return []; }
  };

  const handlers = createPanelHandlers({ createClient: () => client, storage });

  // Full fetch (>50 issues across 2 pages)
  const fullState = await handlers.getPanelState({ payload: { pageId: '503', epicKey: 'BIG-1' } });
  assert.equal(fullState.analysis.epic.issueCount, 65);
  assert.equal(fullState.analysis.truncation.truncated, false);
  assert.equal(fullState.analysis.truncation.fetchedIssues, 65);

  // Hitting cap (maxIssues: 50 while page 2 still exists) reports explicit truncated=true + counts
  const cappedState = await handlers.getPanelState({ payload: { pageId: '503', epicKey: 'BIG-1', maxIssues: 50 } });
  assert.equal(cappedState.analysis.epic.issueCount, 50);
  assert.equal(cappedState.analysis.truncation.truncated, true);
  assert.equal(cappedState.analysis.truncation.fetchedIssues, 50);
  assert.equal(cappedState.analysis.truncation.maxIssues, 50);
});

test('panelResolver regression: detects stale redlines when Confluence page edits advance version and refuses to apply', async () => {
  const storageMap = new Map();
  const storage = {
    async get(k) { return storageMap.get(k); },
    async set(k, v) { storageMap.set(k, v); }
  };

  let pageVersion = 12;
  let updateCalls = 0;

  const client = {
    siteUrl: REAL_WORLD_SITE_URL,
    async getConfluencePage(pageId) {
      return {
        id: String(pageId),
        title: 'Checkout Webhooks v2 PRD',
        version: { number: pageVersion },
        _links: { webui: `/spaces/ENG/pages/${pageId}/Checkout` },
        body: { atlas_doc_format: { value: JSON.stringify(REAL_WORLD_ADF_PRD) } }
      };
    },
    async createConfluenceFooterComment({ pageId }) {
      return { id: 'fc-stale', pageId };
    },
    async updateConfluencePage() {
      updateCalls += 1;
      return { version: { number: pageVersion + 1 } };
    },
    async getJiraIssue(key) {
      const found = REAL_WORLD_JIRA_ISSUES.find((i) => i.key === key);
      return structuredClone(found);
    },
    async getJiraRemoteLinks() { return []; },
    async searchJiraIssues() { return []; }
  };

  const handlers = createPanelHandlers({ createClient: () => client, storage });

  const preview = await handlers.previewRedline({
    payload: {
      pageId: '987654',
      requirementId: 'FR-2',
      issueKey: 'PAY-102',
      rationale: 'Retries lowered to 3 attempts.',
      proposedText: 'Failed webhook deliveries MUST retry up to 3 attempts.'
    }
  });
  const posted = await handlers.confirmRedline({
    payload: {
      pageId: '987654',
      requirementId: 'FR-2',
      issueKey: 'PAY-102',
      rationale: 'Retries lowered to 3 attempts.',
      proposedText: 'Failed webhook deliveries MUST retry up to 3 attempts.',
      draftId: preview.draftId,
      confirmNonce: preview.confirmNonce
    }
  });
  assert.equal(posted.basePageVersion, 12);

  // Someone edits the Confluence page externally (v12 -> v13)
  pageVersion = 13;

  // Panel state flags the pending redline as stale immediately
  const stateAfterEdit = await handlers.getPanelState({ payload: { pageId: '987654' } });
  assert.equal(stateAfterEdit.pendingRedlines.length, 1);
  assert.equal(stateAfterEdit.pendingRedlines[0].isStale, true);

  // Attempting to approve refuses cleanly with a clear error and ZERO page updates
  await assert.rejects(
    () => handlers.approveRedline({
      payload: { suggestionId: posted.suggestionId, approvalNonce: posted.approvalNonce }
    }),
    /Stale redline.*changed from version 12 to version 13/
  );
  assert.equal(updateCalls, 0);
});

test('panelResolver regression: exposes pendingRedlinesMeta.truncated=true with counts when >50 redlines exist', async () => {
  const { handlers } = createPanelMocks();

  for (let i = 1; i <= 52; i += 1) {
    const p = await handlers.previewRedline({
      payload: {
        pageId: '987654',
        requirementId: 'FR-1',
        rationale: `Update #${i}`,
        proposedText: `Proposed text revision #${i}`
      }
    });
    await handlers.confirmRedline({
      payload: {
        pageId: '987654',
        requirementId: 'FR-1',
        rationale: `Update #${i}`,
        proposedText: `Proposed text revision #${i}`,
        draftId: p.draftId,
        confirmNonce: p.confirmNonce
      }
    });
  }

  const state = await handlers.getPanelState({ payload: { pageId: '987654' } });
  assert.equal(state.pendingRedlines.length, 50);
  assert.equal(state.pendingRedlinesMeta.truncated, true);
  assert.equal(state.pendingRedlinesMeta.shownCount, 50);
  assert.equal(state.pendingRedlinesMeta.totalCount, 52);
  assert.equal(state.pendingRedlinesMeta.cap, 50);
});

test('jiraPanelResolver: auto-discovers linked PRD on child issue via remoteLink and highlights focusedIssueKey', async () => {
  const { handlers } = createPanelMocks();

  // PAY-104 is a child task of PAY-100 with a remote link pointing to page 987654
  const state = await handlers.getJiraPanelState({
    payload: {},
    context: { siteUrl: REAL_WORLD_SITE_URL, extension: { issue: { key: 'PAY-104' } } }
  });

  assert.equal(state.linked, true);
  assert.equal(state.issueKey, 'PAY-104');
  assert.equal(state.epicKey, 'PAY-100');
  assert.equal(state.focusedIssueKey, 'PAY-104');
  assert.equal(state.prdDiscoveryMethod, 'jira_remote_link');
  assert.equal(state.analysis.spec.pageId, '987654');
  assert.ok(state.analysis.drifts.some((d) => d.issueKey === 'PAY-104'));
});

test('jiraPanelResolver: auto-discovers linked PRD on Epic via CQL child-key mention and handles unlinked issues cleanly', async () => {
  const storageMap = new Map();
  const storage = {
    async get(k) { return storageMap.get(k); },
    async set(k, v) { storageMap.set(k, v); }
  };

  let cqlReceived = null;
  const client = {
    siteUrl: REAL_WORLD_SITE_URL,
    async getConfluencePage(pageId) {
      return {
        id: String(pageId),
        title: 'User Exports v1 PRD',
        version: { number: 2 },
        _links: { base: `${REAL_WORLD_SITE_URL}/wiki`, webui: `/spaces/SPECDRIFT/pages/${pageId}/User+Exports` },
        body: {
          atlas_doc_format: {
            value: JSON.stringify({
              type: 'doc',
              version: 1,
              content: [
                { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Functional Requirements' }] },
                {
                  type: 'bulletList',
                  content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'FR-1: Export CSV up to 10 MB (SPECDRIFT-2).' }] }] }
                  ]
                }
              ]
            })
          }
        }
      };
    },
    async searchConfluenceByCql(cql) {
      cqlReceived = cql;
      if (cql.includes('SPECDRIFT-2')) {
        return [{ id: '7274497', title: 'User Exports v1 PRD' }];
      }
      return [];
    },
    async searchConfluencePages(q) {
      if (q.toLowerCase().includes('user exports')) {
        return [{ id: '7274497', title: 'User Exports v1 PRD' }];
      }
      return [];
    },
    async getJiraIssue(key) {
      if (key === 'SPECDRIFT-1') {
        return { key: 'SPECDRIFT-1', fields: { summary: 'User Exports v1', issuetype: { name: 'Epic' }, status: { name: 'In Progress' } } };
      }
      if (key === 'SPECDRIFT-2') {
        return {
          key: 'SPECDRIFT-2',
          fields: {
            summary: 'FR-1 CSV Export',
            issuetype: { name: 'Task' },
            status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
            parent: { key: 'SPECDRIFT-1', fields: { issuetype: { name: 'Epic' } } }
          }
        };
      }
      return { key, fields: { summary: 'Orphan Ticket', issuetype: { name: 'Task' }, status: { name: 'To Do' } } };
    },
    async getJiraRemoteLinks() { return []; },
    async searchJiraIssues(jql) {
      if (jql.includes('SPECDRIFT-1')) {
        return [{
          key: 'SPECDRIFT-2',
          fields: {
            summary: 'FR-1 CSV Export',
            issuetype: { name: 'Task' },
            status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
            parent: { key: 'SPECDRIFT-1' }
          }
        }];
      }
      return [];
    }
  };

  const handlers = createPanelHandlers({ createClient: () => client, storage });

  // Opening on Epic SPECDRIFT-1 discovers page 7274497 via CQL child mention SPECDRIFT-2
  const epicState = await handlers.getJiraPanelState({
    payload: {},
    context: { extension: { issue: { key: 'SPECDRIFT-1' } } }
  });
  assert.equal(epicState.linked, true);
  assert.equal(epicState.epicKey, 'SPECDRIFT-1');
  assert.equal(epicState.focusedIssueKey, null);
  assert.equal(epicState.prdDiscoveryMethod, 'confluence_cql_mention');
  assert.ok(cqlReceived.includes('SPECDRIFT-2'));
  assert.equal(epicState.analysis.spec.pageId, '7274497');

  // Unlinked ticket returns linked=false cleanly
  const unlinked = await handlers.getJiraPanelState({
    payload: {},
    context: { extension: { issue: { key: 'OTHER-99' } } }
  });
  assert.equal(unlinked.linked, false);
  assert.equal(unlinked.analysis, null);

  // Manual page title override resolves cleanly on unlinked ticket
  const manual = await handlers.getJiraPanelState({
    payload: { pageOverride: 'User Exports v1 PRD' },
    context: { extension: { issue: { key: 'OTHER-99' } } }
  });
  assert.equal(manual.linked, true);
  assert.equal(manual.prdDiscoveryMethod, 'manual_title_search');
  assert.equal(manual.analysis.spec.pageId, '7274497');
});

test('discoverConfluenceSpecForJiraIssue: covers description link, epic-child remote link, invalid key, CQL throws, and CQL PRD ranking', async () => {
  // 1. Description link discovery
  const descClient = {
    async getJiraIssue(key) {
      return {
        key,
        fields: {
          summary: 'Implement webhook signing',
          issuetype: { name: 'Task' },
          description: `See spec at ${REAL_WORLD_SITE_URL}/wiki/spaces/ENG/pages/444555/Signing+PRD`
        }
      };
    },
    async getJiraRemoteLinks() { return []; }
  };
  const fromDesc = await discoverConfluenceSpecForJiraIssue(descClient, { issueKey: 'ENG-10' });
  assert.equal(fromDesc.pageId, '444555');
  assert.equal(fromDesc.prdDiscoveryMethod, 'jira_description_link');

  // 2. Epic-child remote link discovery
  const childRlClient = {
    async getJiraIssue(key) {
      return { key, fields: { summary: 'Epic', issuetype: { name: 'Epic' }, description: '' } };
    },
    async getJiraRemoteLinks(key) {
      if (key === 'ENG-21') {
        return [{ url: `${REAL_WORLD_SITE_URL}/wiki/spaces/ENG/pages/666777/Child+PRD` }];
      }
      return [];
    },
    async searchJiraIssues() {
      return [{ key: 'ENG-21', fields: { summary: 'Child task', issuetype: { name: 'Task' } } }];
    }
  };
  const fromChildRl = await discoverConfluenceSpecForJiraIssue(childRlClient, { issueKey: 'ENG-20' });
  assert.equal(fromChildRl.pageId, '666777');
  assert.equal(fromChildRl.prdDiscoveryMethod, 'epic_child_remote_link');

  // 3. Invalid key rejects cleanly in helper AND returns structured {error} in getJiraPanelState
  await assert.rejects(
    () => discoverConfluenceSpecForJiraIssue(descClient, { issueKey: 'bad key!' }),
    /Invalid Jira issueKey/
  );
  const handlers = createPanelHandlers({ createClient: () => descClient, storage: { async get() {}, async set() {} } });
  const errState = await handlers.getJiraPanelState({
    payload: {},
    context: { extension: { issue: { key: 'bad key!' } } }
  });
  assert.equal(errState.linked, false);
  assert.match(errState.error, /Invalid Jira issueKey/);

  // 4. CQL throws degrades gracefully to none_found
  const cqlThrowClient = {
    async getJiraIssue(key) {
      return { key, fields: { summary: 'Task', issuetype: { name: 'Task' }, description: '' } };
    },
    async getJiraRemoteLinks() { return []; },
    async searchConfluenceByCql() { throw new Error('Confluence search 503'); }
  };
  const afterThrow = await discoverConfluenceSpecForJiraIssue(cqlThrowClient, { issueKey: 'ENG-30' });
  assert.equal(afterThrow.pageId, null);
  assert.equal(afterThrow.prdDiscoveryMethod, 'none_found');

  // 5. CQL ranking prefers PRD-titled/labeled page over meeting notes
  const cqlRankClient = {
    async getJiraIssue(key) {
      return { key, fields: { summary: 'Task', issuetype: { name: 'Task' }, description: '' } };
    },
    async getJiraRemoteLinks() { return []; },
    async searchConfluenceByCql() {
      return [
        { id: '111', title: 'Weekly Standup Notes (ENG-40)' },
        { id: '222', title: 'Checkout Exports PRD', metadata: { labels: { results: [{ name: 'prd' }] } } }
      ];
    }
  };
  const ranked = await discoverConfluenceSpecForJiraIssue(cqlRankClient, { issueKey: 'ENG-40' });
  assert.equal(ranked.pageId, '222', 'CQL ranking must prefer PRD page over standup notes');
  assert.equal(ranked.prdDiscoveryMethod, 'confluence_cql_mention');
});

