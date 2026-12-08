import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Agent, Attachment, ChatMessage, Session } from '@shared/types'
import { Icon } from './Icons'
import { relativeTime, renderMarkdown } from '../lib/format'

export interface ToolActivity {
  callId: string
  name: string
  args: string
  result?: string
  ok?: boolean
}

interface Props {
  agent: Agent
  session: Session | null
  messages: ChatMessage[]
  stream: { id: string; text: string } | null
  running: boolean
  activity: ToolActivity[]
  compacting: boolean
  onSend: (text: string, attachments: Attachment[]) => void
  onStop: () => void
  onCompact: () => void
  onToggleFiles: () => void
}

const QUICK_PROMPTS = [
  'Read the workspace and tell me what this project does.',
  'Write a short plan for the next feature, then wait for my approval.',
  'Review the changes in this folder and list the risks.'
]

async function toAttachment(file: File): Promise<Attachment | null> {
  if (file.size > 8 * 1024 * 1024) return null
  if (file.type.startsWith('image/')) {
    const buffer = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let i = 0; i < buffer.length; i += 0x8000) {
      binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000))
    }
    return { name: file.name, kind: 'image', mime: file.type, data: btoa(binary), size: file.size }
  }
  const text = await file.text()
  return { name: file.name, kind: 'text', mime: file.type || 'text/plain', data: text.slice(0, 200_000), size: file.size }
}

const Markdown = memo(function Markdown({ text }: { text: string }): ReactNode {
  const html = useMemo(() => renderMarkdown(text), [text])
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />
})

function ToolRow({ call }: { call: ChatMessage }): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <div className={`tool-row ${open ? 'open' : ''}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">
          <Icon name="terminal" size={13} />
        </span>
        <span className="tool-name">{call.name}</span>
        <span className="tool-preview">{call.content.split('\n')[0].slice(0, 90)}</span>
        <Icon name="chevron" size={12} className="tool-caret" />
      </button>
      {open ? <pre className="tool-body">{call.content.slice(0, 6000)}</pre> : null}
    </div>
  )
}

function Empty({ agent, onQuick }: { agent: Agent; onQuick: (text: string) => void }): ReactNode {
  return (
    <div className="empty">
      <div className="empty-avatar" style={{ background: `${agent.color}1a`, color: agent.color }}>
        {agent.emoji}
      </div>
      <h2>{agent.name}</h2>
      <p className="muted">
        Persistent teammate in <code>{agent.workspace}</code>
      </p>
      <div className="quick">
        {QUICK_PROMPTS.map((prompt) => (
          <button key={prompt} className="quick-card" onClick={() => onQuick(prompt)}>
            <Icon name="spark" size={15} />
            <span>{prompt}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function ChatView(props: Props): ReactNode {
  const { agent, messages, stream, running, activity } = props
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busyLabel, setBusyLabel] = useState<string>('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const turns = useMemo(() => {
    const out: Array<{ message: ChatMessage; tools: ChatMessage[] }> = []
    let lastAssistant: ChatMessage | null = null
    for (const message of messages) {
      if (message.role === 'tool') {
        if (lastAssistant) out[out.length - 1].tools.push(message)
        continue
      }
      if (message.role === 'assistant') lastAssistant = message
      else lastAssistant = null
      out.push({ message, tools: [] })
    }
    return out
  }, [messages])

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, stream, activity.length])

  useEffect(() => {
    const el = areaRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [draft])

  async function submit(): Promise<void> {
    const text = draft.trim()
    if ((!text && files.length === 0) || running) return
    setBusyLabel('Reading attachments…')
    const attachments: Attachment[] = []
    let skipped = 0
    for (const file of files) {
      const att = await toAttachment(file)
      if (att) attachments.push(att)
      else skipped += 1
    }
    setBusyLabel(skipped ? `Skipped ${skipped} file(s) over 8 MB` : '')
    setDraft('')
    setFiles([])
    props.onSend(text, attachments)
  }

  function quick(text: string): void {
    setDraft(text)
    areaRef.current?.focus()
  }

  return (
    <section className="chat">
      <header className="chat-head">
        <div className="chat-title">
          <span className="agent-dot" style={{ background: agent.color }} />
          <strong>{agent.name}</strong>
          <span className="crumb">{props.session?.title ?? 'New chat'}</span>
        </div>
        <div className="chat-actions">
          <span className="chip mono">{agent.model || 'no model'}</span>
          <span className={`chip perm-${agent.permission}`}>{agent.permission}</span>
          <button className="ghost-btn" onClick={props.onCompact} disabled={props.compacting || running}>
            {props.compacting ? 'Compacting…' : 'Compact'}
          </button>
          <button className="icon-btn" onClick={props.onToggleFiles} title="Toggle files">
            <Icon name="files" />
          </button>
        </div>
      </header>

      <div className="messages" ref={scrollRef}>
        {turns.length === 0 && !stream ? (
          <Empty agent={agent} onQuick={quick} />
        ) : (
          turns.map(({ message, tools }) => (
            <article key={message.id} className={`turn turn-${message.role}`}>
              {message.role === 'user' ? (
                <div className="user-bubble">
                  {message.content ? <p>{message.content}</p> : null}
                  {message.attachments?.length ? (
                    <div className="attachments">
                      {message.attachments.map((att) => (
                        <span key={att.name} className="attachment">
                          <Icon name="files" size={12} /> {att.name}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="assistant">
                  <div
                    className="assistant-avatar"
                    style={{ background: `${agent.color}1a`, color: agent.color }}
                  >
                    {agent.emoji}
                  </div>
                  <div className="assistant-body">
                    {message.content ? (
                      <Markdown text={message.content} />
                    ) : null}
                    {message.error ? <p className="error-line">{message.error}</p> : null}
                    {tools.length ? (
                      <div className="tool-list">
                        {tools.map((tool) => (
                          <ToolRow key={tool.id} call={tool} />
                        ))}
                      </div>
                    ) : null}
                    <div className="turn-meta mono">
                      {message.model ? <span>{message.model}</span> : null}
                      {message.usage?.output ? <span>{message.usage.output} out</span> : null}
                      <span>{relativeTime(message.createdAt)}</span>
                      {message.content ? (
                        <button
                          className="link-btn"
                          onClick={() => void navigator.clipboard.writeText(message.content)}
                        >
                          <Icon name="copy" size={12} /> copy
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              )}
            </article>
          ))
        )}

        {stream ? (
          <article className="turn turn-assistant">
            <div className="assistant">
              <div className="assistant-avatar" style={{ background: `${agent.color}1a`, color: agent.color }}>
                {agent.emoji}
              </div>
              <div className="assistant-body">
                <Markdown text={stream.text} />
                <span className="caret" />
                {activity.length ? (
                  <div className="activity">
                    {activity.map((item) => (
                      <div key={item.callId} className={`activity-row ${item.ok === false ? 'bad' : ''}`}>
                        <Icon name={item.ok === false ? 'x' : 'terminal'} size={12} />
                        <span className="mono">{item.name}</span>
                        <span className="muted">{item.result ? item.result.split('\n')[0].slice(0, 80) : 'running…'}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </article>
        ) : null}
      </div>

      <div className="composer-wrap">
        <div className="composer">
          {files.length ? (
            <div className="file-chips">
              {files.map((file) => (
                <span key={file.name} className="file-chip">
                  {file.name}
                  <button onClick={() => setFiles(files.filter((f) => f !== file))} aria-label="Remove">
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <textarea
            ref={areaRef}
            value={draft}
            placeholder={`Message ${agent.name}…  (Enter to send, Shift+Enter for newline)`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void submit()
              }
            }}
          />
          <div className="composer-bar">
            <div className="composer-left">
              <button className="icon-btn" onClick={() => fileRef.current?.click()} title="Attach a file">
                <Icon name="plus" />
              </button>
              <input
                ref={fileRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  setFiles([...files, ...Array.from(e.target.files ?? [])])
                  e.target.value = ''
                }}
              />
              <span className="muted mono">{busyLabel || `${agent.permission} · ${agent.skills.length} skill${agent.skills.length === 1 ? '' : 's'}`}</span>
            </div>
            {running ? (
              <button className="stop-btn" onClick={props.onStop}>
                <Icon name="stop" size={14} /> Stop
              </button>
            ) : (
              <button className="send-btn" onClick={() => void submit()} disabled={!draft.trim() && !files.length}>
                <Icon name="send" size={15} />
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
