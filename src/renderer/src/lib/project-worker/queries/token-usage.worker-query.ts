import { answers } from '../protocol';
import { tokenUsageQuery, tokenUsageSteps } from './token-uses';

export default answers(tokenUsageQuery, (_input, { state }) => tokenUsageSteps(state));
