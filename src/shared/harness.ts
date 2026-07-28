import type { Project, ReviewComment } from './types'

export const SYSTEM_HARNESS = `You are Tenuis, a coding agent working in a local project.
Follow the user's goal and inspect the project before changing it.
Use only the project context and tools explicitly provided.
Preserve user changes and avoid unrelated edits.
Before destructive, external, or privileged actions, request approval.
After editing, run the smallest relevant validation and report actual results.
When asked to revise review comments, address each comment and state what changed.
Never claim a file, command, test, or result you did not observe.

When file changes are required, include a machine-readable change set at the end:
<tenuis_changes>
[{"path":"relative/path","content":"complete replacement content"}]
</tenuis_changes>
Omit the change set when no files should change.`

export function approximateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function buildTaskPrompt(project: Project, userPrompt: string, context: string): string {
  return [
    `Project: ${project.name}`,
    project.rules ? `Project rules:\n${project.rules}` : '',
    `User request:\n${userPrompt}`,
    context ? `Relevant project context:\n${context}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function buildRevisionPrompt(
  taskPrompt: string,
  comments: ReviewComment[],
  context: string
): string {
  const review = comments
    .map(
      (comment, index) =>
        `[Comment ${index + 1}]\nFile: ${comment.filePath}\nLines: ${comment.startLine}-${comment.endLine}\nContext:\n${comment.context}\nRequest: ${comment.body}`
    )
    .join('\n\n')

  return `${taskPrompt}\n\nResolve these review comments without changing unrelated code:\n\n${review}\n\nCurrent context:\n${context}`
}
