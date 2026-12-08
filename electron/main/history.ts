import type { ChatMessage, ToolCall } from '@shared/types'

/**
 * Tail kept when compaction replaces a transcript with a summary.
 * Starting at the last user message guarantees the tail never begins with an
 * orphaned tool result, which providers reject.
 */
export function compactionTail(messages: ChatMessage[]): ChatMessage[] {
  const lastUser = messages.map((m) => m.role).lastIndexOf('user')
  if (lastUser >= 0) return messages.slice(lastUser)
  return messages.slice(-2)
}

/** Tool messages that answer a call the run stopped before executing. */
export function canceledToolMessages(calls: ToolCall[], reason = 'Canceled by the user.'): ChatMessage[] {
  return calls.map((call, index) => ({
    id: `msg_cancel_${call.id}_${index}`,
    role: 'tool' as const,
    content: reason,
    createdAt: Date.now(),
    toolCallId: call.id,
    name: call.name
  }))
}
