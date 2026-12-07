import type { Message, MessageValue, PluralMessage } from './message';

/**
 * The types that check a translation at compile time: each namespace's English catalog is the source of its keys, and
 * a call names a key that exists and gives exactly the values its English message puts in braces.
 */

/** One namespace's messages, by key. */
export type Catalog = { readonly [key: string]: Message };

/** A namespace in another language: every key of the English, as a string where it is one and in plural forms where it has them. */
export type Translation<English extends Catalog> = { readonly [K in keyof English]: English[K] extends string ? string : PluralMessage };

/** The names a string puts in braces. A brace before a name's own (`{{name}}`) is text, as the formatter reads it. */
type NamesIn<S extends string> = S extends `${string}{${infer Name}}${infer Rest}`
  ? Name extends `${string}{${infer Inner}`
    ? NamesIn<`{${Inner}}${Rest}`>
    : Name | NamesIn<Rest>
  : never;

/** The tags a string marks runs with. */
type TagsIn<S extends string> = S extends `${string}</${infer Tag}>${infer Rest}` ? Tag | TagsIn<Rest> : never;

/** Every string of a message. */
type StringsOf<M> = M extends string ? M : M extends PluralMessage ? Extract<M[keyof M], string> : never;

/** The values a message takes: its names in braces and, for plural forms, the count that picks one. */
export type ParamsOf<M> = { readonly [N in NamesIn<StringsOf<M>>]: N extends 'count' ? number : MessageValue } & (M extends string
  ? unknown
  : { readonly count: number });

/** The tags a message marks runs with. */
export type TagsOf<M> = TagsIn<StringsOf<M>>;

/** A call's values: left out when the message takes none. */
export type ParamsArg<M> = keyof ParamsOf<M> extends never ? [params?: Record<string, never>] : [params: ParamsOf<M>];

/** The full key of every message, `namespace.key`, over a set of namespaces. */
export type KeyOf<Catalogs extends Record<string, Catalog>> = {
  [N in keyof Catalogs & string]: `${N}.${keyof Catalogs[N] & string}`;
}[keyof Catalogs & string];

/** The English message a full key names. */
export type MessageAt<Catalogs extends Record<string, Catalog>, K extends string> = K extends `${infer N}.${infer Rest}`
  ? N extends keyof Catalogs
    ? Rest extends keyof Catalogs[N]
      ? Catalogs[N][Rest]
      : never
    : never
  : never;
