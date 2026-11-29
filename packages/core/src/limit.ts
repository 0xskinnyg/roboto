/**
 * The Claude sign-in has a usage window ("You've hit your 5-hour limit · resets 12:40am"). The SDK answers with that
 * sentence as if it were the agent's reply, so it must be told apart from a real answer. Returns the sentence, or null.
 */
export function usageLimitText(text: string | undefined | null): string | null {
  if (!text) return null;
  const m = /(you['’]?ve (?:hit|reached) your [^\n]*?limit[^\n]*|\b\d+-hour limit[^\n]*|usage limit (?:reached|exceeded)[^\n]*)/i.exec(text);
  return m ? m[1]!.trim().slice(0, 200) : null;
}
