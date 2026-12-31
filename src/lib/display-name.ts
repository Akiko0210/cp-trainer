export const NAME_MAX = 40;
export const NAME_HINT = `Use a name of 1–${NAME_MAX} characters with at least one letter or number.`;

/**
 * A name fit to show other members, or null. Control and text-direction
 * characters are refused because they can rearrange the text around the name.
 */
export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (name.length > NAME_MAX || !/[\p{L}\p{N}]/u.test(name)) return null;
  return /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(name) ? null : name;
}
