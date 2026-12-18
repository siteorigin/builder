/** A local editor turn stays local unless its author opts in, then approves each exact design question. */
import { passwordProtected } from '@shared/site-visibility';
import { contentModeOn } from '@shared/content-mode';
import type { ConsultFile, FrontierLevel } from './frontier-consult';
import type { RunAttempt } from './orchestrator-attempt';
import { safeJson } from './sse';

/** A label in quotes describes the target, not the requested action. Leave
 * apostrophes within words intact, including an English contraction. */
function designTask(text: string, componentTask: boolean, level: FrontierLevel) {
  const request = text
    .normalize('NFKC')
    .replace(/"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|‘[^’\n]*’|(?<!\p{L})'[^\n]{1,180}?'(?!\p{L})/gu, ' ')
    // Keeping a reference unchanged still leaves the new design open.
    .replace(/\b(?:keep|leave)\b[^,;.!?\n]{1,80}\bexactly as (?:it is|they are|is)\b/gi, ' ');
  if (
    /\b(?:exactly|verbatim|identical|only change|copy only|text only|keep the (?:design|layout)|no redesign|exactement|exactamente|idéntic[ao]|sans changer la mise en page|sin cambiar el diseño)\b/i.test(
      request
    )
  )
    return null;
  if (componentTask) return 'component';

  // Require the design to be the object of the request. The new page and
  // component forms also cover requests made without the word "design".
  const verb =
    /\b(create|build|add|make|design|redesign|reimagine|restyle|compose|lay out|rework|i(?:['’]d| would) like|i want|i need|créer|créez?|ajouter|ajoutez?|concevoir|diseña|diseñar|crear?|añadir|añade|quiero|necesito)\s+([^,.;!?\n]{1,100})/iu.exec(
      request
    );
  if (!verb || (/^make$/i.test(verb[1]) && !/^(?:me\s+)?(?:a|an|new|another)\b/i.test(verb[2]))) return null;
  // A wish about an existing page (its address, for example) is not a
  // request for a new page. Keep the offer limited to an explicit new object.
  if (/^(?:i |i['’]|quiero|necesito)/iu.test(verb[1]) && !/^(?:a|an|another|new|un|una|nueva|nuevo|crear (?:un|una))\b/iu.test(verb[2]))
    return null;
  const object = verb[2].split(
    /\b(?:on|in|for|to|from|with|inside|into|within|under|above|below|before|after|around|so|called|named|sur|pour|avec|dans|para|en|con|llamad[ao])\b/i
  )[0];
  if (
    /\b(?:title|heading|text|font|size|colour|color|link|button|logo|caption|copy|spac(?:e|ing)|menu|navigation|blank|empty|titre|texte|lien|bouton|título|texto|enlace|botón)\b/iu.test(
      object
    )
  )
    return null;
  if (/\b(?:components?|re-?usable|composants?|componentes?|réutilisables?|reutilizables?)\b/iu.test(object)) return 'component';
  if (
    /\b(?:pages?|homepage|site|website|site-wide|páginas?)\b/iu.test(object) &&
    !/\b(?:to (?:the )?(?:menu|navigation|footer|header)|from (?:the )?(?:menu|navigation))\b/i.test(verb[2])
  )
    return 'page';
  if (level === 'high' && /^(?:redesign|rework|reimagine)$/i.test(verb[1]) && /\b(?:section|hero|grid|layout)\b/i.test(object))
    return 'section';
  return null;
}

/** No settings lookups for an ordinary send. The recipient carries the choice, never a previous message. */
export async function offerDeviceAdvice(attempt: RunAttempt): Promise<FrontierLevel | null> {
  const { run, ad, deps, authority, userMsg } = attempt;
  const level = run.recipient?.deviceAdvice;
  if (
    !level ||
    !deps.deviceAdviser ||
    ad.provider !== 'local' ||
    !ad.onDevice ||
    ad.onDevice !== run.recipient?.onDevice ||
    run.mode !== 'edit' ||
    run.teacher ||
    run.delegation ||
    run.routed ||
    run.target === 'draft' ||
    attempt.helpAsked ||
    attempt.howToAsked ||
    (authority.kind !== 'site' && authority.kind !== 'page' && authority.kind !== 'component') ||
    userMsg.context?.post ||
    userMsg.context?.template ||
    userMsg.context?.seo ||
    userMsg.context?.listing ||
    userMsg.context?.task === 'rebuild' ||
    contentModeOn(attempt.session.state) ||
    deps.offline?.() ||
    attempt.signal.aborted
  )
    return null;
  const task = designTask(attempt.masked, attempt.componentTask, level);
  if (!task) return null;
  if (!run.deviceAdvice) {
    const client = await deps.deviceAdviser(ad).catch(() => null);
    if (!client) return null;
    run.deviceAdvice = { client, level, component: task === 'component', questions: new Set(), closed: false };
  }
  return run.deviceAdvice.closed ? null : run.deviceAdvice.level;
}

export function deviceAdviceInstructions(level: FrontierLevel) {
  return (
    'For hard open design decisions only, read the project then use consult_frontier before building. ' +
    'For a new component first search_components and read_component with structure:true at a similar customized placement. ' +
    'Ask one short layout question. Include only needed siteorigin/tokens.json, read page or component referenceFiles. ' +
    'Skip simple or specified changes. Leave out personal data. The author reviews each question and file before OpenAI sees it. ' +
    'Use advice to decide, implement and check locally. ' +
    (level === 'low' ? 'At most one question.' : 'At most three distinct questions.')
  );
}

const tokens = 'siteorigin/tokens.json';
const pagePath = /^siteorigin\/pages\/([^/]+)\.json$/;
const definitionPath = /^siteorigin\/components\/[^/]+\/component\.json$/;

/** Only design documents already identified by a successful read in a previous step may be proposed.
 * The question card still shows their complete contents for approval before sending. */
export function adviceRefusal(attempt: RunAttempt, question: string, files: readonly ConsultFile[]): string | null {
  if (question.length > 1600 || files.length > 4 || files.reduce((n, f) => n + f.text.length, 0) > 80_000)
    return 'Use a short design question (up to 1,600 characters) and at most four design files totalling 80,000 characters.';
  const { items, session } = attempt;
  const prior = items.slice(
    0,
    items.findLastIndex((m) => m.kind === 'assistant')
  );
  let project = false;
  let searched = false;
  let structure = false;
  const references = new Set<string>([tokens]);
  const placed = new Set<string>();
  const designs = new Map<string, { id: string; inspected: boolean }>();
  for (const item of prior) {
    if (item.kind !== 'tool_result' || item.isError) continue;
    if (item.name === 'read_project') project = true;
    if (item.name === 'search_components') {
      const result = safeJson(item.content) as {
        results?: { placement?: string; definitionId?: string; componentId?: string; packId?: string }[];
      } | null;
      if (!Array.isArray(result?.results)) continue;
      searched = true;
      for (const hit of result.results) {
        if (!hit?.placement) continue;
        if (hit.definitionId) placed.add('definition:' + hit.definitionId);
        else if (hit.componentId && !hit.packId) placed.add('theme:' + hit.componentId);
      }
    }
    if (item.name !== 'read_page' && item.name !== 'read_component') continue;
    const data = safeJson(item.content) as {
      id?: string;
      definitionId?: string;
      structure?: { placement?: { nodeId?: string } };
      referenceFiles?: string[];
    } | null;
    if (item.name === 'read_page') {
      project = true;
      if (data?.id) references.add('siteorigin/pages/' + data.id + '.json');
    } else if (data?.structure) {
      structure = true;
      if (!Array.isArray(data.referenceFiles)) continue;
      for (const path of data.referenceFiles) references.add(path);
      const id = data.definitionId;
      const path = 'siteorigin/components/' + id + '/component.json';
      if (id && Object.hasOwn(session.state.components, id) && data.referenceFiles.includes(path))
        designs.set(path, { id, inspected: !!(designs.get(path)?.inspected || data.structure.placement?.nodeId) });
    }
  }
  if (attempt.run.deviceAdvice?.component && !(searched && structure))
    return 'Compare similar designs with search_components and read_component with structure:true, preferably at a customized placement.';
  // The first comparison needs an actual design. Never force disclosure of a whole
  // page. Catalogue-only examples have no file and follow-ups can be narrower.
  const grant = attempt.run.deviceAdvice;
  if (grant?.component && !grant.questions.size && designs.size) {
    const proposals = files.flatMap(({ path }) => designs.get(path) ?? []);
    if (!proposals.length)
      return 'Include the relevant component.json from the structure read for this design comparison, or continue locally.';
    for (const { id, inspected } of proposals) {
      const def = session.state.components[id];
      if (!inspected && (placed.has('definition:' + id) || (def.owner !== 'project' && placed.has('theme:' + def.componentId))))
        return 'Read this design with structure:true and a placement returned by search_components. Prefer a customized example.';
    }
  }
  if (!project && !structure) return 'Read the project or page before asking about its design.';
  for (const { path } of files) {
    if (path === tokens) continue;
    const id = pagePath.exec(path)?.[1];
    const page = id && Object.hasOwn(session.state.pages, id) ? session.state.pages[id] : null;
    const readablePage = page && !page.draft && !page.passwordProtected && !passwordProtected(session.state.site);
    if (!references.has(path) || !(readablePage || definitionPath.test(path)))
      return 'Use only siteorigin/tokens.json, a public page you read or the component.json from a structure read.';
  }
  return null;
}
