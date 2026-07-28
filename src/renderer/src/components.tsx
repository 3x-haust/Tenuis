import type { ReactNode } from 'react'
import {
  Braces,
  ChevronDown,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  Code2,
  Database,
  FileCode2,
  Folder,
  FolderOpen,
  GitPullRequest,
  History,
  Layers3,
  MessageSquareCode,
  Plus,
  Settings,
  SlidersHorizontal
} from 'lucide-react'
import type { FileNode, ViewId } from '../../shared/types'
import { useApp } from './app-context'

const NAVIGATION: Array<{ id: ViewId; label: string; icon: typeof Code2 }> = [
  { id: 'tasks', label: 'Tasks', icon: MessageSquareCode },
  { id: 'code', label: 'Code', icon: Code2 },
  { id: 'review', label: 'Review', icon: GitPullRequest },
  { id: 'connections', label: 'Connections', icon: Layers3 },
  { id: 'usage', label: 'Usage', icon: CircleDollarSign },
  { id: 'history', label: 'History', icon: History },
  { id: 'settings', label: 'Settings', icon: Settings }
]

export function Sidebar(): ReactNode {
  const {
    state,
    currentProject,
    activeView,
    setActiveView,
    openProject,
    selectProject
  } = useApp()

  return (
    <aside className="sidebar">
      <div className="window-drag" />
      <div className="brand">
        <div className="brand-mark">T</div>
        <span>Tenuis</span>
      </div>
      <button className="project-switcher" onClick={openProject} type="button">
        <span className="project-icon">
          <FolderOpen size={15} />
        </span>
        <span className="project-copy">
          <strong>{currentProject?.name ?? 'Open project'}</strong>
          <small>{currentProject ? currentProject.path : 'Choose a local folder'}</small>
        </span>
        <ChevronDown size={14} />
      </button>
      {state.projects.length > 1 && (
        <div className="project-menu">
          {state.projects.slice(0, 5).map((project) => (
            <button
              className={project.id === currentProject?.id ? 'active' : ''}
              key={project.id}
              onClick={() => void selectProject(project.id)}
              type="button"
            >
              {project.name}
            </button>
          ))}
        </div>
      )}
      <nav className="main-nav" aria-label="Main navigation">
        {NAVIGATION.map(({ id, label, icon: Icon }) => (
          <button
            className={activeView === id ? 'active' : ''}
            key={id}
            onClick={() => setActiveView(id)}
            type="button"
          >
            <Icon size={17} strokeWidth={1.8} />
            <span>{label}</span>
            {id === 'review' && state.reviewComments.filter((item) => item.status === 'open').length > 0 && (
              <span className="nav-badge">
                {state.reviewComments.filter((item) => item.status === 'open').length}
              </span>
            )}
          </button>
        ))}
      </nav>
      <div className="sidebar-status">
        <div className="status-row">
          <span className="status-dot online" />
          <span>{state.accounts.filter((item) => item.enabled).length} connections</span>
        </div>
        <div className="status-row muted">
          <Clock3 size={13} />
          <span>{state.tasks.filter((item) => item.status === 'running').length} running</span>
        </div>
      </div>
    </aside>
  )
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions
}: {
  eyebrow?: string
  title: string
  description?: string
  actions?: ReactNode
}): ReactNode {
  return (
    <header className="page-header">
      <div>
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="header-actions">{actions}</div>}
    </header>
  )
}

export function EmptyState({
  icon: Icon = Braces,
  title,
  description,
  action
}: {
  icon?: typeof Braces
  title: string
  description: string
  action?: ReactNode
}): ReactNode {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon size={22} />
      </div>
      <h2>{title}</h2>
      <p>{description}</p>
      {action}
    </div>
  )
}

export function FileTree({
  nodes,
  selectedPath,
  onSelect,
  level = 0
}: {
  nodes: FileNode[]
  selectedPath?: string
  onSelect(path: string): void
  level?: number
}): ReactNode {
  return nodes.map((node) => (
    <FileTreeRow
      key={node.path}
      level={level}
      node={node}
      onSelect={onSelect}
      selectedPath={selectedPath}
    />
  ))
}

function FileTreeRow({
  node,
  selectedPath,
  onSelect,
  level
}: {
  node: FileNode
  selectedPath?: string
  onSelect(path: string): void
  level: number
}): ReactNode {
  const open = node.kind === 'directory'
  return (
    <>
      <button
        className={`tree-row ${selectedPath === node.path ? 'active' : ''}`}
        onClick={() => node.kind === 'file' && onSelect(node.path)}
        style={{ paddingLeft: 10 + level * 14 }}
        type="button"
      >
        {open ? <ChevronRight className="tree-chevron" size={13} /> : <span className="tree-spacer" />}
        {open ? <Folder size={15} /> : <FileCode2 size={15} />}
        <span>{node.name}</span>
      </button>
      {node.kind === 'directory' && node.children && (
        <FileTree
          level={level + 1}
          nodes={node.children}
          onSelect={onSelect}
          selectedPath={selectedPath}
        />
      )}
    </>
  )
}

export function Button({
  children,
  variant = 'default',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'danger' | 'ghost'
}): ReactNode {
  return (
    <button className={`button ${variant}`} type="button" {...props}>
      {children}
    </button>
  )
}

export function AddButton({ children, onClick }: { children: ReactNode; onClick(): void }): ReactNode {
  return (
    <Button onClick={onClick} variant="primary">
      <Plus size={15} />
      {children}
    </Button>
  )
}

export function Metric({
  icon: Icon = Database,
  label,
  value,
  detail
}: {
  icon?: typeof Database
  label: string
  value: string
  detail?: string
}): ReactNode {
  return (
    <div className="metric">
      <div className="metric-icon">
        <Icon size={17} />
      </div>
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  )
}

export function Segmented({
  value,
  options,
  onChange
}: {
  value: string
  options: Array<{ value: string; label: string }>
  onChange(value: string): void
}): ReactNode {
  return (
    <div className="segmented">
      {options.map((option) => (
        <button
          className={value === option.value ? 'active' : ''}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Modal({
  title,
  children,
  onClose
}: {
  title: string
  children: ReactNode
  onClose(): void
}): ReactNode {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section
        aria-label={title}
        aria-modal="true"
        className="modal"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header>
          <h2>{title}</h2>
          <button aria-label="Close" onClick={onClose} type="button">
            ×
          </button>
        </header>
        {children}
      </section>
    </div>
  )
}

export function SettingsHint({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="settings-hint">
      <SlidersHorizontal size={15} />
      <span>{children}</span>
    </div>
  )
}
