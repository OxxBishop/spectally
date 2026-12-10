/**
 * Realistic Confluence ADF PRD + raw Jira REST v3 issue fixture.
 * Exercises messy real-world elements: doc metadata table, background prose,
 * requirement tables with status lozenges, inline Jira cards, strikethroughs,
 * numeric constraints, out-of-scope sections, remote-link anchors, lexical matches,
 * dropped tickets, scope creep, and comment contradictions.
 */

export const REAL_WORLD_SITE_URL = 'https://acme-dev.atlassian.net';
export const REAL_WORLD_PAGE_URL = `${REAL_WORLD_SITE_URL}/wiki/spaces/ENG/pages/987654/Checkout+Webhooks+v2+PRD`;

export const REAL_WORLD_ADF_PRD = {
  type: 'doc',
  version: 1,
  content: [
    // Boilerplate metadata table — must be skipped by parser
    {
      type: 'table',
      content: [
        tableRow(['Author', 'Maya Chen'], true),
        tableRow(['Status', 'In Review'], false),
        tableRow(['Target Release', '2026-Q4'], false),
        tableRow(['Reviewers', 'Alex Rivera, Sam Patel'], false)
      ]
    },
    heading(2, 'Background & Context'),
    paragraph('Merchant webhooks currently fail silently during downstream outages. This initiative modernizes delivery guarantees and visibility.'),
    {
      type: 'bulletList',
      content: [
        listItem('Current p99 delivery latency is noisy during flash sales.'),
        listItem('Legacy retry daemon runs on a single cron worker.')
      ]
    },
    heading(2, 'Functional Requirements'),
    {
      type: 'table',
      content: [
        tableRow(['ID', 'Requirement', 'Priority', 'Status', 'Jira'], true),
        {
          type: 'tableRow',
          content: [
            tableCell('FR-1'),
            tableCell('Webhook deliveries MUST include an HMAC-SHA256 signature header for payload verification.'),
            tableCell('P0'),
            tableCell('In Scope'),
            tableCellWithLink('PAY-101', `${REAL_WORLD_SITE_URL}/browse/PAY-101`)
          ]
        },
        {
          type: 'tableRow',
          content: [
            tableCell('FR-2'),
            tableCell('Failed webhook deliveries MUST retry with exponential backoff up to 5 attempts across 24 hours.'),
            tableCell('P0'),
            tableCell('In Scope'),
            tableCell('')
          ]
        },
        {
          type: 'tableRow',
          content: [
            tableCell('FR-3'),
            tableCell('Merchants MUST be able to replay individual failed webhook events from the dashboard.'),
            tableCell('P1'),
            tableCell('In Scope'),
            tableCell('')
          ]
        },
        {
          type: 'tableRow',
          content: [
            tableCell('FR-4'),
            tableCell('Export daily webhook failure digests as downloadable CSV reports.'),
            tableCell('P2'),
            tableCellWithStatus('DEPRECATED', 'red'),
            tableCell('')
          ]
        }
      ]
    },
    heading(2, 'Non-Functional Requirements'),
    {
      type: 'bulletList',
      content: [
        listItem('Webhook payload size MUST support up to 100 MB batch event envelopes.'),
        listItem('Signature validation latency MUST stay under 500 ms at p99.'),
        {
          type: 'listItem',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Support legacy XML soap callback format for v1 merchants.',
                  marks: [{ type: 'strike' }]
                }
              ]
            }
          ]
        }
      ]
    },
    heading(2, 'Acceptance Criteria'),
    {
      type: 'bulletList',
      content: [
        listItem('Given a merchant configures a signing secret, when an order event fires, then the X-Webhook-Signature header validates against the raw body.'),
        listItem('Given a dead-letter event expires after 7 days, when an admin audits the queue, then the event metadata remains searchable in audit logs.')
      ]
    },
    heading(2, 'Out of Scope'),
    {
      type: 'bulletList',
      content: [
        listItem('SMS fallback alerts when webhook endpoints fail continuously.')
      ]
    }
  ]
};

export const REAL_WORLD_EPIC = {
  key: 'PAY-100',
  summary: 'Checkout Webhooks v2',
  url: `${REAL_WORLD_SITE_URL}/browse/PAY-100`
};

export const REAL_WORLD_JIRA_ISSUES = [
  // Parent epic itself (should be filtered out cleanly)
  {
    key: 'PAY-100',
    fields: {
      summary: 'Checkout Webhooks v2',
      issuetype: { name: 'Epic' },
      status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
      labels: []
    }
  },
  // 1. Mapped via spec mentioning PAY-101 AND explicit FR-1
  {
    key: 'PAY-101',
    fields: {
      summary: 'Implement HMAC-SHA256 webhook signing header (FR-1)',
      description: adfSimple('Adds X-Webhook-Signature header with HMAC-SHA256 signing and key rotation support.'),
      issuetype: { name: 'Story' },
      status: { name: 'Done', statusCategory: { name: 'Done' } },
      resolution: { name: 'Done' },
      labels: ['webhooks'],
      comment: {
        comments: [
          {
            id: '10001',
            author: { displayName: 'Alex Rivera' },
            created: '2026-12-02T10:15:00Z',
            body: adfSimple('Merged and verified in staging. Signature validation runs in 12ms.')
          }
        ]
      }
    }
  },
  // 2. Mapped via explicit FR-2, has a comment contradiction (5 attempts -> 3 attempts)
  {
    key: 'PAY-102',
    fields: {
      summary: 'Exponential backoff retry worker for failed webhooks',
      description: adfSimple('Covers FR-2: retry queue with exponential backoff and dead-letter handoff.'),
      issuetype: { name: 'Story' },
      status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
      labels: ['webhooks'],
      comment: {
        comments: [
          {
            id: '10002',
            author: { displayName: 'Sam Patel' },
            created: '2026-12-03T14:22:00Z',
            body: adfSimple('Per engineering review, we reduced to 3 attempts instead of 5 attempts because downstream partners rate-limit aggressively.')
          }
        ]
      }
    }
  },
  // 3. Mapped via lexical overlap to FR-3 (replay failed webhook events), but Won't Do -> status_mismatch (dropped_in_jira)!
  {
    key: 'PAY-103',
    fields: {
      summary: 'Dashboard button to replay individual failed webhook events',
      description: adfSimple('Allows merchants to replay failed webhook events from the merchant dashboard.'),
      issuetype: { name: 'Story' },
      status: { name: "Won't Do", statusCategory: { name: 'Done' } },
      resolution: { name: "Won't Do" },
      labels: ['webhooks', 'dashboard'],
      comment: { comments: [] }
    }
  },
  // 4. Mapped via remote link anchor to Non-Functional Requirements + numeric contradiction (100 MB -> 25 MB)
  {
    key: 'PAY-104',
    fields: {
      summary: 'Batch webhook payload envelope sizing & ingestion limits',
      description: adfSimple('Configures batch event envelope payload size limits for webhook ingestion.'),
      issuetype: { name: 'Task' },
      status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
      labels: ['webhooks', 'nfr'],
      comment: {
        comments: [
          {
            id: '10004',
            author: { displayName: 'Jordan Lee' },
            created: '2026-12-04T09:00:00Z',
            body: adfSimple('Update: API Gateway hard limit is now capped at 25 MB per batch payload; we decided to drop 100 MB support.')
          }
        ]
      }
    },
    remoteLinks: [
      {
        title: 'Checkout Webhooks v2 PRD - Non-Functional Requirements',
        url: `${REAL_WORLD_PAGE_URL}#non-functional-requirements`
      }
    ]
  },
  // 5. Active ticket mapped to Out-of-Scope SMS fallback -> status_mismatch (active_for_out_of_scope_req)!
  {
    key: 'PAY-105',
    fields: {
      summary: 'Build SMS fallback alerts for continuously failing webhook endpoints',
      description: adfSimple('Sends SMS fallback alerts when merchant webhook endpoints fail continuously.'),
      issuetype: { name: 'Story' },
      status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
      labels: ['notifications'],
      comment: { comments: [] }
    }
  },
  // 6. Unmapped active ticket -> scope_creep!
  {
    key: 'PAY-106',
    fields: {
      summary: 'Add dark mode theme switcher to billing invoice PDF generator',
      description: adfSimple('Adds custom CSS dark theme option for quarterly PDF invoices.'),
      issuetype: { name: 'Task' },
      status: { name: 'In Progress', statusCategory: { name: 'In Progress' } },
      labels: ['billing-ui'],
      comment: { comments: [] }
    }
  }
];

function heading(level, text) {
  return { type: 'heading', attrs: { level }, content: [{ type: 'text', text }] };
}

function paragraph(text) {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

function listItem(text) {
  return { type: 'listItem', content: [paragraph(text)] };
}

function tableCell(text, isHeader = false) {
  return { type: isHeader ? 'tableHeader' : 'tableCell', content: [paragraph(text)] };
}

function tableCellWithLink(label, href) {
  return {
    type: 'tableCell',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: label, marks: [{ type: 'link', attrs: { href } }] }]
      }
    ]
  };
}

function tableCellWithStatus(text, color) {
  return {
    type: 'tableCell',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'status', attrs: { text, color } }]
      }
    ]
  };
}

function tableRow(cells, isHeader = false) {
  return {
    type: 'tableRow',
    content: cells.map((c) => tableCell(c, isHeader))
  };
}

function adfSimple(text) {
  return { type: 'doc', version: 1, content: [paragraph(text)] };
}
