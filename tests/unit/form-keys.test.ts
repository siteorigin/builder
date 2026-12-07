/**
 * Contact form submission keys (issue #198): the key each field's answer is sent under stays distinct and stable
 * while the form is edited, the editor's idea of a key is exactly the exported component's, and a form whose
 * fields share a key says so instead of sending answers nobody can tell apart.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import type { ComponentDefinition, InstanceNode, ListItem, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import {
  formFieldKey,
  formKeyClashes,
  formKeyNote,
  namesFormFields,
  formRefusesClashes,
  AMBIGUOUS_SOURCE,
  PLACEHOLDER_NAME,
  formFieldsAsSent
} from '@shared/form-contract';
import { keepPlaceholderMarks, settleFormKeys } from '@engine/form-keys';
import { normalizeProp } from '@engine/values';
import { checkProps, type FieldIssue } from '@agent/macros';
import { getTheme } from '@catalogue/index';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { ProjectSession } from '../../src/main/project/session';
import { ASSET_STUB, writeServerRichRuntime } from './form-runtime';

/** The contact form Foundation ships, as the app loads it. */
const contactForm: ComponentDefinition = structuredClone(getTheme('foundation').components.find((c) => c.componentId === 'contact.form')!);
/** The same form with its check for two fields sharing a key taken out, as a customised copy may be written. */
const unguarded: ComponentDefinition = {
  ...contactForm,
  source: contactForm.source!.replace(AMBIGUOUS_SOURCE, '\tconst ambiguous = false;')
};

const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

/** A project with one contact form on Home, optionally with its own fields or another definition. */
function withForm(fields?: Array<Record<string, unknown>>, def?: ComponentDefinition) {
  const s = fresh();
  const id = installComponent(s, 'contact.form');
  if (def) s.components[id] = { ...structuredClone(def), id };
  const node = makeInstance(s.components[id], {});
  // As a stored document holds them, item IDs included.
  if (fields) node.props.fields = structuredClone(fields);
  home(s).nodes[node.id] = node;
  home(s).rootIds.push(node.id);
  return { s, nodeId: node.id };
}

const fieldsOf = (s: ProjectState, nodeId: string) => (home(s).nodes[nodeId] as InstanceNode).props.fields as ListItem[];
/** Item ID → the key its answer is sent under. */
const keysOf = (s: ProjectState, nodeId: string) => Object.fromEntries(fieldsOf(s, nodeId).map((f, i) => [f.id, formFieldKey(f, i)]));
const idOf = (s: ProjectState, nodeId: string, label: string) => fieldsOf(s, nodeId).find((f) => f.label === label)!.id;
const clashWarnings = (s: ProjectState) => validateState(s).filter((d) => d.code === 'FORM_FIELD_KEYS');

function edit(s: ProjectState, nodeId: string, ...ops: Array<Record<string, unknown>>): ProjectState {
  return applyOperations(
    s,
    ops.map((op) => ({ owner: owner(s), nodeId, prop: 'fields', ...op }) as EditOperation)
  ).state;
}

describe('which forms the editor reads keys for', () => {
  it('recognises the theme form and a copy that still names fields its way, and nothing else', () => {
    expect(namesFormFields(contactForm)).toBe(true);
    expect(unguarded.source).not.toBe(contactForm.source);
    expect(namesFormFields(unguarded)).toBe(true);
    expect(formRefusesClashes(contactForm)).toBe(true);
    expect(formRefusesClashes(unguarded)).toBe(false);
    // Custom code that names fields some other way gets no inferred keys.
    const custom = { ...contactForm, source: contactForm.source!.replace("'subject', ", '') };
    expect(namesFormFields(custom)).toBe(false);
    const otherFallback = { ...contactForm, source: contactForm.source!.replace("'field-' + (i + 1)", "'answer-' + (i + 1)") };
    expect(otherFallback.source).not.toBe(contactForm.source);
    expect(namesFormFields(otherFallback)).toBe(false);
  });
});

describe('the editor computes the keys the exported form sends', () => {
  let dir: string;
  const forms: Record<string, Component<Record<string, unknown>>> = {};

  beforeAll(async () => {
    mkdirSync(resolve('.tmp'), { recursive: true });
    dir = mkdtempSync(join(resolve('.tmp'), 'form-keys-'));
    // Beside the runtime the current form imports, as in the exported site.
    mkdirSync(join(dir, 'components'));
    mkdirSync(join(dir, 'runtime'));
    const files = generateProject(fresh());
    for (const name of ['util.js', 'visitor-text.js']) writeFileSync(join(dir, 'runtime', name), files.get(`${RUNTIME_DIR}/${name}`)!);
    writeFileSync(join(dir, 'app-state.js'), "export const page = { url: new URL('https://site.test/contact/') };\n");
    writeFileSync(join(dir, 'app-paths.js'), `export const resolve = (route) => route; ${ASSET_STUB}\n`);
    const richText = writeServerRichRuntime(dir, files, join(dir, 'app-paths.js'));
    for (const [name, def] of [['current', contactForm]] as const) {
      const code = compile(def.source!, { filename: `${name}.svelte`, generate: 'server', runes: true }).js.code;
      writeFileSync(
        join(dir, 'components', `${name}.js`),
        richText(code)
          .replace(/(["'])\$app\/state\1/g, JSON.stringify(join(dir, 'app-state.js')))
          .replace(/(["'])\$app\/paths\1/g, JSON.stringify(join(dir, 'app-paths.js')))
      );
      forms[name] = (await import(/* @vite-ignore */ join(dir, 'components', `${name}.js`))).default;
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /** The names of the visible fields, as rendered: no hidden inputs and no honeypot. */
  const rendered = (form: string, fields: Array<Record<string, unknown>>) => {
    const html = render(forms[form], { props: { provider: 'netlify', formName: 'contact', fields } }).body;
    const names = [...html.matchAll(/<(?:input|textarea)\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/type="hidden"|tabindex="-1"/.test(t));
    return { html, names: names.map((t) => /name="([^"]*)"/.exec(t)?.[1]) };
  };

  const VECTORS: Array<Array<Record<string, unknown>>> = [
    [
      { label: 'Name', name: 'name' },
      { label: 'Email', name: 'EMAIL' },
      { label: '電話', name: '' },
      { label: '', name: '' },
      { label: 'Subject', name: '' },
      { label: 'Odd', name: '!!!' },
      { label: 'Téléphone', name: '' },
      { label: 'First Name', name: '' },
      { label: 'Spaces', name: '   ' },
      { label: 'Trap', name: 'bot-field' },
      { label: 'Kept', name: 'under_score' },
      { label: 'Next', name: '--Next--Step--' }
    ],
    [
      { label: 'Email', name: 'email' },
      { label: 'Phone', name: 'EMAIL' }
    ],
    [
      { label: 'Subject', name: '' },
      { label: 'Other', name: 'subject-field' }
    ],
    [{ label: '名前' }, { label: 'Email' }, { label: 'X', name: 'field-1' }],
    ['_gotcha', 'botcheck', 'bot-field', 'form-name', 'access_key', 'subject', 'from_name', 'redirect', 'cf-turnstile-response'].map(
      (name) => ({ label: 'R', name })
    ),
    [
      { label: 'Your Message!', name: '', type: 'textarea' },
      { label: 'Note', name: 'REDIRECT', type: 'textarea' }
    ],
    // Labels in other scripts keep their letters and numbers (#2218), full-width ones and circled numbers included.
    [
      { label: 'お名前（漢字・ローマ字）' },
      { label: 'メールアドレス' },
      { label: '第1希望日' },
      { label: 'البريد الإلكتروني' },
      { label: 'ईमेल पता' },
      { label: 'ＥＭＡＩＬ１' },
      { label: '🙂' },
      { label: '✈️' },
      { label: 'J\u030C' },
      { label: '①' },
      { label: '1' }
    ]
  ];

  it('gives every field the same key in TypeScript as in the exported Svelte', () => {
    for (const vector of VECTORS) {
      const fields = vector.map((f, i) => ({ id: `f${i}`, type: 'text', required: false, placeholder: '', ...f }));
      expect(fields).toHaveLength(vector.length);
      const expected = fields.map((f, i) => formFieldKey(f, i));
      expect(rendered('current', fields).names).toEqual(expected);
    }
  });

  it('sends answers to fields labelled in other scripts under those words, not a position (issue #2218)', () => {
    const fields = VECTORS.at(-1)!.map((f, i) => ({ id: `f${i}`, type: 'text', required: false, placeholder: '', name: '', ...f }));
    expect(rendered('current', fields).names).toEqual([
      'お名前-漢字-ローマ字',
      'メールアドレス',
      '第1希望日',
      'البريد-الإلكتروني',
      'ईमेल-पता',
      'ｅｍａｉｌ１',
      'field-7',
      'field-8',
      'ǰ',
      '①',
      '1'
    ]);
  });

  it('sends a field under the key the editor settled for it, however its label is written (issue #2218)', () => {
    const { s: s0, nodeId } = withForm([]);
    const labels = ['ǰ', 'J\u030C', '✈️', 'Ｅｍａｉｌ', 'Email', 'ﾒｰﾙ', 'Ä', 'A\u0308', '①', '1'];
    const s1 = edit(s0, nodeId, ...labels.map((label) => ({ type: 'instance.listInsert', item: { label } })));
    const fields = fieldsOf(s1, nodeId);
    expect(fields.map((f) => f.name)).toEqual(['ǰ', 'ǰ-2', 'field', 'ｅｍａｉｌ', 'email', 'ﾒｰﾙ', 'ä', 'ä-2', '①', '1']);
    expect(rendered('current', fields).names).toEqual(fields.map((f) => f.name));
    expect(clashWarnings(s1)).toEqual([]);
  });

  it('sends a field added and then labelled under its label, not the placeholder’s key (issue #4130)', () => {
    const { s: s0, nodeId } = withForm();
    const last = (s: ProjectState) => fieldsOf(s, nodeId).at(-1)!;
    // Add field, then type a label in the Inspector: an edit each, as the Inspector sends them.
    const addAndLabel = (s: ProjectState, label: string) => {
      const added = edit(s, nodeId, { type: 'instance.listInsert' });
      expect(last(added)).toMatchObject({ label: 'Field', name: 'field' });
      return edit(added, nodeId, { type: 'instance.setProp', itemId: last(added).id, field: 'label', value: label });
    };
    const s1 = addAndLabel(s0, 'Service');
    expect(last(s1)).toMatchObject({ label: 'Service', name: 'service' });
    const s2 = addAndLabel(s1, 'Preferred date');
    expect(last(s2)).toMatchObject({ label: 'Preferred date', name: 'preferred-date' });
    // Two added fields given the same label still get keys of their own.
    const s3 = addAndLabel(s2, 'Service');
    const fields = fieldsOf(s3, nodeId);
    expect(fields.map((f) => f.name)).toEqual(['name', 'email', 'phone', 'message', 'service', 'preferred-date', 'service-2']);
    expect(rendered('current', fields).names).toEqual(fields.map((f) => f.name));
    expect(clashWarnings(s3)).toEqual([]);
  });

  it('refuses to send while two fields share a key, and says why', () => {
    const fields = (names: string[]) =>
      names.map((name, i) => ({ id: `f${i}`, label: `Field ${i}`, name, type: 'text', required: false, placeholder: '' }));
    const clashing = rendered('current', fields(['email', 'EMAIL'])).html;
    expect(formKeyClashes(fields(['email', 'EMAIL']))).toEqual([{ key: 'email', indexes: [0, 1] }]);
    expect(clashing).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(clashing).toContain('Two fields of this form have the same name, so it cannot be sent.');
    const distinct = rendered('current', fields(['email', 'phone'])).html;
    expect(distinct).not.toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(distinct).not.toContain('have the same name');
  });
});

describe('keys stay distinct and stable through edits', () => {
  it('accepts a clashing name, keeps it as typed, and names both fields in a warning (issue #198)', () => {
    const { s: s0, nodeId } = withForm();
    expect(clashWarnings(s0)).toEqual([]);
    const s = edit(s0, nodeId, { type: 'instance.setProp', itemId: idOf(s0, nodeId, 'Phone'), field: 'name', value: 'EMAIL' });
    expect(fieldsOf(s, nodeId).find((f) => f.label === 'Phone')!.name).toBe('EMAIL');
    const [warning, ...rest] = clashWarnings(s);
    expect(rest).toEqual([]);
    expect(warning).toMatchObject({ severity: 'warning', nodeId });
    expect(warning.message).toContain('“Email” and “Phone” fields are both sent as “email”');
    expect(warning.message).toContain('visitors cannot send the form');
    // The field editor flags both fields, each naming the other, and says what every field is sent as.
    const fields = fieldsOf(s, nodeId);
    expect(fields.map((_, i) => formKeyNote(fields, i).error)).toEqual([
      undefined,
      '“Phone” is also sent as “email”. Give each field its own name.',
      '“Email” is also sent as “email”. Give each field its own name.',
      undefined
    ]);
    expect(formKeyNote(fields, 3).hint).toBe('Sent as “message”. Changing the label keeps it; clear it to make a new one from the label.');
    const same = [
      { label: 'Email', name: 'email' },
      { label: 'Email', name: '' },
      { label: '', name: 'email' }
    ];
    expect(formKeyNote(same, 0).error).toBe('“Email” (field 2) and field 3 are also sent as “email”. Give each field its own name.');
    // Swapping two names one at a time passes through the clash and out of it.
    const swapped = edit(s, nodeId, { type: 'instance.setProp', itemId: idOf(s, nodeId, 'Email'), field: 'name', value: 'phone' });
    expect(clashWarnings(swapped)).toEqual([]);
    expect(keysOf(swapped, nodeId)).toMatchObject({ [idOf(s, nodeId, 'Email')]: 'phone', [idOf(s, nodeId, 'Phone')]: 'email' });
  });

  it('gives added fields keys of their own, makes them from their first label, keeps them after, and regenerates on a clear', () => {
    const { s: s0, nodeId } = withForm();
    const s1 = edit(s0, nodeId, { type: 'instance.listInsert' }, { type: 'instance.listInsert' });
    const [a, b] = fieldsOf(s1, nodeId).slice(-2);
    expect([a.name, b.name]).toEqual(['field', 'field-2']);
    // The placeholder label made a key that means nothing, so the first label of its own makes it (issue #4130).
    const s2 = edit(s1, nodeId, { type: 'instance.setProp', itemId: a.id, field: 'label', value: 'Company' });
    expect(keysOf(s2, nodeId)[a.id]).toBe('company');
    expect(keysOf(s2, nodeId)[b.id]).toBe('field-2');
    // From then on a new label keeps it (issue #198), until the name is cleared.
    const firm = edit(s2, nodeId, { type: 'instance.setProp', itemId: a.id, field: 'label', value: 'Firm' });
    expect(keysOf(firm, nodeId)[a.id]).toBe('company');
    expect(keysOf(edit(firm, nodeId, { type: 'instance.setProp', itemId: a.id, field: 'name', value: '' }), nodeId)[a.id]).toBe('firm');
    const s3 = edit(s2, nodeId, { type: 'instance.setProp', itemId: a.id, field: 'name', value: '' });
    expect(keysOf(s3, nodeId)[a.id]).toBe('company');
    // Clearing a name whose label makes a key already in use numbers it past that key.
    const phone = idOf(s3, nodeId, 'Phone');
    const relabelled = edit(
      s3,
      nodeId,
      { type: 'instance.setProp', itemId: phone, field: 'label', value: 'Email' },
      { type: 'instance.setProp', itemId: phone, field: 'name', value: '' }
    );
    expect(fieldsOf(relabelled, nodeId).find((f) => f.id === phone)!.name).toBe('email-2');
    // A field the agent adds with a label gets its key from it, numbered past keys already in use.
    const s4 = edit(s3, nodeId, { type: 'instance.listInsert', index: 0, item: { label: 'Email', type: 'email' } });
    expect(fieldsOf(s4, nodeId)[0].name).toBe('email-2');
    const s5 = edit(
      s4,
      nodeId,
      { type: 'instance.listInsert', item: { label: 'Subject' } },
      { type: 'instance.listInsert', item: { label: '件名' } }
    );
    // A label in another script makes its key from its own words.
    expect(
      fieldsOf(s5, nodeId)
        .slice(-2)
        .map((f) => f.name)
    ).toEqual(['subject-field', '件名']);
    expect(clashWarnings(s5)).toEqual([]);
    // Adding fields moved no key already there.
    for (const [id, key] of Object.entries(keysOf(s3, nodeId))) expect(keysOf(s5, nodeId)[id]).toBe(key);
  });

  it('moves only a placeholder key to the label, never a typed name or a key a label made (issue #4130)', () => {
    const { s: s0, nodeId } = withForm();
    const s1 = edit(
      s0,
      nodeId,
      { type: 'instance.listInsert' },
      { type: 'instance.listInsert' },
      { type: 'instance.listInsert', item: { type: 'email' } }
    );
    const [a, b, c] = fieldsOf(s1, nodeId)
      .slice(-3)
      .map((f) => f.id);
    const s2 = edit(
      s1,
      nodeId,
      { type: 'instance.setProp', itemId: a, field: 'label', value: 'Service' },
      // Typed, even as the very name the placeholder made.
      { type: 'instance.setProp', itemId: b, field: 'name', value: 'field-2' },
      // A label without words makes no better key than the placeholder's, so the next one still may.
      { type: 'instance.setProp', itemId: c, field: 'label', value: '☎' }
    );
    expect([a, b, c].map((id) => keysOf(s2, nodeId)[id])).toEqual(['service', 'field-2', 'field-3']);
    // The hint under Field name, as the Inspector reads the fields, says which key follows the label and which stays.
    const hints = (s: ProjectState) => {
      const sent = formFieldsAsSent(contactForm, fieldsOf(s, nodeId));
      return sent.map((_, i) => formKeyNote(sent, i).hint);
    };
    expect(hints(s1).slice(-3)).toEqual([
      'Sent as “field” until the field has a label of its own, which makes a new one.',
      'Sent as “field-2” until the field has a label of its own, which makes a new one.',
      'Sent as “field-3” until the field has a label of its own, which makes a new one.'
    ]);
    expect(hints(s2).slice(-3)).toEqual([
      'Sent as “service”. Changing the label keeps it; clear it to make a new one from the label.',
      'Sent as “field-2”. Changing the label keeps it; clear it to make a new one from the label.',
      'Sent as “field-3” until the field has a label of its own, which makes a new one.'
    ]);
    // The key a real label made stays through the label going back to the placeholder and on to another.
    const s3 = edit(
      s2,
      nodeId,
      { type: 'instance.setProp', itemId: a, field: 'label', value: 'Field' },
      { type: 'instance.setProp', itemId: a, field: 'label', value: 'Type of service' },
      { type: 'instance.setProp', itemId: b, field: 'label', value: 'Preferred date' },
      { type: 'instance.setProp', itemId: c, field: 'label', value: 'Phone' }
    );
    expect([a, b, c].map((id) => keysOf(s3, nodeId)[id])).toEqual(['service', 'field-2', 'phone-2']);
    expect(fieldsOf(s3, nodeId).some((f) => PLACEHOLDER_NAME in f)).toBe(false);
    expect(clashWarnings(s3)).toEqual([]);
    // A key a label made keeps it, even one that reads like the placeholder's numbered.
    const s4 = edit(s0, nodeId, { type: 'instance.listInsert', item: { label: 'Field 2' } });
    const d = fieldsOf(s4, nodeId).at(-1)!.id;
    expect(keysOf(s4, nodeId)[d]).toBe('field-2');
    const s5 = edit(
      s4,
      nodeId,
      { type: 'instance.setProp', itemId: d, field: 'label', value: 'Field' },
      { type: 'instance.setProp', itemId: d, field: 'label', value: 'Service' }
    );
    expect(keysOf(s5, nodeId)[d]).toBe('field-2');
    // A label whose words come past the characters a key is made from waits like a label without words.
    const s6 = edit(s0, nodeId, { type: 'instance.listInsert' });
    const e = fieldsOf(s6, nodeId).at(-1)!.id;
    const long = edit(s6, nodeId, { type: 'instance.setProp', itemId: e, field: 'label', value: `${'•'.repeat(60)} Service` });
    expect(fieldsOf(long, nodeId).at(-1)).toMatchObject({ name: 'field', [PLACEHOLDER_NAME]: true });
    const short = edit(long, nodeId, { type: 'instance.setProp', itemId: e, field: 'label', value: 'Service' });
    expect(fieldsOf(short, nodeId).at(-1)!.name).toBe('service');
  });

  it('moves no placeholder key when the label stays as it was, as a swap to another form leaves it (issue #4130)', () => {
    const before = [{ id: 'a', label: 'Field', name: 'field-2', [PLACEHOLDER_NAME]: true }];
    // The form swapped to starts its new fields as "Question": the field still has the label it had.
    const swapped = settleFormKeys(before, [{ id: 'a', label: 'Field', name: 'field-2' }], new Set(), { name: '', label: 'Question' });
    expect(swapped).toEqual([{ id: 'a', label: 'Field', name: 'field-2', [PLACEHOLDER_NAME]: true }]);
    // Nor does a label whose words stay the same.
    const shouted = [{ id: 'a', label: 'FIELD', name: 'field-2' }];
    expect(settleFormKeys(swapped, shouted, new Set(), { name: '', label: 'Question' })).toEqual([
      { ...shouted[0], [PLACEHOLDER_NAME]: true }
    ]);
    const labelled = settleFormKeys(swapped, [{ id: 'a', label: 'Service', name: 'field-2' }], new Set(), { name: '', label: 'Question' });
    expect(labelled).toEqual([{ id: 'a', label: 'Service', name: 'service' }]);
    // Whatever label new fields start with.
    const question = [{ id: 'q', label: 'Question', name: 'question-2', [PLACEHOLDER_NAME]: true }];
    expect(settleFormKeys(question, [{ id: 'q', label: 'Question', name: 'question-2' }], new Set(), { label: 'Prompt' })).toEqual(
      question
    );
  });

  it('keeps placeholder marks through a change to the form’s own field list, and trusts none sent in (issue #4130)', () => {
    const { s: s0, nodeId } = withForm();
    const forked = applyOperations(s0, [{ type: 'component.fork', definitionId: (home(s0).nodes[nodeId] as InstanceNode).definitionId }]);
    const copy = forked.results[0].definitionId as string;
    const s1 = edit(forked.state, nodeId, { type: 'instance.listInsert' });
    const added = fieldsOf(s1, nodeId).at(-1)!.id;
    // The change rebuilds every placement's rows from the new list.
    const schema = s1.components[copy].properties.fields;
    const s2 = applyOperations(s1, [
      {
        type: 'component.setPropSchema',
        definitionId: copy,
        prop: 'fields',
        schema: { ...(schema as unknown as Record<string, unknown>), itemLabel: 'Question' }
      }
    ]).state;
    expect(s2.components[copy].properties.fields).toMatchObject({ itemLabel: 'Question' });
    expect(fieldsOf(s2, nodeId).flatMap((f) => (PLACEHOLDER_NAME in f ? [f.id] : []))).toEqual([added]);
    expect(fieldsOf(s2, nodeId).at(-1)).toMatchObject({ id: added, name: 'field', [PLACEHOLDER_NAME]: true });
    const s3 = edit(s2, nodeId, { type: 'instance.setProp', itemId: added, field: 'label', value: 'Service' });
    expect(fieldsOf(s3, nodeId).at(-1)!.name).toBe('service');
    // A row the rebuild changed (a name or label from a new default) is no longer the placeholder's.
    const stored = [{ id: 'a', label: 'Field', name: 'field', [PLACEHOLDER_NAME]: true }];
    const rebuilt = [
      [{ id: 'a', label: 'Field', name: 'field' }],
      [{ id: 'a', label: 'Field', name: 'crm_service' }],
      [{ id: 'a', label: 'Question', name: 'field' }]
    ];
    for (const rows of rebuilt) keepPlaceholderMarks(stored, rows);
    expect(rebuilt.map(([r]) => PLACEHOLDER_NAME in r)).toEqual([true, false, false]);
    // A mark sent with a row (a list default written by hand) is not the editor's, so it is dropped.
    const sent = [
      { id: 'r', label: 'Field', name: 'crm_service', type: 'text', required: false, placeholder: '', [PLACEHOLDER_NAME]: true }
    ];
    expect(normalizeProp(schema, sent, fresh(), 'Fields')).toEqual([expect.not.objectContaining({ [PLACEHOLDER_NAME]: true })]);
  });

  it('makes the key of a signup form field from its first label too (issue #4130)', () => {
    const signup = structuredClone(getTheme('foundation').components.find((c) => c.componentId === 'block.signup')!);
    const { s: s0, nodeId } = withForm(
      [{ id: 'e', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' }],
      signup
    );
    const s1 = edit(s0, nodeId, { type: 'instance.listInsert' });
    const added = fieldsOf(s1, nodeId).at(-1)!;
    expect(added).toMatchObject({ label: 'Field', name: 'field' });
    const s2 = edit(s1, nodeId, { type: 'instance.setProp', itemId: added.id, field: 'label', value: 'First name' });
    expect(fieldsOf(s2, nodeId).map((f) => f.name)).toEqual(['email', 'first-name']);
  });

  it('makes the key of a field the agent added from the label it gives it later (issue #4130)', () => {
    const { s: s0, nodeId } = withForm();
    const s1 = edit(
      s0,
      nodeId,
      { type: 'instance.listInsert' },
      { type: 'instance.listInsert', item: { type: 'email' } },
      { type: 'instance.listInsert' },
      { type: 'instance.listInsert' }
    );
    const [a, b, c, d] = fieldsOf(s1, nodeId).slice(-4);
    expect([a.name, b.name, c.name, d.name]).toEqual(['field', 'field-2', 'field-3', 'field-4']);
    // The agent rewrites the whole list: it echoes one name and leaves another out, and labels both the same; it names
    // a third, freeing the key it had for a fourth labelled for it.
    const rewritten = edit(s1, nodeId, {
      type: 'instance.setProp',
      value: [
        ...fieldsOf(s1, nodeId).slice(0, -4),
        { ...a, label: 'Service' },
        { id: b.id, label: 'Service', type: 'email' },
        { ...c, name: 'customer' },
        { id: d.id, label: 'Field 2', type: 'text' }
      ]
    });
    expect(fieldsOf(rewritten, nodeId).map((f) => f.name)).toEqual([
      'name',
      'email',
      'phone',
      'message',
      'service',
      'service-2',
      'customer',
      'field-2'
    ]);
    expect(fieldsOf(rewritten, nodeId).some((f) => PLACEHOLDER_NAME in f)).toBe(false);
    expect(clashWarnings(rewritten)).toEqual([]);
    const relabelled = edit(rewritten, nodeId, { type: 'instance.setProp', itemId: c.id, field: 'label', value: 'Customer name' });
    expect(keysOf(relabelled, nodeId)[c.id]).toBe('customer');
    // A row patch sends the rest of the row back with what it changes: the same name is not a choice, another one is.
    const s2 = edit(s0, nodeId, { type: 'instance.listInsert' });
    const e = fieldsOf(s2, nodeId).at(-1)!.id;
    const patch = (s: ProjectState, value: Record<string, unknown>) => edit(s, nodeId, { type: 'instance.setProp', itemId: e, value });
    const required = patch(s2, { name: 'field', required: true });
    expect(fieldsOf(required, nodeId).at(-1)).toMatchObject({ name: 'field', required: true, [PLACEHOLDER_NAME]: true });
    expect(fieldsOf(patch(required, { name: 'field', label: 'Service' }), nodeId).at(-1)).toMatchObject({ name: 'service' });
    // A patch of the name alone is a name written, however it reads.
    const pinned = patch(required, { name: 'field' });
    expect(fieldsOf(patch(pinned, { label: 'Service' }), nodeId).at(-1)).toMatchObject({ label: 'Service', name: 'field' });
    const chosen = patch(required, { name: 'crm_service', label: 'Service' });
    expect(fieldsOf(chosen, nodeId).at(-1)).toMatchObject({ name: 'crm_service' });
    expect(fieldsOf(patch(chosen, { label: 'Type of service' }), nodeId).at(-1)!.name).toBe('crm_service');
    // The agent reads the rows with their marks and may send them back: its tools take them, and the engine decides.
    const issues: FieldIssue[] = [];
    const def = s2.components[(home(s2).nodes[nodeId] as InstanceNode).definitionId];
    const checked = checkProps(def, { fields: fieldsOf(s2, nodeId) }, s2, 'props', issues, (home(s2).nodes[nodeId] as InstanceNode).props);
    expect(issues).toEqual([]);
    expect((checked.props.fields as ListItem[]).some((f) => PLACEHOLDER_NAME in f)).toBe(false);
  });

  it('keeps explicit keys when a label is translated', () => {
    const { s: s0, nodeId } = withForm();
    const before = keysOf(s0, nodeId);
    const s = edit(
      s0,
      nodeId,
      { type: 'instance.setProp', itemId: idOf(s0, nodeId, 'Phone'), field: 'label', value: 'Téléphone' },
      { type: 'instance.setProp', itemId: idOf(s0, nodeId, 'Email'), field: 'label', value: 'メール' }
    );
    expect(keysOf(s, nodeId)).toEqual(before);
    expect(fieldsOf(s, nodeId).map((f) => [f.label, f.name])).toEqual([
      ['Name', 'name'],
      ['メール', 'email'],
      ['Téléphone', 'phone'],
      ['Message', 'message']
    ]);
  });

  it('pins keys that came from a label or a position before a move, a removal or a translation could change them', () => {
    const legacy = [
      { id: 'a', label: '✎', name: '', type: 'text', required: true, placeholder: '' },
      { id: 'b', label: '☎', name: '', type: 'tel', required: false, placeholder: '' },
      { id: 'c', label: 'Email', name: '', type: 'email', required: true, placeholder: '' },
      { id: 'd', label: 'Odd', name: '!!!', type: 'text', required: false, placeholder: '' }
    ];
    const { s: s0, nodeId } = withForm(legacy, unguarded);
    const sent = { a: 'field-1', b: 'field-2', c: 'email', d: 'field-4' };
    expect(keysOf(s0, nodeId)).toEqual(sent);
    const moved = edit(
      s0,
      nodeId,
      { type: 'instance.listMove', itemId: 'd', index: 0 },
      { type: 'instance.listMove', itemId: 'b', index: 0 }
    );
    expect(fieldsOf(moved, nodeId).map((f) => f.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(keysOf(moved, nodeId)).toEqual(sent);
    const translated = edit(moved, nodeId, { type: 'instance.setProp', itemId: 'c', field: 'label', value: 'Courriel' });
    expect(keysOf(translated, nodeId)).toEqual(sent);
    // Translating a field of a form nobody has edited yet pins its key first.
    const { s: untouched, nodeId: n0 } = withForm(legacy, unguarded);
    const relabelled = edit(untouched, n0, { type: 'instance.setProp', itemId: 'c', field: 'label', value: 'Courriel' });
    expect(fieldsOf(relabelled, n0).find((f) => f.id === 'c')).toMatchObject({ label: 'Courriel', name: 'email' });
    expect(keysOf(relabelled, n0)).toEqual(sent);
    const { s: s1, nodeId: n1 } = withForm(legacy, unguarded);
    const removed = edit(s1, n1, { type: 'instance.listRemove', itemId: 'a' });
    expect(keysOf(removed, n1)).toEqual({ b: 'field-2', c: 'email', d: 'field-4' });
  });

  it('keeps each field’s key by identity when the agent rewrites the whole list, even one that already clashed', () => {
    // A blank, unsluggable label at position 2 and a field typed as "field-2": the form already sends both as field-2.
    const legacy = [
      { id: 'a', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' },
      { id: 'b', label: '☎', name: '', type: 'tel', required: false, placeholder: '' },
      { id: 'c', label: 'Other', name: 'field-2', type: 'text', required: false, placeholder: '' }
    ];
    const { s: s0, nodeId } = withForm(legacy, unguarded);
    expect(clashWarnings(s0)).toHaveLength(1);
    expect(clashWarnings(s0)[0].message).toContain(
      '“☎” and “Other” fields are both sent as “field-2”, so the form service cannot tell those answers apart'
    );
    const rewritten = edit(s0, nodeId, {
      type: 'instance.setProp',
      value: [
        { id: 'c', label: 'Autre', type: 'text' },
        { id: 'b', label: 'Téléphone', type: 'tel' },
        { id: 'a', label: 'Courriel', type: 'email' },
        { label: 'Message', type: 'textarea' }
      ]
    });
    const keys = keysOf(rewritten, nodeId);
    // "c" omitted its name, so it keeps the key it was sent under; "b" is pinned to its old positional key.
    expect([keys.a, keys.b, keys.c]).toEqual(['email', 'field-2', 'field-2']);
    expect(fieldsOf(rewritten, nodeId)[3].name).toBe('message');
    expect(clashWarnings(rewritten)).toHaveLength(1);
    expect(clashWarnings(rewritten)[0].message).toContain('“Autre” and “Téléphone” fields are both sent as “field-2”');
  });

  it('gives the fields of a form the agent inserts keys of their own', () => {
    const s = fresh();
    const r = applyOperations(s, [
      {
        type: 'node.insert',
        owner: owner(s),
        parentId: null,
        componentId: 'contact.form',
        props: {
          fields: [
            { label: 'Email', type: 'email' },
            { label: 'Email', type: 'email' },
            { label: '☎', type: 'tel' },
            { label: 'Phone', name: 'tel', type: 'tel' },
            { label: 'Same', name: 'tel' }
          ]
        }
      } as EditOperation
    ]);
    const nodeId = r.results[0].nodeId as string;
    expect(fieldsOf(r.state, nodeId).map((f) => f.name)).toEqual(['email', 'email-2', 'field', 'tel', 'tel']);
    // Typed names stay as typed, so the two "tel" fields are reported rather than renamed.
    expect(clashWarnings(r.state)).toHaveLength(1);
  });

  it('reads a stored field without a label the way the export does, with the default label', () => {
    const stored = [
      { id: 'a', name: '', type: 'text', required: false, placeholder: '' },
      { id: 'b', label: 'Other', name: 'field', type: 'text', required: false, placeholder: '' }
    ];
    const { s: s0, nodeId } = withForm(stored, unguarded);
    // The export fills in "Field", so both are sent as "field".
    expect(clashWarnings(s0)).toHaveLength(1);
    expect(clashWarnings(s0)[0].message).toContain('“Field” and “Other” fields are both sent as “field”');
    const moved = edit(s0, nodeId, { type: 'instance.listMove', itemId: 'b', index: 0 });
    expect(fieldsOf(moved, nodeId).find((f) => f.id === 'a')!.name).toBe('field');
  });

  it('still opens a hand-edited form whose label has no text form', () => {
    const { s } = withForm([
      { id: 'a', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' },
      { id: 'b', label: 'Phone', name: 'email', type: 'tel', required: false, placeholder: '' },
      { id: 'c', label: { toString: null }, name: 'backup', type: 'text', required: false, placeholder: '' }
    ]);
    expect(clashWarnings(s).map((d) => d.message)).toEqual([
      expect.stringContaining('“Email” and “Phone” fields are both sent as “email”')
    ]);
  });

  it('makes keys from long labels short enough to stay valid names', () => {
    const { s: s0, nodeId } = withForm();
    const label = 'Tell us about your project '.repeat(74).slice(0, 2000);
    const s1 = edit(s0, nodeId, { type: 'instance.listInsert', item: { label } }, { type: 'instance.listInsert', item: { label } });
    const [a, b] = fieldsOf(s1, nodeId).slice(-2);
    expect(String(a.name).length).toBeLessThanOrEqual(60);
    expect(b.name).toBe(`${a.name}-2`);
    // The generated name passes the field's own checks when the field is edited again.
    const s2 = edit(s1, nodeId, { type: 'instance.setProp', itemId: b.id, field: 'placeholder', value: 'More' });
    expect(fieldsOf(s2, nodeId).at(-1)!.name).toBe(b.name);
  });

  it('makes the keys of fields labelled in other scripts from their words (issue #2218)', () => {
    const { s: s0, nodeId } = withForm();
    const labels = ['お名前（漢字・ローマ字）', 'メールアドレス', '第1希望日', '第1診療科', '第1希望日', '★'];
    const s1 = edit(s0, nodeId, ...labels.map((label) => ({ type: 'instance.listInsert', item: { label } })));
    expect(
      fieldsOf(s1, nodeId)
        .slice(-labels.length)
        .map((f) => f.name)
    ).toEqual(['お名前-漢字-ローマ字', 'メールアドレス', '第1希望日', '第1診療科', '第1希望日-2', 'field']);
    expect(clashWarnings(s1)).toEqual([]);
    // A long label is cut whole characters at a time, never through the middle of one.
    const long = `a${'𠀋'.repeat(80)}`;
    const s2 = edit(s1, nodeId, { type: 'instance.listInsert', item: { label: long } });
    expect(fieldsOf(s2, nodeId).at(-1)!.name).toBe(`a${'𠀋'.repeat(59)}`);
    // The same visible label makes the same key whether its accent was typed composed or as a separate mark.
    const { s: e0, nodeId: e } = withForm([]);
    const s3 = edit(
      e0,
      e,
      { type: 'instance.listInsert', item: { label: `${'a'.repeat(59)}é` } },
      { type: 'instance.listInsert', item: { label: `${'a'.repeat(59)}e\u0301` } }
    );
    expect(fieldsOf(s3, e).map((f) => f.name)).toEqual([`${'a'.repeat(59)}é`, `${'a'.repeat(59)}é-2`]);
  });

  it('names a clashing field by position when another field of the form has its label', () => {
    const { s, nodeId } = withForm([
      { id: 'a', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' },
      { id: 'b', label: 'Phone', name: 'email', type: 'tel', required: false, placeholder: '' },
      { id: 'c', label: 'Email', name: 'backup', type: 'email', required: false, placeholder: '' }
    ]);
    expect(clashWarnings(s)[0].message).toContain('“Email” (field 1) and “Phone” fields are both sent as “email”');
    const fields = fieldsOf(s, nodeId);
    expect(formKeyNote(fields, 1).error).toBe('“Email” (field 1) is also sent as “email”. Give each field its own name.');
  });

  it('warns about a form inside a project component', () => {
    const { s: s0, nodeId } = withForm();
    const made = applyOperations(s0, [{ type: 'component.createFromNode', owner: owner(s0), nodeId, name: 'Enquiry' } as EditOperation]);
    const def = Object.values(made.state.components).find((d) => d.name === 'Enquiry')!;
    const form = Object.values(def.tree!.nodes).find(
      (n) => n.kind === 'instance' && made.state.components[n.definitionId]?.componentId === 'contact.form'
    ) as InstanceNode;
    const phone = (form.props.fields as ListItem[]).find((f) => f.label === 'Phone')!.id;
    const s = applyOperations(made.state, [
      {
        type: 'instance.setProp',
        owner: { kind: 'component', id: def.id },
        nodeId: form.id,
        prop: 'fields',
        itemId: phone,
        field: 'name',
        value: 'EMAIL'
      } as EditOperation
    ]).state;
    const [warning, ...rest] = clashWarnings(s);
    expect(rest).toEqual([]);
    expect(warning).toMatchObject({ owner: { kind: 'component', id: def.id }, nodeId: form.id });
  });

  it('leaves forms with custom key code alone', () => {
    const custom = { ...contactForm, owner: 'project' as const, source: contactForm.source!.replace("'subject', ", '') };
    const legacy = [
      { id: 'a', label: 'Subject', name: '', type: 'text', required: false, placeholder: '' },
      { id: 'b', label: 'Same', name: 'x', type: 'text', required: false, placeholder: '' },
      { id: 'c', label: 'Same', name: 'x', type: 'text', required: false, placeholder: '' }
    ];
    const { s: s0, nodeId } = withForm(legacy, custom);
    const s = edit(s0, nodeId, { type: 'instance.listMove', itemId: 'a', index: 2 });
    expect(fieldsOf(s, nodeId).map((f) => f.name)).toEqual(['x', 'x', '']);
    expect(clashWarnings(s)).toEqual([]);
  });
});

describe('keys survive save, reopen and export', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('stores the settled keys and exports them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-form-keys-'));
    dirs.push(dir);
    const { s: start, nodeId } = withForm();
    const session = await ProjectSession.create(dir, start);
    const op = (o: Record<string, unknown>) => ({ owner: owner(start), nodeId, prop: 'fields', ...o }) as EditOperation;
    const added = await session.apply(
      { operations: [op({ type: 'instance.listInsert', item: { label: 'Company' } })] },
      { label: 'Add field' }
    );
    expect(added.ok).toBe(true);
    const company = idOf(session.state, nodeId, 'Company');
    expect(
      (
        await session.apply(
          { operations: [op({ type: 'instance.setProp', itemId: company, field: 'label', value: 'Entreprise' })] },
          { label: 'Rename' }
        )
      ).ok
    ).toBe(true);
    expect(
      (await session.apply({ operations: [op({ type: 'instance.listMove', itemId: company, index: 0 })] }, { label: 'Move' })).ok
    ).toBe(true);
    const before = keysOf(session.state, nodeId);
    expect(before[company]).toBe('company');
    await session.close();

    const again = await ProjectSession.open(dir, 'test');
    try {
      expect(keysOf(again.state, nodeId)).toEqual(before);
      expect(fieldsOf(again.state, nodeId)[0]).toMatchObject({ id: company, label: 'Entreprise', name: 'company' });
      expect(clashWarnings(again.state)).toEqual([]);
      const page = generateProject(again.state).get('src/routes/+page.svelte')!;
      for (const key of Object.values(before)) expect(page).toContain(JSON.stringify(key));
    } finally {
      await again.close();
    }
  });

  it('keeps a placeholder key following the label through reopen, undo and redo (issue #4130)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-form-keys-'));
    dirs.push(dir);
    const { s: start, nodeId } = withForm();
    const op = (o: Record<string, unknown>) => ({ owner: owner(start), nodeId, prop: 'fields', ...o }) as EditOperation;
    const first = await ProjectSession.create(dir, start);
    expect((await first.apply({ operations: [op({ type: 'instance.listInsert' })] }, { label: 'Add field' })).ok).toBe(true);
    const added = fieldsOf(first.state, nodeId).at(-1)!.id;
    await first.close();

    const session = await ProjectSession.open(dir, 'test');
    try {
      const field = () => fieldsOf(session.state, nodeId).find((f) => f.id === added);
      expect(field()).toMatchObject({ label: 'Field', name: 'field', [PLACEHOLDER_NAME]: true });
      // The mark is the editor's: the exported form never sees it.
      expect(generateProject(session.state).get('src/routes/+page.svelte')!).not.toContain(PLACEHOLDER_NAME);
      const label = op({ type: 'instance.setProp', itemId: added, field: 'label', value: 'Service' });
      expect((await session.apply({ operations: [label] }, { label: 'Edit field' })).ok).toBe(true);
      expect(field()).toMatchObject({ label: 'Service', name: 'service' });
      expect(field()).not.toHaveProperty(PLACEHOLDER_NAME);
      expect((await session.undo()).ok).toBe(true);
      expect(field()).toMatchObject({ label: 'Field', name: 'field', [PLACEHOLDER_NAME]: true });
      expect((await session.redo()).ok).toBe(true);
      expect(field()).toMatchObject({ label: 'Service', name: 'service' });
      expect(generateProject(session.state).get('src/routes/+page.svelte')!).toContain('"service"');
    } finally {
      await session.close();
    }
  });
});
