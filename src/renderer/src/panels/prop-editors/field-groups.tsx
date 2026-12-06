import { type ReactNode } from 'react';
import { isHeadingLevel } from '../../lib/component-contract';
import { type PropGroup } from '@shared/fields';

/** Names the field it holds, so a search result can open the inspector at that field. Takes no space of its own. */
function FieldSlot({
  name,
  children,
  after
}: {
  name: string;
  children: ReactNode;
  /** The first loose field after a block, which a rule sets apart from it. */ after?: boolean;
}) {
  return after ? (
    <div data-field={name} className="field-after-block">
      {children}
    </div>
  ) : (
    <div data-field={name} style={{ display: 'contents' }}>
      {children}
    </div>
  );
}

/** A field that draws its own block, title over rule: an object's fields, a picture. */
const titlesItself = (type: string) => type === 'object' || type === 'image';

/** A group that draws its own rule: a declared group, or a field that titles itself. */
const ownRule = <T,>(g: PropGroup<T>) => !!g.title || titlesItself(g.items[0].schema.type);

/** A block among the fields: one with its own rule, or a list or table, whose rows are a block of their own. */
const isBlock = <T,>(g: PropGroup<T>) => ownRule(g) || g.items[0].schema.type === 'list' || g.items[0].schema.type === 'table';

/** A declared group holding one field that titles itself ("Media" around one picture) is drawn as that field alone. */
const unwrap = <T,>(g: PropGroup<T>): PropGroup<T> =>
  g.title && !g.groups && g.items.length === 1 && titlesItself(g.items[0].schema.type) ? { items: g.items } : g;

/**
 * Renders grouped fields. Every group is a block: its title over a rule, at the same left edge and width as a field
 * that stands alone, so a component that declares groups and one that doesn't read as one form. A list or a table is a
 * block too. A field that stands alone after a titled block takes a rule of its own, so it isn't read as the block's
 * last; one right after a list or table stays with it (a table's "first column as row headings"), and a heading level,
 * which sets the page outline rather than anything above it, always stands apart.
 */
export function FieldGroups<T>({
  groups: given,
  render
}: {
  groups: Array<PropGroup<T>>;
  render: (item: PropGroup<T>['items'][number]) => ReactNode;
}) {
  const groups = given.map(unwrap);
  return (
    <div className="field-groups">
      {groups.map((g, gi) =>
        g.title ? (
          // A declared group made only of buttons ("Actions": "Primary button", "Secondary button") shows each button's
          // name as its heading; the declared name stays the group's name for assistive technology.
          g.groups && g.groups.every((x) => x.title) ? (
            <fieldset key={gi} className="insp-group of-groups">
              <legend className="sr-only">{g.title}</legend>
              <FieldGroups groups={g.groups} render={render} />
            </fieldset>
          ) : (
            <fieldset key={gi} className="insp-group">
              <legend className="insp-group-title">{g.title}</legend>
              {/* A declared group that mixes buttons with other fields draws its buttons as groups inside it. */}
              {g.groups ? (
                <FieldGroups groups={g.groups} render={render} />
              ) : (
                g.items.map((it) => (
                  <FieldSlot key={it.key} name={it.key}>
                    {render(it)}
                  </FieldSlot>
                ))
              )}
            </fieldset>
          )
        ) : (
          <FieldSlot
            key={g.items[0].key}
            name={g.items[0].key}
            after={gi > 0 && !ownRule(g) && (isBlock(g) || isHeadingLevel(g.items[0].schema) || ownRule(groups[gi - 1]))}
          >
            {render(g.items[0])}
          </FieldSlot>
        )
      )}
    </div>
  );
}
