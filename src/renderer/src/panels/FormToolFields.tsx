import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { toolOverrides, WEBMCP_DESCRIPTION_MAX, WEBMCP_TYPED_NAME_MAX } from '@shared/webmcp';
import { formUnsendable } from '@shared/form-contract';
import { withChoiceSources } from '@shared/form-choice-sources';
import { declaresFormTool, defaultFormTool, formToolBase, formToolDescription } from '@generator/webmcp';
import { forLabel, refTo } from '../lib/edit-label';
import { applyOps } from '../store';
import { DraftInput, Field } from '../components/ui';

/**
 * A contact or signup form's WebMCP tool (shared/webmcp.ts): the name and description AI agents in a visitor's browser
 * know it by while the site declares its tools. Each field is its own edit, so typing one never undoes the other, and
 * both keep their words while WebMCP is off.
 */
export function FormToolFields({
  state,
  owner,
  node,
  def
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: InstanceNode;
  def: ComponentDefinition;
}) {
  const own = toolOverrides(node);
  const here = refTo(owner, node.id);
  const set = (field: 'webmcpToolName' | 'webmcpToolDescription', value: string, label: string) =>
    void applyOps(
      [{ type: 'node.setContent', owner, nodeId: node.id, field, value: value.trim() }],
      forLabel(state, value.trim() ? `Set ${label}` : `Clear ${label}`, here)
    );
  const unchanged = declaresFormTool(def);
  // What agents are told today, as the generator writes it (a form inside a design adds its own ID to the name).
  const name = formToolBase(node, def);
  // The form declares its tool only while it can send (see adaptFormSource).
  // A question offering a collection's entries is judged by what it offers now.
  const props = node.choiceSources
    ? {
        ...node.props,
        fields: withChoiceSources(
          state,
          def,
          node,
          'fields',
          Object.hasOwn(node.props, 'fields') ? node.props.fields : def.properties.fields?.default
        )
      }
    : node.props;
  const unsendable = unchanged ? formUnsendable(def, props, state.site) : undefined;
  const status = !unchanged
    ? 'This form’s code is not the theme’s form as Builder knows it (an edited copy, or one from the earliest versions), so it declares no tool.'
    : unsendable
      ? `Agents are offered “${name}” only once the form can send, and ${unsendable}.`
      : `Agents see “${name}” while the form can send, numbered when a form in the page’s sections, header or footer has it already (search_site is the site search’s); a form inside a component or a content area adds its own ID instead.`;
  return (
    <>
      <Field
        label="Agent tool name"
        hint={`What AI agents in a visitor’s browser call this form (WebMCP). Letters, digits, “_”, “-”. ${status}`}
      >
        <DraftInput
          value={own.toolName}
          placeholder={defaultFormTool(def)}
          limit={WEBMCP_TYPED_NAME_MAX}
          onCommit={(v) => set('webmcpToolName', v, 'agent tool name')}
        />
      </Field>
      <Field
        label="Agent tool description"
        hint="What the form is for, as agents are told it. Empty: a description made from the form’s heading. The visitor always checks and sends the message."
      >
        <DraftInput
          multiline
          value={own.toolDescription}
          placeholder={formToolDescription(state, node)}
          limit={WEBMCP_DESCRIPTION_MAX}
          onCommit={(v) => set('webmcpToolDescription', v, 'agent tool description')}
        />
      </Field>
    </>
  );
}
