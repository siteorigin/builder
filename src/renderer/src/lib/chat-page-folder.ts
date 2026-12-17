import { MAX_CHAT_IMAGES, pictureIndex, pictureListEstimate, type PageFolder } from '@shared/page-folder';
import { decodeTextFile } from '@shared/chat-text-files';
import { api, getState, setState, toast } from '../store';
import { forDraft } from './chat-drop';
import { attachImages, attachTextFiles, imagesFor } from './chatDrafts';
import { assetArrived, reviewImport } from './import-review';

/**
 * Make one visible attachment set. Pictures travel with a JSON index of relative names
 * and imported IDs, using the same size, draft and history rules as any other text file.
 * The original Markdown is unchanged. No folder access or local paths go to the model.
 */
export async function choosePageFolderIntoChat(conversationId: string, dropped?: File): Promise<{ added: number; to: string | null }> {
  const opening = getState().snapshot?.workspaceKey;
  const none = { added: 0, to: null };
  return forDraft(conversationId, async (target) => {
    const here = () => !!opening && opening === getState().snapshot?.workspaceKey && !getState().leaving && !!target();
    const refuse = (message: string) => {
      if (here()) toast(message, 'error');
      return none;
    };
    if (!opening || !here()) return none;
    try {
      const chosen = await api.ai.choosePageFolder(dropped);
      if (!chosen || !here()) return none;
      if ('error' in chosen) {
        const { importer } = chosen;
        if (!importer) return refuse(chosen.error);
        const { importIntoSite } = await import('./actions');
        if (!here()) return none;
        toast(
          chosen.error,
          'info',
          {
            label: 'Open Import…',
            opening,
            run: () => {
              if (opening === getState().snapshot?.workspaceKey && !getState().leaving) void importIntoSite(importer);
            }
          },
          true
        );
        return none;
      }
      const { files, pictures } = chosen;
      const checkText = (extra: PageFolder['files']) => attachTextFiles(getState().chatTextFiles, target()!, [...files, ...extra]);
      // Reserve enough room for a visible list before importing any files into the project.
      const before = checkText(pictureListEstimate(pictures));
      if (before.notes.length) return refuse(before.notes.join(' '));
      let ids: string[] = [];
      const extra: PageFolder['files'] = [];
      let note: string | undefined;
      if (pictures.length) {
        const plan = await reviewImport(
          pictures.map((p) => p.path),
          'image',
          here
        );
        if (!plan || !here() || plan.choices.opening !== opening) return none;
        if (plan.paths.length !== pictures.length)
          return refuse('One or more pictures could not be added. Check the folder and try again.');
        const imported = await api.project.importAssets(plan.paths, 'image', plan.choices);
        if (!here()) return none;
        const byPath = new Map(imported.files?.map((f) => [f.path, f.assetId]));
        if (!imported.ok || pictures.some((p) => !byPath.get(p.path)))
          return refuse(
            [imported.message, 'The folder was not attached. Some pictures may already be in Assets.'].filter(Boolean).join(' ')
          );
        const refs = pictures.map(({ name, path }) => ({ name, assetId: byPath.get(path)! }));
        ids = [...new Set(refs.map((r) => r.assetId))];
        if (!(await Promise.all(ids.map((id) => assetArrived(id, opening)))).every(Boolean)) {
          if (!here()) return none;
          const snapshot = await api.project.snapshot();
          if (!here() || snapshot?.workspaceKey !== opening) return none;
          if (ids.some((id) => !Object.hasOwn(snapshot.state.assets.assets, id)))
            return refuse('A picture is missing from Assets. The page folder was not attached.');
        }
        if (!here()) return none;
        const list = pictureIndex(refs);
        const checked = decodeTextFile(list.name, new TextEncoder().encode(list.text));
        if ('error' in checked) return refuse(checked.error);
        extra.push(list);
        note = imported.note;
      }
      const to = target();
      if (!to || !here()) return none;
      const text = checkText(extra);
      if (text.notes.length) return refuse(text.notes.join(' '));
      const indexOnly =
        pictures.length > MAX_CHAT_IMAGES || new Set([...imagesFor(getState().chatImages, to), ...ids]).size > MAX_CHAT_IMAGES;
      const images = attachImages(getState().chatImages, to, indexOnly ? [] : ids);
      if (images.full) return refuse('There is no longer room for the pictures. They are in Assets. The folder was not attached.');
      setState({ chatTextFiles: text.files, chatImages: images.images });
      const message = [indexOnly && 'The pictures are in Assets. Page pictures.json lists them for the AI.', note]
        .filter(Boolean)
        .join(' ');
      if (message) toast(message, 'info');
      return { added: text.added.length + images.added.length, to };
    } catch {
      return refuse('The page folder couldn’t be attached. Check the files and try again.');
    }
  });
}
