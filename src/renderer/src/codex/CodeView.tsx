import { basicSetup } from 'codemirror'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { autocompletion, completionStatus, type CompletionContext } from '@codemirror/autocomplete'
import { Decoration, EditorView, keymap, lineNumbers, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { oneDark } from '@codemirror/theme-one-dark'
import {
  Check, ChevronDown, ChevronRight, Circle, File, Files, Folder, FolderOpen, GitBranch,
  ArrowUp, GitCommitHorizontal, MessageSquarePlus, PanelBottomClose, PanelBottomOpen, RotateCcw,
  Save, Search, Square, SquareTerminal, X
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import styled from 'styled-components'
import type { AppState, ContextAttachment, FileNode, GitChange, Project, ReviewComment, SearchHit, Task, TerminalRunResult } from '../../../shared/types'
import { Badge, Button, Empty, IconButton, Mono, Panel, PanelTitle } from './ui'
import { readCanonicalStorage } from './legacy-storage'
import { shortcutMatches } from './shortcuts'

type SideMode = 'explorer' | 'search' | 'source'
type Selection = { start: number; end: number; text: string }
type BufferState = { base: string; draft: string }

const Workspace = styled.div<{ $review: boolean; $sideChat: boolean; $sideWidth: number }>`
  position:relative;min-width:0;min-height:0;height:100%;display:grid;
  grid-template-columns:42px ${({$sideWidth})=>$sideWidth}px minmax(0,1fr) ${({$review,$sideChat})=>$review?'320px':$sideChat?'340px':'0'};
  background:var(--surface);overflow:hidden;
  @media(max-width:980px){grid-template-columns:42px 210px minmax(0,1fr) 0;>aside:last-child{display:none;}}
`
const ActivityRail = styled.nav`
  min-height:0;display:flex;flex-direction:column;align-items:center;padding:7px 0;border-right:1px solid var(--line);background:var(--canvas);
  button{position:relative;width:42px;height:40px;display:grid;place-items:center;padding:0;border:0;background:transparent;color:var(--text-tertiary);}
  button:hover,button[aria-current='page']{color:var(--text);}button[aria-current='page']::before{content:'';position:absolute;left:0;top:8px;bottom:8px;width:2px;border-radius:0 2px 2px 0;background:var(--text);}
  .spacer{flex:1;}
`
const Side = styled.aside`position:relative;min-width:0;min-height:0;display:grid;grid-template-rows:36px minmax(0,1fr);border-right:1px solid var(--line);background:var(--surface-subtle);`
const SideHeader = styled.header`
  min-width:0;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 9px 0 12px;color:var(--text-secondary);font-size:12px;font-weight:650;letter-spacing:.04em;
  >span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
`
const SideBody = styled.div`min-height:0;overflow:auto;padding-bottom:10px;`
const SideResize = styled.div`
  position:absolute;z-index:4;top:0;right:-4px;bottom:0;width:8px;cursor:col-resize;touch-action:none;
  &::after{content:'';position:absolute;top:0;bottom:0;left:3px;width:1px;background:transparent;}&:hover::after{background:var(--line-strong);}
`
const NodeButton = styled.button<{ $active?:boolean }>`
  width:100%;height:29px;display:flex;align-items:center;gap:7px;padding:0 8px;border:0;background:${({$active})=>$active?'var(--surface-selected)':'transparent'};color:${({$active})=>$active?'var(--text)':'var(--text-secondary)'};font-size:12.5px;text-align:left;
  &:hover{background:var(--surface-hover);color:var(--text);}span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}small{margin-left:auto;color:var(--text-tertiary);}
`
const SideSearch = styled.div`
  padding:4px 8px 8px;position:sticky;top:0;z-index:2;background:var(--surface-subtle);
  label{height:30px;display:flex;align-items:center;gap:6px;padding:0 8px;border:1px solid var(--line-strong);border-radius:6px;background:var(--surface);color:var(--text-tertiary);}
  input{min-width:0;width:100%;border:0;outline:0;background:transparent;color:var(--text);font-size:13px;}
`
const ResultButton = styled.button`
  width:100%;min-height:48px;display:grid;gap:3px;padding:7px 10px;border:0;border-bottom:1px solid var(--line);background:transparent;color:var(--text-secondary);text-align:left;
  &:hover{background:var(--surface-hover);}strong{overflow:hidden;color:var(--text);font:12px var(--mono);text-overflow:ellipsis;white-space:nowrap;}small{overflow:hidden;color:var(--text-tertiary);font:11px/1.4 var(--mono);text-overflow:ellipsis;white-space:nowrap;}
`
const Editor = styled.section<{ $panel:boolean }>`min-width:0;min-height:0;display:grid;grid-template-rows:32px 36px minmax(0,1fr) ${({$panel})=>$panel?'210px':'0'} 23px;overflow:hidden;`
const Breadcrumbs = styled.div`
  min-width:0;display:flex;align-items:center;gap:4px;padding:0 11px;border-bottom:1px solid var(--line);color:var(--text-secondary);font-size:13px;overflow:hidden;
  span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}b{color:var(--text-secondary);font-weight:500;}
`
const FileTabs = styled.div`display:flex;align-items:stretch;overflow-x:auto;border-bottom:1px solid var(--line);background:var(--surface-subtle);scrollbar-width:none;&::-webkit-scrollbar{display:none;}`
const FileTab = styled.div<{ $active?:boolean }>`
  min-width:118px;max-width:220px;height:36px;display:flex;align-items:center;gap:7px;padding:0 8px 0 10px;border:0;border-right:1px solid var(--line);background:${({$active})=>$active?'var(--surface)':'transparent'};color:${({$active})=>$active?'var(--text)':'var(--text-secondary)'};font-size:12.5px;
  box-shadow:${({$active})=>$active?'inset 0 1px var(--text-tertiary)':'none'};span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}i{width:6px;height:6px;border-radius:50%;background:var(--text-tertiary);}
  cursor:default;&:focus-visible{outline:1px solid var(--focus);outline-offset:-2px;}button{margin-left:auto;}
`
const EditorHost = styled.div`min-width:0;min-height:0;overflow:hidden;background:var(--editor);.cm-editor{height:100%;}.cm-scroller{font-family:var(--mono);font-size:var(--editor-font-size,14px);line-height:1.62;}.cm-focused{outline:none;}.cm-tooltip-autocomplete{border-radius:8px!important;box-shadow:var(--shadow-float);overflow:hidden;}.cm-tooltip-autocomplete>ul>li{min-height:32px;padding:5px 9px!important;}.cm-completionLabel{font-family:var(--mono);font-size:13px;}.cm-completionDetail{color:var(--text-tertiary);}.cm-ghost{opacity:.52;color:var(--text-secondary);font-style:italic;pointer-events:none;}`
const DiffCode = styled.div`min-height:0;overflow:auto;background:var(--editor);font:var(--editor-font-size,14px)/1.65 var(--mono);`
const CodeLine = styled.button<{ $selected?:boolean;$kind?:'add'|'delete'|'plain' }>`
  width:100%;min-width:max-content;min-height:20px;display:grid;grid-template-columns:48px minmax(max-content,1fr);padding:0;border:0;background:${({$selected,$kind})=>$selected?'var(--accent-soft)':$kind==='add'?'var(--positive-soft)':$kind==='delete'?'var(--negative-soft)':'transparent'};color:${({$kind})=>$kind==='add'?'var(--positive)':$kind==='delete'?'var(--negative)':'var(--editor-text)'};text-align:left;
  &:hover{background:var(--surface-hover);}span{padding-right:10px;border-right:1px solid var(--line);color:var(--text-tertiary);text-align:right;user-select:none;}code{padding:0 12px;white-space:pre;}
`
const ContextBar = styled.div`position:absolute;z-index:8;right:18px;bottom:36px;display:flex;align-items:center;gap:6px;padding:5px;border:1px solid var(--line-strong);border-radius:9px;background:var(--surface);box-shadow:var(--shadow-float);`
const EditorArea = styled.div`position:relative;min-width:0;min-height:0;overflow:hidden;`
const BottomPanel = styled.section`min-height:0;display:grid;grid-template-rows:31px minmax(0,1fr);border-top:1px solid var(--line);background:var(--terminal);color:var(--terminal-text);`
const PanelHead = styled.header`display:flex;align-items:center;gap:15px;padding:0 10px;border-bottom:1px solid rgba(255,255,255,.09);font-size:13px;color:#b9bdc4;button{padding:0;border:0;background:transparent;color:inherit;}strong{color:#f1f3f6;font-weight:550;}.spacer{flex:1;}`
const TerminalBody = styled.div`min-height:0;display:grid;grid-template-rows:minmax(0,1fr) 34px;padding:8px 11px;font:var(--editor-font-size,14px)/1.55 var(--mono);`
const TerminalOutput = styled.pre`min-width:0;min-height:0;margin:0;overflow:auto;white-space:pre;color:#c8ccd4;contain:strict;`
const TerminalPrompt = styled.form`display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:7px;color:#7ee787;input{min-width:0;border:0;outline:0;background:transparent;color:#f0f2f5;font:inherit;}small{color:#777d88;}`
const Status = styled.div`height:28px;display:flex;align-items:center;gap:15px;padding:0 10px;border-top:1px solid var(--line);background:var(--terminal);color:var(--terminal-text);font-size:12px;span{display:flex;align-items:center;gap:5px;}.push{margin-left:auto;}`
const ReviewAside = styled.aside`min-width:0;overflow-y:auto;border-left:1px solid var(--line);padding:12px;background:var(--surface-subtle);display:grid;align-content:start;gap:10px;`
const Comment = styled(Panel)`padding:11px;display:grid;gap:8px;p{margin:0;color:var(--text-secondary);font-size:12px;line-height:1.5;}`
const CommentForm = styled.form`display:grid;gap:8px;padding:10px;border:1px solid var(--line-strong);border-radius:9px;background:var(--surface);textarea{min-height:78px;resize:vertical;padding:9px;border:0;outline:0;background:transparent;}`
const QuickOpen = styled.div`position:absolute;z-index:50;inset:0;display:grid;place-items:start center;padding-top:8vh;background:rgba(0,0,0,.2);`
const QuickCard = styled.div`width:min(620px,calc(100% - 48px));overflow:hidden;border:1px solid var(--line-strong);border-radius:10px;background:var(--surface);box-shadow:0 22px 70px rgba(0,0,0,.42);input{width:100%;height:42px;padding:0 13px;border:0;border-bottom:1px solid var(--line);outline:0;background:transparent;color:var(--text);}div{max-height:330px;overflow:auto;}`
const SideChat = styled.aside`min-width:0;min-height:0;display:grid;grid-template-rows:48px minmax(0,1fr) auto;border-left:1px solid var(--line);background:var(--surface-subtle);`
const SideChatHead = styled.header`display:flex;align-items:center;gap:8px;padding:0 12px;border-bottom:1px solid var(--line);strong{font-size:13px;}.spacer{flex:1;}small{color:var(--text-tertiary);}`
const SideChatFeed = styled.div`min-height:0;overflow:auto;padding:14px;display:grid;align-content:start;gap:12px;`
const SideBubble = styled.div<{ $user?:boolean }>`max-width:94%;justify-self:${({$user})=>$user?'end':'start'};padding:${({$user})=>$user?'9px 11px':'0'};border:${({$user})=>$user?'1px solid var(--line)':'0'};border-radius:10px;background:${({$user})=>$user?'var(--surface-hover)':'transparent'};font-size:13px;line-height:1.55;white-space:pre-wrap;`
const SideComposer = styled.form`margin:0 10px 10px;padding:9px;border:1px solid var(--line-strong);border-radius:10px;background:var(--surface);textarea{width:100%;min-height:58px;resize:none;border:0;outline:0;background:transparent;color:var(--text);font:13px/1.5 var(--sans);}footer{display:flex;align-items:center;gap:7px;margin-top:6px;}.spacer{flex:1;}`

function flattenFiles(nodes:FileNode[]):string[]{return nodes.flatMap(node=>node.kind==='file'?[node.path]:flattenFiles(node.children??[]))}
function fileName(path:string){return path.split('/').at(-1)??path}
function languageName(path?:string){const ext=path?.split('.').at(-1)?.toLowerCase();return ({ts:'TypeScript',tsx:'TypeScript React',js:'JavaScript',jsx:'JavaScript React',json:'JSON',html:'HTML',css:'CSS',scss:'SCSS',md:'Markdown',py:'Python',go:'Go',rs:'Rust'} as Record<string,string>)[ext??'']??'Plain Text'}
async function languageExtension(path:string):Promise<Extension>{
  const ext=path.split('.').at(-1)?.toLowerCase()
  if(ext==='ts'||ext==='tsx'){const {javascript}=await import('@codemirror/lang-javascript');return javascript({typescript:true,jsx:ext==='tsx'})}
  if(ext==='js'||ext==='jsx'||ext==='mjs'){const {javascript}=await import('@codemirror/lang-javascript');return javascript({jsx:ext==='jsx'})}
  if(ext==='json'){const {json}=await import('@codemirror/lang-json');return json()}
  if(ext==='html'){const {html}=await import('@codemirror/lang-html');return html()}
  if(ext==='css'||ext==='scss'){const {css}=await import('@codemirror/lang-css');return css()}
  if(ext==='md'){const {markdown}=await import('@codemirror/lang-markdown');return markdown()}
  return []
}
function fileTone(path:string){const ext=path.split('.').at(-1)?.toLowerCase();if(ext==='ts'||ext==='tsx')return '#5fa8ff';if(ext==='js'||ext==='jsx')return '#e5c45b';if(ext==='json')return '#d5b84b';if(ext==='css'||ext==='scss')return '#a67df0';if(ext==='html')return '#e87855';if(ext==='md')return '#8b96a8';return 'var(--text-tertiary)'}
function extractFileDiff(diff:string,file?:string){if(!file)return diff;const marker=`--- a/${file}`;const start=diff.indexOf(marker);if(start<0)return diff;const next=diff.indexOf('\n--- a/',start+marker.length);return diff.slice(start,next<0?undefined:next)}
function cleanTerminalOutput(value:string){return value.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r(?!\n)/g,'\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001A\u001C-\u001F\u007F]/g,'')}

const completionKeywords=['async','await','break','case','catch','class','const','continue','default','else','export','extends','finally','for','from','function','if','import','interface','let','new','return','switch','throw','try','type','while','yield','true','false','null','undefined']
function workspaceCompletions(context:CompletionContext){
  const word=context.matchBefore(/[\w$]*/);if(!word||(!context.explicit&&word.from===word.to))return null
  const identifiers=[...new Set([...completionKeywords,...(context.state.doc.toString().match(/[A-Za-z_$][\w$]{2,}/g)??[])])]
  return {from:word.from,options:identifiers.filter(label=>label!==word.text).map(label=>({label,type:completionKeywords.includes(label)?'keyword':'variable',detail:completionKeywords.includes(label)?'language':'workspace'})).slice(0,200),validFor:/^[\w$]*$/}
}
class GhostWidget extends WidgetType{constructor(readonly text:string){super()}toDOM(){const span=document.createElement('span');span.className='cm-ghost';span.textContent=this.text;return span}eq(other:GhostWidget){return other.text===this.text}}
function ghostDecorations(view:EditorView):DecorationSet{
  if(!view.hasFocus||completionStatus(view.state)==='active'||!view.state.selection.main.empty)return Decoration.none
  const pos=view.state.selection.main.head;const line=view.state.doc.lineAt(pos);const prefix=line.text.slice(0,pos-line.from).match(/[A-Za-z_$][\w$]*$/)?.[0];if(!prefix||prefix.length<2)return Decoration.none
  const identifiers=[...new Set(view.state.doc.toString().match(/[A-Za-z_$][\w$]{3,}/g)??[])];const match=identifiers.find(value=>value!==prefix&&value.startsWith(prefix));if(!match)return Decoration.none
  return Decoration.set([Decoration.widget({widget:new GhostWidget(match.slice(prefix.length)),side:1}).range(pos)])
}
const ghostPreview=ViewPlugin.fromClass(class{decorations:DecorationSet;constructor(view:EditorView){this.decorations=ghostDecorations(view)}update(update:ViewUpdate){if(update.docChanged||update.selectionSet||update.focusChanged)this.decorations=ghostDecorations(update.view)}},{decorations:value=>value.decorations})

function TreeNode({node,depth,selected,filter,onSelect}:{node:FileNode;depth:number;selected?:string;filter:string;onSelect(path:string):void}){
  const [open,setOpen]=useState(depth<2)
  const match=!filter||node.name.toLowerCase().includes(filter)||node.children?.some(child=>child.path.toLowerCase().includes(filter))
  if(!match)return null
  if(node.kind==='directory')return <div><NodeButton onClick={()=>setOpen(value=>!value)} style={{paddingLeft:7+depth*11}}>{open?<ChevronDown size={12}/>:<ChevronRight size={12}/>} {open?<FolderOpen size={13}/>:<Folder size={13}/>}<span>{node.name}</span></NodeButton>{open&&node.children?.map(child=><TreeNode depth={depth+1} filter={filter} key={child.path} node={child} onSelect={onSelect} selected={selected}/>)}</div>
  return <NodeButton $active={node.path===selected} onClick={()=>onSelect(node.path)} style={{paddingLeft:24+depth*11}}><File size={12} color={fileTone(node.path)}/><span>{node.name}</span></NodeButton>
}

function CodeMirrorEditor({path,content,dark,onChange,onSelection,onSave,onQuickOpen}:{path:string;content:string;dark:boolean;onChange(value:string):void;onSelection(value?:Selection):void;onSave():void;onQuickOpen():void}){
  const host=useRef<HTMLDivElement>(null);const callbacks=useRef({onChange,onSelection,onSave,onQuickOpen});callbacks.current={onChange,onSelection,onSave,onQuickOpen}
  useEffect(()=>{
    if(!host.current)return
    let disposed=false
    const languageSlot=new Compartment()
    const editorTheme=EditorView.theme({
      '&':{height:'100%',backgroundColor:'var(--editor)',color:'var(--editor-text)'},
      '.cm-content':{padding:'10px 0',caretColor:'var(--text)'},'.cm-line':{padding:'0 12px'},
      '.cm-gutters':{backgroundColor:'var(--editor)',color:'var(--text-tertiary)',border:'none',borderRight:'1px solid var(--line)'},
      '.cm-activeLine,.cm-activeLineGutter':{backgroundColor:'var(--editor-line)'},
      '.cm-selectionBackground,.cm-content ::selection':{backgroundColor:'var(--accent-soft)!important'},
      '.cm-cursor,.cm-dropCursor':{borderLeftColor:'var(--text)'},'.cm-panels':{backgroundColor:'var(--surface-subtle)',color:'var(--text)'},
      '.cm-searchMatch':{backgroundColor:'var(--warning-soft)',outline:'1px solid var(--warning)'},'.cm-tooltip':{backgroundColor:'var(--surface)',border:'1px solid var(--line-strong)'}
    },{dark})
    const selectionUpdate=(state:EditorState)=>{const range=state.selection.main;if(range.empty){callbacks.current.onSelection(undefined);return}const startLine=state.doc.lineAt(range.from);const endLine=state.doc.lineAt(Math.max(range.from,range.to-1));callbacks.current.onSelection({start:startLine.number,end:endLine.number,text:state.doc.sliceString(startLine.from,endLine.to)})}
    const view=new EditorView({parent:host.current,state:EditorState.create({doc:content,extensions:[basicSetup,languageSlot.of([]),editorTheme,dark?oneDark:[],autocompletion({override:[workspaceCompletions],activateOnTyping:true,icons:true}),ghostPreview,keymap.of([
      {key:'Mod-s',preventDefault:true,run:()=>{callbacks.current.onSave();return true}},
      {key:'Mod-p',preventDefault:true,run:()=>{callbacks.current.onQuickOpen();return true}},indentWithTab
    ]),lineNumbers({domEventHandlers:{click(editor,line){editor.dispatch({selection:{anchor:line.from,head:line.to},scrollIntoView:true});editor.focus();return true}}}),EditorView.updateListener.of(update=>{if(update.docChanged)callbacks.current.onChange(update.state.doc.toString());if(update.selectionSet)selectionUpdate(update.state)})]})})
    void languageExtension(path).then(extension=>{if(!disposed)view.dispatch({effects:languageSlot.reconfigure(extension)})})
    selectionUpdate(view.state)
    return()=>{disposed=true;view.destroy()}
  },[path,dark])
  return <EditorHost aria-label="Code editor" ref={host}/>
}

export function CodeView({state,project,task,tree,selectedFile,content,review,sideChatOpen,sidePrompt,attachments,busy,panelOpen,onPanelOpen,onSidePrompt,onSideSubmit,onSideCancel,onCloseSideChat,onSelect,onClose,onSave,onAsk,onComment,onUpdateComment,onApprove}: {
  state:AppState;project?:Project;task?:Task;tree:FileNode[];selectedFile?:string;content:string;review:boolean
  sideChatOpen:boolean;sidePrompt:string;attachments:ContextAttachment[];busy:boolean;panelOpen:boolean
  onPanelOpen(value:boolean):void;onSidePrompt(value:string):void;onSideSubmit():void;onSideCancel():void;onCloseSideChat():void
  onSelect(path:string):void;onClose():void;onSave(content:string,expected:string):Promise<void>;onAsk(path:string,start:number,end:number,text:string):void
  onComment(input:Omit<ReviewComment,'id'|'createdAt'|'revision'>):Promise<void>;onUpdateComment(id:string,status:ReviewComment['status']):Promise<void>;onApprove():Promise<void>
}){
  const allFiles=useMemo(()=>flattenFiles(tree),[tree]);const file=selectedFile??task?.changedFiles[0]
  const [sideMode,setSideMode]=useState<SideMode>('explorer');const [sideWidth,setSideWidth]=useState(()=>Math.min(360,Math.max(190,Number(readCanonicalStorage(localStorage,'3xhaustdesktop.codeSideWidth'))||236)))
  const [filter,setFilter]=useState('');const [searchQuery,setSearchQuery]=useState('');const [searchHits,setSearchHits]=useState<SearchHit[]>([]);const [searching,setSearching]=useState(false)
  const [gitChanges,setGitChanges]=useState<GitChange[]>([]);const [gitStatus,setGitStatus]=useState('')
  const [tabs,setTabs]=useState<string[]>([]);const [buffers,setBuffers]=useState<Record<string,BufferState>>({});const [selection,setSelection]=useState<Selection>();const [saving,setSaving]=useState(false)
  const [terminalCommand,setTerminalCommand]=useState('');const [terminalOutput,setTerminalOutput]=useState('3xhaustDesktop terminal · commands run in the project root.\n');const [terminalBusy,setTerminalBusy]=useState(false);const [terminalHistory,setTerminalHistory]=useState<string[]>([]);const [historyIndex,setHistoryIndex]=useState(-1)
  const [quickOpen,setQuickOpen]=useState(false);const [quickQuery,setQuickQuery]=useState('');const [comment,setComment]=useState('')
  const dark=document.documentElement.dataset.theme!=='light'

  useEffect(()=>{if(!file)return;setTabs(current=>current.includes(file)?current:[...current,file]);setBuffers(current=>{const existing=current[file];if(existing&&existing.draft!==existing.base)return current;if(existing?.base===content)return current;return {...current,[file]:{base:content,draft:content}}})},[file,content])
  useEffect(()=>{if(sideMode!=='search'||!project||!searchQuery.trim()){setSearchHits([]);return}setSearching(true);const timer=window.setTimeout(()=>{void window.threeXhaustDesktop.workspace.search(project.id,searchQuery).then(setSearchHits).catch(()=>setSearchHits([])).finally(()=>setSearching(false))},180);return()=>window.clearTimeout(timer)},[sideMode,project?.id,searchQuery])
  useEffect(()=>{if(sideMode!=='source'||!project)return;void window.threeXhaustDesktop.workspace.gitChanges(project.id).then(result=>{setGitStatus(result.status);setGitChanges(result.changes)}).catch(()=>{setGitStatus('unavailable');setGitChanges([])})},[sideMode,project?.id])
  useEffect(()=>{const key=(event:KeyboardEvent)=>{if(shortcutMatches(event,state.settings.shortcuts.quickOpen)){event.preventDefault();setQuickOpen(true)}if(shortcutMatches(event,state.settings.shortcuts.workspaceSearch)){event.preventDefault();setSideMode('search')}if(shortcutMatches(event,state.settings.shortcuts.toggleTerminal)){event.preventDefault();onPanelOpen(!panelOpen)}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[onPanelOpen,panelOpen,state.settings.shortcuts])

  const buffer=file?buffers[file]:undefined;const draft=buffer?.draft??content;const dirty=Boolean(buffer&&buffer.draft!==buffer.base)
  const reviewSource=extractFileDiff(task?.pendingDiff??'',file);const reviewLines=reviewSource.split('\n')
  const comments=state.reviewComments.filter(item=>item.taskId===task?.id&&(file?item.filePath===file:true))
  const selectPath=(path:string)=>{onSelect(path);setSelection(undefined);setQuickOpen(false);setQuickQuery('')}
  const closeTab=(path:string)=>{const index=tabs.indexOf(path);const next=tabs[index-1]??tabs[index+1];setTabs(current=>current.filter(item=>item!==path));if(path===file){if(next)onSelect(next);else onClose()}setSelection(undefined)}
  const saveCurrent=useCallback(async()=>{if(!file||!buffer||buffer.draft===buffer.base||saving)return;setSaving(true);try{await onSave(buffer.draft,buffer.base);setBuffers(current=>({...current,[file]:{base:buffer.draft,draft:buffer.draft}}))}finally{setSaving(false)}},[file,buffer,saving,onSave])
  const runCommand=async()=>{const command=terminalCommand.trim();if(!project||!command||terminalBusy)return;setTerminalBusy(true);setTerminalOutput(current=>`${current}\n❯ ${command}\n`);setTerminalHistory(current=>[...current,command].slice(-100));setHistoryIndex(-1);setTerminalCommand('');try{const result:TerminalRunResult=await window.threeXhaustDesktop.workspace.runCommand(project.id,command,60_000);setTerminalOutput(current=>cleanTerminalOutput(`${current}${result.stdout}${result.stderr}${result.timedOut?'\nCommand timed out.':''}\n[exit ${result.exitCode??'—'} · ${Math.round(result.durationMs)} ms]\n`))}catch(cause){setTerminalOutput(current=>cleanTerminalOutput(`${current}${String(cause)}\n`))}finally{setTerminalBusy(false)}}
  const saveComment=async()=>{if(!task||!file||!selection||!comment.trim())return;await onComment({taskId:task.id,filePath:file,side:'new',startLine:selection.start,endLine:selection.end,context:selection.text,body:comment.trim(),status:'open'});setComment('')}
  const beginSideResize=(event:ReactPointerEvent)=>{event.preventDefault();const origin=event.clientX;const width=sideWidth;const move=(next:PointerEvent)=>setSideWidth(Math.min(390,Math.max(180,width+next.clientX-origin)));const end=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end)};window.addEventListener('pointermove',move);window.addEventListener('pointerup',end,{once:true})}
  useEffect(()=>{localStorage.setItem('3xhaustdesktop.codeSideWidth',String(Math.round(sideWidth)))},[sideWidth])
  const quickFiles=allFiles.filter(path=>path.toLowerCase().includes(quickQuery.toLowerCase())).slice(0,80)

  if(!project)return <Empty><div><strong>열린 프로젝트가 없습니다</strong><p>프로젝트를 열어 파일을 탐색하고 편집하세요.</p></div></Empty>
  return <Workspace $review={review} $sideChat={sideChatOpen} $sideWidth={sideWidth}>
    <ActivityRail aria-label="IDE 활동"><button aria-current={sideMode==='explorer'?'page':undefined} aria-label="탐색기" onClick={()=>setSideMode('explorer')}><Files size={19}/></button><button aria-current={sideMode==='search'?'page':undefined} aria-label="검색" onClick={()=>setSideMode('search')}><Search size={19}/></button><button aria-current={sideMode==='source'?'page':undefined} aria-label="소스 제어" onClick={()=>setSideMode('source')}><GitBranch size={19}/></button><div className="spacer"/><button aria-label={panelOpen?'터미널 숨기기':'터미널 열기'} onClick={()=>onPanelOpen(!panelOpen)}><SquareTerminal size={18}/></button></ActivityRail>
    <Side><SideHeader><span>{sideMode==='explorer'?project.name:sideMode==='search'?'Search':'Source control'}</span><small>{sideMode==='explorer'?allFiles.length:sideMode==='source'?gitChanges.length:''}</small></SideHeader><SideBody>
      {sideMode==='explorer'&&<><SideSearch><label><Search size={12}/><input aria-label="파일 필터" onChange={event=>setFilter(event.target.value)} placeholder="파일 필터" value={filter}/></label></SideSearch>{tree.map(node=><TreeNode depth={0} filter={filter.trim().toLowerCase()} key={node.path} node={node} onSelect={selectPath} selected={selectedFile}/>)}</>}
      {sideMode==='search'&&<><SideSearch><label><Search size={12}/><input aria-label="Search project" autoFocus onChange={event=>setSearchQuery(event.target.value)} placeholder="Search across files" value={searchQuery}/></label></SideSearch>{searching?<NodeButton><Circle size={11}/>Searching…</NodeButton>:searchHits.map(hit=><ResultButton key={`${hit.path}:${hit.line}`} onClick={()=>selectPath(hit.path)}><strong>{hit.path}:{hit.line}</strong><small>{hit.preview}</small></ResultButton>)}</>}
      {sideMode==='source'&&<>{gitStatus==='clean'?<NodeButton><Check size={12}/>Working tree clean</NodeButton>:gitStatus==='not-repository'?<NodeButton><GitCommitHorizontal size={12}/>Folder is not a Git repository</NodeButton>:gitChanges.map(change=><NodeButton key={change.path} onClick={()=>selectPath(change.path)}><span>{change.path}</span><small>{change.status.slice(0,1).toUpperCase()}</small></NodeButton>)}</>}
    </SideBody><SideResize aria-label="Resize IDE sidebar" onPointerDown={beginSideResize}/></Side>
    <Editor $panel={panelOpen}>
      <Breadcrumbs>{project.name}{file?.split('/').map((part,index,parts)=><span key={`${part}:${index}`}> › <b>{index===parts.length-1?part:<>{part}</>}</b></span>)}</Breadcrumbs>
      <FileTabs role="tablist">{tabs.map(path=><FileTab $active={path===file} aria-selected={path===file} key={path} onClick={()=>selectPath(path)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();selectPath(path)}}} role="tab" tabIndex={path===file?0:-1}><File size={12} color={fileTone(path)}/><span>{fileName(path)}</span>{buffers[path]?.draft!==buffers[path]?.base&&<i/>}<IconButton aria-label={`${path} 닫기`} onClick={event=>{event.stopPropagation();closeTab(path)}} style={{width:20,height:20}}><X size={10}/></IconButton></FileTab>)}<span style={{flex:1}}/><IconButton aria-label={panelOpen?'아래 패널 숨기기':'아래 패널 열기'} onClick={()=>onPanelOpen(!panelOpen)} style={{alignSelf:'center',margin:'0 6px'}}>{panelOpen?<PanelBottomClose size={14}/>:<PanelBottomOpen size={14}/>}</IconButton></FileTabs>
      <EditorArea>{review?<DiffCode aria-label="Unified diff">{reviewLines.map((line,index)=>{const number=index+1;const kind=line.startsWith('+')?'add':line.startsWith('-')?'delete':'plain';return <CodeLine $kind={kind} $selected={!!selection&&number>=selection.start&&number<=selection.end} key={`${number}:${line}`} onClick={event=>{const end=event.shiftKey&&selection?number:number;const start=event.shiftKey&&selection?selection.start:number;const [from,to]=start<=end?[start,end]:[end,start];setSelection({start:from,end:to,text:reviewLines.slice(from-1,to).join('\n')})}}><span>{number}</span><code>{line||' '}</code></CodeLine>})}</DiffCode>:file?<CodeMirrorEditor content={draft} dark={dark} onChange={value=>setBuffers(current=>({...current,[file]:{base:current[file]?.base??content,draft:value}}))} onQuickOpen={()=>setQuickOpen(true)} onSave={()=>void saveCurrent()} onSelection={setSelection} path={file}/>:<Empty><div><strong>Open a file</strong><p>Use the explorer or press ⌘P to open a file.</p></div></Empty>}
        {selection&&file&&<ContextBar><Badge $tone="blue">L{selection.start}{selection.end!==selection.start?`–${selection.end}`:''}</Badge>{!review&&<Button $compact onClick={()=>onAsk(file,selection.start,selection.end,selection.text)}><MessageSquarePlus size={13}/>Agent에게 묻기</Button>}{review&&<Button $compact onClick={()=>setComment(current=>current||'이 선택 영역을 수정해 주세요: ')}><MessageSquarePlus size={13}/>코멘트</Button>}{!review&&<Button $compact disabled={!dirty||saving} onClick={()=>void saveCurrent()}><Save size={13}/>{saving?'저장 중':'저장'}</Button>}<IconButton aria-label="줄 작업 닫기" onClick={()=>setSelection(undefined)}><X size={11}/></IconButton></ContextBar>}
      </EditorArea>
      {panelOpen&&<BottomPanel><PanelHead><strong>터미널</strong><span>출력</span><div className="spacer"/><button aria-label="터미널 출력 지우기" onClick={()=>setTerminalOutput('')}>지우기</button><button aria-label="터미널 닫기" onClick={()=>onPanelOpen(false)}><X size={12}/></button></PanelHead><TerminalBody><TerminalOutput>{terminalOutput}</TerminalOutput><TerminalPrompt onSubmit={event=>{event.preventDefault();void runCommand()}}><span>❯</span><input aria-label="터미널 명령" disabled={terminalBusy} onChange={event=>setTerminalCommand(event.target.value)} onKeyDown={event=>{if(event.key==='ArrowUp'&&terminalHistory.length){event.preventDefault();const next=Math.min(terminalHistory.length-1,historyIndex+1);setHistoryIndex(next);setTerminalCommand(terminalHistory[terminalHistory.length-1-next]??'')}if(event.key==='ArrowDown'){event.preventDefault();const next=Math.max(-1,historyIndex-1);setHistoryIndex(next);setTerminalCommand(next<0?'':terminalHistory[terminalHistory.length-1-next]??'')}}} placeholder="명령 실행" value={terminalCommand}/><small>{terminalBusy?'실행 중':'↵'}</small></TerminalPrompt></TerminalBody></BottomPanel>}
      <Status><span><GitBranch size={11}/>{project.git.branch??'no branch'}</span><span>{dirty?'● unsaved':'saved'}</span><span className="push">{selection?`Ln ${selection.start}${selection.end!==selection.start?`–${selection.end}`:''}`:''}</span><span>UTF-8</span><span>{languageName(file)}</span></Status>
    </Editor>
    {review?<ReviewAside><PanelTitle style={{border:0,padding:0}}><span>Review comments</span><small>{comments.filter(item=>item.status==='open').length} open</small></PanelTitle>{review&&<CommentForm onSubmit={event=>{event.preventDefault();void saveComment()}}><small>{selection?`${file} · lines ${selection.start}–${selection.end}`:'Select lines to comment'}</small><textarea aria-label="Review comment" disabled={!selection} onChange={event=>setComment(event.target.value)} placeholder="Describe the requested change" value={comment}/><Button $kind="primary" $compact disabled={!selection||!comment.trim()} type="submit">Add comment</Button></CommentForm>}{comments.map(item=><Comment key={item.id}><strong>{item.status==='open'?'You':'Resolved'} <small>line {item.startLine}</small></strong><p>{item.body}</p><div style={{display:'flex',gap:6}}>{item.status==='open'?<><Button $kind="primary" $compact onClick={()=>onAsk(item.filePath,item.startLine,item.endLine,`${item.context}\n\nReview request: ${item.body}`)}>Fix with AI</Button><Button $compact onClick={()=>void onUpdateComment(item.id,'addressed')}>Resolve</Button></>:<Badge $tone="green">Resolved</Badge>}</div></Comment>)}{!comments.length&&<Panel style={{padding:12,color:'var(--text-tertiary)',lineHeight:1.55}}>Select lines to add a revision-linked comment.</Panel>}{task?.status==='awaiting-approval'&&<Button $kind="primary" onClick={()=>void onApprove()}><Check size={14}/>Accept all changes</Button>}<Button onClick={()=>setSelection(undefined)}><RotateCcw size={13}/>Clear selection</Button></ReviewAside>:sideChatOpen?<SideChat aria-label="Code side chat"><SideChatHead><MessageSquarePlus size={15}/><strong>Assistant</strong><small>{file?fileName(file):''}</small><span className="spacer"/><IconButton aria-label="Close side chat" onClick={onCloseSideChat}><X size={14}/></IconButton></SideChatHead><SideChatFeed>{task?.messages.filter(message=>message.role!=='system').slice(-6).map(message=><SideBubble $user={message.role==='user'} key={message.id}>{message.content}</SideBubble>)}{!task?.messages.length&&<small style={{color:'var(--text-tertiary)',lineHeight:1.55}}>Ask about the selected code without leaving the editor.</small>}</SideChatFeed><SideComposer onSubmit={event=>{event.preventDefault();onSideSubmit()}}>{attachments.map(item=><Badge $tone="blue" key={item.id}>{item.title}</Badge>)}<textarea aria-label="Side chat request" onChange={event=>onSidePrompt(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();onSideSubmit()}}} placeholder="Ask about this selection…" value={sidePrompt}/><footer><small>{attachments.length?`${attachments.length} context attached`:'Select code to attach context'}</small><span className="spacer"/><IconButton aria-label={busy?'Stop task':'Send side chat'} disabled={!busy&&!sidePrompt.trim()} onClick={busy?onSideCancel:onSideSubmit}>{busy?<Square fill="currentColor" size={11}/>:<ArrowUp size={15}/>}</IconButton></footer></SideComposer></SideChat>:<aside/>}
    {quickOpen&&<QuickOpen onMouseDown={event=>{if(event.target===event.currentTarget)setQuickOpen(false)}}><QuickCard><input aria-label="Quick open" autoFocus onChange={event=>setQuickQuery(event.target.value)} onKeyDown={event=>{if(event.key==='Escape')setQuickOpen(false);if(event.key==='Enter'&&quickFiles[0])selectPath(quickFiles[0])}} placeholder="Search files by name" value={quickQuery}/><div>{quickFiles.map(path=><ResultButton key={path} onClick={()=>selectPath(path)}><strong>{fileName(path)}</strong><small>{path}</small></ResultButton>)}</div></QuickCard></QuickOpen>}
  </Workspace>
}
