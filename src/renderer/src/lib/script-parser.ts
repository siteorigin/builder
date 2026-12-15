/** Gives the engine the editor's copy of Acorn, in the window and in the project worker (src/generator/script-parser.ts). */
import { parse, parseExpressionAt } from 'acorn';
import { provideScriptParser } from '@generator/script-parser';

provideScriptParser({ parse, parseExpressionAt });
