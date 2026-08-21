import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const source=(name:string)=>readFile(new URL(name,import.meta.url),'utf8')

describe('RED refinement contracts',()=>{
  it('keeps closed mounted panes out of the accessibility tree',async()=>{
    expect(await source('./Sidebar.tsx')).toContain('aria-hidden={!open} inert={!open}')
    expect(await source('./Inspector.tsx')).toContain('aria-hidden={!props.open} inert={!props.open}')
  })
  it('uses one chronological transcript and one compact file summary',async()=>{
    const text=await source('./AgentView.tsx')
    expect(text).toContain(".sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)")
    expect(text.match(/<ChangedFilesSummary /g)).toHaveLength(1)
    expect(text).toContain('task.changedFiles.slice(0,3)')
    expect(text).toContain("...(active?meaningfulEvents:[])")
    expect(text).toContain('<WorkActivity completed')
    expect(text).not.toContain('<Progress>')
    expect(text).not.toContain('<Validation>')
    expect(text).not.toContain('aria-label="음성 입력"')
  })
  it('defaults to tool home and disables all panel motion for reduced motion',async()=>{
    expect(await source('./state.ts')).toContain("inspector: 'tools'")
    expect(await source('./ui.tsx')).toContain('>nav,>aside{transition:none;}')
  })
  it('pins independently from task navigation with valid button semantics',async()=>{
    const text=await source('./Sidebar.tsx')
    expect(text).toContain('const ThreadSelect=styled.button')
    expect(text).toContain('const PinButton=styled.button')
    expect(text).toContain('onClick={()=>onPin(candidate)}')
    expect(text).toContain('aria-label={`${candidate.title} ${candidate.pinned')
    expect(text).toContain('type="button"')
    expect(text).not.toContain('<span className="pin"')
  })
  it('shows the canonical desktop and shared harness identities',async()=>{
    const app=await source('./App.tsx')
    const agent=await source('./AgentView.tsx')
    const settings=await source('./SettingsViews.tsx')
    const code=await source('./CodeView.tsx')
    expect(app).toContain("'3xhaustDesktop · 설정'")
    expect(app).toContain('>3xhaustDesktop</span>')
    expect(agent).toContain('<strong>3xhaustDesktop</strong>')
    expect(agent).toContain('3xhaustDesktop assistant')
    expect(settings).toContain('<h3>3xhaustPi harness</h3>')
    expect(code).toContain('3xhaustDesktop terminal · commands run in the project root.')
  })
})
