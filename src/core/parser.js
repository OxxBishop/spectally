import { extractAdfInlineInfo } from './adf.js';
import {
  decodeHtmlEntities,
  extractExplicitReqIds,
  extractJiraIssueKeys,
  extractUrls,
  normalizeAnchorForComparison,
  normalizeReqAlias,
  normalizeSingleLine,
  slugifyAnchor,
  stableFingerprint
} from './text.js';

const OUT_OF_SCOPE_SECTION_RE = /\b(out of scope|non[- ]?goals?|not in scope|excluded|won'?t do|deferred|future work|descoped|cut from scope|deprecated|archived)\b/i;
const REQUIREMENT_SECTION_RE = /\b(requirements?|acceptance criteria|functional|non[- ]?functional|scope|deliverables?|specifications?|user stor(?:y|ies)|capabilities|behavior|behaviours?|constraints?|security|performance|api|workflows?|rules?)\b/i;
const BACKGROUND_ONLY_SECTION_RE = /\b(background|context|overview|summary|introduction|glossary|appendix|references|open questions|meeting notes|changelog|document history|table of contents)\b/i;
const METADATA_TABLE_KEYS = new Set([
  'author', 'owner', 'pm', 'product manager', 'engineering lead', 'tech lead',
  'status', 'state', 'last updated', 'updated', 'created', 'date', 'target release',
  'reviewers', 'reviewer', 'approvers', 'stakeholders', 'team', 'epic', 'jira epic',
  'document status', 'version', 'links'
]);

const OUT_OF_SCOPE_STATUS_RE = /\b(out of scope|deprecated|removed|descoped|cut from scope|won'?t do|cancelled|canceled|declined|postponed|deferred)\b/i;
const NORMATIVE_MUST_RE = /\b(must not|shall not|must|shall|required to|cannot|never)\b/i;
const NORMATIVE_SHOULD_RE = /\b(should not|should|recommended|expected to)\b/i;
const NORMATIVE_MAY_RE = /\b(may|optional|optionally|can)\b/i;
const GWT_RE = /^(given|when|then)\b/i;

const MIN_STRUCTURED_TEXT_LEN = 3;
const MIN_PARAGRAPH_TEXT_LEN = 12;

/**
 * Parses a Confluence PRD (ADF JSON, Confluence storage XHTML, or Markdown)
 * into stable, section-anchored requirements with zero LLM calls.
 */
export function parseConfluenceSpec(input) {
  const pageId = input.pageId ? String(input.pageId) : null;
  const title = normalizeSingleLine(input.title ?? 'Untitled Spec');
  const url = input.url ? String(input.url).replace(/#.*$/, '') : null;
  const version = input.version ?? null;
  const format = detectFormat(input.body, input.format);

  const rawItems = format === 'atlas_doc_format'
    ? extractFromAdf(typeof input.body === 'string' ? JSON.parse(input.body) : input.body)
    : format === 'storage'
      ? extractFromStorage(String(input.body ?? ''))
      : extractFromMarkdown(String(input.body ?? ''));

  const requirements = [];
  const seenFingerprints = new Set();
  const usedIds = new Set();

  for (const raw of rawItems) {
    const cleanedText = normalizeSingleLine(raw.text);
    const minLen = raw.sourceType === 'heading_paragraph' ? MIN_PARAGRAPH_TEXT_LEN : MIN_STRUCTURED_TEXT_LEN;
    if (cleanedText.length < minLen) continue;

    const fingerprint = stableFingerprint([
      normalizeAnchorForComparison(raw.sectionAnchor),
      raw.sourceType,
      cleanedText
    ]);
    if (seenFingerprints.has(fingerprint)) continue;
    seenFingerprints.add(fingerprint);

    const explicitIds = extractExplicitReqIds(
      raw.explicitId ? `${raw.explicitId} ${cleanedText}` : cleanedText
    );
    const id = allocateStableRequirementId(explicitIds, fingerprint, usedIds);
    const ordinal = requirements.length + 1;

    const allLinks = [...new Set([...(raw.links ?? []), ...extractUrls(cleanedText)])];
    const mentionedIssueKeys = extractJiraIssueKeys(`${cleanedText} ${allLinks.join(' ')}`);
    const scopeStatus = classifyScopeStatus({
      sectionKind: raw.sectionKind,
      macroContext: raw.macroContext ?? [],
      text: cleanedText,
      statuses: raw.statuses ?? [],
      isStruckThrough: Boolean(raw.isStruckThrough),
      explicitStatusCell: raw.explicitStatusCell
    });

    requirements.push({
      id,
      ordinal,
      fingerprint,
      title: buildRequirementTitle(cleanedText, raw.explicitId),
      text: cleanedText,
      sectionPath: raw.sectionPath,
      sectionHeading: raw.sectionPath[raw.sectionPath.length - 1] ?? title,
      sectionAnchor: raw.sectionAnchor,
      sectionUrl: url ? `${url}#${raw.sectionAnchor}` : null,
      sourceType: raw.sourceType,
      scopeStatus,
      normativeLevel: classifyNormativeLevel(cleanedText),
      explicitIds,
      mentionedIssueKeys,
      links: allLinks,
      priority: raw.priority ?? null
    });
  }

  const activeCount = requirements.filter((r) => r.scopeStatus === 'in_scope').length;
  const outOfScopeCount = requirements.length - activeCount;

  return {
    pageId,
    title,
    url,
    version,
    format,
    requirementCount: requirements.length,
    activeCount,
    outOfScopeCount,
    requirements
  };
}

/**
 * Derives a stable, edit-resilient requirement ID:
 * - Uses author's explicit ID (e.g. FR-1, REQ-99) when present.
 * - Otherwise uses a deterministic fingerprint-based ID (REQ-XXXXXX) that does not shift
 *   when requirements are inserted or deleted in earlier sections.
 */
function allocateStableRequirementId(explicitIds, fingerprint, usedIds) {
  const baseId = explicitIds.length > 0
    ? normalizeReqAlias(explicitIds[0])
    : `REQ-${fingerprint.slice(0, 6).toUpperCase()}`;

  if (!usedIds.has(baseId)) {
    usedIds.add(baseId);
    return baseId;
  }
  let suffix = 2;
  while (usedIds.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  const uniqueId = `${baseId}-${suffix}`;
  usedIds.add(uniqueId);
  return uniqueId;
}

function detectFormat(body, explicitFormat) {
  if (explicitFormat) return explicitFormat;
  if (body && typeof body === 'object' && body.type === 'doc') return 'atlas_doc_format';
  if (typeof body === 'string') {
    const trimmed = body.trim();
    if (trimmed.startsWith('{') && trimmed.includes('"type"') && trimmed.includes('"doc"')) {
      return 'atlas_doc_format';
    }
    if (/<(h[1-6]|p|ul|ol|table|ac:)/i.test(trimmed)) {
      return 'storage';
    }
  }
  return 'markdown';
}

function classifyHeadingText(text) {
  if (OUT_OF_SCOPE_SECTION_RE.test(text)) return 'out_of_scope';
  if (BACKGROUND_ONLY_SECTION_RE.test(text)) return 'background';
  if (REQUIREMENT_SECTION_RE.test(text)) return 'requirements';
  return null;
}

function createSectionTracker() {
  const stack = [];
  const macroContextStack = [];
  const usedAnchors = new Map();

  return {
    pushHeading(level, headingText) {
      const clean = normalizeSingleLine(headingText);
      if (!clean) return;
      while (stack.length > 0 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      const baseSlug = slugifyAnchor(clean);
      const dedupeKey = baseSlug.toLowerCase();
      const count = usedAnchors.get(dedupeKey) ?? 0;
      usedAnchors.set(dedupeKey, count + 1);
      const anchor = count === 0 ? baseSlug : `${baseSlug}-${count}`;
      stack.push({ level, text: clean, anchor });
    },
    pushMacroContext(titleText) {
      const clean = normalizeSingleLine(titleText);
      macroContextStack.push(clean);
    },
    popMacroContext() {
      macroContextStack.pop();
    },
    currentMacroContext() {
      return [...macroContextStack];
    },
    currentPath() {
      return stack.map((s) => s.text);
    },
    currentAnchor() {
      return stack.length > 0 ? stack[stack.length - 1].anchor : 'top';
    },
    /**
     * Classifies section kind by nearest matching context (innermost macro title first,
     * then walking headings from innermost child up to root) so a child like
     * "Open Questions" under "Requirements" resolves to "background", not "requirements".
     */
    sectionKind() {
      for (let i = macroContextStack.length - 1; i >= 0; i -= 1) {
        const hit = classifyHeadingText(macroContextStack[i]);
        if (hit) return hit;
      }
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const hit = classifyHeadingText(stack[i].text);
        if (hit) return hit;
      }
      return 'general';
    }
  };
}

const SPECDRIFT_REDLINE_MARKER_RE = /^\s*(?:Approved\s+(?:SpecTally|SpecDrift)\s+Redline|(?:SpecTally|SpecDrift)\s+Suggested\s+Redline)\b/i;

function isSpecDriftRedlinePanel(node) {
  if (!node || node.type !== 'panel') return false;
  const info = extractAdfInlineInfo(node);
  return SPECDRIFT_REDLINE_MARKER_RE.test(info.text);
}

function extractFromAdf(doc) {
  const items = [];
  const tracker = createSectionTracker();

  function walkBlocks(nodes) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      switch (node.type) {
        case 'heading': {
          const level = Number(node.attrs?.level ?? 2);
          const info = extractAdfInlineInfo(node);
          tracker.pushHeading(level, info.text);
          break;
        }
        case 'bulletList':
        case 'orderedList': {
          extractAdfList(node, tracker, items);
          break;
        }
        case 'taskList': {
          extractAdfTaskList(node, tracker, items);
          break;
        }
        case 'table': {
          extractAdfTable(node, tracker, items);
          break;
        }
        case 'paragraph': {
          const info = extractAdfInlineInfo(node);
          const sectionKind = tracker.sectionKind();
          if (shouldKeepParagraph(info.text, sectionKind)) {
            items.push({
              text: info.text,
              links: info.links,
              statuses: info.statuses,
              isStruckThrough: info.isStruckThrough,
              sectionPath: tracker.currentPath(),
              sectionAnchor: tracker.currentAnchor(),
              sectionKind,
              macroContext: tracker.currentMacroContext(),
              sourceType: isAcceptanceSection(tracker.currentPath()) || GWT_RE.test(info.text)
                ? 'acceptance_criteria'
                : 'heading_paragraph'
            });
          }
          break;
        }
        case 'panel':
        case 'expand':
        case 'nestedExpand':
        case 'blockquote':
        case 'layoutSection':
        case 'layoutColumn': {
          // Never re-parse SpecDrift's own suggested/approved redline callout panels as requirements.
          if (isSpecDriftRedlinePanel(node)) break;
          // Track macro title strictly within this macro subtree (never leaks to sibling blocks
          // and never mutates Confluence heading anchors).
          const hasMacroTitle = Boolean(node.attrs?.title);
          if (hasMacroTitle) tracker.pushMacroContext(node.attrs.title);
          try {
            walkBlocks(node.content);
          } finally {
            if (hasMacroTitle) tracker.popMacroContext();
          }
          break;
        }
        default:
          if (Array.isArray(node.content)) walkBlocks(node.content);
      }
    }
  }

  walkBlocks(doc?.content ?? []);
  return items;
}

function extractAdfList(listNode, tracker, items) {
  const sectionKind = tracker.sectionKind();
  const listItems = Array.isArray(listNode.content) ? listNode.content : [];
  for (const li of listItems) {
    if (li.type !== 'listItem') continue;
    const directBlocks = [];
    const nestedLists = [];
    for (const child of li.content ?? []) {
      if (child.type === 'bulletList' || child.type === 'orderedList') {
        nestedLists.push(child);
      } else {
        directBlocks.push(child);
      }
    }
    const info = extractAdfInlineInfo(directBlocks);
    if (shouldKeepListItem(info.text, sectionKind, info.statuses)) {
      items.push({
        text: info.text,
        links: info.links,
        statuses: info.statuses,
        isStruckThrough: info.isStruckThrough,
        sectionPath: tracker.currentPath(),
        sectionAnchor: tracker.currentAnchor(),
        sectionKind,
        macroContext: tracker.currentMacroContext(),
        sourceType: isAcceptanceSection(tracker.currentPath()) || GWT_RE.test(info.text)
          ? 'acceptance_criteria'
          : 'bullet'
      });
    }
    for (const nested of nestedLists) {
      extractAdfList(nested, tracker, items);
    }
  }
}

function extractAdfTaskList(taskListNode, tracker, items) {
  const sectionKind = tracker.sectionKind();
  for (const child of taskListNode.content ?? []) {
    if (child.type === 'taskList') {
      extractAdfTaskList(child, tracker, items);
      continue;
    }
    if (child.type !== 'taskItem') continue;
    const info = extractAdfInlineInfo(child);
    if (info.text.length >= MIN_STRUCTURED_TEXT_LEN) {
      items.push({
        text: info.text,
        links: info.links,
        statuses: info.statuses,
        isStruckThrough: info.isStruckThrough,
        sectionPath: tracker.currentPath(),
        sectionAnchor: tracker.currentAnchor(),
        sectionKind,
        macroContext: tracker.currentMacroContext(),
        sourceType: 'task_item'
      });
    }
  }
}

function extractAdfTable(tableNode, tracker, items) {
  const rows = (tableNode.content ?? []).filter((r) => r.type === 'tableRow');
  if (rows.length < 2) return;

  const parsedRows = rows.map((row) =>
    (row.content ?? []).map((cell) => ({
      isHeader: cell.type === 'tableHeader',
      ...extractAdfInlineInfo(cell)
    }))
  );

  extractTableRows(parsedRows, tracker, items);
}

function extractTableRows(parsedRows, tracker, items) {
  if (parsedRows.length < 2) return;
  if (isMetadataKeyValueTable(parsedRows)) return;

  const firstRow = parsedRows[0];
  const hasHeaderRow = firstRow.every((c) => c.isHeader) || looksLikeHeaderRow(firstRow.map((c) => c.text));
  const headers = hasHeaderRow
    ? firstRow.map((c) => normalizeSingleLine(c.text).toLowerCase())
    : firstRow.map((_, idx) => `col_${idx}`);
  const dataRows = hasHeaderRow ? parsedRows.slice(1) : parsedRows;

  const colMap = mapTableColumns(headers);
  const sectionKind = tracker.sectionKind();

  for (const row of dataRows) {
    if (row.every((c) => !c.text)) continue;

    const idText = colMap.id >= 0 ? row[colMap.id]?.text ?? '' : '';
    const descParts = [];
    if (colMap.title >= 0 && row[colMap.title]?.text) descParts.push(row[colMap.title].text);
    if (colMap.description >= 0 && colMap.description !== colMap.title && row[colMap.description]?.text) {
      descParts.push(row[colMap.description].text);
    }
    if (colMap.acceptance >= 0 && row[colMap.acceptance]?.text) {
      descParts.push(`Acceptance: ${row[colMap.acceptance].text}`);
    }
    if (descParts.length === 0) {
      for (let i = 0; i < row.length; i += 1) {
        if (i === colMap.id || i === colMap.status || i === colMap.priority || i === colMap.ticket) continue;
        if (row[i]?.text) descParts.push(row[i].text);
      }
    }

    const ticketText = colMap.ticket >= 0 ? row[colMap.ticket]?.text ?? '' : '';
    const statusText = colMap.status >= 0 ? row[colMap.status]?.text ?? '' : '';
    const priorityText = colMap.priority >= 0 ? row[colMap.priority]?.text ?? '' : '';

    const coreText = normalizeSingleLine(descParts.join(' — '));
    if (coreText.length < MIN_STRUCTURED_TEXT_LEN) continue;

    const combinedText = ticketText ? `${coreText} (${ticketText})` : coreText;
    const links = [...new Set(row.flatMap((c) => c.links ?? []))];
    const statuses = row.flatMap((c) => c.statuses ?? []);
    const primaryCell = colMap.description >= 0 ? row[colMap.description] : row[colMap.title >= 0 ? colMap.title : 0];

    items.push({
      text: combinedText,
      explicitId: idText || null,
      explicitStatusCell: statusText || null,
      priority: priorityText || null,
      links,
      statuses,
      isStruckThrough: Boolean(primaryCell?.isStruckThrough),
      sectionPath: tracker.currentPath(),
      sectionAnchor: tracker.currentAnchor(),
      sectionKind,
      macroContext: tracker.currentMacroContext(),
      sourceType: 'table_row'
    });
  }
}

function isMetadataKeyValueTable(parsedRows) {
  if (parsedRows[0].length !== 2) return false;
  let metaHits = 0;
  for (const row of parsedRows) {
    const key = normalizeSingleLine(row[0]?.text ?? '').toLowerCase().replace(/:$/, '');
    if (METADATA_TABLE_KEYS.has(key)) metaHits += 1;
  }
  return metaHits >= Math.max(2, Math.ceil(parsedRows.length * 0.5));
}

function looksLikeHeaderRow(cells) {
  const joined = cells.join(' ').toLowerCase();
  return /\b(id|req|requirement|description|feature|acceptance|priority|status|ticket|jira|scope|criteria)\b/.test(joined);
}

function mapTableColumns(headers) {
  const find = (re) => headers.findIndex((h) => re.test(h));
  return {
    id: find(/^(id|req\s*id|code|#|ref)$/),
    title: find(/^(requirement|title|feature|capability|name|story|item)$/),
    description: find(/(description|details?|spec|behavior|behaviour|requirement|summary)/),
    // Anchored to exact AC / acceptance / verification column names so "Action" and "Impact" never match.
    acceptance: find(/^(?:ac|acs|acceptance(?:\s+criteria)?|verification(?:\s+criteria)?)$|\bacceptance\s+criteria\b/),
    priority: find(/(priority|tier|severity|moscow)/),
    status: find(/(status|scope|state|disposition)/),
    ticket: find(/(jira|ticket|issue|key|link|epic)/)
  };
}

/**
 * Parses Confluence Storage Format (XHTML) deterministically without external HTML parser deps.
 */
function extractFromStorage(html) {
  const items = [];
  const tracker = createSectionTracker();

  const cleaned = html
    .replace(/<ac:structured-macro[^>]*ac:name="toc"[\s\S]*?<\/ac:structured-macro>/gi, '')
    .replace(/<ac:structured-macro[^>]*ac:name="(?:info|warning|note|panel)"[\s\S]*?(?:Approved\s+(?:SpecTally|SpecDrift)\s+Redline|(?:SpecTally|SpecDrift)\s+Suggested\s+Redline)[\s\S]*?<\/ac:structured-macro>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const blockRe = /<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>|<table\b[^>]*>([\s\S]*?)<\/table>|<li\b[^>]*>([\s\S]*?)<\/li>|<ac:task-body>([\s\S]*?)<\/ac:task-body>|<p\b[^>]*>([\s\S]*?)<\/p>/gi;

  const tableRanges = [];
  for (const m of cleaned.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
    tableRanges.push([m.index, m.index + m[0].length]);
  }
  const inTable = (idx) => tableRanges.some(([s, e]) => idx > s && idx < e);

  for (const match of cleaned.matchAll(blockRe)) {
    if (inTable(match.index)) continue;

    if (match[1]) {
      const level = Number(match[1].slice(1));
      const info = extractHtmlInlineInfo(match[2]);
      tracker.pushHeading(level, info.text);
    } else if (match[3] !== undefined) {
      const parsedRows = [];
      for (const tr of match[3].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const row = [];
        for (const cell of tr[1].matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
          row.push({
            isHeader: cell[1].toLowerCase() === 'th',
            ...extractHtmlInlineInfo(cell[2])
          });
        }
        if (row.length > 0) parsedRows.push(row);
      }
      extractTableRows(parsedRows, tracker, items);
    } else if (match[4] !== undefined) {
      const withoutNestedLists = match[4].replace(/<(ul|ol)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
      const info = extractHtmlInlineInfo(withoutNestedLists);
      const sectionKind = tracker.sectionKind();
      if (shouldKeepListItem(info.text, sectionKind, info.statuses)) {
        items.push({
          text: info.text,
          links: info.links,
          statuses: info.statuses,
          isStruckThrough: info.isStruckThrough,
          sectionPath: tracker.currentPath(),
          sectionAnchor: tracker.currentAnchor(),
          sectionKind,
          macroContext: [],
          sourceType: isAcceptanceSection(tracker.currentPath()) || GWT_RE.test(info.text)
            ? 'acceptance_criteria'
            : 'bullet'
        });
      }
    } else if (match[5] !== undefined) {
      const info = extractHtmlInlineInfo(match[5]);
      const sectionKind = tracker.sectionKind();
      if (info.text.length >= MIN_STRUCTURED_TEXT_LEN) {
        items.push({
          text: info.text,
          links: info.links,
          statuses: info.statuses,
          isStruckThrough: info.isStruckThrough,
          sectionPath: tracker.currentPath(),
          sectionAnchor: tracker.currentAnchor(),
          sectionKind,
          macroContext: [],
          sourceType: 'task_item'
        });
      }
    } else if (match[6] !== undefined) {
      const info = extractHtmlInlineInfo(match[6]);
      const sectionKind = tracker.sectionKind();
      if (shouldKeepParagraph(info.text, sectionKind)) {
        items.push({
          text: info.text,
          links: info.links,
          statuses: info.statuses,
          isStruckThrough: info.isStruckThrough,
          sectionPath: tracker.currentPath(),
          sectionAnchor: tracker.currentAnchor(),
          sectionKind,
          macroContext: [],
          sourceType: isAcceptanceSection(tracker.currentPath()) || GWT_RE.test(info.text)
            ? 'acceptance_criteria'
            : 'heading_paragraph'
        });
      }
    }
  }

  return items;
}

function extractHtmlInlineInfo(fragment) {
  const links = [];
  const statuses = [];
  for (const m of fragment.matchAll(/href=["']([^"']+)["']/gi)) {
    links.push(decodeHtmlEntities(m[1]));
  }
  for (const m of fragment.matchAll(/<ac:parameter\s+ac:name="title">([\s\S]*?)<\/ac:parameter>/gi)) {
    const label = normalizeSingleLine(decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '')));
    if (label) statuses.push({ text: label, color: 'neutral' });
  }
  const stripped = normalizeSingleLine(decodeHtmlEntities(fragment.replace(/<[^>]+>/g, ' ')));
  const struckParts = [...fragment.matchAll(/<(s|del|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
    .map((m) => normalizeSingleLine(decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' '))))
    .join('');
  const isStruckThrough = stripped.length > 0 && struckParts.length / stripped.length >= 0.7;

  return {
    text: stripped,
    links: [...new Set(links)],
    statuses,
    isStruckThrough
  };
}

function extractFromMarkdown(markdown) {
  const items = [];
  const tracker = createSectionTracker();
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      tracker.pushHeading(headingMatch[1].length, headingMatch[2]);
      i += 1;
      continue;
    }

    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
      const tableLines = [line];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i]);
        i += 1;
      }
      const parsedRows = tableLines.map((tl, rowIdx) =>
        tl.trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cellText) => ({
            isHeader: rowIdx === 0,
            ...extractMarkdownInlineInfo(cellText)
          }))
      );
      extractTableRows(parsedRows, tracker, items);
      continue;
    }

    const taskMatch = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
    if (taskMatch) {
      const info = extractMarkdownInlineInfo(taskMatch[2]);
      const sectionKind = tracker.sectionKind();
      if (info.text.length >= MIN_STRUCTURED_TEXT_LEN) {
        items.push({
          text: info.text,
          links: info.links,
          statuses: [],
          isStruckThrough: info.isStruckThrough,
          sectionPath: tracker.currentPath(),
          sectionAnchor: tracker.currentAnchor(),
          sectionKind,
          macroContext: [],
          sourceType: 'task_item'
        });
      }
      i += 1;
      continue;
    }

    const bulletMatch = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (bulletMatch) {
      const info = extractMarkdownInlineInfo(bulletMatch[1]);
      const sectionKind = tracker.sectionKind();
      if (shouldKeepListItem(info.text, sectionKind, [])) {
        items.push({
          text: info.text,
          links: info.links,
          statuses: [],
          isStruckThrough: info.isStruckThrough,
          sectionPath: tracker.currentPath(),
          sectionAnchor: tracker.currentAnchor(),
          sectionKind,
          macroContext: [],
          sourceType: isAcceptanceSection(tracker.currentPath()) || GWT_RE.test(info.text)
            ? 'acceptance_criteria'
            : 'bullet'
        });
      }
      i += 1;
      continue;
    }

    const trimmed = line.trim();
    if (trimmed) {
      const info = extractMarkdownInlineInfo(trimmed);
      const sectionKind = tracker.sectionKind();
      if (shouldKeepParagraph(info.text, sectionKind)) {
        items.push({
          text: info.text,
          links: info.links,
          statuses: [],
          isStruckThrough: info.isStruckThrough,
          sectionPath: tracker.currentPath(),
          sectionAnchor: tracker.currentAnchor(),
          sectionKind,
          macroContext: [],
          sourceType: isAcceptanceSection(tracker.currentPath()) || GWT_RE.test(info.text)
            ? 'acceptance_criteria'
            : 'heading_paragraph'
        });
      }
    }
    i += 1;
  }

  return items;
}

function extractMarkdownInlineInfo(raw) {
  const links = [];
  let text = String(raw ?? '').replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_, label, href) => {
    links.push(href);
    return label;
  });
  const trimmed = text.trim();
  const isStruckThrough = /^~~[\s\S]+~~$/.test(trimmed);
  text = trimmed
    .replace(/~~/g, '')
    .replace(/[*_`]+/g, '');
  return {
    text: normalizeSingleLine(text),
    links: [...new Set([...links, ...extractUrls(text)])],
    isStruckThrough
  };
}

function shouldKeepListItem(text, sectionKind, statuses) {
  if (text.length < MIN_STRUCTURED_TEXT_LEN) return false;
  if (sectionKind === 'background') {
    return (
      extractExplicitReqIds(text).length > 0 ||
      NORMATIVE_MUST_RE.test(text) ||
      GWT_RE.test(text)
    );
  }
  if (sectionKind === 'requirements' || sectionKind === 'out_of_scope') return true;
  return (
    extractExplicitReqIds(text).length > 0 ||
    NORMATIVE_MUST_RE.test(text) ||
    NORMATIVE_SHOULD_RE.test(text) ||
    GWT_RE.test(text) ||
    (statuses && statuses.length > 0) ||
    text.length >= 24
  );
}

function shouldKeepParagraph(text, sectionKind) {
  if (text.length < MIN_PARAGRAPH_TEXT_LEN) return false;
  if (extractExplicitReqIds(text).length > 0) return true;
  if (GWT_RE.test(text)) return true;
  if (sectionKind === 'requirements' && (NORMATIVE_MUST_RE.test(text) || NORMATIVE_SHOULD_RE.test(text))) {
    return true;
  }
  return false;
}

function isAcceptanceSection(sectionPath) {
  if (sectionPath.length === 0) return false;
  const leaf = sectionPath[sectionPath.length - 1];
  return /\b(acceptance criteria|ac|verification)\b/i.test(leaf);
}

function classifyScopeStatus({ sectionKind, macroContext, text, statuses, isStruckThrough, explicitStatusCell }) {
  if (isStruckThrough) return 'deprecated';
  if (explicitStatusCell && OUT_OF_SCOPE_STATUS_RE.test(explicitStatusCell)) {
    return /deprecated|removed/i.test(explicitStatusCell) ? 'deprecated' : 'out_of_scope';
  }
  for (const s of statuses) {
    if (OUT_OF_SCOPE_STATUS_RE.test(s.text)) {
      return /deprecated|removed/i.test(s.text) ? 'deprecated' : 'out_of_scope';
    }
  }
  if (sectionKind === 'out_of_scope') {
    const anyDeprecated = macroContext.some((m) => /\b(deprecated|archived)\b/i.test(m));
    return anyDeprecated ? 'deprecated' : 'out_of_scope';
  }
  if (/^\s*\[?(out of scope|deprecated|descoped|won'?t do)\]?\s*[:\-]/i.test(text)) {
    return /deprecated/i.test(text) ? 'deprecated' : 'out_of_scope';
  }
  return 'in_scope';
}

function classifyNormativeLevel(text) {
  if (NORMATIVE_MUST_RE.test(text)) return 'must';
  if (NORMATIVE_SHOULD_RE.test(text)) return 'should';
  if (NORMATIVE_MAY_RE.test(text)) return 'may';
  return 'info';
}

function buildRequirementTitle(text, explicitId) {
  const clean = normalizeSingleLine(text);
  const firstClause = clean.split(/(?:\.\s+|\s+—\s+|\n)/)[0];
  const base = firstClause.length <= 100 ? firstClause : `${firstClause.slice(0, 97).trimEnd()}...`;
  if (explicitId && !base.toUpperCase().includes(explicitId.toUpperCase())) {
    return `${explicitId}: ${base}`;
  }
  return base;
}
