import { ArrowUp, BookOpen, Check, ChevronDown, CircleAlert, Copy, FileCode2, FolderOpen, GitCompareArrows, ImagePlus, Paperclip, Pencil, Route, Search, Square, SquareTerminal, Wrench, X } from 'lucide-react'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import styled from 'styled-components'
import type { AppSettings, AppState, ChatMessage, ContextAttachment, Project, ProviderCatalogSnapshot, Task } from '../../../shared/types'
import { Badge, Button, IconButton, Mono, Panel, PanelTitle } from './ui'

const Page = styled.main`
  position: relative; min-width: 0; min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr) auto; background: var(--surface);
`
const Feed = styled.div`min-height:0;overflow-y:auto;padding:30px clamp(22px,4vw,56px) 20px;scroll-padding-bottom:20px;@media(max-width:620px){padding:54px 14px 14px;}`
const Conversation = styled.div`width: min(780px, 100%); margin: 0 auto; display: grid; gap: 16px;`
const UserTurn = styled.article`
  justify-self:end;width:min(600px,84%);display:grid;justify-items:end;gap:5px;
`
const UserBubble = styled.div`
  width:100%;padding:15px 17px;border:1px solid var(--line);border-radius:16px;background:var(--surface-hover);color:var(--text);font-size:14px;line-height:1.6;white-space:pre-wrap;
`
const MessageMeta = styled.footer`
  min-height:28px;display:flex;align-items:center;justify-content:flex-end;gap:3px;color:var(--text-tertiary);font-size:12px;
  time{margin-right:3px;font-variant-numeric:tabular-nums;}
`
const MessageAction = styled.button`
  width:26px;height:26px;display:grid;place-items:center;padding:0;border:0;border-radius:7px;background:transparent;color:var(--text-tertiary);
  &:hover{background:var(--surface-hover);color:var(--text);} &:focus-visible{outline:2px solid var(--accent);outline-offset:1px;}
`
const SentAttachments = styled.div`
  max-width:100%;display:flex;justify-content:flex-end;align-items:flex-end;gap:8px;flex-wrap:wrap;
`
const SentImage = styled.button`
  width:84px;height:74px;display:block;overflow:hidden;padding:0;border:1px solid var(--line-strong);border-radius:13px;background:var(--surface-subtle);
  img{width:100%;height:100%;display:block;object-fit:cover;} &:hover{border-color:var(--text-tertiary);}
`
const SentContext = styled.span`
  max-width:240px;padding:7px 9px;overflow:hidden;border:1px solid var(--line);border-radius:10px;background:var(--surface-subtle);color:var(--text-secondary);font-size:12px;text-overflow:ellipsis;white-space:nowrap;
`
const EditBubble = styled.div`
  width:100%;display:grid;gap:9px;
  textarea{width:100%;min-height:82px;resize:vertical;padding:0;border:0;outline:0;background:transparent;color:var(--text);font:inherit;line-height:inherit;}
  >div{display:flex;justify-content:flex-end;gap:6px;}
`
const AgentTurn = styled.div`display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: 12px;`
const Avatar = styled.span`width: 30px; height: 30px; display: grid; place-items: center; border: 1px solid var(--line-strong); border-radius: 9px; background: var(--surface); font-size: 13px; font-weight: 700;`
const AgentBody = styled.div`
  min-width: 0; line-height: 1.66;
  header { display: flex; align-items: baseline; gap: 7px; margin: 1px 0 9px; }
  header strong { font-size: 14px; } header small { color: var(--text-tertiary); font-size: 12px; }
`
const FinalAnswer = styled.article`min-width:0;display:grid;gap:10px;line-height:1.62;`
const Markdown = styled.div`
  color:var(--text);font-size:14px;
  p{margin:0 0 12px;white-space:pre-wrap;}p:last-child{margin-bottom:0;}
  ul{margin:0 0 12px;padding-left:22px;}li{margin:5px 0;}
  h2,h3{margin:16px 0 9px;letter-spacing:-.02em;}h2{font-size:17px;}h3{font-size:14px;}
  code{padding:2px 5px;border-radius:6px;background:var(--surface-hover);font-family:var(--mono);font-size:.92em;}
  pre{margin:12px 0;overflow:auto;padding:13px;border:1px solid var(--line);border-radius:10px;background:var(--surface-subtle);}
  pre code{padding:0;background:transparent;white-space:pre;}
`
const AssistantMeta = styled(MessageMeta)`justify-content:flex-start;`
const Progress = styled.div`margin: 16px 0 0 8px; padding-left: 15px; border-left: 1px solid var(--line); display: grid; gap: 10px;`
const ProgressRow = styled.div`
  display: grid; grid-template-columns: 15px minmax(0, 1fr) auto; align-items: center; gap: 8px; min-height: 28px; color: var(--text-secondary); font-size: 13px;
  > time { color: var(--text-tertiary); font-size: 12px; }
`
const Activity = styled.details<{ $completed?: boolean }>`
  margin-top:${({$completed})=>$completed?'0':'13px'};border:${({$completed})=>$completed?'0':'1px solid var(--line)'};border-radius:${({$completed})=>$completed?'0':'11px'};overflow:hidden;
  summary { min-height: 40px; display: flex; align-items: center; gap: 8px; padding: 0 12px; cursor: pointer; color: var(--text-secondary); list-style: none; }
  ${({$completed})=>$completed?'summary{min-height:34px;padding:0 2px;}':''}
  summary::-webkit-details-marker { display: none; }
  summary span { flex: 1; }
  > div { border-top: 1px solid var(--line); }
  ${({$completed})=>$completed?'>div{border-top:0;}':''}
`
const EventRow = styled.div`
  min-height:36px;display:grid;grid-template-columns:16px minmax(0,1fr) minmax(0,42%);align-items:center;gap:8px;padding:0 8px;border:0;color:var(--text-secondary);font-size:13px;
  small { overflow:hidden;color: var(--text-tertiary);font-size:12px;text-overflow:ellipsis;white-space:nowrap; }
`
const ChangeCard = styled(Panel)`margin-top:2px;>header>span{color:var(--text);font-weight:700;}`
const ChangeRow = styled.button`
  width:100%;height:34px;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px;padding:0 12px;border:0;background:transparent;color:var(--text-secondary);text-align:left;
  &:hover { background: var(--surface-hover); color: var(--text); }
`
const Validation = styled.div`display: flex; flex-wrap: wrap; gap: 16px; margin-top: 12px; color: var(--text-tertiary); font-size: 12px; span { display: inline-flex; align-items: center; gap: 5px; }`
const Lightbox = styled.div`
  position:fixed;z-index:100;inset:0;display:grid;place-items:center;padding:34px;background:rgba(0,0,0,.78);backdrop-filter:blur(6px);
  img{max-width:min(1200px,94vw);max-height:88vh;border-radius:14px;box-shadow:0 24px 80px rgba(0,0,0,.5);}
  button{position:absolute;top:20px;right:20px;width:34px;height:34px;display:grid;place-items:center;border:0;border-radius:50%;background:rgba(255,255,255,.12);color:white;}
`

const ComposerWrap = styled.div<{ $embedded?: boolean }>`
  min-width:0;padding:${({$embedded})=>$embedded?'0':'10px clamp(22px, 5vw, 62px) 16px'};border-top:${({$embedded})=>$embedded?'0':'1px solid var(--line-strong)'};background:var(--surface);
  @media(max-width:620px){padding:${({$embedded})=>$embedded?'0':'8px 10px 10px'};}
`
const Composer = styled.div<{ $dragging?: boolean }>`
  container-type:inline-size;width:min(820px,100%);min-height:0;margin:0 auto;display:grid;grid-template-rows:auto auto;overflow:visible;border:1px solid ${({$dragging})=>$dragging?'var(--accent)':'var(--line-strong)'};border-radius:10px;background:var(--surface-subtle);box-shadow:none;
  textarea { min-height:42px;max-height:220px;resize:none;overflow-y:auto;padding:10px 14px 4px;border:0;outline:0;background:transparent;color:var(--text);font-size:14px;line-height:1.5; }
  textarea::placeholder { color: var(--text-tertiary); }
  @media(max-width:620px){min-height:0;grid-template-rows:minmax(40px,auto) auto auto;textarea{min-height:40px;padding:10px 12px 2px;} &:has(textarea:placeholder-shown):not(:focus-within) textarea{height:40px!important;min-height:40px;}}
`
const ComposerBar = styled.div`
  position:relative;display:flex;align-items:center;gap:3px;padding:0 9px 8px;min-width:0;
  >.spacer{flex:1;min-width:2px;}
  @media(max-width:620px){display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto auto auto;grid-template-rows:34px 34px;gap:1px;padding:0 7px 5px;>.spacer{display:none;}>:nth-child(1){grid-column:1;grid-row:1;}>:nth-child(2){grid-column:2;grid-row:1;}>:nth-child(3){grid-column:3/6;grid-row:1;}>:nth-child(5){grid-column:1;grid-row:2;justify-self:start;}>:nth-child(6){grid-column:2;grid-row:2;justify-self:start;}>:nth-child(7){grid-column:3;grid-row:2;}>:last-child{grid-column:5;grid-row:2;}}
`
const SendButton = styled(IconButton)<{ $ready?: boolean }>`
  width:31px;height:31px;border-radius:50%;background:${({$ready})=>$ready?'var(--text)':'var(--surface-hover)'};color:${({$ready})=>$ready?'var(--surface)':'var(--text-tertiary)'};
  &:hover{background:${({$ready})=>$ready?'var(--text-secondary)':'var(--surface-hover)'};color:${({$ready})=>$ready?'var(--surface)':'var(--text-tertiary)'};}
`
const Attachments = styled.div`display:flex;flex-wrap:wrap;gap:7px;padding:2px 12px 8px;`
const ImageAttachment = styled.figure`
  position:relative;width:44px;height:44px;margin:0;overflow:hidden;border:1px solid var(--line-strong);border-radius:8px;background:var(--surface-subtle);
  img{width:100%;height:100%;display:block;object-fit:cover;}
  button{position:absolute;top:3px;right:3px;width:19px;height:19px;display:grid;place-items:center;padding:0;border:0;border-radius:50%;background:rgba(12,14,17,.78);color:white;box-shadow:0 1px 5px rgba(0,0,0,.25);}
  button:hover{background:var(--negative);}
`
const ContextAttachmentChip = styled(Badge)`
  max-width:240px;button{display:grid;place-items:center;padding:0;border:0;background:transparent;color:inherit;}span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
`
const MenuAnchor = styled.div`
  position:relative;min-width:0;display:flex;align-items:center;
`
const ControlButton = styled.button<{ $truncate?: boolean }>`
  min-width:0;height:36px;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 9px;border:0;border-radius:7px;background:transparent;color:var(--text-secondary);font-size:13px;white-space:nowrap;
  ${({$truncate})=>$truncate?'max-width:180px;overflow:hidden;text-overflow:ellipsis;':''}
  &:hover,&[aria-expanded='true']{background:var(--surface-hover);color:var(--text);}
  >span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  @container(max-width:470px){max-width:112px;padding:0 6px;}
`
const Popover = styled.div<{ $align?: 'left' | 'right'; $width?: number }>`
  position:absolute;z-index:20;${({$align})=>$align==='right'?'right:0;':'left:0;'}bottom:38px;width:min(${({$width=280})=>$width}px,calc(100vw - 48px));max-height:min(350px,calc(100vh - 110px));overflow-y:auto;padding:5px;border:1px solid var(--line-strong);border-radius:12px;background:var(--surface);box-shadow:var(--shadow-float);
  button { width: 100%; min-height: 42px; display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; gap: 8px; padding: 6px 9px; border: 0; border-radius: 8px; background: transparent; text-align: left; }
  button:hover, button[data-active='true'] { background: var(--surface-hover); }
  strong, small { display: block; } strong { font-size: 13px; } small { margin-top: 3px; color: var(--text-tertiary); font-size: 12px; }
`
const HiddenFileInput = styled.input`position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;`
const ContextRing=styled.button`position:relative;width:34px;height:34px;display:grid;place-items:center;padding:0;border:0;border-radius:7px;background:transparent;color:var(--text-secondary);font:11px var(--mono);>svg{position:absolute;inset:4px;transform:rotate(-90deg)}span{position:relative;display:grid;place-items:center;}span svg{position:static;transform:none;}&:hover,&:focus-visible{background:var(--surface-hover);color:var(--text);}`

const Welcome = styled.div`min-height:100%;display:grid;place-items:center;padding:clamp(34px,7vh,74px) clamp(20px,5vw,48px);`
const WelcomeInner = styled.div`
  width:min(760px,100%);text-align:center;
  small { color: var(--text-tertiary); font-size:12px; }
  h2{margin:10px 0 8px;font-size:clamp(28px,3.2vw,38px);letter-spacing:-.05em;line-height:1.08;}
  >p{max-width:590px;margin:0 auto 28px;color:var(--text-secondary);font-size:14px;line-height:1.55;}
`
const Suggestions = styled.div`display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:9px;margin-top:14px;`
const Suggestion = styled.button`
  min-height:72px;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:var(--surface);color:var(--text-secondary);text-align:left;line-height:1.35;
  &:hover{background:var(--surface-hover);color:var(--text);border-color:var(--line-strong);}
  strong{display:block;margin-bottom:4px;color:var(--text);font-size:13px;}small{display:block;color:var(--text-tertiary);font-size:12px;line-height:1.4;}
`

function duration(task: Task, now = Date.now()) {
  const active = task.status === 'running' || task.status === 'awaiting-approval'
  const ms = Math.max(0, (active ? now : Date.parse(task.updatedAt)) - Date.parse(task.createdAt))
  const minutes = Math.floor(ms / 60_000)
  return minutes ? `${minutes}m ${Math.floor(ms % 60_000 / 1000)}s` : `${Math.max(1, Math.floor(ms / 1000))}s`
}

function messageTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date)
}

function briefDetail(value?: string) {
  if (!value) return ''
  const line = value.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/).find(Boolean)?.trim() ?? ''
  return line.length > 96 ? `${line.slice(0, 93)}…` : line
}

function inlineContent(value: string): ReactNode[] {
  return value.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/u).filter(Boolean).map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    return part
  })
}

function markdownBlocks(content: string): ReactNode[] {
  const lines = content.replaceAll('\r\n', '\n').split('\n')
  const blocks: ReactNode[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (!line.trim()) { index += 1; continue }
    if (line.startsWith('```')) {
      const language = line.slice(3).trim()
      const code: string[] = []
      index += 1
      while (index < lines.length && !(lines[index] ?? '').startsWith('```')) {
        code.push(lines[index] ?? '')
        index += 1
      }
      if (index < lines.length) index += 1
      blocks.push(<pre data-language={language || undefined} key={`code-${index}`}><code>{code.join('\n')}</code></pre>)
      continue
    }
    const heading = /^(#{2,3})\s+(.+)$/u.exec(line)
    if (heading) {
      const children = inlineContent(heading[2]!)
      blocks.push(heading[1]?.length === 2 ? <h2 key={`heading-${index}`}>{children}</h2> : <h3 key={`heading-${index}`}>{children}</h3>)
      index += 1
      continue
    }
    if (/^\s*[-*]\s+/u.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\s*[-*]\s+/u.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*[-*]\s+/u, ''))
        index += 1
      }
      blocks.push(<ul key={`list-${index}`}>{items.map((item, itemIndex) => <li key={itemIndex}>{inlineContent(item)}</li>)}</ul>)
      continue
    }
    const paragraph: string[] = [line]
    index += 1
    while (index < lines.length && (lines[index] ?? '').trim() && !/^(?:```|#{2,3}\s+|\s*[-*]\s+)/u.test(lines[index] ?? '')) {
      paragraph.push(lines[index] ?? '')
      index += 1
    }
    blocks.push(<p key={`paragraph-${index}`}>{inlineContent(paragraph.join('\n'))}</p>)
  }
  return blocks
}

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    const input = document.createElement('textarea')
    input.value = value
    input.style.position = 'fixed'
    input.style.opacity = '0'
    document.body.append(input)
    input.select()
    document.execCommand('copy')
    input.remove()
  }
}

function eventIcon(type: Task['events'][number]['type'], title: string) {
  const lower = title.toLowerCase()
  if (type === 'error') return <CircleAlert size={13}/>
  if (type === 'validation') return <SquareTerminal size={13}/>
  if (type === 'approval') return <GitCompareArrows size={13}/>
  if (type === 'file') return <BookOpen size={13}/>
  if (type === 'route') return <Route size={13}/>
  if (type === 'tool' && (lower.includes('search') || lower.includes('symbol'))) return <Search size={13}/>
  if (type === 'completed') return <Check size={13}/>
  return <Wrench size={13}/>
}

function statusLabel(status: Task['status']) {
  if (status === 'awaiting-approval') return 'review ready'
  if (status === 'running') return 'working'
  if (status === 'completed') return 'completed'
  if (status === 'failed') return 'failed'
  if (status === 'cancelled') return 'stopped'
  return status
}

function MessageAttachments({ attachments, onOpenImage }: { attachments?: readonly ContextAttachment[]; onOpenImage(attachment: ContextAttachment): void }) {
  if (!attachments?.length) return null
  return <SentAttachments>{attachments.map((attachment) => attachment.kind === 'image'
    ? <SentImage aria-label={`${attachment.title} 열기`} key={attachment.id} onClick={() => onOpenImage(attachment)} type="button"><img alt={attachment.title} src={attachment.content}/></SentImage>
    : <SentContext key={attachment.id} title={attachment.title}>{attachment.title}</SentContext>)}</SentAttachments>
}

function UserMessage({ message, canEdit, copied, onCopy, onEdit, onOpenImage }: {
  message: ChatMessage; canEdit: boolean; copied: boolean
  onCopy(message: ChatMessage): void; onEdit(messageId: string, content: string): Promise<void>; onOpenImage(attachment: ContextAttachment): void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (!editing) setDraft(message.content) }, [editing, message.content])
  const save = async () => {
    const content = draft.trim()
    if (!content || content === message.content) { setEditing(false); return }
    setSaving(true)
    try { await onEdit(message.id, content); setEditing(false) } finally { setSaving(false) }
  }
  return <UserTurn aria-label="사용자 메시지">
    <MessageAttachments attachments={message.attachments} onOpenImage={onOpenImage}/>
    <UserBubble>{editing ? <EditBubble>
      <textarea aria-label="메시지 수정" autoFocus disabled={saving} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setEditing(false); if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save() } }} value={draft}/>
      <div><Button $compact disabled={saving} onClick={() => setEditing(false)}>Cancel</Button><Button $compact $kind="primary" disabled={saving || !draft.trim()} onClick={() => void save()}>{saving ? 'Saving…' : 'Save & rerun'}</Button></div>
    </EditBubble> : message.content}</UserBubble>
    {!editing && <MessageMeta><time dateTime={message.editedAt ?? message.createdAt}>{messageTime(message.createdAt)}{message.editedAt ? ' · 수정됨' : ''}</time>{canEdit && <MessageAction aria-label="메시지 수정" onClick={() => setEditing(true)} title="수정하여 다시 실행"><Pencil size={14}/></MessageAction>}<MessageAction aria-label={copied ? '메시지 복사됨' : '메시지 복사'} onClick={() => onCopy(message)} title="메시지 복사">{copied ? <Check size={14}/> : <Copy size={14}/>}</MessageAction></MessageMeta>}
  </UserTurn>
}

function AssistantMessage({ message, copied, onCopy }: { message: ChatMessage; copied: boolean; onCopy(message: ChatMessage): void }) {
  return <FinalAnswer aria-label="최종 응답"><Markdown>{markdownBlocks(message.content)}</Markdown><AssistantMeta><time dateTime={message.createdAt}>{messageTime(message.createdAt)}</time><MessageAction aria-label={copied ? '응답 복사됨' : '응답 복사'} onClick={() => onCopy(message)} title="응답 복사">{copied ? <Check size={14}/> : <Copy size={14}/>}</MessageAction></AssistantMeta></FinalAnswer>
}

function WorkActivity({ task, now, completed = false }: { task: Task; now: number; completed?: boolean }) {
  const meaningful=task.events.filter((item,index,events)=>['tool','file','validation','approval','error'].includes(item.type)&&events.findIndex(candidate=>candidate.type===item.type&&candidate.title===item.title&&candidate.detail===item.detail)===index)
  if(!meaningful.length)return null
  return <Activity $completed={completed}><summary><Wrench size={14}/><span>{duration(task, now)} 동안 작업{completed ? '' : ' 중'}</span><ChevronDown size={13}/></summary><div>{meaningful.map((item) => <EventRow key={item.id}><span style={{ color: item.type === 'error' ? 'var(--negative)' : 'var(--text-tertiary)' }}>{eventIcon(item.type,item.title)}</span><span>{item.title}</span><small title={item.detail}>{briefDetail(item.detail) || item.createdAt.slice(11,16)}</small></EventRow>)}</div></Activity>
}

function fileDelta(diff:string|undefined,path:string){if(!diff)return{add:0,remove:0};const marker=`--- a/${path}`;const start=diff.indexOf(marker);const next=start<0?-1:diff.indexOf('\n--- a/',start+marker.length);const part=start<0?'':diff.slice(start,next<0?undefined:next);return{add:part.split('\n').filter(line=>line.startsWith('+')&&!line.startsWith('+++')).length,remove:part.split('\n').filter(line=>line.startsWith('-')&&!line.startsWith('---')).length}}
function ChangedFilesSummary({task,onOpen,onReview,onReject}:{task:Task;onOpen(path:string):void;onReview():void;onReject():void}){
  const[expanded,setExpanded]=useState(false);if(!task.changedFiles.length)return null;const pending=task.status==='awaiting-approval';const visible=expanded?task.changedFiles:task.changedFiles.slice(0,3);const total=task.changedFiles.map(path=>fileDelta(task.pendingDiff,path)).reduce((sum,item)=>({add:sum.add+item.add,remove:sum.remove+item.remove}),{add:0,remove:0})
  return <ChangeCard data-region="changed-files-summary"><PanelTitle><span style={{display:'flex',alignItems:'center',gap:7}}><FileCode2 size={14}/>파일 {task.changedFiles.length}개를 편집했습니다</span><small><b style={{color:'var(--positive)'}}>+{total.add}</b> <b style={{color:'var(--negative)'}}>−{total.remove}</b></small></PanelTitle>{visible.map(path=>{const delta=fileDelta(task.pendingDiff,path);return <ChangeRow key={path} onClick={()=>onOpen(path)}><Mono>{path}</Mono><span aria-label={`${delta.add} additions, ${delta.remove} deletions`} style={{color:'var(--text-tertiary)'}}><b style={{color:'var(--positive)'}}>+{delta.add}</b> <b style={{color:'var(--negative)'}}>−{delta.remove}</b></span></ChangeRow>})}{task.changedFiles.length>3&&<button aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)} style={{margin:6,border:0,background:'transparent',color:'var(--text-secondary)'}}>{expanded?'접기':`${task.changedFiles.length-3}개 더 보기`}</button>}<div style={{padding:7,display:'flex',justifyContent:'flex-end',gap:6}}>{pending&&<Button $compact $kind="danger" onClick={onReject}>되돌리기</Button>}<Button $compact onClick={onReview}>검토</Button></div></ChangeCard>
}

const REVIEW_MODES: Array<{ value: AppSettings['planningMode']; label: string; detail: string }> = [
  { value: 'direct', label: '바로 실행', detail: '안전한 변경은 멈추지 않고 적용' },
  { value: 'show', label: '먼저 검토', detail: '쓰기 전에 변경 내용을 표시' },
  { value: 'approve', label: '변경 승인', detail: '중요 변경 전에 확인' },
  { value: 'approve-write', label: '쓰기마다 승인', detail: '각 쓰기 작업 전에 확인' },
]

const MAX_IMAGES = 4
const MAX_IMAGE_DATA_URL = 60_000

async function compactImage(file: File, index: number): Promise<ContextAttachment> {
  if (!file.type.startsWith('image/')) throw new Error(`${file.name || 'Selected file'} is not an image.`)
  if (file.size > 24 * 1024 * 1024) throw new Error(`${file.name || 'Image'} is larger than 24 MB.`)
  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error(`${file.name || 'Image'} could not be read.`))
    reader.onerror = () => reject(new Error(`${file.name || 'Image'} could not be read.`))
    reader.readAsDataURL(file)
  })
  const image = new Image()
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error(`${file.name || 'Image'} took too long to decode.`)), 5_000)
      image.onload = () => { window.clearTimeout(timeout); resolve() }
      image.onerror = () => { window.clearTimeout(timeout); reject(new Error(`${file.name || 'Image'} could not be decoded.`)) }
      image.src = source
    })
    let scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    const qualities = [.82, .7, .58, .48, .4, .34, .29, .25]
    let content = ''
    for (let attempt = 0; attempt < qualities.length; attempt += 1) {
      if (attempt > 0 && attempt % 2 === 0) scale *= .82
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = canvas.getContext('2d', { alpha: false })
      if (!context) throw new Error('Image processing is unavailable.')
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      content = canvas.toDataURL('image/webp', qualities[attempt])
      if (content.length <= MAX_IMAGE_DATA_URL) break
    }
    if (!content || content.length > MAX_IMAGE_DATA_URL) throw new Error(`${file.name || 'Image'} could not be reduced to the safe attachment size.`)
    return {
      id: `image_${crypto.randomUUID().replaceAll('-', '')}`,
      kind: 'image',
      title: file.name && file.name !== 'image.png' ? file.name.slice(0, 120) : `Pasted image ${index + 1}`,
      content,
    }
  } finally {
    image.src = ''
  }
}

function ComposerBox({ state, catalog, project, task, value, attachments, busy, runtimeReady, reasoningEffort, onReasoningEffort, onValue, onAttachments, onSubmit, onCancel, onSaveSettings, onOpenBrowser, onOpenCode, onOpenContext, onError }: {
  state: AppState; catalog?: ProviderCatalogSnapshot; project?: Project; task?: Task; value: string; attachments: ContextAttachment[]; busy: boolean; runtimeReady: boolean
  reasoningEffort:'low'|'medium'|'high';onReasoningEffort(value:'low'|'medium'|'high'):void;onValue(value: string): void; onAttachments(value: ContextAttachment[]): void; onSubmit(): void; onCancel(): void; onSaveSettings(settings: AppSettings): void; onOpenBrowser(): void; onOpenCode(): void; onOpenContext(): void; onError(message?: string): void
}) {
  const [menu, setMenu] = useState<'add' | 'model' | 'review' | undefined>()
  const [dragging, setDragging] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const connectedKinds = new Set(catalog?.providers.filter(provider => provider.configured).map(provider => provider.id) ?? [])
  const availableModels = state.models.filter((model) => {
    const provider = state.providers.find(item => item.id === model.providerId)
    return state.accounts.some(account => account.enabled && account.providerId === model.providerId) || Boolean(provider && connectedKinds.has(provider.kind))
  })
  const selected = availableModels.find((model) => model.id === state.settings.defaultModelId)
  const contextTotal=undefined;const contextUsed=undefined;const contextPercent=undefined
  const reviewMode = REVIEW_MODES.find((mode) => mode.value === state.settings.planningMode) ?? REVIEW_MODES[1]!
  const imageCount = attachments.filter((attachment) => attachment.kind === 'image').length
  const canSend = Boolean(runtimeReady && (value.trim() || attachments.length > 0))
  const focusEditor = useCallback(() => requestAnimationFrame(() => editorRef.current?.focus()), [])
  const closeMenu = useCallback((returnFocus = false) => {
    setMenu(undefined)
    if (returnFocus) focusEditor()
  }, [focusEditor])
  const addImages = useCallback(async (files: readonly File[]) => {
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (images.length === 0) return
    const room = MAX_IMAGES - imageCount
    if (room <= 0) { onError(`You can attach up to ${MAX_IMAGES} images.`); return }
    if (images.length > room) onError(`Only the first ${room} image${room === 1 ? '' : 's'} fit in this request.`)
    try {
      const compacted = await Promise.all(images.slice(0, room).map((file, index) => compactImage(file, imageCount + index)))
      onAttachments([...attachments, ...compacted])
      if (images.length <= room) onError(undefined)
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [attachments, imageCount, onAttachments, onError])

  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    editor.style.height = '0px'
    editor.style.height = `${Math.min(220, Math.max(56, editor.scrollHeight))}px`
  }, [value])
  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    const paste = (event: ClipboardEvent) => {
      const images = Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null)
      if (images.length > 0) void addImages(images)
    }
    editor.addEventListener('paste', paste)
    return () => editor.removeEventListener('paste', paste)
  }, [addImages])
  useEffect(() => {
    if (!menu) return
    const pointer = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element) || !target.closest('[data-composer-menu]')) setMenu(undefined)
    }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); closeMenu(true) } }
    const blur = () => setMenu(undefined)
    document.addEventListener('pointerdown', pointer, true)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', blur)
    return () => { document.removeEventListener('pointerdown', pointer, true); window.removeEventListener('keydown', key); window.removeEventListener('blur', blur) }
  }, [closeMenu, menu])

  return <ComposerWrap $embedded={!task}>
    <Composer $dragging={dragging} aria-label="작업 요청 작성기" onDragEnter={(event) => { if ([...event.dataTransfer.items].some((item) => item.type.startsWith('image/'))) setDragging(true) }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }} onDragOver={(event) => { if ([...event.dataTransfer.items].some((item) => item.type.startsWith('image/'))) event.preventDefault() }} onDrop={(event) => { event.preventDefault(); setDragging(false); void addImages([...event.dataTransfer.files]) }}>
      {!!attachments.length && <Attachments>{attachments.map((item) => item.kind === 'image' ? <ImageAttachment key={item.id}><img alt={item.title} src={item.content}/><button aria-label={`${item.title} 제거`} onClick={() => onAttachments(attachments.filter((candidate) => candidate.id !== item.id))} type="button"><X size={12}/></button></ImageAttachment> : <ContextAttachmentChip $tone="blue" key={item.id}><span>{item.title}</span><button aria-label={`${item.title} 제거`} onClick={() => onAttachments(attachments.filter((candidate) => candidate.id !== item.id))} type="button"><X size={11}/></button></ContextAttachmentChip>)}</Attachments>}
      <textarea ref={editorRef} aria-label="작업 요청" onChange={(event) => onValue(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); closeMenu(); onSubmit() } }} placeholder={project ? task?.status === 'running' || task?.status === 'awaiting-approval' ? '현재 작업이 끝난 뒤 실행할 내용을 입력하세요…' : '기능, 버그, 리팩터링 또는 디자인 작업을 입력하세요…' : '무엇이든 물어보세요…'} value={value} />
      <HiddenFileInput ref={fileInputRef} accept="image/jpeg,image/png,image/webp,image/gif" aria-label="이미지 선택" multiple onChange={(event) => { const input = event.currentTarget; const files = Array.from(input.files ?? []); void addImages(files).finally(() => { input.value = '' }) }} type="file" />
      <ComposerBar>
        <MenuAnchor data-composer-menu><ControlButton $truncate aria-expanded={menu === 'model'} aria-haspopup="menu" aria-label="모델 선택" onClick={() => setMenu(menu === 'model' ? undefined : 'model')}><span>{selected?.name ?? 'Auto'}</span><ChevronDown size={12}/></ControlButton>{menu === 'model' && <Popover $width={310} aria-label="모델 메뉴" role="menu"><button data-active={state.settings.defaultModelId === 'auto'} onClick={() => { onSaveSettings({ ...state.settings, defaultModelId: 'auto' }); closeMenu(true) }} role="menuitemradio" aria-checked={state.settings.defaultModelId === 'auto'}><span><strong>Auto</strong><small>현재 연결에서 자동으로 선택</small></span>{state.settings.defaultModelId === 'auto' && <Check size={14}/>}</button>{availableModels.filter((model) => model.enabled).map((model) => <button aria-checked={model.id === state.settings.defaultModelId} data-active={model.id === state.settings.defaultModelId} key={model.id} onClick={() => { onSaveSettings({ ...state.settings, defaultModelId: model.id }); closeMenu(true) }} role="menuitemradio"><span><strong>{model.name}</strong><small>{state.providers.find((provider) => provider.id === model.providerId)?.name ?? model.remoteId} · 컨텍스트 {Math.round(model.contextWindow / 1000)}K{model.supportsImages ? ' · 이미지' : ''}</small></span>{model.id === state.settings.defaultModelId && <Check size={14}/>}</button>)}</Popover>}</MenuAnchor>
        <MenuAnchor data-composer-menu><ControlButton aria-expanded={menu === 'review'} aria-haspopup="menu" aria-label="검토 모드" onClick={() => setMenu(menu === 'review' ? undefined : 'review')}><span>{reviewMode.label}</span><ChevronDown size={12}/></ControlButton>{menu === 'review' && <Popover $width={250} aria-label="검토 모드 메뉴" role="menu">{REVIEW_MODES.map((mode) => <button aria-checked={mode.value === state.settings.planningMode} data-active={mode.value === state.settings.planningMode} key={mode.value} onClick={() => { onSaveSettings({ ...state.settings, planningMode: mode.value }); closeMenu(true) }} role="menuitemradio"><span><strong>{mode.label}</strong><small>{mode.detail}</small></span>{mode.value === state.settings.planningMode && <Check size={14}/>}</button>)}</Popover>}</MenuAnchor>
        <label style={{display:'inline-flex',alignItems:'center',gap:5,color:'var(--text-secondary)',fontSize:11}}>노력 수준<select aria-label="노력 수준" data-action="select-effort" data-thread-id={task?.id??'draft'} data-effort={reasoningEffort} onChange={event=>onReasoningEffort(event.target.value as typeof reasoningEffort)} style={{height:32,border:0,background:'transparent'}} value={reasoningEffort}><option value="low">낮음</option><option value="medium">중간</option><option value="high">높음</option></select></label>
        <span className="spacer" />
        <ContextRing aria-label={contextPercent===undefined?'이 모델의 컨텍스트 사용량을 확인할 수 없습니다.':`컨텍스트 ${contextUsed}/${contextTotal} · ${contextPercent}%`} data-action="inspect-context-budget" data-task-id={task?.id} onClick={onOpenContext}><svg aria-hidden="true" viewBox="0 0 32 32"><circle cx="16" cy="16" fill="none" r="13" stroke="var(--line)" strokeWidth="2"/><circle cx="16" cy="16" fill="none" r="13" pathLength="100" stroke="var(--text-secondary)" strokeDasharray={`${contextPercent??0} 100`} strokeLinecap="round" strokeWidth="2"/></svg><span>{contextPercent===undefined?<BookOpen aria-hidden="true" size={14}/>:contextPercent}</span></ContextRing>
        <MenuAnchor data-composer-menu><IconButton aria-expanded={menu === 'add'} aria-haspopup="menu" aria-label="컨텍스트 첨부" onClick={() => setMenu(menu === 'add' ? undefined : 'add')}><Paperclip size={15} /></IconButton>{menu === 'add' && <Popover $align="right" aria-label="컨텍스트 첨부 메뉴" role="menu"><button onClick={() => { fileInputRef.current?.click(); closeMenu() }} role="menuitem"><span><strong>이미지</strong><small>이미지를 선택하거나 메시지에 붙여넣기</small></span><ImagePlus size={15}/></button><button onClick={() => { onOpenBrowser(); closeMenu() }} role="menuitem"><span><strong>브라우저 관찰</strong><small>현재 페이지를 컨텍스트로 첨부</small></span><Paperclip size={15} /></button><button onClick={() => { onOpenCode(); closeMenu() }} role="menuitem"><span><strong>파일 또는 선택 영역</strong><small>Code에서 첨부할 줄 선택</small></span><FileCode2 size={15} /></button></Popover>}</MenuAnchor>
        {!runtimeReady&&<Badge $tone="amber">오프라인</Badge>}
        <SendButton $active={busy} $ready={busy||canSend} aria-label={busy ? '작업 중지' : '요청 전송'} disabled={!busy && !canSend} onClick={busy ? onCancel : () => { closeMenu(); onSubmit() }}>{busy ? <Square fill="currentColor" size={12} /> : <ArrowUp size={16} />}</SendButton>
      </ComposerBar>
    </Composer>
  </ComposerWrap>
}

export function AgentView(props: {
  state: AppState; catalog?: ProviderCatalogSnapshot; project?: Project; task?: Task; prompt: string; attachments: ContextAttachment[]; busy: boolean; runtimeReady: boolean
  onPrompt(value: string): void; onAttachments(value: ContextAttachment[]): void; onSubmit(): void; onCancel(): void; onSaveSettings(settings: AppSettings): void
  onOpenProject(): void; onOpenBrowser(): void; onOpenCode(): void; onOpenContext(): void; onInspectChanges(): void; onOpenFile(path: string): void; onError(message?: string): void
  onReject(): void
  onEditMessage(messageId: string, content: string): Promise<void>
  reasoningEffort:'low'|'medium'|'high';onReasoningEffort(value:'low'|'medium'|'high'):void
}) {
  const { state, project, task } = props
  const [copiedId, setCopiedId] = useState<string>()
  const [openImage, setOpenImage] = useState<ContextAttachment>()
  const [now, setNow] = useState(Date.now())
  const visibleMessages = task?.messages.filter((message) => message.role !== 'system') ?? []
  const latestUserMessageId=[...visibleMessages].reverse().find(message=>message.role==='user')?.id
  const active = task?.status === 'running' || task?.status === 'awaiting-approval'
  const checks = task?.events.filter((event) => event.type === 'validation') ?? []
  const progress = task?.events.filter((event) => ['tool', 'file', 'validation', 'approval'].includes(event.type)).slice(-4) ?? []
  const meaningfulEvents=task?.events.filter((item,index,events)=>['tool','file','validation','approval','error'].includes(item.type)&&events.findIndex(candidate=>candidate.type===item.type&&candidate.title===item.title&&candidate.detail===item.detail)===index)??[]
  const timeline=[...visibleMessages.map(message=>({kind:'message' as const,at:message.createdAt,id:message.id,message})),...(active?meaningfulEvents:[]).map(event=>({kind:'event' as const,at:event.createdAt,id:event.id,event}))].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id))
  const finalAssistantId=[...visibleMessages].reverse().find(message=>message.role==='assistant')?.id
  const copy = useCallback(async (message: ChatMessage) => {
    await copyText(message.content)
    setCopiedId(message.id)
    window.setTimeout(() => setCopiedId((current) => current === message.id ? undefined : current), 1_500)
  }, [])
  useEffect(() => {
    if (!active) { setNow(Date.now()); return }
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [active])
  useEffect(() => {
    if (!openImage) return
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpenImage(undefined) }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [openImage])

  const renderMessage = (message: ChatMessage, isCurrent = false) => message.role === 'user'
    ? <UserMessage canEdit={Boolean(isCurrent && task && !active)} copied={copiedId === message.id} key={message.id} message={message} onCopy={(value) => void copy(value)} onEdit={props.onEditMessage} onOpenImage={setOpenImage}/>
    : <AssistantMessage copied={copiedId === message.id} key={message.id} message={message} onCopy={(value) => void copy(value)}/>

  return <Page>
    <Feed data-region="agent-feed">
      {!project && !task ? <Welcome><WelcomeInner><small>일반 채팅</small><h2>무엇을 도와드릴까요?</h2><p>프로젝트와 분리된 대화를 시작하세요. 채팅은 로컬에 보관됩니다.</p><ComposerBox {...props} onValue={props.onPrompt} state={state} task={undefined} value={props.prompt}/><Button onClick={props.onOpenProject}><FolderOpen size={15}/>프로젝트 작업 열기</Button></WelcomeInner></Welcome>
      : !task ? <Welcome><WelcomeInner><small>{project!.name} · {project!.git.branch ?? 'local'}</small><h2>What are we building?</h2><p>Describe the outcome. 3xhaustDesktop will inspect the workspace and keep every material change ready for review.</p><ComposerBox {...props} onValue={props.onPrompt} project={project} state={state} task={undefined} value={props.prompt} /><Suggestions>{[
        {title:'Build a feature',detail:'Add a focused capability',prompt:'Build a focused feature: '},
        {title:'Fix a bug',detail:'Trace and repair a failing flow',prompt:'Fix this failing flow: '},
        {title:'Review changes',detail:'Inspect the current workspace diff',prompt:'Review the current changes and suggest improvements.'}
      ].map(item => <Suggestion key={item.title} onClick={() => props.onPrompt(item.prompt)}><strong>{item.title}</strong><small>{item.detail}</small></Suggestion>)}</Suggestions></WelcomeInner></Welcome>
      : <Conversation data-region="conversation-history" data-task-id={task.id}>
        {timeline.length?timeline.map(item=>item.kind==='message'?<Fragment key={item.id}>{!active&&item.message.id===finalAssistantId&&<WorkActivity completed now={now} task={task}/>} {renderMessage(item.message,item.message.id===latestUserMessageId)}</Fragment>:<EventRow data-event-type={item.event.type} key={item.id}><span>{eventIcon(item.event.type,item.event.title)}</span><span>{item.event.title}</span><small>{briefDetail(item.event.detail)||item.event.createdAt.slice(11,16)}</small></EventRow>):task.prompt ? <UserMessage canEdit={false} copied={false} message={{id:`fallback-${task.id}`,role:'user',content:task.prompt,createdAt:task.createdAt}} onCopy={(value) => void copy(value)} onEdit={props.onEditMessage} onOpenImage={setOpenImage}/> : null}
        {active ? <AgentTurn><Avatar aria-label="3xhaustDesktop assistant">3X</Avatar><AgentBody><header><strong>3xhaustDesktop</strong><small>{state.models.find((model) => model.id === task.modelId)?.name ?? task.modelId} · {statusLabel(task.status)}</small></header><Markdown><p>{task.status === 'running' ? '작업 중: 다음 단계를 확인하고 있습니다.' : '현재 턴의 변경 사항을 검토할 수 있습니다.'}</p></Markdown>
        </AgentBody></AgentTurn> : <>
          {!visibleMessages.some(message=>message.role==='assistant')&&<FinalAnswer><Markdown><p>{task.error ?? (task.status==='cancelled'?'응답이 취소되었습니다. 메시지를 다시 보내 대화를 이어갈 수 있습니다.':'아직 응답이 없습니다. 메시지를 다시 보내 주세요.')}</p></Markdown></FinalAnswer>}
        </>}
        <ChangedFilesSummary onOpen={props.onOpenFile} onReject={props.onReject} onReview={props.onInspectChanges} task={task}/>
      </Conversation>}
    </Feed>
    {task && <ComposerBox {...props} onValue={props.onPrompt} project={project} state={state} task={task} value={props.prompt} />}
    {openImage && <Lightbox aria-label="이미지 미리보기" onClick={() => setOpenImage(undefined)} role="dialog"><button aria-label="이미지 미리보기 닫기" onClick={() => setOpenImage(undefined)}><X size={17}/></button><img alt={openImage.title} onClick={(event) => event.stopPropagation()} src={openImage.content}/></Lightbox>}
  </Page>
}
