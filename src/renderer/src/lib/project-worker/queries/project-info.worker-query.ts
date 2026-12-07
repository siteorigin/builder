import { findTheme } from '@catalogue/index';
import { answers } from '../protocol';
import { projectInfo } from './project-info';

export default answers(projectInfo, function* (_input, { state }) {
  let entries = 0;
  for (const collection of Object.values(state.collections ?? {})) {
    entries += Object.keys(collection.entries ?? {}).length;
    // A project of many collections is counted in parts.
    yield;
  }
  const id = state.themeLock.theme.id;
  return {
    name: state.site.name,
    pages: Object.keys(state.pages).length,
    components: Object.keys(state.components).length,
    entries,
    theme: { id, loaded: findTheme(id)?.version ?? null }
  };
});
