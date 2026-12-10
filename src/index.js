import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { createForgeAtlassianClient } from './atlassian/forge-adapter.js';
import {
  handleApprovePendingRedline,
  handleCreateMissingJiraTicket,
  handleGetDriftEvidence,
  handleGetSpecCoverageMatrix,
  handleSuggestConfluenceRedline
} from './handlers/tools.js';
import { handleSeedDemoScenario } from './handlers/seeder.js';
import { createPanelHandlers } from './resolvers/panel.js';

function unwrapEvent(event, context) {
  const payload = event?.payload && typeof event.payload === 'object' ? event.payload : (event ?? {});
  const siteUrl = context?.siteUrl ?? event?.context?.siteUrl ?? null;
  return { payload, siteUrl };
}

export async function getSpecCoverageMatrix(event, context) {
  const { payload, siteUrl } = unwrapEvent(event, context);
  const client = createForgeAtlassianClient({ siteUrl });
  return handleGetSpecCoverageMatrix({ client, payload });
}

export async function getDriftEvidence(event, context) {
  const { payload, siteUrl } = unwrapEvent(event, context);
  const client = createForgeAtlassianClient({ siteUrl });
  return handleGetDriftEvidence({ client, payload });
}

export async function suggestConfluenceRedline(event, context) {
  const { payload, siteUrl } = unwrapEvent(event, context);
  const client = createForgeAtlassianClient({ siteUrl });
  return handleSuggestConfluenceRedline({ client, storage: kvs, payload });
}

export async function createMissingJiraTicket(event, context) {
  const { payload, siteUrl } = unwrapEvent(event, context);
  const client = createForgeAtlassianClient({ siteUrl });
  return handleCreateMissingJiraTicket({ client, storage: kvs, payload });
}

export async function approvePendingRedline(event, context) {
  const { payload, siteUrl } = unwrapEvent(event, context);
  const client = createForgeAtlassianClient({ siteUrl });
  return handleApprovePendingRedline({ client, storage: kvs, payload });
}

export async function seedDemoScenario(event, context) {
  const { payload, siteUrl } = unwrapEvent(event, context);
  const client = createForgeAtlassianClient({ siteUrl });
  return handleSeedDemoScenario({ client, storage: kvs, payload });
}

const ResolverClass = typeof Resolver === 'function' ? Resolver : Resolver.default;
const resolver = new ResolverClass();
const panelHandlers = createPanelHandlers({
  createClient: ({ siteUrl }) => createForgeAtlassianClient({ siteUrl }),
  storage: kvs
});

for (const [name, fn] of Object.entries(panelHandlers)) {
  resolver.define(name, fn);
}

export const panelResolver = resolver.getDefinitions();
