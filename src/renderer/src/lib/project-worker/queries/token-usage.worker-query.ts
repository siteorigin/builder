import { answers } from '../protocol';
import { tokenUsage, tokenUsageQuery } from './token-uses';

export default answers(tokenUsageQuery, function* (_input, { state }) {
  return tokenUsage(state);
});
