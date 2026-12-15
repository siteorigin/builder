/**
 * The semantic half of installed Studio Help (#5804): three files under `semantic/`, which the build writes beside the
 * keyword index (scripts/help-semantic.ts) and the manifest describes, and the one way they are read back.
 *
 * - the tokenizer: Shimmer's `tokenizer.json`, as published;
 * - the query data: a weight per token of its vocabulary;
 * - the postings: for each token, the English sections it leads to, compiled from the sections' own words.
 *
 * A search needs nothing else, so the model and its encoder never ship. This module loads the scorer, so only search
 * may import it: the reader, the keyword index and launch open Help through `package.ts`, which never reads these files.
 */
import { sha256Hex } from '../sha256';
import { readSafetensors } from '../help-search/shimmer/safetensors';
import { loadShimmerScorer, type ShimmerScorer } from '../help-search/shimmer/scorer';
import { helpPartsDigest, type HelpManifest, type HelpOpened, type HelpPackedFile } from './package';
import type { HelpCatalogue } from './types';

/** The file each piece is written to, relative to the Help folder. */
export const HELP_SEMANTIC_FILES = {
  tokenizer: 'semantic/tokenizer.json',
  query: 'semantic/query.safetensors',
  postings: 'semantic/postings.safetensors'
} as const;

export type HelpSemanticPart = keyof typeof HELP_SEMANTIC_FILES;

const PARTS = Object.keys(HELP_SEMANTIC_FILES) as HelpSemanticPart[];

/**
 * The postings' header entries for the Help they were compiled from: the manifest's `sectionsSha256`, and one digest
 * of the catalogue, content and keyword index (`helpPartsDigest`), so the postings belong to exactly those files.
 */
export const HELP_SECTIONS_DIGEST_KEY = 'help_sections_sha256';
export const HELP_PARTS_DIGEST_KEY = 'help_parts_sha256';

/** What the manifest says of the semantic data. */
export interface HelpSemanticManifest {
  /** The language encoded: the model's vocabulary is English. */
  locale: 'en';
  /** How a section's words were put together and normalized before encoding. */
  normalization: string;
  /** `sha256` covers the model's configuration, codes and tokenizer, and the query data and postings name it too. */
  model: { repo: string; revision: string; sha256: string };
  /** The tokens of the vocabulary, the sections encoded, and the postings between them. */
  vocabulary: number;
  sections: number;
  postings: number;
  /** What the weights were computed with: config.json's settings, and the pooling power Model2Vec fixes. */
  parameters: { k1: number; normCoefficient: number; lengthExponent: number; poolExponent: number; maxLength: number | null };
  /** The tokenizer ships as published, so its SHA-256 here is the one the query data and postings name as theirs. */
  files: Record<HelpSemanticPart, HelpPackedFile>;
}

/** Reads one file of a package as bytes, or null when it isn't there. It may throw when the file can't be read. */
export type HelpAssetReader = (file: string) => Promise<Uint8Array | null>;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isDigest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

/** What is missing from the manifest for its semantic data to be checked, if anything. */
function entryProblems(manifest: HelpManifest): string[] {
  const entry: unknown = manifest.semantic;
  if (!isRecord(entry) || !isDigest(manifest.sectionsSha256)) return ['manifest.json does not describe the semantic data'];
  const problems: string[] = [];
  if (!isRecord(entry.model) || typeof entry.model.revision !== 'string' || !isDigest(entry.model.sha256))
    problems.push("manifest.json does not name the semantic data's model");
  const parameters = isRecord(entry.parameters) ? entry.parameters : {};
  if (
    entry.locale !== 'en' ||
    typeof entry.normalization !== 'string' ||
    !['k1', 'normCoefficient', 'lengthExponent', 'poolExponent'].every((k) => Number.isFinite(parameters[k])) ||
    !(parameters.maxLength === null || Number.isSafeInteger(parameters.maxLength))
  )
    problems.push('manifest.json does not say how the semantic data was encoded');
  const files = isRecord(entry.files) ? entry.files : {};
  for (const part of PARTS) {
    const listed = files[part];
    if (!isRecord(listed) || listed.file !== HELP_SEMANTIC_FILES[part] || !isDigest(listed.sha256) || !Number.isSafeInteger(listed.bytes))
      problems.push(`manifest.json does not list ${HELP_SEMANTIC_FILES[part]} with its SHA-256 and size`);
  }
  return problems;
}

/**
 * A scorer over the semantic data in `assets`, when it is exactly what `manifest` describes: each file's bytes, the
 * model, the number of tokens, sections and postings, and postings compiled from this Help's own words. The sections
 * it names must be `catalogue`'s, each in its place, so a score can never be given to another section. Data from two
 * compilations, or two models, is refused, naming what differs. The build checks what it made the same way before
 * writing it.
 */
export function loadHelpSemantic(
  manifest: HelpManifest,
  catalogue: HelpCatalogue,
  assets: Record<HelpSemanticPart, Uint8Array>
): HelpOpened<ShimmerScorer> {
  const refuse = (...problems: string[]): HelpOpened<ShimmerScorer> => ({ status: 'unavailable', problems });
  const described = entryProblems(manifest);
  if (described.length) return refuse(...described);
  const { semantic } = manifest;

  const changed = PARTS.flatMap((part) => {
    const { file, sha256, bytes } = semantic.files[part];
    const actual = sha256Hex(assets[part]);
    if (actual === sha256 && assets[part].byteLength === bytes) return [];
    return `${file} does not match manifest.json: its SHA-256 is ${actual} (${assets[part].byteLength} bytes), but the manifest names ${sha256} (${bytes} bytes)`;
  });
  if (changed.length) return refuse(...changed);

  try {
    const postings = readSafetensors(assets.postings, HELP_SEMANTIC_FILES.postings);
    const mixed = (
      [
        ['sections', HELP_SECTIONS_DIGEST_KEY, manifest.sectionsSha256],
        ['files', HELP_PARTS_DIGEST_KEY, helpPartsDigest(manifest.files)]
      ] as const
    ).flatMap(([what, key, named]) => {
      const from = postings.metadata[key];
      return from === named
        ? []
        : `${HELP_SEMANTIC_FILES.postings} was compiled from other Help ${what} (${from ?? 'none named'}) than manifest.json names (${named})`;
    });
    if (mixed.length) return refuse(...mixed);
    const scorer = loadShimmerScorer({
      tokenizer: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(assets.tokenizer),
      queryData: assets.query,
      postings: assets.postings
    });
    const differs = (
      [
        ['model revision', semantic.model.revision, scorer.revision],
        ['model digest', semantic.model.sha256, scorer.modelSha256],
        ['vocabulary size', semantic.vocabulary, postings.tensors.get('offsets')!.shape[0] - 1],
        ['number of sections', semantic.sections, scorer.sections.length],
        ['number of postings', semantic.postings, postings.tensors.get('weights')!.shape[0]]
      ] as const
    ).flatMap(([what, named, actual]) =>
      named === actual ? [] : `the semantic data's ${what} is ${actual}, but manifest.json names ${String(named)}`
    );
    const at = catalogue.sections.findIndex((section, i) => section.ref !== scorer.sections[i]);
    if (at >= 0 || catalogue.sections.length !== scorer.sections.length) {
      const place = at < 0 ? catalogue.sections.length : at;
      const name = (ref: string | undefined) => ref ?? 'nothing';
      differs.push(
        `the semantic data's section ${place + 1} is ${name(scorer.sections[place])}, but the catalog has ${name(catalogue.sections[place]?.ref)}`
      );
    }
    return differs.length ? refuse(...differs) : { status: 'ok', value: scorer };
  } catch (err) {
    return refuse(`the semantic data can't be used: ${message(err)}`);
  }
}

/**
 * The semantic data of the package `manifest` and `catalogue` came from, read with `read` and checked as
 * `loadHelpSemantic` checks it.
 */
export async function openHelpSemantic(
  manifest: HelpManifest,
  catalogue: HelpCatalogue,
  read: HelpAssetReader
): Promise<HelpOpened<ShimmerScorer>> {
  const described = entryProblems(manifest);
  if (described.length) return { status: 'unavailable', problems: described };
  const problems: string[] = [];
  const assets: Partial<Record<HelpSemanticPart, Uint8Array>> = {};
  await Promise.all(
    PARTS.map(async (part) => {
      const file = HELP_SEMANTIC_FILES[part];
      try {
        const bytes = await read(file);
        if (bytes) assets[part] = bytes;
        else problems.push(`${file} is missing, but manifest.json lists it`);
      } catch (err) {
        problems.push(`${file} can't be read (${message(err)})`);
      }
    })
  );
  if (problems.length) return { status: 'unavailable', problems: problems.sort() };
  return loadHelpSemantic(manifest, catalogue, assets as Record<HelpSemanticPart, Uint8Array>);
}
