/**
 * One parse of an endpoint's or a params module's text (project/endpoint-parse.ts), made in a task thread (#4281) so
 * the Endpoints editor's check as it is typed, an assistant's endpoint, a static export's look at its endpoints and a new
 * route's matchers never hold up the main process.
 */
import { checkEndpointHere, type EndpointCheck } from '../project/endpoint-parse';
import type { ThreadTask } from '../thread-protocol';

const endpointCheck: ThreadTask<EndpointCheck, unknown> = (check) => ({ value: checkEndpointHere(check) });

export default endpointCheck;
