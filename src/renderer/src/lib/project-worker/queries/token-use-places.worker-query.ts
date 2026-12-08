import { tokenUsePlaces } from '@engine/tokens';
import { answers } from '../protocol';
import { tokenUsePlacesQuery } from './token-uses';

export default answers(tokenUsePlacesQuery, function* (_input, { state }) {
  return tokenUsePlaces(state);
});
