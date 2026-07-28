import Editor from '@monaco-editor/react'
import {
  Check,
  FileSearch,
  GitBranch,
  PanelBottom,
  Play,
  RefreshCw,
  Save,
  Search,
  TerminalSquare
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { GitChange, SearchHit, TerminalResult } from '../../../shared/types'
import { useApp } from '../app-context'
import { Button, EmptyState, FileTree, PageHeader } from '../components'

function languageFor(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase()
  const languages: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    json: 'json',
    md: 'markdown',
    css: 'css',
    scss: 'scss',
    html: 'html',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    swift: 'swift',
    yml: 'yaml',
    yaml: 'yaml',
    sh: 'shell'
  }
  return languages[extension ?? ''] ?? 'plaintext'
}

export function CodeView() {
  const { currentProject, fileTree, openProject, reloadTree } = useApp()
  const [selectedPath, setSelectedPath] = useState<string>()
  const [content, setContent] = useState('')
  const [savedContent, setSavedContent] = useState('')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [changes, setChanges] = useState<GitChange[]>([])
  const [command, setCommand] = useState('')
  const [terminalResult, setTerminalResult] = useState<TerminalResult>()
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string>()

  const loadFile = useCallback(
    async (path: string) => {
      if (!currentProject) return
      setBusy(true)
      try {
        const next = await window.tenuis.workspace.read(currentProject.path, path)
        setSelectedPath(path)
        setContent(next)
        setSavedContent(next)
        setNotice(undefined)
      } catch (error) {
        setNotice(error instanceof Error ? error.message : String(error))
      } finally {
        setBusy(false)
      }
    },
    [currentProject]
  )

  const refreshChanges = useCallback(async () => {
    if (!currentProject) return
    setChanges(await window.tenuis.workspace.gitChanges(currentProject.path))
  }, [currentProject])

  useEffect(() => {
    void refreshChanges()
  }, [refreshChanges])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        if (selectedPath && content !== savedContent) {
          void saveFile()
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })

  async function saveFile() {
    if (!currentProject || !selectedPath) return
    setBusy(true)
    try {
      await window.tenuis.workspace.write(currentProject.path, selectedPath, content)
      setSavedContent(content)
      setNotice('Saved')
      await Promise.all([refreshChanges(), reloadTree()])
    } finally {
      setBusy(false)
    }
  }

  async function search() {
    if (!currentProject || !query.trim()) {
      setHits([])
      return
    }
    setBusy(true)
    try {
      setHits(await window.tenuis.workspace.search(currentProject.path, query))
    } finally {
      setBusy(false)
    }
  }

  async function run() {
    if (!currentProject || !command.trim()) return
    setBusy(true)
    setTerminalOpen(true)
    try {
      setTerminalResult(await window.tenuis.workspace.run(currentProject.path, command))
      await refreshChanges()
    } finally {
      setBusy(false)
    }
  }

  const selectedChange = useMemo(
    () => changes.find((item) => item.path === selectedPath),
    [changes, selectedPath]
  )

  if (!currentProject) {
    return (
      <div className="page">
        <PageHeader title="Code" description="Read, search and edit a local project." />
        <EmptyState
          icon={FileSearch}
          title="Open a project"
          description="Choose a folder to browse files, inspect changes and run project commands."
          action={
            <Button onClick={() => void openProject()} variant="primary">
              Open project
            </Button>
          }
        />
      </div>
    )
  }

  return (
    <div className="code-layout">
      <aside className="code-sidebar">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">Workspace</span>
            <strong>{currentProject.name}</strong>
          </div>
          <button aria-label="Refresh files" onClick={() => void reloadTree()} type="button">
            <RefreshCw size={14} />
          </button>
        </div>
        <div className="search-box">
          <Search size={14} />
          <input
            aria-label="Search project"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && void search()}
            placeholder="Search files"
            value={query}
          />
        </div>
        {hits.length > 0 ? (
          <div className="search-results">
            <div className="section-label">
              <span>{hits.length} results</span>
              <button onClick={() => setHits([])} type="button">
                Clear
              </button>
            </div>
            {hits.map((hit) => (
              <button
                key={`${hit.path}:${hit.line}`}
                onClick={() => void loadFile(hit.path)}
                type="button"
              >
                <strong>{hit.path}</strong>
                <span>
                  {hit.line} · {hit.preview}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="file-tree">
            <FileTree nodes={fileTree} onSelect={(path) => void loadFile(path)} selectedPath={selectedPath} />
          </div>
        )}
        <div className="changes-panel">
          <div className="section-label">
            <span>
              <GitBranch size={13} /> Changes
            </span>
            <small>{changes.length}</small>
          </div>
          {changes.slice(0, 12).map((change) => (
            <button
              className={selectedPath === change.path ? 'active' : ''}
              key={change.path}
              onClick={() => void loadFile(change.path)}
              type="button"
            >
              <span>{change.path}</span>
              <em data-status={change.status}>{change.status[0]?.toUpperCase()}</em>
            </button>
          ))}
        </div>
      </aside>
      <section className="editor-area">
        <header className="editor-toolbar">
          <div className="file-breadcrumb">
            {selectedPath ? (
              <>
                <span>{currentProject.name}</span>
                <b>/</b>
                <strong>{selectedPath}</strong>
                {selectedChange && <em>{selectedChange.status}</em>}
              </>
            ) : (
              <span>Select a file</span>
            )}
          </div>
          <div>
            {notice && (
              <span className="save-notice">
                <Check size={13} /> {notice}
              </span>
            )}
            <Button
              disabled={!selectedPath || content === savedContent || busy}
              onClick={() => void saveFile()}
              variant="ghost"
            >
              <Save size={14} /> Save
            </Button>
            <Button onClick={() => setTerminalOpen((value) => !value)} variant="ghost">
              <PanelBottom size={14} /> Terminal
            </Button>
          </div>
        </header>
        {selectedPath ? (
          <div className={`editor-frame ${terminalOpen ? 'with-terminal' : ''}`}>
            <Editor
              beforeMount={(monaco) => {
                monaco.editor.defineTheme('tenuis-dark', {
                  base: 'vs-dark',
                  inherit: true,
                  rules: [],
                  colors: {
                    'editor.background': '#11110f',
                    'editor.lineHighlightBackground': '#181815',
                    'editorLineNumber.foreground': '#54544d',
                    'editorLineNumber.activeForeground': '#b9b8ad',
                    'editor.selectionBackground': '#3a4636'
                  }
                })
              }}
              language={languageFor(selectedPath)}
              onChange={(value) => setContent(value ?? '')}
              options={{
                minimap: { enabled: false },
                fontFamily: "'SFMono-Regular', Menlo, monospace",
                fontSize: 13,
                lineHeight: 21,
                padding: { top: 18 },
                renderLineHighlight: 'line',
                scrollBeyondLastLine: false,
                smoothScrolling: true,
                tabSize: 2,
                wordWrap: 'off'
              }}
              theme="tenuis-dark"
              value={content}
            />
          </div>
        ) : (
          <EmptyState
            icon={FileSearch}
            title="Choose a file"
            description="Open a file from the workspace or search for a symbol or phrase."
          />
        )}
        {terminalOpen && (
          <section className="terminal-panel">
            <header>
              <span>
                <TerminalSquare size={14} /> Terminal
              </span>
              {terminalResult && (
                <small className={terminalResult.exitCode === 0 ? 'success' : 'failure'}>
                  exit {terminalResult.exitCode}
                </small>
              )}
            </header>
            <pre>
              {terminalResult
                ? `${terminalResult.stdout}${terminalResult.stderr}`
                : `Ready in ${currentProject.path}`}
            </pre>
            <div className="terminal-input">
              <span>$</span>
              <input
                aria-label="Terminal command"
                onChange={(event) => setCommand(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && void run()}
                placeholder="npm test"
                value={command}
              />
              <button aria-label="Run command" disabled={busy} onClick={() => void run()} type="button">
                <Play size={14} />
              </button>
            </div>
          </section>
        )}
      </section>
    </div>
  )
}
