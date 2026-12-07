/** A longer reply is an answer that quotes the notice, not the notice itself. */
const MAX_NOTICE_CHARS = 300;

/** The only things allowed before the notice: the product's name, and the SDK's wrapper around an error result. */
const NOTICE =
  /^(?:claude code returned an error result: )?(?:claude (?:ai )?)?((?:you['’]?ve (?:hit|reached) your .*?limit|\d+-hour limit|usage limit (?:reached|exceeded)).*)$/i;

/**
 * The Claude sign-in has a usage window ("You've hit your 5-hour limit · resets 12:40am"). The SDK answers with that
 * sentence as if it were the agent's reply, so it must be told apart from a real answer. It counts only when it is the
 * whole reply: one short line that begins with the notice. Returns the sentence, or null.
 */
export function usageLimitText(text: string | undefined | null): string | null {
  const reply = text?.trim();
  if (!reply || reply.length > MAX_NOTICE_CHARS) return null;
  const m = NOTICE.exec(reply);
  return m ? m[1]!.slice(0, 200) : null;
}
