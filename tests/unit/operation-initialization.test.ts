import { expect, it, vi } from 'vitest';

it('lists the operations without building their schemas and builds just the one being validated', async () => {
  vi.resetModules();
  const { OPERATION_SCHEMAS, validateOperation, EditOperationSchema } = await import('@shared/ops');
  const built = () =>
    Object.entries(Object.getOwnPropertyDescriptors(OPERATION_SCHEMAS))
      .filter(([, d]) => d.value !== undefined)
      .map(([key]) => key);
  const names = Object.keys(OPERATION_SCHEMAS);
  expect(names).toContain('page.create');
  expect(validateOperation({ type: 'unknown' })).toMatchObject({ ok: false });
  expect(built()).toEqual([]);
  const page = { type: 'page.create', title: 'About' };
  expect(validateOperation(page)).toEqual({ ok: true, op: page });
  const schema = OPERATION_SCHEMAS['page.create'];
  expect(validateOperation({ ...page, title: '' })).toMatchObject({ ok: false });
  expect(OPERATION_SCHEMAS['page.create']).toBe(schema);
  expect(built()).toEqual(['page.create']);
  expect(EditOperationSchema.safeParse(page).success).toBe(true);
  expect(EditOperationSchema.safeParse({ ...page, title: '' }).success).toBe(false);
  expect(built()).toEqual(names);
});
