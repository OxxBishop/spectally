import { adfDoc, adfHeading, adfParagraph } from '../core/adf.js';
import { consumeServerDraft, createServerDraft } from './drafts.js';

/**
 * Empty-site fallback seeder for judges evaluating SpecDrift on a blank site.
 * Protected by server-side draft confirmation (draftId + confirmNonce) so an AI agent
 * cannot accidentally seed sample data without user confirmation.
 *
 * Detection never depends on seeded data; this is strictly an optional demo helper.
 */
export async function handleSeedDemoScenario({ client, storage, payload = {}, now }) {
  let spaceId = payload.spaceId ? String(payload.spaceId).trim() : null;
  let spaceName = null;
  if (!spaceId) {
    const spaces = await client.listConfluenceSpaces({ limit: 25 });
    const picked = spaces.find((s) => /(?:spectally|specdrift)/i.test(`${s.key ?? ''} ${s.name ?? ''}`))
      ?? spaces.find((s) => s.type === 'global')
      ?? spaces[0];
    if (!picked?.id) throw new Error('No Confluence space found to seed the sample PRD.');
    spaceId = String(picked.id);
    spaceName = picked.name ?? picked.key ?? spaceId;
  }

  let projectKey = payload.projectKey ? String(payload.projectKey).trim().toUpperCase() : null;
  if (!projectKey) {
    const projects = await client.listJiraProjects({ maxResults: 25 });
    const picked = projects.find((p) => /(?:spectally|specdrift)/i.test(`${p.key ?? ''} ${p.name ?? ''}`))
      ?? projects[0];
    if (!picked?.key) throw new Error('No Jira project found to seed the sample Epic.');
    projectKey = String(picked.key).toUpperCase();
  }
  if (!/^[A-Z][A-Z0-9_]{1,15}$/.test(projectKey)) {
    throw new Error(`Invalid Jira projectKey "${projectKey}".`);
  }

  const canonicalPayload = { spaceId, projectKey };
  const hasConfirmationTokens = Boolean(payload.draftId || payload.confirmNonce);
  if (!hasConfirmationTokens) {
    const draft = await createServerDraft({
      storage,
      kind: 'seed-demo',
      canonicalPayload,
      now
    });
    return {
      seeded: false,
      status: 'confirmation_required',
      spaceId,
      spaceName,
      projectKey,
      draftId: draft.draftId,
      confirmNonce: draft.confirmNonce,
      expiresAt: draft.expiresAt,
      confirmationPrompt: `Preview: will seed 1 sample Confluence PRD in space ${spaceName ?? spaceId} and 1 Jira Epic + 5 drifted issues in project ${projectKey}. Re-call seed-demo-scenario with draftId="${draft.draftId}" and confirmNonce="${draft.confirmNonce}" to confirm.`
    };
  }

  await consumeServerDraft({
    storage,
    kind: 'seed-demo',
    draftId: payload.draftId,
    confirmNonce: payload.confirmNonce,
    expectedCanonicalPayload: canonicalPayload,
    now
  });

  const stamp = new Date(now ? now() : Date.now()).toISOString().slice(0, 16).replace('T', ' ');
  const prdTitle = `SpecTally Sample PRD — Checkout Webhooks v2 (${stamp})`;

  // 1. Create Jira Epic
  const epic = await client.createJiraIssue({
    fields: {
      project: { key: projectKey },
      issuetype: { name: 'Epic' },
      summary: 'Checkout Webhooks v2 (SpecTally Demo Epic)',
      description: adfDoc([adfParagraph('Sample Epic seeded by SpecTally to demonstrate deterministic requirements traceability and drift reconciliation on an empty site.')])
    }
  });
  const epicKey = epic.key;

  // 2. Create child tickets illustrating real sprint drift
  const t1 = await client.createJiraIssue({
    fields: {
      project: { key: projectKey },
      issuetype: { name: 'Task' },
      parent: { key: epicKey },
      summary: '[FR-1] Implement HMAC-SHA256 webhook signing header',
      description: adfDoc([adfParagraph('Covers FR-1: sign outbound webhooks with HMAC-SHA256 header.')]),
      labels: ['spectally-demo', 'webhooks']
    }
  });

  const t2 = await client.createJiraIssue({
    fields: {
      project: { key: projectKey },
      issuetype: { name: 'Task' },
      parent: { key: epicKey },
      summary: '[FR-2] Exponential backoff retry worker for failed webhooks',
      description: adfDoc([adfParagraph('Covers FR-2: retry failed webhook deliveries with exponential backoff.')]),
      labels: ['spectally-demo', 'webhooks']
    }
  });

  const t3 = await client.createJiraIssue({
    fields: {
      project: { key: projectKey },
      issuetype: { name: 'Task' },
      parent: { key: epicKey },
      summary: 'Batch webhook payload envelope sizing & ingestion limits',
      description: adfDoc([adfParagraph('Configures batch payload envelope size limits for webhook ingestion.')]),
      labels: ['spectally-demo', 'nfr']
    }
  });

  const t4 = await client.createJiraIssue({
    fields: {
      project: { key: projectKey },
      issuetype: { name: 'Task' },
      parent: { key: epicKey },
      summary: 'Build SMS fallback alerts for continuously failing webhook endpoints',
      description: adfDoc([adfParagraph('Sends SMS fallback alerts when merchant webhook endpoints fail continuously.')]),
      labels: ['spectally-demo', 'notifications']
    }
  });

  const t5 = await client.createJiraIssue({
    fields: {
      project: { key: projectKey },
      issuetype: { name: 'Task' },
      parent: { key: epicKey },
      summary: 'Add dark mode switcher to billing invoice PDF generator',
      description: adfDoc([adfParagraph('Unplanned scope-creep ticket with no matching requirement in the Webhooks PRD.')]),
      labels: ['spectally-demo', 'billing-ui']
    }
  });

  // 3. Add contradicting Jira comments to t2 and t3
  await client.addJiraComment(
    t2.key,
    adfDoc([
      adfParagraph(
        'Per engineering review, we reduced to 3 attempts instead of 5 attempts because downstream partners rate-limit aggressively.'
      )
    ])
  );
  await client.addJiraComment(
    t3.key,
    adfDoc([
      adfParagraph(
        'Update: API Gateway hard limit is now capped at 25 MB per batch payload; we decided to drop 100 MB support.'
      )
    ])
  );

  // 4. Create the Confluence PRD referencing epicKey and t1.key (leaving FR-3 as a real gap)
  const initialBase = (client.siteUrl
    ? String(client.siteUrl)
    : (epic?.self ? new URL(epic.self).origin : '')
  ).replace(/\/$/, '');
  const prdAdf = buildSamplePrdAdf({ epicKey, signedTicketKey: t1.key, siteBase: initialBase });
  const page = await client.createConfluencePage({
    spaceId,
    title: prdTitle,
    adfBody: prdAdf
  });

  const resolvedBase = (initialBase
    || (page?._links?.base ? String(page._links.base).replace(/\/wiki\/?$/, '') : '')
  ).replace(/\/$/, '');
  const pageWebui = page._links?.webui ?? '';
  const pageUrl = resolvedBase && pageWebui
    ? `${resolvedBase}${pageWebui.startsWith('/wiki') ? pageWebui : `/wiki${pageWebui}`}`
    : null;

  // 5. Add remote link with Confluence-faithful Title-Heading anchor on t3
  if (pageUrl && client.addJiraRemoteLink) {
    await client.addJiraRemoteLink(t3.key, {
      url: `${pageUrl}#Non-Functional-Requirements`,
      title: `${prdTitle} — Non-Functional Requirements`
    });
  }

  return {
    seeded: true,
    status: 'seeded',
    note: 'Empty-site demo fallback created. Run get-spec-coverage-matrix with pageId and epicKey to inspect drifts.',
    spaceId,
    projectKey,
    pageId: String(page.id),
    pageTitle: prdTitle,
    pageUrl,
    epicKey,
    issuesCreated: [t1.key, t2.key, t3.key, t4.key, t5.key]
  };
}

function buildSamplePrdAdf({ epicKey, signedTicketKey, siteBase }) {
  const cell = (text, header = false) => ({
    type: header ? 'tableHeader' : 'tableCell',
    content: [adfParagraph(text)]
  });
  const row = (cells, header = false) => ({
    type: 'tableRow',
    content: cells.map((c) => cell(c, header))
  });
  const li = (text) => ({
    type: 'listItem',
    content: [adfParagraph(text)]
  });

  return adfDoc([
    {
      type: 'table',
      content: [
        row(['Author', 'SpecTally Demo'], true),
        row(['Status', 'In Review'], false),
        row(['Jira Epic', epicKey], false)
      ]
    },
    adfHeading(2, 'Functional Requirements'),
    {
      type: 'table',
      content: [
        row(['ID', 'Requirement', 'Priority', 'Status', 'Jira'], true),
        row(['FR-1', 'Webhook deliveries MUST include an HMAC-SHA256 signature header for payload verification.', 'P0', 'In Scope', signedTicketKey]),
        row(['FR-2', 'Failed webhook deliveries MUST retry with exponential backoff up to 5 attempts across 24 hours.', 'P0', 'In Scope', '']),
        row(['FR-3', 'Merchants MUST be able to replay individual failed webhook events from the dashboard.', 'P1', 'In Scope', ''])
      ]
    },
    adfHeading(2, 'Non-Functional Requirements'),
    {
      type: 'bulletList',
      content: [
        li('Webhook payload size MUST support up to 100 MB batch event envelopes.'),
        li('Signature validation latency MUST stay under 500 ms at p99.')
      ]
    },
    adfHeading(2, 'Out of Scope'),
    {
      type: 'bulletList',
      content: [
        li('SMS fallback alerts when webhook endpoints fail continuously.')
      ]
    },
    ...(siteBase
      ? [adfParagraph(`Linked Epic: ${siteBase}/browse/${epicKey}`)]
      : [])
  ]);
}
