import {
  Check,
  CheckCircle2,
  ChevronRight,
  FileDiff,
  GitPullRequest,
  LoaderCircle,
  MessageSquarePlus,
  RefreshCw,
  Send,
  X
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FileDiff as FileDiffData, GitChange, ReviewComment } from '../../../shared/types'
import { useApp } from '../app-context'
import { Button, EmptyState, PageHeader } from '../components'

export function ReviewView() {
  const { state, currentProject, currentTask, refresh, reloadTree } = useApp()
  const [changes, setChanges] = useState<GitChange[]>([])
  const [selectedPath, setSelectedPath] = useState<string>()
  const [diff, setDiff] = useState<FileDiffData>()
  const [commentLine, setCommentLine] = useState<number>()
  const [commentBody, setCommentBody] = useState('')
  const [reviewModelId, setReviewModelId] = useState(
    state.settings.reviewModelId === 'same' ? '' : state.settings.reviewModelId
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const loadChanges = useCallback(async () => {
    if (!currentProject) return
    const next = await window.tenuis.workspace.gitChanges(currentProject.path)
    setChanges(next)
    if (!selectedPath && next[0]) setSelectedPath(next[0].path)
  }, [currentProject, selectedPath])

  useEffect(() => {
    void loadChanges()
  }, [loadChanges])

  useEffect(() => {
    if (!currentProject || !selectedPath) return
    void window.tenuis.workspace.diff(currentProject.path, selectedPath).then(setDiff)
  }, [currentProject, selectedPath])

  const comments = useMemo(
    () =>
      state.reviewComments.filter(
        (comment) =>
          (!currentTask || comment.taskId === currentTask.id) &&
          (!selectedPath || comment.filePath === selectedPath)
      ),
    [currentTask, selectedPath, state.reviewComments]
  )
  const openComments = state.reviewComments.filter(
    (comment) => comment.status === 'open' && (!currentTask || comment.taskId === currentTask.id)
  )
  const oldLines = diff?.oldText.split(/\r?\n/) ?? []
  const newLines = diff?.newText.split(/\r?\n/) ?? []
  const maxLines = Math.max(oldLines.length, newLines.length)

  async function saveComment() {
    if (!currentTask || !selectedPath || !commentLine || !commentBody.trim()) return
    const contextStart = Math.max(0, commentLine - 3)
    const context = newLines.slice(contextStart, commentLine + 2).join('\n')
    await window.tenuis.reviews.save({
      taskId: currentTask.id,
      filePath: selectedPath,
      side: 'new',
      startLine: commentLine,
      endLine: commentLine,
      context,
      body: commentBody.trim(),
      status: 'open'
    })
    setCommentBody('')
    setCommentLine(undefined)
    await refresh()
  }

  async function updateComment(commentId: string, status: 'addressed' | 'dismissed') {
    await window.tenuis.reviews.update(commentId, status)
    await refresh()
  }

  async function revise() {
    if (!currentTask || openComments.length === 0) return
    setBusy(true)
    setError(undefined)
    try {
      await window.tenuis.tasks.revise(
        currentTask.id,
        openComments.map((comment) => comment.id),
        reviewModelId || undefined
      )
      await Promise.all([refresh(), reloadTree(), loadChanges()])
      if (selectedPath && currentProject) {
        setDiff(await window.tenuis.workspace.diff(currentProject.path, selectedPath))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  if (!currentProject) {
    return (
      <div className="page">
        <PageHeader title="Review" description="Inspect project changes and attach comments to exact lines." />
        <EmptyState
          icon={GitPullRequest}
          title="No project selected"
          description="Open a project with changes to begin a review."
        />
      </div>
    )
  }

  return (
    <div className="review-layout">
      <aside className="review-files">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">Changes</span>
            <strong>{changes.length} files</strong>
          </div>
          <button aria-label="Refresh changes" onClick={() => void loadChanges()} type="button">
            <RefreshCw size={14} />
          </button>
        </div>
        {changes.map((change) => (
          <button
            className={selectedPath === change.path ? 'active' : ''}
            key={change.path}
            onClick={() => setSelectedPath(change.path)}
            type="button"
          >
            <span className={`change-mark ${change.status}`}>{change.status[0]?.toUpperCase()}</span>
            <span>
              <strong>{change.path.split('/').pop()}</strong>
              <small>{change.path}</small>
            </span>
            <ChevronRight size={14} />
          </button>
        ))}
        {changes.length === 0 && <p className="empty-list-copy">Working tree is clean.</p>}
        <div className="review-summary">
          <span>
            <MessageSquarePlus size={14} /> {openComments.length} open comments
          </span>
          <span>
            <CheckCircle2 size={14} />{' '}
            {state.reviewComments.filter((comment) => comment.status === 'addressed').length} addressed
          </span>
        </div>
      </aside>

      <section className="review-main">
        <PageHeader
          eyebrow={currentTask ? `Task · ${currentTask.title}` : currentProject.name}
          title={selectedPath ?? 'Review changes'}
          description={selectedPath ? 'Select any new line to leave a precise revision comment.' : 'Choose a changed file.'}
          actions={
            openComments.length > 0 && currentTask ? (
              <>
                <select
                  aria-label="Revision model"
                  className="header-select"
                  onChange={(event) => setReviewModelId(event.target.value)}
                  value={reviewModelId}
                >
                  <option value="">Same model</option>
                  {state.models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                </select>
                <Button disabled={busy} onClick={() => void revise()} variant="primary">
                  {busy ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />}
                  Fix {openComments.length} comments
                </Button>
              </>
            ) : undefined
          }
        />
        {error && <div className="page-error">{error}</div>}
        {diff && selectedPath ? (
          <div className="diff-workspace">
            <div className="diff-header-row">
              <span>Before</span>
              <span>After</span>
            </div>
            <div className="split-diff">
              <div className="diff-side old">
                {Array.from({ length: maxLines }, (_, index) => {
                  const line = oldLines[index]
                  const changed = line !== newLines[index]
                  return (
                    <div className={changed ? 'diff-line removed' : 'diff-line'} key={`old-${index}`}>
                      <span>{index + 1}</span>
                      <code>{line ?? ''}</code>
                    </div>
                  )
                })}
              </div>
              <div className="diff-side new">
                {Array.from({ length: maxLines }, (_, index) => {
                  const line = newLines[index]
                  const changed = line !== oldLines[index]
                  const lineComments = comments.filter(
                    (comment) => comment.startLine === index + 1 && comment.side === 'new'
                  )
                  return (
                    <div className="diff-line-group" key={`new-${index}`}>
                      <button
                        className={changed ? 'diff-line added' : 'diff-line'}
                        onClick={() => {
                          setCommentLine(index + 1)
                          setCommentBody('')
                        }}
                        type="button"
                      >
                        <span>{index + 1}</span>
                        <code>{line ?? ''}</code>
                        <MessageSquarePlus className="line-comment-icon" size={13} />
                      </button>
                      {lineComments.map((comment) => (
                        <ReviewCommentCard
                          comment={comment}
                          key={comment.id}
                          onUpdate={updateComment}
                        />
                      ))}
                      {commentLine === index + 1 && (
                        <div className="inline-comment-form">
                          <textarea
                            autoFocus
                            onChange={(event) => setCommentBody(event.target.value)}
                            placeholder="What should change on this line?"
                            rows={2}
                            value={commentBody}
                          />
                          <div>
                            <button onClick={() => setCommentLine(undefined)} type="button">
                              Cancel
                            </button>
                            <Button disabled={!commentBody.trim() || !currentTask} onClick={() => void saveComment()} variant="primary">
                              Add comment
                            </Button>
                          </div>
                          {!currentTask && <small>Select a task before attaching review feedback.</small>}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        ) : (
          <EmptyState
            icon={FileDiff}
            title={changes.length ? 'Select a changed file' : 'No changes to review'}
            description={
              changes.length
                ? 'Choose a file from the change list to inspect its revision.'
                : 'New AI and local edits will appear here as soon as the working tree changes.'
            }
          />
        )}
      </section>
    </div>
  )
}

function ReviewCommentCard({
  comment,
  onUpdate
}: {
  comment: ReviewComment
  onUpdate(commentId: string, status: 'addressed' | 'dismissed'): Promise<void>
}) {
  return (
    <article className={`review-comment ${comment.status}`}>
      <header>
        <span>Line {comment.startLine}</span>
        <time>{new Date(comment.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
      </header>
      <p>{comment.body}</p>
      {comment.status === 'open' && (
        <footer>
          <button onClick={() => void onUpdate(comment.id, 'dismissed')} type="button">
            <X size={13} /> Dismiss
          </button>
          <button onClick={() => void onUpdate(comment.id, 'addressed')} type="button">
            <Check size={13} /> Resolve
          </button>
        </footer>
      )}
    </article>
  )
}
