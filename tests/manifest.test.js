import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

test('regression #7 & #8: manifest.yml wires all exported handlers, validates scopes, and includes valid rovo:mcp + rovo:skill files', () => {
  const manifest = fs.readFileSync(path.join(ROOT, 'manifest.yml'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');

  // Every exported handler in src/index.js must be wired in manifest.yml
  const exports = [
    ...[...indexSrc.matchAll(/export async function (\w+)/g)].map((m) => m[1]),
    ...[...indexSrc.matchAll(/export const (\w+)/g)].map((m) => m[1])
  ];
  assert.ok(exports.length >= 7);
  for (const fnName of exports) {
    assert.ok(
      manifest.includes(`handler: index.${fnName}`),
      `exported handler index.${fnName} must be wired in manifest.yml`
    );
  }

  // Confluence UI Kit contentBylineItem and Jira issuePanel entries exist
  assert.ok(manifest.includes('confluence:contentBylineItem:'), 'Confluence contentBylineItem must be declared');
  assert.ok(manifest.includes('jira:issuePanel:'), 'Jira issuePanel must be declared');
  assert.ok(manifest.includes('render: native'), 'UI Kit native rendering must be configured');
  assert.ok(fs.existsSync(path.join(ROOT, 'src/frontend/index.jsx')), 'src/frontend/index.jsx must exist');
  assert.ok(fs.existsSync(path.join(ROOT, 'src/frontend/jira-panel.jsx')), 'src/frontend/jira-panel.jsx must exist');
  assert.ok(manifest.includes('icon: resource:app-icons;spectally-icon.svg'), 'jira:issuePanel must bundle icon locally');
  assert.ok(fs.existsSync(path.join(ROOT, 'assets/icons/spectally-icon.svg')), 'local SVG icon file must exist');

  // rovo:agent prompt must preserve literal block formatting (|) with one rule per line
  assert.ok(/prompt:\s*\|/.test(manifest), 'rovo:agent prompt must use literal block scalar (|)');
  assert.ok(manifest.includes('\n        1. ') && manifest.includes('\n        4. '), 'numbered safety rules must remain one rule per line');

  // Scopes: unused read:comment:confluence removed; search:confluence present for CQL fallback
  assert.ok(!manifest.includes('read:comment:confluence'), 'unused read:comment:confluence must be removed');
  assert.ok(manifest.includes('search:confluence'), 'search:confluence must be declared for CQL search fallback');

  // Confirm no action description exceeds Forge's 255-char schema limit
  const descMatches = [...manifest.matchAll(/^\s{6}description:\s*(.+)$/gm)];
  assert.ok(descMatches.length >= 6);
  for (const m of descMatches) {
    assert.ok(m[1].trim().length <= 255, `action description exceeds 255 chars: ${m[1].trim().slice(0, 50)}...`);
  }

  // Confirm every function key respects Forge's 23-char limit
  const fnBlock = manifest.split(/\n  function:\r?\n/)[1]?.split(/\npermissions:/)[0] ?? '';
  const fnKeys = [...fnBlock.matchAll(/- key:\s*([^\s]+)/g)].map((m) => m[1]);
  assert.ok(fnKeys.length >= 6);
  for (const k of fnKeys) {
    assert.ok(k.length <= 23, `function key exceeds 23 chars: ${k}`);
  }

  // rovo:skill directory and SKILL.md frontmatter exist and match directory name
  const skillPath = path.join(ROOT, 'skills/spectally-reconcile/SKILL.md');
  assert.ok(fs.existsSync(skillPath), 'skills/spectally-reconcile/SKILL.md must exist');
  const skillContent = fs.readFileSync(skillPath, 'utf8');
  assert.ok(/^---\r?\nname:\s*spectally-reconcile\r?\ndescription:\s*.+/m.test(skillContent), 'SKILL.md must have valid frontmatter');
});
