import {
  handleApprovePendingRedline,
  handleCreateMissingJiraTicket,
  handleGetSpecCoverageMatrix,
  handleListPendingRedlines,
  handleSuggestConfluenceRedline
} from '../handlers/tools.js';
import { handleSeedDemoScenario } from '../handlers/seeder.js';
import { discoverConfluenceSpecForJiraIssue } from '../atlassian/discovery.js';

/**
 * Pure, dependency-injected resolver action map for the Confluence UI Kit panel.
 * Registered onto `@forge/resolver` in `src/index.js` and tested directly offline.
 */
export function createPanelHandlers({ createClient, storage, now }) {
  function resolveContext(req) {
    const payload = req?.payload ?? {};
    const siteUrl = req?.context?.siteUrl ?? payload.siteUrl ?? null;
    const pageId = payload.pageId ?? req?.context?.extension?.content?.id ?? null;
    return { payload: { ...payload, pageId }, siteUrl, pageId };
  }

  return {
    async getPanelState(req) {
      const { payload, siteUrl, pageId } = resolveContext(req);
      const client = createClient({ siteUrl });
      const analysis = await handleGetSpecCoverageMatrix({
        client,
        payload: {
          pageId,
          epicKey: payload.epicKey || null,
          maxIssues: payload.maxIssues ?? 500
        }
      });
      const redlineList = await handleListPendingRedlines({
        storage,
        payload: {
          pageId: analysis.spec.pageId ?? pageId,
          currentPageVersion: analysis.spec.version
        }
      });
      return {
        analysis,
        pendingRedlines: redlineList.items,
        pendingRedlinesMeta: {
          shownCount: redlineList.shownCount,
          totalCount: redlineList.totalCount,
          cap: redlineList.cap,
          truncated: redlineList.truncated
        }
      };
    },

    async getJiraPanelState(req) {
      const payload = req?.payload ?? {};
      const siteUrl = req?.context?.siteUrl ?? payload.siteUrl ?? null;
      const issueKey = payload.issueKey ?? req?.context?.extension?.issue?.key ?? null;
      const client = createClient({ siteUrl });

      try {
        const discovered = await discoverConfluenceSpecForJiraIssue(client, {
          issueKey,
          pageOverride: payload.pageOverride || null
        });

        if (!discovered.pageId) {
          return {
            linked: false,
            ...discovered,
            analysis: null,
            pendingRedlines: [],
            pendingRedlinesMeta: { shownCount: 0, totalCount: 0, cap: 50, truncated: false }
          };
        }

        const analysis = await handleGetSpecCoverageMatrix({
          client,
          payload: {
            pageId: discovered.pageId,
            epicKey: discovered.epicKey || null,
            maxIssues: payload.maxIssues ?? 500
          }
        });

        const redlineList = await handleListPendingRedlines({
          storage,
          payload: {
            pageId: analysis.spec.pageId ?? discovered.pageId,
            currentPageVersion: analysis.spec.version
          }
        });

        return {
          linked: true,
          ...discovered,
          analysis,
          pendingRedlines: redlineList.items,
          pendingRedlinesMeta: {
            shownCount: redlineList.shownCount,
            totalCount: redlineList.totalCount,
            cap: redlineList.cap,
            truncated: redlineList.truncated
          }
        };
      } catch (err) {
        return {
          linked: false,
          issueKey,
          epicKey: null,
          focusedIssueKey: null,
          prdDiscoveryMethod: 'error',
          error: err?.message || 'Failed to scan linked Confluence PRD.',
          analysis: null,
          pendingRedlines: [],
          pendingRedlinesMeta: { shownCount: 0, totalCount: 0, cap: 50, truncated: false }
        };
      }
    },

    async getPendingRedlines(req) {
      const { payload, pageId } = resolveContext(req);
      const redlineList = await handleListPendingRedlines({
        storage,
        payload: {
          pageId,
          currentPageVersion: payload.currentPageVersion ?? null
        }
      });
      return {
        pendingRedlines: redlineList.items,
        pendingRedlinesMeta: {
          shownCount: redlineList.shownCount,
          totalCount: redlineList.totalCount,
          cap: redlineList.cap,
          truncated: redlineList.truncated
        }
      };
    },

    async previewRedline(req) {
      const { payload, siteUrl } = resolveContext(req);
      const client = createClient({ siteUrl });
      return handleSuggestConfluenceRedline({
        client,
        storage,
        payload: {
          ...payload,
          draftId: undefined,
          confirmNonce: undefined
        },
        now
      });
    },

    async confirmRedline(req) {
      const { payload, siteUrl } = resolveContext(req);
      const client = createClient({ siteUrl });
      return handleSuggestConfluenceRedline({ client, storage, payload, now });
    },

    async approveRedline(req) {
      const { payload, siteUrl } = resolveContext(req);
      const client = createClient({ siteUrl });
      return handleApprovePendingRedline({ client, storage, payload, now });
    },

    async previewTicket(req) {
      const { payload, siteUrl } = resolveContext(req);
      const client = createClient({ siteUrl });
      return handleCreateMissingJiraTicket({
        client,
        storage,
        payload: {
          ...payload,
          draftId: undefined,
          confirmNonce: undefined
        },
        now
      });
    },

    async confirmTicket(req) {
      const { payload, siteUrl } = resolveContext(req);
      const client = createClient({ siteUrl });
      return handleCreateMissingJiraTicket({ client, storage, payload, now });
    },

    async previewSeed(req) {
      const { payload, siteUrl } = resolveContext(req);
      const client = createClient({ siteUrl });
      return handleSeedDemoScenario({
        client,
        storage,
        payload: {
          spaceId: payload.spaceId || undefined,
          projectKey: payload.projectKey || undefined
        },
        now
      });
    },

    async confirmSeed(req) {
      const { payload, siteUrl } = resolveContext(req);
      const client = createClient({ siteUrl });
      return handleSeedDemoScenario({ client, storage, payload, now });
    }
  };
}
