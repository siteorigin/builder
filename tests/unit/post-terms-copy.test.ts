/**
 * The terms manager names a collection's own entries (#3185): a Projects collection's empty category list says
 * "while writing a project", and its counts are of projects, while the blog's still say posts.
 */
import { describe, expect, it } from 'vitest';
import type { Collection } from '@shared/types';
import { entriesCount, termsEmptyNote } from '../../src/renderer/src/panels/PostTerms';

const collection = (settings: Record<string, unknown>) => ({ settings: { taxonomies: {}, ...settings }, entries: {} }) as unknown as Collection;
const categories = { id: 'categories', label: 'Categories' };

describe('terms manager copy', () => {
  it('says the blog’s entries are posts', () => {
    const blog = collection({ id: 'posts', kind: 'editorial' });
    expect(termsEmptyNote(blog, categories)).toBe('No categories yet. Add the first one above, or type a new category while writing a post.');
    expect(entriesCount(blog, 1)).toBe('1 post');
    expect(entriesCount(blog, 3)).toBe('3 posts');
  });

  it('uses a structured collection’s singular name', () => {
    const projects = collection({ id: 'projects', kind: 'structured', singularName: 'Project' });
    expect(termsEmptyNote(projects, categories)).toBe('No categories yet. Add the first one above, or type a new category while writing a project.');
    expect(termsEmptyNote(projects, { id: 'tags', label: 'Tags' })).toBe('No tags yet. Add the first one above, or type a new tag while writing a project.');
    expect(entriesCount(projects, 1)).toBe('1 project');
    expect(entriesCount(projects, 2)).toBe('2 projects');
  });

  it('takes the right article and plural for the name', () => {
    const classes = collection({ id: 'classes', kind: 'structured', singularName: 'Class' });
    expect(termsEmptyNote(classes, categories)).toContain('while writing a class.');
    expect(entriesCount(classes, 2)).toBe('2 classes');
    const events = collection({ id: 'events', kind: 'structured', singularName: 'Event' });
    expect(termsEmptyNote(events, categories)).toContain('while writing an event.');
  });

  it('falls back to “entry” for a structured collection with no singular name', () => {
    const records = collection({ id: 'records', kind: 'structured' });
    expect(termsEmptyNote(records, categories)).toContain('while writing an entry.');
    expect(entriesCount(records, 4)).toBe('4 entries');
  });
});
