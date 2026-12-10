import { normalizeSingleLine } from './text.js';

/**
 * Extracts inline text, links, status lozenges, and strikethrough metrics from any ADF node.
 */
export function extractAdfInlineInfo(node) {
  const state = {
    textParts: [],
    links: [],
    statuses: [],
    totalChars: 0,
    struckChars: 0
  };
  walkInline(node, state);
  const text = normalizeSingleLine(state.textParts.join(''));
  const isStruckThrough = state.totalChars > 0 && state.struckChars / state.totalChars >= 0.7;
  return {
    text,
    links: [...new Set(state.links)],
    statuses: state.statuses,
    isStruckThrough
  };
}

function walkInline(node, state) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walkInline(child, state);
    return;
  }

  switch (node.type) {
    case 'text': {
      const value = String(node.text ?? '');
      state.textParts.push(value);
      const nonSpaceLen = value.replace(/\s+/g, '').length;
      state.totalChars += nonSpaceLen;
      const marks = Array.isArray(node.marks) ? node.marks : [];
      if (marks.some((m) => m.type === 'strike')) {
        state.struckChars += nonSpaceLen;
      }
      for (const mark of marks) {
        if (mark.type === 'link' && mark.attrs?.href) {
          state.links.push(String(mark.attrs.href));
        }
      }
      return;
    }
    case 'hardBreak':
      state.textParts.push(' ');
      return;
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard': {
      const url = node.attrs?.url ?? node.attrs?.data?.url ?? null;
      const dataName = node.attrs?.data?.name ?? node.attrs?.data?.title ?? null;
      if (url) {
        state.links.push(String(url));
        const keyMatch = String(url).match(/\/browse\/([A-Z][A-Z0-9_]{1,15}-\d+)/);
        if (keyMatch) {
          state.textParts.push(` ${keyMatch[1]} `);
        } else if (dataName) {
          state.textParts.push(` ${normalizeSingleLine(dataName)} `);
        } else {
          state.textParts.push(` ${url} `);
        }
      } else if (dataName) {
        state.textParts.push(` ${normalizeSingleLine(dataName)} `);
      }
      return;
    }
    case 'status': {
      const label = normalizeSingleLine(node.attrs?.text ?? '');
      if (label) {
        state.statuses.push({
          text: label,
          color: node.attrs?.color ?? 'neutral'
        });
        state.textParts.push(` [${label}] `);
      }
      return;
    }
    case 'mention': {
      const label = node.attrs?.text ?? '';
      if (label) state.textParts.push(` ${label} `);
      return;
    }
    case 'date': {
      if (node.attrs?.timestamp) {
        const iso = new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10);
        state.textParts.push(` ${iso} `);
      }
      return;
    }
    case 'emoji': {
      const text = node.attrs?.text ?? node.attrs?.shortName ?? '';
      if (text) state.textParts.push(text);
      return;
    }
    default: {
      if (Array.isArray(node.content)) {
        const blockSep = node.type === 'paragraph' || node.type === 'listItem' || node.type === 'taskItem';
        for (const child of node.content) walkInline(child, state);
        if (blockSep) state.textParts.push(' ');
      }
    }
  }
}

export function adfToPlainText(node) {
  if (!node) return '';
  if (typeof node === 'string') {
    const trimmed = node.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        return extractAdfInlineInfo(JSON.parse(trimmed)).text;
      } catch {
        return normalizeSingleLine(node);
      }
    }
    return normalizeSingleLine(node);
  }
  return extractAdfInlineInfo(node).text;
}

/**
 * Minimal ADF document builders for Confluence comments and Jira issue descriptions.
 */
export function adfDoc(content) {
  return {
    type: 'doc',
    version: 1,
    content
  };
}

export function adfHeading(level, text) {
  return {
    type: 'heading',
    attrs: { level },
    content: [{ type: 'text', text: String(text) }]
  };
}

export function adfParagraph(inlineNodes) {
  const nodes = typeof inlineNodes === 'string'
    ? [{ type: 'text', text: inlineNodes }]
    : inlineNodes;
  return {
    type: 'paragraph',
    content: nodes
  };
}

export function adfText(text, marks) {
  const node = { type: 'text', text: String(text) };
  if (marks && marks.length > 0) node.marks = marks;
  return node;
}

export function adfStrong(text) {
  return adfText(text, [{ type: 'strong' }]);
}

export function adfCode(text) {
  return adfText(text, [{ type: 'code' }]);
}

export function adfLink(text, href) {
  return adfText(text, [{ type: 'link', attrs: { href: String(href) } }]);
}

export function adfBulletList(items) {
  return {
    type: 'bulletList',
    content: items.map((item) => ({
      type: 'listItem',
      content: [adfParagraph(item)]
    }))
  };
}

export function adfPanel(panelType, content) {
  return {
    type: 'panel',
    attrs: { panelType },
    content
  };
}
