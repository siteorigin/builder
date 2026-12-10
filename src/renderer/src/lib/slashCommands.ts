/**
 * The AI composer's built-in commands (#4542). Each runs in the editor and never reaches the AI provider, and only on
 * its own: a command word followed by anything else (`/export these notes`) is an ordinary message. The one exception
 * is a command that takes a name (`/fork Coastal palette`, #5173): what follows its word is the name.
 */
export const SLASH_COMMANDS = [
  { name: 'clear', text: '/clear', description: 'Start a new conversation' },
  { name: 'find', text: '/find', description: 'Search this conversation' },
  { name: 'export', text: '/export', description: 'Copy the chat as Markdown' },
  { name: 'compare', text: '/compare', description: 'Compare this conversation’s variations side by side' },
  { name: 'fork', text: '/fork', description: 'Start a new conversation from the last finished reply, with an optional name', named: true }
] as const;

export type SlashCommand = (typeof SLASH_COMMANDS)[number];
export type SlashCommandName = SlashCommand['name'];

/** A command typed in full: its name, and the name typed after a command that takes one (empty when none was). */
function parse(text: string): { name: SlashCommandName; arg: string } | null {
  const typed = text.trim();
  for (const c of SLASH_COMMANDS) {
    if (typed === c.text) return { name: c.name, arg: '' };
    // Only a command that takes a name reads on past its word, and only past a space or a line break after it.
    if ('named' in c && c.named && typed.startsWith(c.text) && /\s/.test(typed.charAt(c.text.length)))
      return { name: c.name, arg: typed.slice(c.text.length).replace(/\s+/g, ' ').trim() };
  }
  return null;
}

/** The command a whole message is, spaces around it aside, or null when it is a message for the AI. */
export function slashCommand(text: string): SlashCommandName | null {
  return parse(text)?.name ?? null;
}

/** The name typed after a command that takes one (`/fork Coastal` gives `Coastal`): empty when there is none. */
export function slashArgument(text: string): string {
  return parse(text)?.arg ?? '';
}

/** The commands the composer's menu offers: those a draft that is nothing but `/` and the start of a name could become. */
export function slashMatches(draft: string): readonly SlashCommand[] {
  return draft.startsWith('/') ? SLASH_COMMANDS.filter((c) => c.text.startsWith(draft)) : [];
}
