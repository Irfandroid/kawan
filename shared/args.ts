/** Split a command line into argv, honouring single and double quotes. */
export function splitArgs(input: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let hasContent = false

  for (const char of input) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      hasContent = true
      continue
    }
    if (/\s/.test(char)) {
      if (hasContent) {
        args.push(current)
        current = ''
        hasContent = false
      }
      continue
    }
    current += char
    hasContent = true
  }
  if (hasContent) args.push(current)
  return args
}

/** Invert splitArgs for display so paths with spaces survive an edit without being re-split. */
export function joinArgs(args: string[]): string {
  return args
    .map((arg) => {
      if (!/[\s"']/.test(arg)) return arg
      if (!arg.includes('"')) return `"${arg}"`
      if (!arg.includes("'")) return `'${arg}'`
      return `"${arg.replace(/"/g, '')}"`
    })
    .join(' ')
}
