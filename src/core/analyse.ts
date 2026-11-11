// One entry point for web and CLI: links once, then a verdict for every confirmed question.
import { detectLinks, THRESHOLDS, type Link, type Thresholds } from './links.js';
import { mappingProblem, type Question } from './mapping.js';
import type { AnalysedQuestion } from './report.js';
import type { QueryRunner } from './runner.js';
import { computeVerdict } from './verdict.js';
import type { Workspace } from './workspace.js';

export async function linksFor(ws: Workspace, db?: QueryRunner, t: Thresholds = THRESHOLDS): Promise<Link[]> {
  return detectLinks(ws.schema, ws.profiles, ws.profiles.size ? db : undefined, t);
}

/** Questions without a confirmed, valid reading get no verdict. */
export async function verdictsFor(ws: Workspace, questions: Question[], links: Link[], db?: QueryRunner, t: Thresholds = THRESHOLDS): Promise<AnalysedQuestion[]> {
  const out: AnalysedQuestion[] = [];
  for (const q of questions) {
    if (!q.mapping || q.mapping.status !== 'confirmed' || mappingProblem(q.mapping, ws.schema)) {
      out.push({ ...q });
      continue;
    }
    out.push({ ...q, verdict: await computeVerdict(q.mapping, links, ws.mode, ws.profiles.size ? db : undefined, t, { schema: ws.schema, profiles: ws.profiles }) });
  }
  return out;
}
