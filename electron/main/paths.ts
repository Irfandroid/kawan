import path from 'node:path'

/**
 * Resolve a user/agent supplied path inside a workspace root.
 * Absolute paths stay allowed only when `allowOutside` is true.
 */
export function resolveInside(root: string, target: string, allowOutside = false): string {
  const resolved = path.resolve(root, target)
  const relative = path.relative(path.resolve(root), resolved)
  const inside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  if (!inside && !allowOutside) throw new Error(`Path escapes the workspace: ${target}`)
  return resolved
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n… truncated ${text.length - max} characters`
}
