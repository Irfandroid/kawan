import type { ReactNode } from 'react'

export type IconName =
  | 'plus'
  | 'send'
  | 'stop'
  | 'folder'
  | 'files'
  | 'trash'
  | 'gear'
  | 'clock'
  | 'spark'
  | 'copy'
  | 'chevron'
  | 'check'
  | 'x'
  | 'dot'
  | 'terminal'
  | 'refresh'

const paths: Record<IconName, ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1.5" />,
  folder: <path d="M3.5 7.5a2 2 0 0 1 2-2h3l2 2h6a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2z" />,
  files: <path d="M8 3.5h6l4 4V17a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 17V5A1.5 1.5 0 0 1 8 3.5zM14 3.5V8h4" />,
  trash: <path d="M4.5 6.5h15M9 6.5V4.5h6v2M7 6.5l1 12h8l1-12" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M4.6 7.9l2 1.2M17.4 14.9l2 1.2M4.6 16.1l2-1.2M17.4 9.1l2-1.2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  spark: <path d="M12 3.5l1.7 4.9 4.8 1.6-4.8 1.7L12 16.6l-1.7-4.9-4.8-1.7 4.8-1.6zM18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />,
  copy: (
    <>
      <rect x="9" y="9" width="10" height="10" rx="1.5" />
      <path d="M15 6.5V5.5A1.5 1.5 0 0 0 13.5 4h-8A1.5 1.5 0 0 0 4 5.5v8A1.5 1.5 0 0 0 5.5 15h1" />
    </>
  ),
  chevron: <path d="M9 6l6 6-6 6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  dot: <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />,
  terminal: <path d="M4 6.5h16v11H4zM7.5 10l2.5 2-2.5 2M12.5 14h4" />,
  refresh: <path d="M19 12a7 7 0 1 1-2.4-5.3M19 4.5V9h-4.5" />
}

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }): ReactNode {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  )
}
