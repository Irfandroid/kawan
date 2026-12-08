/** Derive a chat title from the first user message without spending a model call. */
export function deriveTitle(text: string, fallback = 'New chat', max = 52): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return fallback
  return clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean
}
