/** Independently measured accuracy tables from lilting channel's Qwen4 quantization study. */
import { fetchOk } from '../lib/http.ts';
import { htmlTables, htmlText } from '../lib/parse.ts';
import type { ExtractResult, Metric, Plugin, Row } from '../lib/types.ts';

const ARTICLE = 'https://lilting.ch/en/articles/qwen4-35b-a3b-quantization-vs-api';
const METRICS = [
  { id: 'jcommonsenseqa', label: 'JCommonsenseQA accuracy' },
  { id: 'jmmlu', label: 'JMMLU accuracy' },
  { id: 'mgsm-ja', label: 'MGSM Japanese accuracy' },
] as const;

const SETUPS = new Map<string, { context: Record<string, string>; quant?: string }>([
  ['API Pass 1', { context: { runtime: 'ModelScope API', pass: '1', precision: 'precision undisclosed' } }],
  ['API Pass 2', { context: { runtime: 'ModelScope API', pass: '2', precision: 'precision undisclosed' } }],
  ['llama.cpp Q8_0', { context: { runtime: 'llama.cpp' }, quant: 'Q8_0' }],
  ['llama.cpp Q4_K_M', { context: { runtime: 'llama.cpp' }, quant: 'Q4_K_M' }],
  ['MLX 4bit', { context: { runtime: 'MLX' }, quant: '4-bit' }],
  ['Ollama nvfp4', { context: { runtime: 'Ollama' }, quant: 'NVFP4' }],
]);

const accuracy = (value: string): number | undefined => {
  const m = /^(\d+(?:\.\d+)?)%?$/.exec(value.trim());
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined;
};

/** Identifies each result table by the benchmark named in the text that introduces it. */
export function readArticle(html: string): ExtractResult {
  let previousEnd = 0;
  const tables = [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)].flatMap((match) => {
    const between = html.slice(previousEnd, match.index);
    previousEnd = match.index! + match[0].length;
    const mentions = [...htmlText(between).toLowerCase().matchAll(/jcommonsenseqa|jmmlu|mgsm/g)];
    const name = mentions.at(-1)?.[0];
    const id = name === 'mgsm' ? 'mgsm-ja' : name;
    const table = htmlTables(match[0])[0];
    if (!table || !id || !table.header.some((h) => /^setup$/i.test(h)) || !table.header.some((h) => /^accuracy$/i.test(h))) return [];
    return [{ id, table }];
  });
  const rows = new Map<string, Row>();
  const metrics: Metric[] = [];
  const problems: string[] = [];
  if (tables.length !== METRICS.length || new Set(tables.map((t) => t.id)).size !== METRICS.length) {
    return { rows: [], metrics: [], problems: [`expected one result table for each of ${METRICS.map((m) => m.id).join(', ')}; found ${tables.map((t) => t.id).join(', ') || 'none'}`] };
  }

  METRICS.forEach((spec) => {
    const table = tables.find((t) => t.id === spec.id)!.table;
    const setupCol = table.header.findIndex((h) => /^setup$/i.test(h));
    const scoreCol = table.header.findIndex((h) => /^accuracy$/i.test(h));
    const seen = new Set<string>();
    for (const record of table.rows) {
      const setup = record.cells[setupCol]?.text.trim() ?? '';
      if (!setup) continue;
      const known = SETUPS.get(setup);
      const score = accuracy(record.cells[scoreCol]?.text ?? '');
      if (!known || score === undefined) {
        problems.push(`${spec.id}: unreadable setup or accuracy in row "${setup}"`);
        continue;
      }
      if (seen.has(setup)) {
        problems.push(`${spec.id}: duplicate setup "${setup}"`);
        continue;
      }
      seen.add(setup);
      let row = rows.get(setup);
      if (!row) {
        row = {
          key: `qwen4-35b-a3b|${setup}`,
          model: known.quant ? `Qwen4-35B-A3B (${known.quant})` : 'Qwen4-35B-A3B',
          context: known.context,
          scores: {},
          run_by: 'independent',
          upstream_url: ARTICLE,
        };
        rows.set(setup, row);
      }
      row.scores[spec.id] = score;
    }
    for (const setup of SETUPS.keys()) if (!seen.has(setup)) problems.push(`${spec.id}: missing setup "${setup}"`);
    metrics.push({
      id: spec.id,
      label: spec.label,
      direction: 'higher',
      unit: 'percent',
      headline: true,
      tags: spec.id === 'mgsm-ja' ? ['math'] : ['knowledge'],
      family: `lilting-${spec.id}`,
      url: ARTICLE,
      description: 'Japanese-language evaluation with thinking disabled. See the article for test sizes and scoring.',
    });
  });

  return { rows: [...rows.values()], metrics, problems };
}

const plugin: Plugin = async ({ source, previous, force }) => {
  const url = String(source.fetch ?? ARTICLE);
  const response = await fetchOk(url);
  const etag = response.headers.get('etag') ?? undefined;
  const lastModified = response.headers.get('last-modified') ?? undefined;
  if (!force && etag && previous?.upstream_revision === `etag:${etag}`) return 'unchanged';
  const result = readArticle(await response.text());
  return { ...result, revision: etag ? `etag:${etag}` : undefined, etag, lastModified };
};

export default plugin;
