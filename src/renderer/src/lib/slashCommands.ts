/**
 * The AI composer's built-in commands (#4542). Each runs in the editor and never reaches the AI provider, and only on
 * its own: a command word followed by anything else (`/export these notes`) is an ordinary message.
 */
export const SLASH_COMMANDS = [
  { name: 'clear', text: '/clear', description: 'Start a new conversation' },
  { name: 'find', text: '/find', description: 'Search this conversation' },
  { name: 'export', text: '/export', description: 'Copy the chat as Markdown' },
  { name: 'compare', text: '/compare', description: 'Compare this conversation’s branches side by side' }
] as const;

export type SlashCommand = (typeof SLASH_COMMANDS)[number];
export type SlashCommandName = SlashCommand['name'];

/** The command a whole message is, spaces around it aside, or null when it is a message for the AI. */
export function slashCommand(text: string): SlashCommandName | null {
  const word = text.trim();
  return SLASH_COMMANDS.find((c) => c.text === word)?.name ?? null;
}

/** The commands the composer's menu offers: those a draft that is nothing but `/` and the start of a name could become. */
export function slashMatches(draft: string): readonly SlashCommand[] {
  return draft.startsWith('/') ? SLASH_COMMANDS.filter((c) => c.text.startsWith(draft)) : [];
}
