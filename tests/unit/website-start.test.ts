/**
 * The site's name a plain website's folder suggests for its new project (#4562): its home page's title, without what the
 * title says of the home page itself (#5311).
 */
import { describe, expect, it } from 'vitest';
import { htmlSiteName, siteNameOfTitle } from '../../src/main/website-start';

const head = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>`;

describe('siteNameOfTitle', () => {
  it.each([
    ['Northwind Plumbing & Heating - Home', 'Northwind Plumbing & Heating'],
    ['Northwind Plumbing | Home', 'Northwind Plumbing'],
    ['Northwind Plumbing — Home', 'Northwind Plumbing'],
    ['Northwind Plumbing – Homepage', 'Northwind Plumbing'],
    ['Northwind Plumbing: Home Page', 'Northwind Plumbing'],
    ['Northwind Plumbing · Welcome', 'Northwind Plumbing'],
    ['Northwind Plumbing » Front page', 'Northwind Plumbing'],
    ['Northwind Plumbing - HOME', 'Northwind Plumbing'],
    ['Home | Northwind Plumbing', 'Northwind Plumbing'],
    ['Home - Northwind Plumbing', 'Northwind Plumbing'],
    ['Welcome: Northwind Plumbing', 'Northwind Plumbing']
  ])('reads %j as %j', (title, name) => {
    expect(siteNameOfTitle(title)).toBe(name);
  });

  it.each(['Northwind Plumbing', 'Smart-Home', 'Home', 'Home Plumbing', 'Northwind Home', 'Home-Smart Systems', 'Plumbing / Heating'])(
    'keeps %j as it is',
    (title) => {
      expect(siteNameOfTitle(title)).toBe(title);
    }
  );
});

describe('htmlSiteName', () => {
  it('suggests the home page title without its page suffix', () => {
    expect(htmlSiteName(head('Northwind Plumbing &amp; Heating - Home'))).toBe('Northwind Plumbing & Heating');
    expect(htmlSiteName(head('  Northwind   Plumbing  |  Home  '))).toBe('Northwind Plumbing');
  });

  it('keeps a title that is only the page’s own word, and names nothing without a title', () => {
    expect(htmlSiteName(head('Home'))).toBe('Home');
    expect(htmlSiteName(head(''))).toBeNull();
    expect(htmlSiteName('<html><head></head>')).toBeNull();
  });
});
