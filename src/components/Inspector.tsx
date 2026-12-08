import { useEffect, useState, type ReactNode } from 'react'
import { api, type TreeNode } from '../lib/api'
import { Icon } from './Icons'
import { formatBytes } from '../lib/format'

function Row({
  node,
  depth,
  expanded,
  toggle,
  onOpen,
  active
}: {
  node: TreeNode
  depth: number
  expanded: Set<string>
  toggle: (path: string) => void
  onOpen: (node: TreeNode) => void
  active?: string
}): ReactNode {
  const isOpen = expanded.has(node.path)
  return (
    <>
      <button
        className={`tree-row ${active === node.path ? 'active' : ''}`}
        style={{ paddingLeft: 10 + depth * 12 }}
        onClick={() => (node.type === 'dir' ? toggle(node.path) : onOpen(node))}
      >
        <Icon name={node.type === 'dir' ? 'folder' : 'files'} size={13} />
        <span className="tree-name">{node.name}</span>
        {node.type === 'file' ? <span className="tree-size mono">{formatBytes(node.size)}</span> : null}
      </button>
      {node.type === 'dir' && isOpen
        ? node.children?.map((child) => (
            <Row
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              toggle={toggle}
              onOpen={onOpen}
              active={active}
            />
          ))
        : null}
    </>
  )
}

export function Inspector({
  agentId,
  workspace,
  onClose,
  version = 0
}: {
  agentId: string
  workspace: string
  onClose: () => void
  version?: number
}): ReactNode {
  const [tree, setTree] = useState<TreeNode[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [dirty, setDirty] = useState(false)
  const [status, setStatus] = useState('')

  async function loadTree(): Promise<void> {
    try {
      setTree(await api.fs.list(agentId))
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    setSelected(null)
    setContent('')
    setDirty(false)
  }, [agentId])

  useEffect(() => {
    void loadTree()
  }, [agentId, version])

  async function open(node: TreeNode): Promise<void> {
    if (dirty && !confirm('Discard unsaved changes?')) return
    setStatus('')
    try {
      const text = await api.fs.read(agentId, node.path)
      setSelected(node.path)
      setContent(text)
      setDirty(false)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  async function save(): Promise<void> {
    if (!selected) return
    try {
      await api.fs.write(agentId, selected, content)
      setDirty(false)
      setStatus('Saved')
      void loadTree()
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <aside className="inspector">
      <header className="inspector-head">
        <div>
          <strong>Workspace</strong>
          <p className="mono muted tiny">{workspace}</p>
        </div>
        <div className="row-gap">
          <button className="icon-btn" onClick={() => void loadTree()} title="Refresh">
            <Icon name="refresh" />
          </button>
          <button className="icon-btn" onClick={() => void api.fs.reveal(agentId)} title="Reveal in Explorer">
            <Icon name="folder" />
          </button>
          <button className="icon-btn" onClick={onClose} title="Hide panel">
            <Icon name="x" />
          </button>
        </div>
      </header>

      <div className="tree">
        {tree.length === 0 ? <p className="empty-note">Workspace is empty. Ask the agent to create a file.</p> : null}
        {tree.map((node) => (
          <Row
            key={node.path}
            node={node}
            depth={0}
            expanded={expanded}
            toggle={(path) => {
              const next = new Set(expanded)
              next.has(path) ? next.delete(path) : next.add(path)
              setExpanded(next)
            }}
            onOpen={(n) => void open(n)}
            active={selected ?? undefined}
          />
        ))}
      </div>

      {selected ? (
        <div className="file-editor">
          <div className="file-head">
            <span className="mono tiny">{selected}</span>
            <div className="row-gap">
              <button className="ghost-btn small" onClick={() => void save()} disabled={!dirty}>
                Save
              </button>
              <button className="ghost-btn small" onClick={() => setContent('')} title="Clear editor">
                Clear
              </button>
            </div>
          </div>
          <textarea value={content} onChange={(e) => { setContent(e.target.value); setDirty(true) }} spellCheck={false} />
        </div>
      ) : null}
      {status ? <p className="tiny muted inspector-status">{status}</p> : null}
    </aside>
  )
}
