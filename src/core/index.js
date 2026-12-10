import { parseConfluenceSpec } from './parser.js';
import { buildCoverageMatrix, normalizeJiraIssue } from './matrix.js';
import { buildMissingTicketDraft, buildRedlineSuggestion, proposeRedlineWording } from './actions.js';

export {
  parseConfluenceSpec,
  buildCoverageMatrix,
  normalizeJiraIssue,
  buildRedlineSuggestion,
  buildMissingTicketDraft,
  proposeRedlineWording
};

/**
 * Convenience end-to-end deterministic analysis entrypoint:
 * Confluence PRD (ADF / storage / markdown) + Jira issues -> structured matrix & drift JSON.
 */
export function analyzeSpecDrift({ spec, epic = null, issues = [], options = {} }) {
  const parsedSpec = Array.isArray(spec?.requirements)
    ? spec
    : parseConfluenceSpec(spec);

  return buildCoverageMatrix({
    spec: parsedSpec,
    epic,
    issues,
    options
  });
}
