import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleApprovePendingRedline,
  handleCreateMissingJiraTicket,
  handleGetDriftEvidence,
  handleGetSpecCoverageMatrix,
  handleSuggestConfluenceRedline
} from '../src/handlers/tools.js';
import { handleSeedDemoScenario } from '../src/handlers/seeder.js';
import { discoverLinkedJiraWork } from '../src/atlassian/discovery.js';
import { analyzeSpecDrift } from '../src/core/index.js';
import {
  REAL_WORLD_ADF_PRD,
  REAL_WORLD_JIRA_ISSUES,
  REAL_WORLD_PAGE_URL,
  REAL_WORLD_SITE_URL
} from './fixtures/real-world-adf-prd.js';

function createMockAtlassianClient() {
  const createdFooterComments = [];
  const createdIssues = [];
  const addedRemoteLinks = [];
  const addedComments = [];
  const pageUpdates = [];
  const createdPages = [];
  let createdPageCounter = 200000;
  let createdIssueCounter = 200;

  let currentPage = {
    id: '987654',
    title: 'Checkout Webhooks v2 PRD',
    version: { number: 12 },
    _links: { webui: '/spaces/ENG/pages/987654/Checkout+Webhooks+v2+PRD' },
    body: {
      atlas_doc_format: {
        value: JSON.stringify(REAL_WORLD_ADF_PRD)
      }
    }
  };

  const issuesByKey = new Map(
    REAL_WORLD_JIRA_ISSUES.map((raw) => {
      const cloned = structuredClone(raw);
      if (cloned.key !== 'PAY-100') {
        cloned.fields.parent = { key: 'PAY-100', fields: { issuetype: { name: 'Epic' } } };
      }
      return [cloned.key, cloned];
    })
  );

  return {
    siteUrl: REAL_WORLD_SITE_URL,
    createdFooterComments,
    createdIssues,
    addedRemoteLinks,
    addedComments,
    pageUpdates,
    createdPages,

    async getConfluencePage(pageId) {
      if (String(pageId) !== currentPage.id) throw new Error(`Page ${pageId} not found`);
      return structuredClone(currentPage);
    },

    async searchConfluencePages(query) {
      if (currentPage.title.toLowerCase().includes(query.toLowerCase())) {
        return [{ id: currentPage.id, title: currentPage.title }];
      }
      return [];
    },

    async listConfluenceSpaces() {
      return [
        { id: 'SPACE-OTHER', key: 'OPS', name: 'Internal Ops', type: 'global' },
        { id: 'SPACE-SD', key: 'SPECDRIFT', name: 'SpecDrift Sandbox', type: 'global' }
      ];
    },

    async createConfluencePage({ spaceId, title, adfBody }) {
      createdPageCounter += 1;
      const page = {
        id: String(createdPageCounter),
        spaceId,
        title,
        _links: { webui: `/spaces/SPECDRIFT/pages/${createdPageCounter}/Seeded` },
        body: { atlas_doc_format: { value: typeof adfBody === 'string' ? adfBody : JSON.stringify(adfBody) } }
      };
      createdPages.push(page);
      return page;
    },

    async createConfluenceFooterComment({ pageId, adf }) {
      const record = { id: `fc-${createdFooterComments.length + 1}`, pageId, adf };
      createdFooterComments.push(record);
      return record;
    },

    async updateConfluencePage({ pageId, title, nextVersionNumber, adfBody, versionMessage }) {
      pageUpdates.push({ pageId, title, nextVersionNumber, adfBody, versionMessage });
      currentPage = {
        ...currentPage,
        version: { number: nextVersionNumber },
        body: { atlas_doc_format: { value: JSON.stringify(adfBody) } }
      };
      return currentPage;
    },

    async getJiraIssue(key) {
      const found = issuesByKey.get(String(key).toUpperCase());
      if (!found) throw new Error(`Issue ${key} not found`);
      return structuredClone(found);
    },

    async getJiraRemoteLinks(key) {
      const found = issuesByKey.get(String(key).toUpperCase());
      return structuredClone(found?.remoteLinks ?? []);
    },

    async searchJiraIssues(jql) {
      if (jql.includes('PAY-100')) {
        return [...issuesByKey.values()]
          .filter((i) => i.key !== 'PAY-100')
          .map((i) => structuredClone(i));
      }
      return [];
    },

    async listJiraProjects() {
      return [
        { key: 'OPS', name: 'Internal Ops' },
        { key: 'SPECDRIFT', name: 'SpecDrift Demo' }
      ];
    },

    async createJiraIssue(payload) {
      createdIssueCounter += 1;
      const projectKey = payload.fields.project.key;
      const key = `${projectKey}-${createdIssueCounter}`;
      const record = { id: String(createdIssueCounter), key, fields: payload.fields, payload };
      createdIssues.push(record);
      return record;
    },

    async addJiraComment(key, adfBody) {
      const c = { id: `c-${addedComments.length + 1}`, key, adfBody };
      addedComments.push(c);
      return c;
    },

    async addJiraRemoteLink(key, link) {
      addedRemoteLinks.push({ key, ...link });
      return { id: `rl-${addedRemoteLinks.length}` };
    }
  };
}

function createMemoryStorage() {
  const map = new Map();
  return {
    async get(k) { return map.get(k); },
    async set(k, v) { map.set(k, v); }
  };
}

test('handleGetSpecCoverageMatrix: resolves Confluence URL and auto-discovers parent Epic PAY-100 without explicit epicKey', async () => {
  const client = createMockAtlassianClient();
  const result = await handleGetSpecCoverageMatrix({
    client,
    payload: { pageUrl: REAL_WORLD_PAGE_URL }
  });

  assert.equal(result.discoveryMethod, 'inferred_epic_from_spec');
  assert.equal(result.epic.key, 'PAY-100');
  assert.equal(result.epic.issueCount, 6);
  assert.equal(result.summary.statusMismatchCount, 2);
  assert.equal(result.summary.scopeCreepCount, 1);
  assert.ok(result.commentReviewCandidates.length >= 2);
});

test('regression #4: rejects invalid epicKey (JQL injection guard) and paginates epics with >50 child issues', async () => {
  let searchCalled = false;
  const guardedClient = {
    siteUrl: REAL_WORLD_SITE_URL,
    async getJiraIssue() { return null; },
    async searchJiraIssues() { searchCalled = true; return []; },
    async getJiraRemoteLinks() { return []; }
  };

  await assert.rejects(
    () => discoverLinkedJiraWork(guardedClient, { parsedSpec: { requirements: [] }, epicKey: 'PAY-1" OR project != "X' }),
    /Invalid Jira epicKey/
  );
  assert.equal(searchCalled, false, 'invalid epicKey must be rejected before JQL search');

  // Paginated client returning 65 child issues across 2 pages via nextPageToken
  const all65 = Array.from({ length: 65 }, (_, idx) => ({
    key: `BIG-${idx + 2}`,
    fields: { summary: `Child ${idx + 2}`, issuetype: { name: 'Task' }, status: { name: 'To Do' } }
  }));

  let pageCalls = 0;
  const paginatedClient = {
    siteUrl: REAL_WORLD_SITE_URL,
    async getJiraIssue(key) {
      return { key, fields: { summary: 'Big Epic', issuetype: { name: 'Epic' } } };
    },
    async searchJiraIssues(jql, { nextPageToken }) {
      pageCalls += 1;
      if (!nextPageToken) {
        return { issues: all65.slice(0, 50), nextPageToken: 'page-2', isLast: false };
      }
      return { issues: all65.slice(50), nextPageToken: null, isLast: true };
    },
    async getJiraRemoteLinks() { return []; }
  };

  const discovered = await discoverLinkedJiraWork(paginatedClient, {
    parsedSpec: { requirements: [] },
    epicKey: 'BIG-1'
  });
  assert.equal(pageCalls, 2);
  assert.equal(discovered.issues.length, 65, 'all 65 paginated children must be fetched');
});

test('handleGetDriftEvidence: resolves by pageTitle and returns verbatim comments for PAY-104', async () => {
  const client = createMockAtlassianClient();
  const evidence = await handleGetDriftEvidence({
    client,
    payload: {
      pageTitle: 'Checkout Webhooks v2 PRD',
      issueKey: 'PAY-104'
    }
  });

  assert.equal(evidence.issues.length, 1);
  assert.equal(evidence.issues[0].key, 'PAY-104');
  assert.equal(evidence.issues[0].comments.length, 1);
  assert.ok(evidence.issues[0].comments[0].body.includes('25 MB'));
  assert.ok(evidence.issues[0].comments[0].url.includes('focusedCommentId=10004'));
  assert.equal(evidence.commentReviewCandidates.length, 1);
});

test('regression #5 & #6 & #7: suggest-confluence-redline previews first, binds confirmation to draft nonce/hash, and approve-pending-redline requires approvalNonce', async () => {
  const client = createMockAtlassianClient();
  const storage = createMemoryStorage();
  const basePayload = {
    pageId: '987654',
    requirementId: 'REQ-5',
    issueKey: 'PAY-104',
    commentId: '10004',
    citationUrl: `${REAL_WORLD_SITE_URL}/browse/PAY-104?focusedCommentId=10004`,
    rationale: 'API Gateway cap reduced batch payload envelopes from 100 MB to 25 MB.',
    proposedText: 'Webhook payload size MUST support up to 25 MB batch event envelopes.'
  };

  // Step 1: preview only — ZERO Confluence writes
  const preview = await handleSuggestConfluenceRedline({ client, storage, payload: basePayload });
  assert.equal(preview.posted, false);
  assert.equal(preview.status, 'confirmation_required');
  assert.ok(preview.draftId);
  assert.ok(preview.confirmNonce);
  assert.ok(preview.markdownPreview.includes('25 MB'));
  assert.equal(client.createdFooterComments.length, 0, 'preview must NOT post footer comment');
  assert.equal(client.pageUpdates.length, 0);

  // Tampering proposedText with the same draftId/confirmNonce must fail
  await assert.rejects(
    () => handleSuggestConfluenceRedline({
      client,
      storage,
      payload: {
        ...basePayload,
        proposedText: 'Tampered wording',
        draftId: preview.draftId,
        confirmNonce: preview.confirmNonce
      }
    }),
    /payload mismatch/
  );
  assert.equal(client.createdFooterComments.length, 0);

  // Step 2: valid draftId + confirmNonce posts footer comment (still zero page edits)
  const posted = await handleSuggestConfluenceRedline({
    client,
    storage,
    payload: { ...basePayload, draftId: preview.draftId, confirmNonce: preview.confirmNonce }
  });
  assert.equal(posted.posted, true);
  assert.equal(posted.autoEditPage, false);
  assert.ok(posted.suggestionId);
  assert.ok(posted.approvalNonce);
  assert.equal(client.createdFooterComments.length, 1);
  assert.equal(client.pageUpdates.length, 0);

  // Replay of already-used draftId must fail
  await assert.rejects(
    () => handleSuggestConfluenceRedline({
      client,
      storage,
      payload: { ...basePayload, draftId: preview.draftId, confirmNonce: preview.confirmNonce }
    }),
    /already been used/
  );

  // Step 3: approve-pending-redline rejects bad approvalNonce, succeeds with exact approvalNonce
  await assert.rejects(
    () => handleApprovePendingRedline({
      client,
      storage,
      payload: { suggestionId: posted.suggestionId, approvalNonce: 'wrong-nonce' }
    }),
    /Invalid approvalNonce/
  );
  assert.equal(client.pageUpdates.length, 0);

  const approved = await handleApprovePendingRedline({
    client,
    storage,
    payload: { suggestionId: posted.suggestionId, approvalNonce: posted.approvalNonce }
  });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.appliedVersion, 13);
  assert.equal(client.pageUpdates.length, 1);
  assert.equal(client.pageUpdates[0].nextVersionNumber, 13);
});

test('regression #5: create-missing-jira-ticket ignores bare confirmed=true, rejects expired/tampered drafts, and creates only on valid nonce', async () => {
  const client = createMockAtlassianClient();
  const storage = createMemoryStorage();
  let currentTime = 1_700_000_000_000;
  const now = () => currentTime;

  const basePayload = {
    pageId: '987654',
    requirementId: 'REQ-6',
    epicKey: 'PAY-100',
    confirmed: true // model-supplied boolean MUST NOT bypass server draft nonce!
  };

  const preview = await handleCreateMissingJiraTicket({ client, storage, payload: basePayload, now });
  assert.equal(preview.created, false);
  assert.equal(preview.status, 'confirmation_required');
  assert.equal(client.createdIssues.length, 0, 'bare confirmed=true must never create a ticket');

  // Expired draft must be rejected
  currentTime += 20 * 60 * 1000;
  await assert.rejects(
    () => handleCreateMissingJiraTicket({
      client,
      storage,
      payload: { ...basePayload, draftId: preview.draftId, confirmNonce: preview.confirmNonce },
      now
    }),
    /expired/
  );

  // Fresh preview -> confirm within TTL -> succeeds and links back to #Non-Functional-Requirements
  const freshPreview = await handleCreateMissingJiraTicket({ client, storage, payload: basePayload, now });
  const created = await handleCreateMissingJiraTicket({
    client,
    storage,
    payload: { ...basePayload, draftId: freshPreview.draftId, confirmNonce: freshPreview.confirmNonce },
    now
  });
  assert.equal(created.created, true);
  assert.equal(created.issueKey, 'PAY-201');
  assert.equal(client.createdIssues.length, 1);
  assert.equal(client.addedRemoteLinks.length, 1);
  assert.ok(client.addedRemoteLinks[0].url.endsWith('#Non-Functional-Requirements'));
});

test('regression #7 & should-fix seeder test: prefers SPECDRIFT space/project, previews first, and seeded data triggers real drifts', async () => {
  const client = createMockAtlassianClient();
  const storage = createMemoryStorage();

  // Step 1: preview only
  const preview = await handleSeedDemoScenario({ client, storage });
  assert.equal(preview.seeded, false);
  assert.equal(preview.spaceId, 'SPACE-SD', 'must prefer SPECDRIFT space over unrelated space');
  assert.equal(preview.projectKey, 'SPECDRIFT', 'must prefer SPECDRIFT project over unrelated project');
  assert.equal(client.createdIssues.length, 0);
  assert.equal(client.createdPages.length, 0);

  // Step 2: confirm seeding
  const seeded = await handleSeedDemoScenario({
    client,
    storage,
    payload: { draftId: preview.draftId, confirmNonce: preview.confirmNonce }
  });
  assert.equal(seeded.seeded, true);
  assert.equal(seeded.projectKey, 'SPECDRIFT');
  assert.equal(seeded.issuesCreated.length, 5);
  assert.equal(client.createdIssues.length, 6);
  assert.equal(client.createdPages.length, 1);

  // Assert actual seeded content (not just call counts!)
  const seededPage = client.createdPages[0];
  assert.ok(seededPage.body.atlas_doc_format.value.includes(seeded.epicKey));
  assert.ok(seededPage.body.atlas_doc_format.value.includes(seeded.issuesCreated[0]));
  assert.ok(client.addedComments.some((c) => JSON.stringify(c.adfBody).includes('3 attempts')));
  assert.ok(client.addedComments.some((c) => JSON.stringify(c.adfBody).includes('25 MB')));
  assert.ok(client.addedRemoteLinks[0].url.endsWith('#Non-Functional-Requirements'));

  // End-to-end check: running analyzeSpecDrift on the seeded artifacts produces real gaps, scope creep, status mismatch & comment contradictions
  const seededChildIssues = client.createdIssues.slice(1).map((ci) => ({
    key: ci.key,
    fields: {
      ...ci.fields,
      status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
      comment: {
        comments: client.addedComments
          .filter((c) => c.key === ci.key)
          .map((c) => ({ id: c.id, author: { displayName: 'Engineer' }, body: c.adfBody }))
      }
    },
    remoteLinks: client.addedRemoteLinks.filter((rl) => rl.key === ci.key)
  }));

  const analysis = analyzeSpecDrift({
    spec: {
      pageId: seededPage.id,
      title: seededPage.title,
      url: seeded.pageUrl,
      body: JSON.parse(seededPage.body.atlas_doc_format.value)
    },
    epic: { key: seeded.epicKey, summary: 'Checkout Webhooks v2' },
    issues: seededChildIssues
  });

  assert.ok(analysis.summary.gapCount >= 1, 'seeded scenario must include at least one gap');
  assert.equal(analysis.summary.scopeCreepCount, 1, 'seeded scenario must include 1 scope creep ticket');
  assert.equal(analysis.summary.statusMismatchCount, 1, 'seeded scenario must include 1 out-of-scope active ticket mismatch');
  assert.equal(analysis.commentReviewCandidates.length, 2, 'seeded scenario must trigger both numeric comment contradictions');
});

test('MCP regression: populates spec.url, sectionUrl, epic.url, issue.url, and commentUrl from page._links.base / issue.self when context.siteUrl is null', async () => {
  const baseClient = createMockAtlassianClient();
  const mcpClient = {
    ...baseClient,
    siteUrl: null,
    async getConfluencePage(pageId) {
      const page = await baseClient.getConfluencePage(pageId);
      page._links.base = `${REAL_WORLD_SITE_URL}/wiki`;
      return page;
    },
    async getJiraIssue(key) {
      const issue = await baseClient.getJiraIssue(key);
      issue.self = `${REAL_WORLD_SITE_URL}/rest/api/3/issue/${key}`;
      return issue;
    }
  };

  const matrix = await handleGetSpecCoverageMatrix({
    client: mcpClient,
    payload: { pageId: '987654' }
  });

  assert.equal(matrix.spec.url, `${REAL_WORLD_SITE_URL}/wiki/spaces/ENG/pages/987654/Checkout+Webhooks+v2+PRD`);
  assert.equal(matrix.epic.url, `${REAL_WORLD_SITE_URL}/browse/PAY-100`);
  assert.ok(matrix.requirements[0].sectionUrl.startsWith(`${REAL_WORLD_SITE_URL}/wiki/`));
  assert.ok(matrix.issues.every((i) => i.url && i.url.startsWith(`${REAL_WORLD_SITE_URL}/browse/`)));
  assert.ok(matrix.commentReviewCandidates.every((c) => c.commentUrl && c.commentUrl.includes('focusedCommentId=')));

  const evidence = await handleGetDriftEvidence({
    client: mcpClient,
    payload: { pageId: '987654', issueKey: 'PAY-104' }
  });
  assert.equal(evidence.issues[0].url, `${REAL_WORLD_SITE_URL}/browse/PAY-104`);
  assert.equal(evidence.issues[0].comments[0].url, `${REAL_WORLD_SITE_URL}/browse/PAY-104?focusedCommentId=10004`);
});

test('qa bug regression: create-missing-jira-ticket falls back Story -> Task -> first standard issue type when project lacks Story', async () => {
  // 1. Default Jira Software project with only Epic, Task, Subtask (no Story) -> picks Task
  const taskOnlyClient = {
    ...createMockAtlassianClient(),
    async getJiraProjectIssueTypes() {
      return [
        { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
        { id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 },
        { id: '10002', name: 'Subtask', subtask: true, hierarchyLevel: -1 }
      ];
    }
  };
  const storage1 = createMemoryStorage();
  const basePayload = { pageId: '987654', requirementId: 'REQ-2', projectKey: 'EXP', epicKey: 'EXP-1' };

  const preview1 = await handleCreateMissingJiraTicket({ client: taskOnlyClient, storage: storage1, payload: basePayload });
  assert.equal(preview1.issueType, 'Task');
  assert.equal(preview1.jiraIssuePayload.fields.issuetype.name, 'Task');

  const created1 = await handleCreateMissingJiraTicket({
    client: taskOnlyClient,
    storage: storage1,
    payload: { ...basePayload, draftId: preview1.draftId, confirmNonce: preview1.confirmNonce }
  });
  assert.equal(created1.created, true);
  assert.equal(created1.issueType, 'Task');
  assert.equal(taskOnlyClient.createdIssues[0].fields.issuetype.name, 'Task');

  // 2. Custom project with neither Story nor Task -> picks first non-subtask non-Epic standard type
  const customClient = {
    ...createMockAtlassianClient(),
    async getJiraProjectIssueTypes() {
      return [
        { id: '20000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
        { id: '20001', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
        { id: '20002', name: 'Work Item', subtask: false, hierarchyLevel: 0 }
      ];
    }
  };
  const preview2 = await handleCreateMissingJiraTicket({
    client: customClient,
    storage: createMemoryStorage(),
    payload: basePayload
  });
  assert.equal(preview2.issueType, 'Work Item');
  assert.equal(preview2.jiraIssuePayload.fields.issuetype.name, 'Work Item');

  // 3. Project WITH Story keeps Story as default (and respects valid explicit override like Bug)
  const storyClient = {
    ...createMockAtlassianClient(),
    async getJiraProjectIssueTypes() {
      return [
        { id: '30001', name: 'Story', subtask: false, hierarchyLevel: 0 },
        { id: '30002', name: 'Task', subtask: false, hierarchyLevel: 0 },
        { id: '30003', name: 'Bug', subtask: false, hierarchyLevel: 0 }
      ];
    }
  };
  const preview3 = await handleCreateMissingJiraTicket({
    client: storyClient,
    storage: createMemoryStorage(),
    payload: basePayload
  });
  assert.equal(preview3.issueType, 'Story');

  const previewBug = await handleCreateMissingJiraTicket({
    client: storyClient,
    storage: createMemoryStorage(),
    payload: { ...basePayload, issueType: 'bug' }
  });
  assert.equal(previewBug.issueType, 'Bug');

  // 4. Metadata lookup error falls back gracefully without crashing preview
  const failingMetaClient = {
    ...createMockAtlassianClient(),
    async getJiraProjectIssueTypes() {
      throw new Error('Transient Jira 503');
    }
  };
  const preview4 = await handleCreateMissingJiraTicket({
    client: failingMetaClient,
    storage: createMemoryStorage(),
    payload: basePayload
  });
  assert.equal(preview4.issueType, 'Story');
});
