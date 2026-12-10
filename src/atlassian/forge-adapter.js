import api, { route } from '@forge/api';

const JIRA_FIELDS = [
  'summary',
  'description',
  'status',
  'resolution',
  'issuetype',
  'labels',
  'issuelinks',
  'comment',
  'parent'
].join(',');

/**
 * Creates a Forge-native Atlassian REST client using `asUser()` (respects user permissions)
 * and Forge's `route` template tag on every endpoint.
 */
export function createForgeAtlassianClient({ siteUrl = null, authMode = 'user' } = {}) {
  const caller = () => (authMode === 'app' ? api.asApp() : api.asUser());

  async function requestJson(fn, routeUrl, init) {
    const response = await fn(routeUrl, init);
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Atlassian API ${response.status} on ${String(routeUrl)}: ${text.slice(0, 300)}`);
    }
    if (response.status === 204) return null;
    return response.json();
  }

  return {
    siteUrl,

    async getConfluencePage(pageId) {
      const id = String(pageId);
      const data = await requestJson(
        caller().requestConfluence,
        route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format`
      );
      if (data?.body?.atlas_doc_format?.value) return data;
      return requestJson(
        caller().requestConfluence,
        route`/wiki/api/v2/pages/${id}?body-format=storage`
      );
    },

    async searchConfluencePages(titleQuery, { limit = 5 } = {}) {
      const q = String(titleQuery ?? '').trim();
      const lim = String(limit);
      const data = await requestJson(
        caller().requestConfluence,
        route`/wiki/api/v2/pages?title=${q}&limit=${lim}`
      );
      if (Array.isArray(data?.results) && data.results.length > 0) {
        return data.results;
      }
      const escapedQ = q.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const cql = `type = page AND title ~ "${escapedQ}"`;
      const fallback = await requestJson(
        caller().requestConfluence,
        route`/wiki/rest/api/content/search?cql=${cql}&limit=${lim}`
      );
      return fallback?.results ?? [];
    },

    async searchConfluenceByCql(cql, { limit = 5 } = {}) {
      const lim = String(limit);
      const data = await requestJson(
        caller().requestConfluence,
        route`/wiki/rest/api/content/search?cql=${String(cql)}&limit=${lim}`
      );
      return data?.results ?? [];
    },

    async listConfluenceSpaces({ limit = 5 } = {}) {
      const lim = String(limit);
      const data = await requestJson(
        caller().requestConfluence,
        route`/wiki/api/v2/spaces?limit=${lim}&status=current`
      );
      return data?.results ?? [];
    },

    async createConfluencePage({ spaceId, title, adfBody }) {
      return requestJson(
        caller().requestConfluence,
        route`/wiki/api/v2/pages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            spaceId: String(spaceId),
            status: 'current',
            title: String(title),
            body: {
              representation: 'atlas_doc_format',
              value: typeof adfBody === 'string' ? adfBody : JSON.stringify(adfBody)
            }
          })
        }
      );
    },

    async createConfluenceFooterComment({ pageId, adf }) {
      return requestJson(
        caller().requestConfluence,
        route`/wiki/api/v2/footer-comments`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            pageId: String(pageId),
            body: {
              representation: 'atlas_doc_format',
              value: typeof adf === 'string' ? adf : JSON.stringify(adf)
            }
          })
        }
      );
    },

    async updateConfluencePage({ pageId, title, nextVersionNumber, adfBody, versionMessage }) {
      const id = String(pageId);
      return requestJson(
        caller().requestConfluence,
        route`/wiki/api/v2/pages/${id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            id,
            status: 'current',
            title: String(title),
            body: {
              representation: 'atlas_doc_format',
              value: typeof adfBody === 'string' ? adfBody : JSON.stringify(adfBody)
            },
            version: {
              number: Number(nextVersionNumber),
              message: versionMessage ?? 'Approved SpecTally redline update'
            }
          })
        }
      );
    },

    async getJiraIssue(issueKey) {
      const key = String(issueKey).toUpperCase();
      return requestJson(
        caller().requestJira,
        route`/rest/api/3/issue/${key}?fields=${JIRA_FIELDS}`
      );
    },

    async getJiraRemoteLinks(issueKey) {
      const key = String(issueKey).toUpperCase();
      return requestJson(
        caller().requestJira,
        route`/rest/api/3/issue/${key}/remotelink`
      );
    },

    async searchJiraIssues(jql, { maxResults = 50, maxTotal = 500, nextPageToken = null } = {}) {
      const collected = [];
      let cursor = nextPageToken;
      let pages = 0;
      const maxPages = Math.max(1, Math.ceil(maxTotal / Math.max(1, maxResults)));

      while (pages < maxPages && collected.length < maxTotal) {
        const body = {
          jql,
          maxResults: Math.min(maxResults, maxTotal - collected.length),
          fields: JIRA_FIELDS.split(',')
        };
        if (cursor) body.nextPageToken = cursor;

        const data = await requestJson(
          caller().requestJira,
          route`/rest/api/3/search/jql`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body)
          }
        );

        const batch = Array.isArray(data?.issues) ? data.issues : [];
        collected.push(...batch);
        pages += 1;

        const hasMore = Boolean(data?.nextPageToken) && data?.isLast !== true && batch.length > 0;
        if (!hasMore) {
          return { issues: collected, truncated: false, maxTotal };
        }
        if (collected.length >= maxTotal || pages >= maxPages) {
          return { issues: collected.slice(0, maxTotal), truncated: true, maxTotal };
        }
        cursor = data.nextPageToken;
      }

      return { issues: collected.slice(0, maxTotal), truncated: false, maxTotal };
    },

    async listJiraProjects({ maxResults = 10 } = {}) {
      const lim = String(maxResults);
      const data = await requestJson(
        caller().requestJira,
        route`/rest/api/3/project/search?maxResults=${lim}`
      );
      return data?.values ?? [];
    },

    async getJiraProjectIssueTypes(projectKey) {
      const key = String(projectKey).trim().toUpperCase();
      const data = await requestJson(
        caller().requestJira,
        route`/rest/api/3/project/${key}`
      );
      return Array.isArray(data?.issueTypes) ? data.issueTypes : [];
    },

    async createJiraIssue(payload) {
      return requestJson(
        caller().requestJira,
        route`/rest/api/3/issue`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload)
        }
      );
    },

    async addJiraComment(issueKey, adfBody) {
      const key = String(issueKey).toUpperCase();
      return requestJson(
        caller().requestJira,
        route`/rest/api/3/issue/${key}/comment`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ body: adfBody })
        }
      );
    },

    async addJiraRemoteLink(issueKey, { url, title }) {
      const key = String(issueKey).toUpperCase();
      return requestJson(
        caller().requestJira,
        route`/rest/api/3/issue/${key}/remotelink`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            object: { url, title }
          })
        }
      );
    }
  };
}
