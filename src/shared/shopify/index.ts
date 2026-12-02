/**
 * The website's Shopify Storefront library (#3217): the connection contract, the typed client and its helpers. A
 * server holding the store's private token imports client.server.ts itself; it is never part of this index, so a
 * browser's code that imports the index never has it.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
export * from './connection';
export * from './gid';
export * from './money';
export * from './operations';
export * from './variants';
export * from './browse';
export * from './description';
export * from './transport';
export * from './client';
