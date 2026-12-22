# SpecTally

**Deterministic PRD-to-Jira Requirements Traceability & Safe MCP Reconciliation (100% Runs on Atlassian)**

> Built for **Codegeist 2026** (**Apps for Software Teams** + **Best App with Atlassian MCP**).

- **Demo Video:** https://youtu.be/CCAbjjA4gIc
- **Install Production App (Confluence + Jira + Ecosystem):** [Atlassian Developer Console Sharing Link](https://developer.atlassian.com/console/install/7d743064-0628-40e9-a742-6460a1a40498?signature=AYABeJrm5PHWunz7PACWRsKpD9IAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLTg%2F8J%2B8rX%2BzgRiSqgFNiAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDI1lpHXTz%2BI1OY7lAQIBEIA7NW23%2BCuAe6bYc2UOFonJmp8l4AbSnduR7z%2B6CcVI6z%2Ffz2TDaqcte71XnKlr068pnWnBcU0WY%2FWuDewAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgG7emDe7Ij0eOtDNCm%2BxvzkAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMkDl9I0Sq%2BiUNuH1KAgEQgDtLajZI0z2hFtNskedd8sXxTqZZCgRE040atRUExtul9ax%2Bf%2FcitTo6VUPQDzE1SUI%2B1hdSu3ck23l3fwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAenKu10Tvp290d474KouICIAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxfVj%2FeCJ4jpjVNryICARCAO1ur5gtRLVLtodqPWzfpTXWz0weknDgiIJ1rZGOT0pdZW3V1OJTeSprQSZliYxWWRlL%2BwlxuE3pGorWZAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJPSMSoIoFyn7%2BDssFkV1tH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADI6i0RgMiQ5QITRQovukCzsforCP2e94uysHGs5v74ND0PTrPyHS4LczJRD1K9qs6SGU5lj7%2BhUrI%2FuFqKbua5ZvAw%3D&product=confluence&product=jira&product=ecosystem)
- **Remote Atlassian MCP Endpoint:** `https://mcp.atlassian.com/forge/7d743064-0628-40e9-a742-6460a1a40498`
- **Installation & Testing Guide:** [docs/JUDGE-SETUP.md](docs/JUDGE-SETUP.md) (if the install shows "Installation failed" for one product, click Install again; on a fresh site with no Confluence space, create one via **Spaces > Create space** and any page before running the Empty-Site Demo).

---

## Overview

SpecTally requires **zero manual ticket binding**. Open any real Confluence PRD or Jira issue to deterministically tally requirements against live Jira work, catch mid-sprint gaps, scope creep, bidirectional status mismatches, and numeric/unit contradictions buried in Jira comments, and reconcile the stale spec safely through cited footer-comment redlines and version-locked updates.

### Four Native Atlassian Surfaces

1. **Confluence Byline Panel (`confluence:contentBylineItem`):** Click **SpecTally** on any Confluence PRD to inspect the Requirements × Jira Coverage Matrix, Drift Items (inline ticket creation and redline drafting), Pending Redlines (1-click version-locked approval), and an optional **Empty-Site Demo** tab for blank evaluation sites.
2. **Bi-Directional Jira Issue Panel (`jira:issuePanel`):** Open **SpecTally** inside any Jira Epic or child Story/Task to reverse-discover the linked Confluence PRD and view a focused **"This Issue vs Confluence Spec"** card plus stacked full-width coverage cards.
3. **Atlassian MCP Server (`rovo:mcp` + `rovo:skill` / `SKILL.md`):** Exposes 6 structured JSON tools with clickable citation URLs (`spec.url`, `sectionUrl`, `epic.url`, `issue.url`, `commentUrl`) so IDE coding agents can run Pre-PR Contract Checks before opening a pull request.
4. **Rovo Agent (`SpecTally Reconciler`):** Scoped strictly to inspecting semantic contradictions in Jira comments with grounded citations and native `Confirm / Cancel` human approval gating.

---

## Architecture & Safety Model

- **Zero-LLM Deterministic Core (`src/core/`):** Parses Confluence ADF JSON, Storage XHTML, and Markdown into stable anchored requirement IDs (`FR-1`, `REQ-99`, `REQ-XXXXXX`), auto-discovers linked Jira Epics (`src/atlassian/discovery.js`), separates verified links from weak lexical suggestions, and catches numeric/unit comment contradictions deterministically.
- **100% Runs on Atlassian:** Built on Atlassian Forge (`nodejs22.x`) using Confluence REST API v2, Jira REST API v3, and Forge KVS (`@forge/kvs`) via `api.asUser()`, with zero external servers, zero external LLM calls, and zero external egress.
- **Two-Step Preview-Before-Write & Version Locking:** Every write tool (`suggest-confluence-redline`, `create-missing-jira-ticket`, `seed-demo-scenario`) enforces a preview step bound to a single-use, TTL-limited, SHA-256-hashed `draftId` + `confirmNonce` in Forge KVS, paired with human confirmation gates. Applying a redline verifies the Confluence page version (`version.number + 1`), inserts a cited callout under the requirement's own section, and skips SpecTally callouts on subsequent scans.

### MCP Tools (`rovo:mcp`)

| Tool | Verb | Purpose |
| --- | --- | --- |
| `get-spec-coverage-matrix` | `GET` | Deterministic coverage matrix, gaps, scope creep, status mismatches, comment signals, and clickable URLs |
| `get-drift-evidence` | `GET` | Full requirement text, `#Section-Anchor` URL, and verbatim Jira comments with direct links |
| `suggest-confluence-redline` | `CREATE` | Two-step preview → reviewable Confluence footer comment citing Jira evidence |
| `approve-pending-redline` | `UPDATE` | Nonce-checked, version-locked Confluence callout application |
| `create-missing-jira-ticket` | `CREATE` | Two-step preview → Jira issue creation (with automatic project issue-type fallback) linked to section anchor |
| `seed-demo-scenario` | `CREATE` | Optional two-step empty-site demo seeder |

---

## Running Automated Tests Locally

Requires Node.js 22+ (uses built-in `node:test`, zero external test runner dependencies):

```bash
npm test
```

All **33 automated unit and regression tests** cover ADF/Storage/Markdown parsing, out-of-scope & expand isolation, 5-signal matrix mapping, bidirectional status mismatches, numeric comment contradiction detection, issue-type fallback, draft/nonce integrity, and manifest validation.
