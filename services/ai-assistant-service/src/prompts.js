/**
 * Prompt templates are versioned assets in /prompts (not hard-coded):
 *   prompts/registry.json             -> which version of each template is active
 *   prompts/<template>/<version>.json -> { id, version, params, jsonOutput, system, fewShot, user }
 * Placeholders: {{name}}. Every AI call records the template id + version in the audit log.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const cache = new Map();

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function registry() {
  return readJson(path.join(config.promptsDir, 'registry.json'));
}

export function loadTemplate(id, version) {
  const v = version || registry().active[id];
  if (!v) throw new Error(`No active version for prompt template "${id}"`);
  const key = `${id}@${v}`;
  if (!cache.has(key)) {
    const file = path.join(config.promptsDir, id, `${v}.json`);
    if (!fs.existsSync(file)) throw new Error(`Prompt template not found: ${id}/${v}.json`);
    const t = readJson(file);
    if (t.id !== id || t.version !== v) throw new Error(`Template file ${id}/${v}.json declares ${t.id}@${t.version}`);
    cache.set(key, t);
  }
  return cache.get(key);
}

const fill = (s, vars) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] === undefined ? '' : String(vars[k])));

/** -> chat messages: system, few-shot pairs (if any), then the user turn */
export function renderMessages(t, vars) {
  const msgs = [{ role: 'system', content: fill(Array.isArray(t.system) ? t.system.join('\n') : t.system, vars) }];
  for (const ex of t.fewShot || []) {
    msgs.push({ role: 'user', content: fill(Array.isArray(ex.user) ? ex.user.join('\n') : ex.user, vars) });
    msgs.push({ role: 'assistant', content: typeof ex.assistant === 'string' ? ex.assistant : JSON.stringify(ex.assistant) });
  }
  msgs.push({ role: 'user', content: fill(Array.isArray(t.user) ? t.user.join('\n') : t.user, vars) });
  return msgs;
}

/** Generation parameters: template defaults, then environment overrides, then per-call overrides (experiments) */
export function generationParams(t, overrides = {}) {
  const g = config.generation;
  const p = t.params || {};
  return {
    temperature: overrides.temperature ?? g.temperature ?? p.temperature,
    topP: overrides.topP ?? g.topP ?? p.top_p,
    maxTokens: overrides.maxTokens ?? g.maxOutputTokens ?? p.max_tokens,
  };
}

export function listTemplates() {
  const out = [];
  const reg = registry();
  for (const id of fs.readdirSync(config.promptsDir)) {
    const dir = path.join(config.promptsDir, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      const t = readJson(path.join(dir, f));
      out.push({ id: t.id, version: t.version, description: t.description, active: reg.active[t.id] === t.version, params: t.params, jsonOutput: !!t.jsonOutput, fewShotExamples: (t.fewShot || []).length });
    }
  }
  return out;
}
