# SpecTally: Judge Installation, Configuration & Testing Guide

SpecTally is a 100% **Runs on Atlassian** Forge app (zero external servers, zero API keys, zero egress). It works out of the box on **any real Confluence PRD + Jira Epic**, and also includes an optional **Empty-Site Demo** seeder for blank test sites.

---

## 1. Install SpecTally on Your Test Site

1. Open the SpecTally Sharing Link (installs across **Confluence, Jira, and Ecosystem / Rovo + MCP**):
   > **Install Sharing Link:** `https://developer.atlassian.com/console/install/7d743064-0628-40e9-a742-6460a1a40498?signature=AYABeJrm5PHWunz7PACWRsKpD9IAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLTg%2F8J%2B8rX%2BzgRiSqgFNiAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDI1lpHXTz%2BI1OY7lAQIBEIA7NW23%2BCuAe6bYc2UOFonJmp8l4AbSnduR7z%2B6CcVI6z%2Ffz2TDaqcte71XnKlr068pnWnBcU0WY%2FWuDewAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgG7emDe7Ij0eOtDNCm%2BxvzkAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMkDl9I0Sq%2BiUNuH1KAgEQgDtLajZI0z2hFtNskedd8sXxTqZZCgRE040atRUExtul9ax%2Bf%2FcitTo6VUPQDzE1SUI%2B1hdSu3ck23l3fwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAenKu10Tvp290d474KouICIAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxfVj%2FeCJ4jpjVNryICARCAO1ur5gtRLVLtodqPWzfpTXWz0weknDgiIJ1rZGOT0pdZW3V1OJTeSprQSZliYxWWRlL%2BwlxuE3pGorWZAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJPSMSoIoFyn7%2BDssFkV1tH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADI6i0RgMiQ5QITRQovukCzsforCP2e94uysHGs5v74ND0PTrPyHS4LczJRD1K9qs6SGU5lj7%2BhUrI%2FuFqKbua5ZvAw%3D&product=confluence&product=jira&product=ecosystem`
   > *(Production **SpecTally v2.2.0**, generated in Atlassian Developer Console → SpecTally → Distribution)*
2. Choose your Atlassian Cloud site (with **Confluence** and **Jira** enabled) and approve the requested scopes:
   - `storage:app`
   - `read:page:confluence`, `write:page:confluence`, `read:space:confluence`, `search:confluence`, `write:comment:confluence`
   - `read:jira-work`, `write:jira-work`
3. Complete the install prompt for **Confluence, Jira, and Ecosystem (Rovo/MCP)** on your test site. If the install shows **"Installation failed"** for one product, click **Install** again (retry succeeds).

---

## 2. Enable Atlassian MCP (`rovo:mcp`) for SpecTally (Required for MCP Testing)

Because Forge `rovo:mcp` is disabled by default per site, a site admin must enable it once:

1. Open **Atlassian Administration** (`https://admin.atlassian.com`) and select your organization.
2. Go to **Apps** → **Sites** → select your test site → **Connected apps**.
3. Click **SpecTally** → open **Tools** (or **Details**).
4. Toggle on **"Expose tools to MCP-compatible apps"** (if both Jira and Confluence SpecTally entries appear, enable on both).

---

## 3. Test Option A: On Your Own Real Confluence PRD + Jira Epic (Recommended)

### Confluence Coverage Matrix Panel
1. Open any real Confluence PRD page (containing requirement bullets, acceptance criteria, or a requirements table).
2. Click **`SpecTally`** in the page byline right below the page title.
3. SpecTally auto-discovers the linked Jira Epic (or enter any Epic key like `PROJ-100` in the top field and click **Re-scan**).
4. Explore all tabs:
   - **Coverage Matrix:** Inspect verified (`Covered`) vs weak (`Suggested`) links, `Gap`, `Status Mismatch`, `Out of Scope`, and unmapped **Scope Creep** tickets.
   - **Drift Items:** Click **Draft Missing Jira Ticket** on a gap (preview → **Confirm & Create Jira Ticket**), or click **Suggest Redline Comment** on a contradiction/mismatch (edit wording → **Preview Redline Comment** → **Post Suggested Redline Comment**).
   - **Pending Redlines:** Click **Approve & Apply Redline (Version-Locked)**, close the modal, and refresh the page to see the cited **Approved SpecTally Redline** callout inserted cleanly under the requirement's own section.

### Jira Issue Panel (Bi-Directional)
1. Open the linked Jira Epic or any child Story/Task in Jira.
2. Under the issue title, click the **Apps** (hex/grid) menu and select **`SpecTally`**.
3. SpecTally reverse-discovers the linked Confluence PRD (via remote links, descriptions, or Confluence CQL mentions, or you can paste a Confluence URL/ID/Title).
4. On a child issue, inspect the **"This Issue vs Confluence Spec"** card at the top along with the stacked Coverage Matrix, Drift Items, and Pending Redlines.

### Rovo Agent (`SpecTally Reconciler`)
1. Open **Rovo Chat** in Confluence or Jira and pick **`SpecTally Reconciler`** from the agent picker.
2. Ask:
   > `Check spec drift for "<Your PRD Title>" against epic <EPIC-KEY>, and check Jira comments for contradictions.`
3. Ask a follow-up:
   > `Suggest a Confluence redline for <REQ-ID> based on that Jira comment (preview only).`
   Verify the Rovo confirmation dialog (`Confirm / Cancel`) shows grounded citations and never edits the PRD without approval.

---

## 4. Test Option B: Empty Test Site (15-Second Demo Seeder)

If your evaluation site has no Confluence PRDs or Jira Epics yet (note: a fresh site has no Confluence space, so create one via **Spaces > Create space** and create any page first):

1. Open any Confluence page on your site and click **`SpecTally`** in the byline.
2. Switch to the **Empty-Site Demo** tab.
3. Click **Seed Sample PRD + Drifted Epic** → review the target Confluence space & Jira project → click **Confirm & Seed Demo**.
4. Click **Open Seeded Confluence PRD** and open **`SpecTally`** in the byline to immediately see a realistic PRD (`Checkout Webhooks v2`) with gaps, scope creep, out-of-scope mismatch, and two numeric Jira comment contradictions (`5 attempts` → `3 attempts`, `100 MB` → `25 MB`).

---

## 5. Test Atlassian MCP (`rovo:mcp`) from an IDE / MCP Client

1. Point your HTTP MCP client to SpecTally's remote Forge MCP endpoint:
   ```text
   https://mcp.atlassian.com/forge/7d743064-0628-40e9-a742-6460a1a40498
   ```
   Example CLI setup:
   ```bash
   claude mcp add --transport http spectally https://mcp.atlassian.com/forge/7d743064-0628-40e9-a742-6460a1a40498
   ```
2. Authenticate via OAuth (`/mcp` in your client) and select your test site.
3. Confirm all **6 SpecTally tools** are listed:
   - `get-spec-coverage-matrix`
   - `get-drift-evidence`
   - `suggest-confluence-redline`
   - `approve-pending-redline`
   - `create-missing-jira-ticket`
   - `seed-demo-scenario`
4. Run a Pre-PR Contract Check prompt (see bundled `SKILL.md` / `skills/spectally-reconcile/SKILL.md`):
   > `Call get-spec-coverage-matrix for Confluence page "<Your PRD Title>" (or pageId) and summarize gaps, scope creep, and comment contradictions with exact citation links.`
5. Verify structured JSON is returned with clickable `spec.url`, `sectionUrl`, `epic.url`, `issue.url`, and `commentUrl` fields, and that `suggest-confluence-redline` / `create-missing-jira-ticket` return preview drafts with `draftId` + `confirmNonce` before any write occurs.
