import { PanelLeftOpen, PanelRightOpen } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import styled from 'styled-components'
import type { AccountInput, AppSettings, ContextAttachment, ReviewComment, Task, TaskCheckpoint } from '../../../shared/types'
import { AgentView } from './AgentView'
import { InspectorPanel } from './Inspector'
import { SettingsView } from './SettingsViews'
import { Sidebar } from './Sidebar'
import { shortcutMatches } from './shortcuts'
import { useWorkspace } from './state'
import { AppGrid, Boot, Global, IconButton, TrafficBar, Window } from './ui'

const Center = styled.section`position:relative;min-width:0;min-height:0;max-width:100%;display:grid;grid-template-rows:minmax(0,1fr);overflow:hidden;background:var(--surface);`
const WorkspaceHeader=styled.header<{ $visible:boolean }>`position:absolute;z-index:12;inset:6px 8px auto;display:${p=>p.$visible?'flex':'none'};align-items:center;justify-content:space-between;min-width:0;pointer-events:none;button{pointer-events:auto;min-height:38px;height:38px;width:auto;padding:0 11px;display:flex;align-items:center;gap:7px;border:1px solid var(--line);border-radius:8px;background:color-mix(in srgb,var(--surface) 92%,transparent);color:var(--text-secondary);font-size:13px;backdrop-filter:blur(10px);}button:disabled{visibility:hidden;}button:hover{background:var(--surface-hover);color:var(--text);}@media(max-width:480px){button{width:44px;height:44px;min-height:44px;padding:0;justify-content:center;font-size:0;gap:0;border:0;background:transparent;backdrop-filter:none;}button:hover,button:focus-visible{background:var(--surface-hover);color:var(--text);}}`
const DrawerShade=styled.button`display:none;@media(max-width:760px){display:block;position:absolute;z-index:49;inset:0;width:100%;height:100%;min-width:0;min-height:0;padding:0;border:0;background:rgba(0,0,0,.55);}`
const Toast = styled.div`position:absolute;z-index:60;left:18px;bottom:18px;max-width:min(520px,calc(100% - 36px));display:flex;align-items:flex-start;gap:10px;padding:10px 10px 10px 13px;border:1px solid var(--negative);border-radius:10px;background:var(--surface);box-shadow:var(--shadow-float);color:var(--negative);>span{min-width:0;flex:1;line-height:1.45;}button{width:24px;height:24px;display:grid;place-items:center;padding:0;border:0;border-radius:6px;background:transparent;color:inherit;}button:hover{background:var(--negative-soft);}`
const ResizeHandle = styled.div<{ $side:'left'|'right'; $offset: number }>`
  position:absolute;z-index:45;top:0;bottom:0;${({$side,$offset})=>$side==='left'?`left:${$offset-5}px`:`right:${$offset-5}px`};width:10px;cursor:col-resize;touch-action:none;
  &::after{content:'';position:absolute;top:0;bottom:0;left:4px;width:1px;background:transparent;}
  &:hover::after,&:focus-visible::after{background:var(--line-strong);}
  @media(max-width:760px){display:none;}
`
const CodeLoading = styled.div`min-height:0;display:grid;place-items:center;background:var(--editor);color:var(--text-tertiary);font-size:13px;`
const CodeView = lazy(() => import('./CodeView').then(module => ({ default: module.CodeView })))
const DESKTOP_CENTER_MIN=720
const REVIEW_CENTER_MIN=600
const PANE_MIN_TOTAL=500

function bindControlInventory(root:ParentNode=document){
  const controls=root.querySelectorAll<HTMLElement>('button,input,select,textarea,[role="button"],[role="tab"],[role="separator"]')
  for(const control of controls){
    if(!control.dataset.action)control.dataset.action=`operate-${control.getAttribute('role')||control.tagName.toLowerCase()}`
    if(!control.dataset.controlId){
      const scope=control.closest<HTMLElement>('[data-region],[aria-label]')?.dataset.region||control.closest<HTMLElement>('[aria-label]')?.getAttribute('aria-label')||'window'
      const name=control.getAttribute('aria-label')||control.getAttribute('title')||control.textContent?.trim()||control.getAttribute('name')||control.tagName.toLowerCase()
      control.dataset.controlId=`${scope}:${name}`.replace(/\s+/gu,' ').slice(0,240)
    }
    const label=control.getAttribute('aria-label')?.trim()
    if(label&&!control.getAttribute('title')&&!control.textContent?.trim())control.setAttribute('title',label)
  }
}

export default function App(){
  const store=useWorkspace()
  const actions=useWorkspace
  const [resizing,setResizing]=useState<'left'|'right'>()
  const [viewportWidth,setViewportWidth]=useState(()=>window.innerWidth)
  const leftInvoker=useRef<HTMLButtonElement>(null)
  const rightInvoker=useRef<HTMLButtonElement>(null)
  const data=store.data
  const project=data?.projects.find(item=>item.id===store.projectId)
  const task=data?.tasks.find(item=>item.id===store.taskId)

  useEffect(()=>{bindControlInventory();const observer=new MutationObserver(()=>bindControlInventory());observer.observe(document.body,{childList:true,subtree:true});return()=>observer.disconnect()},[])

  useEffect(()=>{
    let mounted=true
    const unsubscribe=window.threeXhaustDesktop.state.onChanged(value=>{if(mounted)actions.getState().hydrate(value)})
    void Promise.all([window.threeXhaustDesktop.state.get(),window.threeXhaustDesktop.runtime.status(),window.threeXhaustDesktop.models.catalog()]).then(([state,runtime,catalog])=>{if(!mounted)return;actions.getState().hydrate(state);actions.getState().setRuntime(runtime);actions.getState().setCatalog(catalog)}).catch(cause=>actions.getState().setError(cause instanceof Error?cause.message:String(cause)))
    return()=>{mounted=false;unsubscribe();void window.threeXhaustDesktop.browser.setVisible(false)}
  },[])

  useEffect(()=>{if(!store.projectId){actions.getState().setTree([]);return}void window.threeXhaustDesktop.workspace.tree(store.projectId).then(value=>actions.getState().setTree(value)).catch(cause=>actions.getState().setError(String(cause)))},[store.projectId])
  useEffect(()=>{if(!task)return;const id=task.id;const draft=store.prompt;const save=()=>{void window.threeXhaustDesktop.tasks.updateMetadata(id,{draft}).catch(cause=>actions.getState().setError(cause instanceof Error?cause.message:String(cause)))};const timer=window.setTimeout(save,300);return()=>{window.clearTimeout(timer);save()}},[task?.id,store.prompt])
  useEffect(()=>{if(!store.error)return;const timeout=window.setTimeout(()=>actions.getState().setError(undefined),7000);return()=>window.clearTimeout(timeout)},[store.error])
  useEffect(()=>{const stage=()=>{setViewportWidth(window.innerWidth);if(window.innerWidth<=760&&actions.getState().leftOpen&&actions.getState().rightOpen)actions.getState().setRightOpen(false)};stage();window.addEventListener('resize',stage);return()=>window.removeEventListener('resize',stage)},[])
  const centerMin=store.inspector==='changes'?REVIEW_CENTER_MIN:DESKTOP_CENTER_MIN
  const paneBudget=viewportWidth>=PANE_MIN_TOTAL+centerMin?viewportWidth-centerMin:PANE_MIN_TOTAL
  const leftMax=store.rightOpen?Math.max(210,Math.min(420,paneBudget-store.rightWidth)):420
  const rightMax=store.leftOpen?Math.max(280,Math.min(520,paneBudget-store.leftWidth)):520
  const setPaneWidth=(side:'left'|'right',requested:number)=>{if(side==='left')actions.getState().setLeftWidth(Math.min(leftMax,requested));else actions.getState().setRightWidth(Math.min(rightMax,requested))}
  useEffect(()=>{if(viewportWidth<=760||!store.leftOpen||!store.rightOpen)return;const overflow=store.leftWidth+store.rightWidth-paneBudget;if(overflow<=0)return;const nextRight=Math.max(280,store.rightWidth-overflow);actions.getState().setRightWidth(nextRight);const remaining=store.leftWidth+nextRight-paneBudget;if(remaining>0)actions.getState().setLeftWidth(Math.max(210,store.leftWidth-remaining))},[paneBudget,store.leftOpen,store.leftWidth,store.rightOpen,store.rightWidth,viewportWidth])
  useEffect(()=>{const close=(event:KeyboardEvent)=>{if(event.key!=='Escape'||window.innerWidth>760)return;if(actions.getState().leftOpen){actions.getState().setLeftOpen(false);queueMicrotask(()=>leftInvoker.current?.focus())}else if(actions.getState().rightOpen){actions.getState().setRightOpen(false);queueMicrotask(()=>rightInvoker.current?.focus())}};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close)},[])
  useEffect(()=>{
    if(!data)return
    const apply=()=>{const resolved=data.settings.theme==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):data.settings.theme;document.documentElement.dataset.theme=resolved;document.documentElement.style.setProperty('--ui-font-size',`${data.settings.interfaceFontSize}px`);document.documentElement.style.setProperty('--editor-font-size',`${data.settings.editorFontSize}px`)}
    apply();const media=matchMedia('(prefers-color-scheme: dark)');media.addEventListener('change',apply);return()=>media.removeEventListener('change',apply)
  },[data?.settings.theme,data?.settings.interfaceFontSize,data?.settings.editorFontSize])

  useEffect(()=>{if(!data)return;const key=(event:KeyboardEvent)=>{const shortcuts=data.settings.shortcuts;if(shortcutMatches(event,shortcuts.toggleSidebar)){event.preventDefault();actions.getState().setLeftOpen(!actions.getState().leftOpen)}else if(shortcutMatches(event,shortcuts.toggleInspector)){event.preventDefault();actions.getState().setRightOpen(!actions.getState().rightOpen)}else if(shortcutMatches(event,shortcuts.openSettings)){event.preventDefault();actions.getState().openSettings()}else if(shortcutMatches(event,shortcuts.newTask)){event.preventDefault();const current=actions.getState();if(current.projectId)current.selectProject(current.projectId);else current.newChat()}else if(shortcutMatches(event,shortcuts.toggleAgentCode)&&project){event.preventDefault();if(actions.getState().surface==='chat')void openCode();else actions.getState().setSurface('chat')}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[data?.settings.shortcuts,project?.id,store.tree])
  useEffect(()=>{if(!data)return;return window.threeXhaustDesktop.menu.onCommand(command=>{if(command==='open-project')void openProject();else if(command==='settings')actions.getState().openSettings();else if(command==='toggle-sidebar')actions.getState().setLeftOpen(!actions.getState().leftOpen);else if(command==='toggle-inspector')actions.getState().setRightOpen(!actions.getState().rightOpen);else if(command==='new-task'){const current=actions.getState();if(current.projectId)current.selectProject(current.projectId);else current.newChat()}else if(command==='toggle-agent-code'&&project){if(actions.getState().surface==='chat')void openCode();else actions.getState().setSurface('chat')}else if(command==='toggle-terminal'&&project){actions.getState().openInspector('terminal')}})},[data,project?.id,store.tree])

  const files=useMemo(()=>{const result:string[]=[];const walk=(nodes:typeof store.tree)=>nodes.forEach(node=>node.kind==='file'?result.push(node.path):walk(node.children??[]));walk(store.tree);return result},[store.tree])
  if(!data)return <><Global/><Boot>{store.error??'Opening 3xhaustDesktop'}</Boot></>

  const saveSettings=async(settings:AppSettings)=>{await window.threeXhaustDesktop.state.save({...data,settings})}
  const archiveTask=async(candidate:Task)=>{if(!window.confirm('이 작업을 활성 목록에서 숨깁니다. 설정에서 다시 복원할 수 있습니다.'))return;await window.threeXhaustDesktop.tasks.updateMetadata(candidate.id,{archived:true});actions.getState().setError(`보관 완료 · ${candidate.title}`)}
  const pinTask=async(candidate:Task)=>{await window.threeXhaustDesktop.tasks.updateMetadata(candidate.id,{pinned:!candidate.pinned})}
  const openProject=async()=>{const result=await window.threeXhaustDesktop.workspace.open();if(!result)return;actions.getState().hydrate(await window.threeXhaustDesktop.state.get());actions.getState().selectProject(result.project.id);actions.getState().setTree(result.tree)}
  const selectFile=async(path:string,surface:'code'|'review'=store.surface==='review'?'review':'code')=>{if(!project)return;const content=await window.threeXhaustDesktop.workspace.read(project.id,path);actions.getState().setFile(path,content);actions.getState().setSurface(surface)}
  const submit=async(preserveSurface=false)=>{const prompt=store.prompt.trim()||(store.attachments.some(item=>item.kind==='image')?'Review the attached image.':'');if(!prompt||store.busy)return;const chosen=data.models.find(model=>model.id===data.settings.defaultModelId);if(store.attachments.some(item=>item.kind==='image')&&chosen&&!chosen.supportsImages){actions.getState().setError(`${chosen.name} does not accept image input.`);return}actions.getState().setBusy(true);actions.getState().setError(undefined);try{if(task)await window.threeXhaustDesktop.tasks.followUp(task.id,prompt,store.attachments,{modelId:data.settings.defaultModelId,reasoningEffort:store.reasoningEffort,approvalMode:data.settings.planningMode});else{const request={prompt,modelId:data.settings.defaultModelId,reasoningEffort:store.reasoningEffort,approvalMode:data.settings.planningMode,attachments:store.attachments};const result=await window.threeXhaustDesktop.tasks.create(project?{...request,scope:'project',projectId:project.id}:{...request,scope:'chat'});if(preserveSurface)useWorkspace.setState({taskId:result.task.id});else actions.getState().selectTask(result.task.id)}actions.getState().setPrompt('');actions.getState().setAttachments([])}catch(cause){actions.getState().setError(cause instanceof Error?cause.message:String(cause))}finally{actions.getState().setBusy(false)}}
  const cancel=async()=>{if(!task)return;actions.getState().setBusy(true);try{await window.threeXhaustDesktop.tasks.cancel(task.id)}catch(cause){actions.getState().setError(String(cause))}finally{actions.getState().setBusy(false)}}
  const editMessage=async(messageId:string,content:string)=>{if(!task)return;actions.getState().setBusy(true);actions.getState().setError(undefined);try{await window.threeXhaustDesktop.tasks.editMessage(task.id,messageId,content);actions.getState().hydrate(await window.threeXhaustDesktop.state.get())}catch(cause){actions.getState().setError(cause instanceof Error?cause.message:String(cause));throw cause}finally{actions.getState().setBusy(false)}}
  const approve=async()=>{if(!task)return;actions.getState().setBusy(true);try{if(task.pendingPatch)await window.threeXhaustDesktop.patches.apply(task.pendingPatch.patchId);else await window.threeXhaustDesktop.tasks.approve(task.id)}catch(cause){actions.getState().setError(String(cause))}finally{actions.getState().setBusy(false)}}
  const reject=async()=>{if(!task)return;actions.getState().setBusy(true);try{if(task.pendingPatch)await window.threeXhaustDesktop.patches.reject(task.pendingPatch.patchId);else await window.threeXhaustDesktop.tasks.reject(task.id)}catch(cause){actions.getState().setError(String(cause))}finally{actions.getState().setBusy(false)}}
  const attach=(value:ContextAttachment)=>{actions.getState().setAttachments([...actions.getState().attachments.filter(item=>item.id!==value.id),value])}
  const comment=async(input:Omit<ReviewComment,'id'|'createdAt'|'revision'>)=>{await window.threeXhaustDesktop.reviews.save(input)}
  const updateComment=async(id:string,status:ReviewComment['status'])=>{await window.threeXhaustDesktop.reviews.update(id,status)}
  const askLines=(path:string,start:number,end:number,text:string)=>{attach({id:`code:${project?.id}:${path}:${start}-${end}`,kind:'code',title:`${path}:${start}-${end}`,content:text});actions.getState().setSideChatOpen(true)}
  const createCheckpoint=async()=>{if(!task||!project)return;actions.getState().setBusy(true);try{const paths=task.changedFiles.length?task.changedFiles:store.selectedFile?[store.selectedFile]:[];await window.threeXhaustDesktop.checkpoints.create(task.id,task.events.at(-1)?.title,paths)}catch(cause){actions.getState().setError(String(cause))}finally{actions.getState().setBusy(false)}}
  const restoreCheckpoint=async(checkpoint:TaskCheckpoint)=>{if(!project||checkpoint.projectId!==project.id)return;actions.getState().setBusy(true);try{const expectedFiles=await Promise.all(checkpoint.files.map(async file=>({path:file.path,content:await window.threeXhaustDesktop.workspace.read(project.id,file.path)})));await window.threeXhaustDesktop.checkpoints.restore(checkpoint.id,expectedFiles);if(store.selectedFile){actions.getState().setFile(store.selectedFile,await window.threeXhaustDesktop.workspace.read(project.id,store.selectedFile))}}catch(cause){actions.getState().setError(String(cause))}finally{actions.getState().setBusy(false)}}
  const refreshModels=async()=>{const catalog=await window.threeXhaustDesktop.models.refresh();actions.getState().setCatalog(catalog);actions.getState().hydrate(await window.threeXhaustDesktop.state.get())}
  const login=async(providerCatalogId:string)=>{const provider=data.providers.find(item=>item.id===`provider-${providerCatalogId}`||item.kind===providerCatalogId);if(!provider)throw new Error(`Provider ${providerCatalogId} is not available.`);const input:AccountInput={account:{providerId:provider.id,name:`${provider.name} account`,authType:'oauth',enabled:true,priority:1,reserveRatio:.05,maxConcurrency:1,modelIds:data.models.filter(model=>model.providerId===provider.id).map(model=>model.id)}};try{await window.threeXhaustDesktop.accounts.loginOAuth(input);actions.getState().hydrate(await window.threeXhaustDesktop.state.get())}catch(cause){actions.getState().setError(cause instanceof Error?cause.message:String(cause))}}
  const saveApiKey=async(providerCatalogId:string,secret:string)=>{const provider=data.providers.find(item=>item.id===`provider-${providerCatalogId}`||item.kind===providerCatalogId);if(!provider)throw new Error(`Provider ${providerCatalogId} is not available.`);const key=secret.trim();if(!key)throw new Error('API 키를 입력하세요.');const input:AccountInput={account:{providerId:provider.id,name:`${provider.name} API key`,authType:'api-key',enabled:true,priority:1,reserveRatio:.05,maxConcurrency:1,modelIds:data.models.filter(model=>model.providerId===provider.id).map(model=>model.id)},secret:key};const next=await window.threeXhaustDesktop.accounts.save(input);actions.getState().hydrate(next);const catalog=await window.threeXhaustDesktop.models.refresh();actions.getState().setCatalog(catalog);actions.getState().hydrate(await window.threeXhaustDesktop.state.get())}
  const openCode=async()=>{if(!project)return;let path=store.selectedFile??files[0];if(!path){const tree=await window.threeXhaustDesktop.workspace.tree(project.id);actions.getState().setTree(tree);const pending=[...tree];while(pending.length&&!path){const node=pending.shift()!;if(node.kind==='file')path=node.path;else pending.unshift(...(node.children??[]))}}if(path)await selectFile(path,'code');else actions.getState().setSurface('code')}
  const beginResize=(side:'left'|'right',event:ReactPointerEvent<HTMLDivElement>)=>{
    event.preventDefault()
    const startX=event.clientX
    const startWidth=side==='left'?store.leftWidth:store.rightWidth
    setResizing(side)
    const move=(pointer:PointerEvent)=>{
      const delta=pointer.clientX-startX
      if(side==='left')setPaneWidth('left',startWidth+delta)
      else setPaneWidth('right',startWidth-delta)
    }
    const finish=()=>{setResizing(undefined);window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',finish);window.removeEventListener('pointercancel',finish)}
    window.addEventListener('pointermove',move)
    window.addEventListener('pointerup',finish,{once:true})
    window.addEventListener('pointercancel',finish,{once:true})
  }
  const resizeWithKeyboard=(side:'left'|'right',key:string)=>{
    if(key!=='ArrowLeft'&&key!=='ArrowRight')return
    const delta=key==='ArrowRight'?12:-12
    if(side==='left')setPaneWidth('left',store.leftWidth+delta)
    else setPaneWidth('right',store.rightWidth-delta)
  }

  const taskBusy=store.busy||task?.status==='running'
  const shellTitle=store.settingsOpen?'3xhaustDesktop · 설정':`3xhaustDesktop${project?` · ${project.name}`:''}${task?` · ${task.title}`:''}`
  const screen=store.settingsOpen?<SettingsView catalog={store.catalog} onClose={()=>actions.getState().closeSettings()} onLogin={login} onRefresh={refreshModels} onSave={saveSettings} onSaveApiKey={saveApiKey} onSection={section=>useWorkspace.setState({settingsSection:section})} section={store.settingsSection} state={data}/>
  :store.surface==='chat'?<AgentView reasoningEffort={store.reasoningEffort} onReasoningEffort={value=>actions.getState().setReasoningEffort(value)} attachments={store.attachments} busy={taskBusy} catalog={store.catalog} onAttachments={value=>actions.getState().setAttachments(value)} onCancel={()=>void cancel()} onEditMessage={editMessage} onReject={()=>void reject()} onError={message=>actions.getState().setError(message)} onInspectChanges={()=>actions.getState().openInspector('changes')} onOpenBrowser={()=>actions.getState().openInspector('browser')} onOpenCode={openCode} onOpenContext={()=>actions.getState().openInspector('context')} onOpenFile={()=>actions.getState().openInspector('changes')} onOpenProject={()=>void openProject()} onPrompt={value=>actions.getState().setPrompt(value)} onSaveSettings={settings=>void saveSettings(settings)} onSubmit={()=>void submit()} project={project} prompt={store.prompt} runtimeReady={store.runtime==='ready'} state={data} task={task}/>
  :<Suspense fallback={<CodeLoading>Opening editor…</CodeLoading>}><CodeView attachments={store.attachments} busy={store.busy} content={store.fileContent} onApprove={approve} onAsk={askLines} onClose={()=>actions.getState().setFile(undefined)} onCloseSideChat={()=>actions.getState().setSideChatOpen(false)} onComment={comment} onPanelOpen={value=>actions.getState().setBottomPanelOpen(value)} onSave={async(content,expected)=>{if(project&&store.selectedFile){const saved=await window.threeXhaustDesktop.workspace.saveEditorBuffer(project.id,store.selectedFile,content,expected);actions.getState().setFile(store.selectedFile,saved)}}} onSelect={path=>void selectFile(path,store.surface==='review'?'review':'code')} onSideCancel={()=>void cancel()} onSidePrompt={value=>actions.getState().setPrompt(value)} onSideSubmit={()=>void submit(true)} onUpdateComment={updateComment} panelOpen={store.bottomPanelOpen} project={project} review={store.surface==='review'} selectedFile={store.selectedFile??task?.changedFiles[0]} sideChatOpen={store.sideChatOpen} sidePrompt={store.prompt} state={data} task={task} tree={store.tree}/></Suspense>

  return <><Global/><Window>
    <TrafficBar aria-label={shellTitle}><span className="wide">{shellTitle}</span><span aria-hidden="true" className="narrow">3xhaustDesktop</span></TrafficBar>
    <AppGrid data-region="workspace-shell" $left={store.leftOpen&&!store.settingsOpen} $leftWidth={store.leftWidth} $resizing={Boolean(resizing)} $right={store.rightOpen&&!store.settingsOpen} $rightWidth={store.rightWidth}>
      <Sidebar open={store.leftOpen&&!store.settingsOpen} onArchive={candidate=>void archiveTask(candidate)} onClose={()=>{actions.getState().setLeftOpen(false);queueMicrotask(()=>leftInvoker.current?.focus())}} onNewChat={()=>actions.getState().newChat()} onOpenProject={()=>void openProject()} onPin={candidate=>void pinTask(candidate)} onProject={(id,taskId)=>{actions.getState().closeSettings();actions.getState().selectProject(id,taskId)}} onSettings={()=>actions.getState().openSettings()} onSurface={surface=>{actions.getState().closeSettings();if(surface==='chat')actions.getState().setSurface('chat');else void openCode()}} onTask={id=>{actions.getState().closeSettings();actions.getState().selectTask(id)}} projectId={store.projectId} state={data} surface={store.surface} taskId={store.taskId}/>
      <Center>
        {!store.settingsOpen&&<WorkspaceHeader $visible><button aria-label="프로젝트와 작업 열기" disabled={store.leftOpen} onClick={()=>actions.getState().setLeftOpen(true)} ref={leftInvoker}><PanelLeftOpen size={15}/>작업</button><button aria-label="작업 도구 열기" disabled={store.rightOpen} onClick={()=>actions.getState().setRightOpen(true)} ref={rightInvoker}>도구<PanelRightOpen size={15}/></button></WorkspaceHeader>}
        {screen}{!store.settingsOpen&&(store.leftOpen||store.rightOpen)&&<DrawerShade aria-label="작업 영역으로 돌아가기" onClick={()=>{if(store.leftOpen){actions.getState().setLeftOpen(false);queueMicrotask(()=>leftInvoker.current?.focus())}if(store.rightOpen){actions.getState().setRightOpen(false);queueMicrotask(()=>rightInvoker.current?.focus())}}}/>} {store.error&&<Toast role="alert"><span>{store.error}</span><button aria-label="오류 닫기" onClick={()=>actions.getState().setError(undefined)}>×</button></Toast>}
      </Center>
      {store.leftOpen&&!store.settingsOpen&&<ResizeHandle $side="left" aria-label="사이드바 너비 조절" aria-orientation="vertical" aria-valuemax={leftMax} aria-valuemin={210} aria-valuenow={store.leftWidth} $offset={store.leftWidth} onDoubleClick={()=>setPaneWidth('left',252)} onKeyDown={event=>resizeWithKeyboard('left',event.key)} onPointerDown={event=>beginResize('left',event)} role="separator" tabIndex={0}/>}
      {store.rightOpen&&!store.settingsOpen&&<ResizeHandle $side="right" aria-label="패널 너비 조절" aria-orientation="vertical" aria-valuemax={rightMax} aria-valuemin={280} aria-valuenow={store.rightWidth} $offset={store.rightWidth} data-action="resize-diff-inspector" data-file-id={store.selectedFile} onDoubleClick={()=>setPaneWidth('right',360)} onKeyDown={event=>resizeWithKeyboard('right',event.key)} onPointerDown={event=>beginResize('right',event)} role="separator" tabIndex={0}/>}
      <InspectorPanel open={store.rightOpen&&!store.settingsOpen} attachments={store.attachments} busy={store.busy} inspector={store.inspector} onApprove={approve} onAttach={attach} onClose={()=>{actions.getState().setRightOpen(false);queueMicrotask(()=>rightInvoker.current?.focus())}} onCreateCheckpoint={createCheckpoint} onInspector={value=>actions.getState().openInspector(value)} onOpenBrowser={()=>actions.getState().openInspector('browser')} onOpenCode={()=>void openCode()} onOpenReview={()=>{void openCode();actions.getState().setRightOpen(false)}} onOpenSideChat={()=>{void openCode();actions.getState().setSideChatOpen(true)}} onOpenTerminal={()=>actions.getState().openInspector('terminal')} onReject={reject} onRestoreCheckpoint={restoreCheckpoint} project={project} state={data} task={task}/>
    </AppGrid>
  </Window></>
}
