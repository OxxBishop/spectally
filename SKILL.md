---
name: spectally-reconcile
description: Reconcile Confluence PRDs against Jira Epics and current branch changes via SpecTally MCP before opening a PR or closing a sprint.
---

# SpecTally MCP Skill (IDE Pre-PR & Sprint Reconciliation)

Use this skill whenever a developer asks to tally PRD coverage, validate a pull request against a Confluence PRD, audit Jira Epic traceability, or file a cited Confluence redline from an IDE agent (Claude Code, Cursor, or any MCP-compatible client connected to Atlassian MCP) or Rovo Studio.

## Available SpecTally Tools

1. `get-spec-coverage-matrix`
   - Deterministically parses a Confluence PRD (`pageId`, `pageUrl`, or `pageTitle`) into stable anchored requirement IDs and builds a structured JSON coverage matrix against linked Jira work (auto-discovered or filtered by `epicKey`).
   - Distinguishes verified traceability (`covered`: explicit REQ refs, spec key mentions, anchor remote links, Jira `issueLinks`) from inferred lexical matches (`suggested`, weak).
   - Returns: `summary` (`coveragePercent`, `includingSuggestedPercent`, `healthScore`, counts), `matrix.rows`, `drifts`, `commentReviewCandidates`, and `truncation`.
2. `get-drift-evidence`
   - Fetches full requirement wording, Confluence `#Section-Anchor` URL, and verbatim Jira comments with direct comment links for a specific `requirementId` or `issueKey`.
3. `suggest-confluence-redline`
   - **Two-step preview + server-nonce confirmation:** call first without `draftId`/`confirmNonce` to preview; pass the server-issued `draftId` and `confirmNonce` only after user confirmation to post a reviewable Confluence footer comment. Never silently edits the PRD body.
4. `approve-pending-redline`
   - Applies a human-approved redline to the Confluence PRD via a version-locked (`version + 1`), stale-page-checked cited callout under the requirement's own section. Requires the `suggestionId` and `approvalNonce` returned after posting the redline suggestion.
5. `create-missing-jira-ticket`
   - **Two-step preview + server-nonce confirmation:** call first without `draftId`/`confirmNonce` to preview; pass the server-issued `draftId` and `confirmNonce` only after explicit user confirmation.
6. `seed-demo-scenario`
   - Empty-site fallback helper (also two-step `draftId`/`confirmNonce`) to seed a sample Confluence PRD + drifted Jira Epic on a blank test site.

## Workflow 1: Pre-PR Contract Check

When a developer is about to open a PR for a Jira ticket (e.g. `PAY-104`):

1. Call `get-spec-coverage-matrix` with the Confluence PRD URL/title (and `epicKey` if known).
2. Call `get-drift-evidence` with `issueKey: "PAY-104"` to load the linked requirement text and Jira comments.
3. Compare the local `git diff` against the returned `requirement.text` and any `commentReviewCandidates`.
4. Present a concise table of findings with exact requirement anchors and Jira links.
5. If implementation intentionally diverged from the PRD (e.g. `100 MB` -> `25 MB`), call `suggest-confluence-redline` to generate a preview (`draftId` + `confirmNonce`), show the preview to the developer, and only confirm posting after approval.

## Workflow 2: Sprint Coverage Audit (Gaps & Scope Creep)

1. Call `get-spec-coverage-matrix`.
2. Report:
   - **Coverage & Health:** verified `summary.coveragePercent`% (plus `includingSuggestedPercent`% with weak lexical links) and `summary.healthScore`/100.
   - **Status Mismatches (fix first):** active spec items whose tickets are `Won't Do`, or active tickets mapped to `out_of_scope`/`deprecated` spec items.
   - **Comment Contradictions:** evaluate `commentReviewCandidates` and confirm subtle semantic contradictions with exact comment URLs.
   - **Requirement Gaps:** offer to draft missing Jira tickets via `create-missing-jira-ticket` (preview first, confirm with `draftId` + `confirmNonce`).
   - **Scope Creep:** unmapped active Jira tickets that trace to no requirement.

## Guardrails

- Never auto-edit a Confluence page without an explicit `approve-pending-redline` confirmation from the human.
- Never reuse or fabricate `draftId`/`confirmNonce` tokens; always show the preview to the user first.
- Always cite both the Confluence requirement section anchor and the Jira issue/comment URL.
