/** Read-only evidence for new managed designs. No scoring or filtering. A teacher can also
 * explain a design in its own words, which only the judge can assess. */
import type { WireMessage } from '@agent/student-wire';

type Conversation = {
  messages: WireMessage[];
  turns: { messageIndex: number; requestIndex: number }[];
  meta: { source: { consultations?: { parentRequestIndex: number; toolCallId: string }[] } };
};
type PageSection = { id?: string; definitionId?: string; styleOverrides?: unknown; itemStyleOverrides?: unknown };
interface ReadResult {
  ok?: boolean;
  answer?: string;
  id?: string;
  sections?: PageSection[];
  node?: PageSection;
  definitionId?: string;
  owner?: string | { kind: string; id: string };
  structure?: {
    definitionId?: string;
    placement?: { nodeId?: string; owner?: { kind: string; id: string }; styleOverrides?: unknown; itemStyleOverrides?: unknown };
  };
}

function outcome(messages: WireMessage[], from: number, end: number, id: string): ReadResult | undefined {
  for (let i = from + 1; i < end; i++) {
    const m = messages[i];
    if (m.role !== 'tool' || m.tool_call_id !== id) continue;
    try {
      const r = JSON.parse(m.content) as ReadResult;
      return r?.ok === true ? r : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** What the run read before its initial design decision, what it attached to that consultation
 * and which resulting definitions it actually checked. A parallel call cannot use its sibling's result. */
export function componentDesignTrace({ messages, turns, meta }: Conversation) {
  const actions = turns.flatMap(({ messageIndex, requestIndex }, i) => {
    const m = messages[messageIndex];
    if (m.role !== 'assistant') return [];
    return (m.tool_calls ?? []).map(({ id, function: fn }) => ({
      id,
      requestIndex,
      messageIndex,
      name: fn.name,
      args: fn.arguments,
      result: () => outcome(messages, messageIndex, turns[i + 1]?.messageIndex ?? messages.length, id)
    }));
  });
  const builds = actions.filter((a) => a.name === 'upsert_managed_component' && !a.args.definitionId);
  if (!builds.length) return null;
  const first = builds[0].messageIndex;
  const advice = actions.find(
    (a) =>
      a.name === 'consult_frontier' &&
      a.messageIndex < first &&
      meta.source.consultations?.some((c) => c.parentRequestIndex === a.requestIndex && c.toolCallId === a.id)
  );
  const answer = advice?.result()?.answer;
  const files = new Set(Array.isArray(advice?.args.files) ? advice.args.files : []);
  const before = actions.filter((a) => a.messageIndex < (advice?.messageIndex ?? first));
  const sentPage = (pageId: string) => files.has('siteorigin/pages/' + pageId + '.json');
  // read_page can supply the placement and its overrides separately from read_component.
  const pages = before.flatMap((a) => {
    if (a.name !== 'read_page') return [];
    const result = a.result();
    if (!result) return [];
    // A targeted read returns owner and node instead of the page-wide id and sections.
    const targeted = a.args.nodeId !== undefined;
    const owner = typeof result.owner === 'object' && result.owner?.kind === 'page' ? result.owner.id : undefined;
    const pageId = targeted ? owner : result.id;
    if (!pageId || pageId !== a.args.pageId) return [];
    if (targeted && (!result.node || result.node.id !== a.args.nodeId)) return [];
    const sections = targeted ? [result.node] : result.sections;
    if (!Array.isArray(sections)) return [];
    return sections.flatMap((section) =>
      section?.definitionId && section.id
        ? [
            {
              definitionId: section.definitionId,
              pageId,
              nodeId: section.id,
              overrides: !!(section.styleOverrides || section.itemStyleOverrides),
              pageSent: sentPage(pageId)
            }
          ]
        : []
    );
  });
  const references = before.flatMap((a) => {
    if (a.name !== 'read_component' || a.args.structure !== true) return [];
    const r = a.result();
    const id = r?.definitionId ?? r?.structure?.definitionId;
    if (!r?.structure || !id) return [];
    const p = r.structure.placement;
    const pagesRead = pages
      .filter((page) => page.definitionId === id)
      .map(({ pageId, nodeId, overrides, pageSent }) => ({
        pageId,
        nodeId,
        overrides,
        pageSent
      }));
    return [
      {
        definitionId: id,
        project: r.owner === 'project',
        placement: p?.nodeId ?? null,
        overrides: !!(p?.styleOverrides || p?.itemStyleOverrides),
        definitionSent: files.has('siteorigin/components/' + id + '/component.json'),
        pagesRead,
        pageSent: p ? p.owner?.kind === 'page' && sentPage(p.owner.id) : pagesRead.some((page) => page.pageSent)
      }
    ];
  });
  const created = new Map<string, number>();
  for (const b of builds) {
    const id = b.result()?.definitionId;
    if (id && !created.has(id)) created.set(id, b.messageIndex);
  }
  const inspected = new Set<string>();
  for (const a of actions) {
    if (a.name !== 'inspect_component') continue;
    const id = a.result()?.definitionId;
    if (id && a.args.definitionId === id && a.messageIndex > (created.get(id) ?? Infinity)) inspected.add(id);
  }
  return {
    consultedBeforeBuild: !!advice,
    receivedBeforeBuild: typeof answer === 'string' && !!answer.trim(),
    tokensSent: files.has('siteorigin/tokens.json'),
    references,
    created: [...created.keys()],
    inspected: [...inspected]
  };
}
