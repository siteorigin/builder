import { config } from 'zod';

/**
 * Zod is told not to compile its parsers with `new Function`, which the page's policy forbids: it would try, be
 * refused, and the browser would report the refusal as a policy violation. main.ts imports this before any module that
 * builds a schema, since Zod reads the setting as each schema is made.
 */
config({ jitless: true });
