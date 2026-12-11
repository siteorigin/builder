/**
 * The order a run's tools go out in (#2072, #5497): those that stay as they are first, and from the second request on,
 * every tool already sent where it was, so a provider's prefix cache reads back all it can.
 */
import { describe, expect, it } from 'vitest';
import { wireOrder } from '@agent/tools';
import { requestToolsTool } from '@agent/tool-groups';

describe('wireOrder', () => {
  it('keeps every tool a run sent where it was, adding new ones after them in the order their groups opened (#5497)', () => {
    const tool = (name: string, description = '') => ({ name, description, parameters: {} });
    const names = (r: { tools: Array<{ name: string }> }) => r.tools.map((t) => t.name);
    // The first request: the tools that stay as they are, then the page tool, then the menu.
    const first = wireOrder([
      tool('upsert_page_with_sections'),
      tool('read_project'),
      tool('apply_operations'),
      requestToolsTool(['collection_schema', 'performance', 'find_replace'])
    ]);
    expect(names(first)).toEqual(['read_project', 'apply_operations', 'upsert_page_with_sections', 'request_tools']);
    expect(first.stableTools).toBe(2);
    // performance, then find_replace opened: their tools come after everything sent before, in that order, though the
    // run builds them in another; the page tool, changed, stays where it was; the smaller menu is still last.
    const second = wireOrder(
      [
        tool('upsert_page_with_sections', 'changed'),
        tool('search_site_content'),
        tool('replace_site_text'),
        tool('read_project'),
        tool('apply_operations'),
        tool('audit_performance'),
        requestToolsTool(['collection_schema'])
      ],
      names(first),
      ['performance', 'find_replace']
    );
    expect(names(second)).toEqual([
      'read_project',
      'apply_operations',
      'upsert_page_with_sections',
      'audit_performance',
      'search_site_content',
      'replace_site_text',
      'request_tools'
    ]);
    expect(second.stableTools).toBe(2);
    // Opened the other way round, they come the other way round.
    const reversed = wireOrder(
      [
        tool('search_site_content'),
        tool('replace_site_text'),
        tool('read_project'),
        tool('apply_operations'),
        tool('audit_performance'),
        tool('upsert_page_with_sections')
      ],
      names(first),
      ['find_replace', 'performance']
    );
    expect(names(reversed).slice(3)).toEqual(['search_site_content', 'replace_site_text', 'audit_performance']);
    // A tool no longer offered leaves its place; one offered again joins the end.
    const third = wireOrder(
      [tool('read_project'), tool('apply_operations'), tool('audit_performance')],
      names(second).filter((n) => n !== 'apply_operations')
    );
    expect(names(third)).toEqual(['read_project', 'audit_performance', 'apply_operations']);
  });

  it('sends a tool a group still on offer would change after those that stay as they are (#5497)', () => {
    const tool = (name: string) => ({ name, description: '', parameters: {} });
    const names = (r: { tools: Array<{ name: string }> }) => r.tools.map((t) => t.name);
    const offered = wireOrder(
      [tool('style_selected_element'), tool('update_selected_props'), tool('request_clarification'), requestToolsTool(['advanced_styles'])],
      [],
      [],
      ['style_selected_element', 'request_clarification']
    );
    expect(names(offered)).toEqual(['update_selected_props', 'style_selected_element', 'request_clarification', 'request_tools']);
    expect(offered.stableTools).toBe(1);
    // Opened, they stay where they went: the request before it is read back up to the first tool that changed.
    const opened = wireOrder(
      [tool('request_clarification'), tool('style_selected_element'), tool('update_selected_props')],
      names(offered),
      ['advanced_styles']
    );
    expect(names(opened)).toEqual(['update_selected_props', 'style_selected_element', 'request_clarification']);
    expect(opened.stableTools).toBe(3);
  });
});
