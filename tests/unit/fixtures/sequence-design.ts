/**
 * A hero of the project's own whose parts come in one after another (#3509): its heading, then its text, then its
 * buttons, each in a box of its own. The entrances themselves are set by each test through operations.
 */
import { P, prop, tok } from '@catalogue/dsl';
import type { DesignSpec } from './packs';

export const SEQUENCE: DesignSpec = {
  componentId: 'project.sequence',
  name: 'Sequenced hero',
  category: 'hero',
  properties: {
    heading: P.str('Heading', 'Homes built around the way you live'),
    lead: P.text('Supporting text', 'A calm studio for homes and workplaces.'),
    label: P.str('Button label', 'Get in touch'),
    link: P.link('Button link')
  },
  parts: { root: { nodeId: 'root', label: 'Section' } },
  build: (b) =>
    b.el('root', 'section', { name: 'Section', styles: { layout: 'stack', gap: tok('space.lg'), paddingBlock: tok('space.section') } }, [
      b.text('heading', 'h1', prop('heading'), { name: 'Heading' }),
      b.el('copy', 'div', { name: 'Copy' }, [b.text('lead', 'p', prop('lead'), { name: 'Supporting text' })]),
      b.el('actions', 'div', { name: 'Actions' }, [b.link('action', prop('link'), prop('label'), 'primary', { name: 'Button' })])
    ])
};
