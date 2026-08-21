import { BrowserWindow, WebContentsView } from 'electron'
import { createHash } from 'node:crypto'
import {
  ComputerActionSchema,
  type ComputerAction,
} from '../shared/protocol'
import type {
  AgentBrowserAccessibilityObservation,
  AgentBrowserActionResult,
} from '../shared/types'

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface AgentBrowserStatus {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
}

export interface AgentBrowserObservation extends AgentBrowserStatus {
  text: string
  capturedAt: string
}

function safeUrl(value: string): string {
  const parsed = new URL(value)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('The agent browser only accepts HTTP and HTTPS URLs.')
  }
  return parsed.href
}

export class AgentBrowser {
  private view?: WebContentsView

  constructor(private readonly window: BrowserWindow) {}

  async navigate(url: string): Promise<AgentBrowserStatus> {
    const view = this.ensureView()
    await view.webContents.loadURL(safeUrl(url))
    return this.status()
  }

  async back(): Promise<AgentBrowserStatus> {
    const view = this.ensureView()
    if (view.webContents.navigationHistory.canGoBack()) view.webContents.navigationHistory.goBack()
    return this.status()
  }

  async forward(): Promise<AgentBrowserStatus> {
    const view = this.ensureView()
    if (view.webContents.navigationHistory.canGoForward()) view.webContents.navigationHistory.goForward()
    return this.status()
  }

  async reload(): Promise<AgentBrowserStatus> {
    const view = this.ensureView()
    if (view.webContents.getURL()) view.webContents.reload()
    return this.status()
  }

  setVisible(visible: boolean, bounds?: BrowserBounds): AgentBrowserStatus {
    const view = this.ensureView()
    if (bounds) {
      view.setBounds({
        x: Math.max(0, Math.round(bounds.x)),
        y: Math.max(0, Math.round(bounds.y)),
        width: Math.max(1, Math.round(bounds.width)),
        height: Math.max(1, Math.round(bounds.height))
      })
    }
    view.setVisible(visible)
    return this.status()
  }

  status(): AgentBrowserStatus {
    const contents = this.view?.webContents
    return {
      url: contents?.getURL() ?? '',
      title: contents?.getTitle() ?? '',
      loading: contents?.isLoading() ?? false,
      canGoBack: contents?.navigationHistory.canGoBack() ?? false,
      canGoForward: contents?.navigationHistory.canGoForward() ?? false
    }
  }

  async observe(): Promise<AgentBrowserObservation> {
    const view = this.ensureView()
    if (!view.webContents.getURL()) throw new Error('Navigate the agent browser before capturing context.')
    const value = await view.webContents.executeJavaScriptInIsolatedWorld(999, [{
      code: `(() => ({
        title: document.title,
        text: (document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim().slice(0, 48000)
      }))()`
    }])
    const observation = value as { title?: unknown; text?: unknown }
    return {
      ...this.status(),
      title: typeof observation.title === 'string' ? observation.title.slice(0, 1_024) : this.status().title,
      text: typeof observation.text === 'string' ? observation.text : '',
      capturedAt: new Date().toISOString()
    }
  }

  async observeAccessibility(): Promise<AgentBrowserAccessibilityObservation> {
    const tree = await this.accessibilityTree()
    return {
      digest: tree.digest,
      capturedAt: new Date().toISOString(),
      elements: tree.nodes.map(({ role, name }) => ({ role, name })),
    }
  }

  async act(
    input: ComputerAction,
    options: { approvedCoordinateDigest?: string } = {}
  ): Promise<AgentBrowserActionResult> {
    const action = ComputerActionSchema.parse(input)
    const view = this.ensureView()
    if (!view.webContents.getURL()) throw new Error('Navigate the agent browser before using Computer Use.')
    const tree = await this.accessibilityTree()
    if (tree.digest !== action.target.observationDigest) {
      throw new Error('Computer Use observation is stale; observe accessibility again.')
    }
    const matches = tree.nodes.filter(
      ({ role, name }) => role === action.target.role && name === action.target.name
    )
    if (matches.length > 1) {
      throw new Error('Computer Use semantic target is ambiguous.')
    }
    const target = matches[0]
    if (!target) {
      if (
        action.action !== 'click' ||
        !action.coordinates
      ) {
        throw new Error('Computer Use semantic target is unavailable.')
      }
      const expectedApproval = createHash('sha256').update(JSON.stringify({
        scope: 'browser-coordinate-fallback',
        observationDigest: tree.digest,
        coordinates: action.coordinates,
        button: action.button,
      })).digest('hex')
      if (
        !options.approvedCoordinateDigest ||
        options.approvedCoordinateDigest !== expectedApproval ||
        action.approvalDigest !== expectedApproval
      ) {
        throw new Error('Browser coordinate fallback requires a matching host-issued approval.')
      }
      await this.dispatchClick(action.coordinates.x, action.coordinates.y, action.button)
      return {
        method: 'coordinates',
        digest: createHash('sha256').update(JSON.stringify({ tree: tree.digest, action })).digest('hex'),
      }
    }

    const resolved = await view.webContents.debugger.sendCommand('DOM.resolveNode', {
      backendNodeId: target.backendNodeId,
    }) as { object?: { objectId?: string } }
    const objectId = resolved.object?.objectId
    if (!objectId) throw new Error('Computer Use accessibility element could not be resolved.')

    if (action.action === 'click') {
      if (action.button === 'left') {
        await view.webContents.debugger.sendCommand('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: 'function () { this.click(); }',
          returnByValue: true,
        })
      } else {
        const model = await view.webContents.debugger.sendCommand('DOM.getBoxModel', {
          backendNodeId: target.backendNodeId,
        }) as { model?: { content?: number[] } }
        const content = model.model?.content
        if (!content || content.length < 8) throw new Error('Computer Use element bounds are unavailable.')
        const x = (content[0]! + content[2]! + content[4]! + content[6]!) / 4
        const y = (content[1]! + content[3]! + content[5]! + content[7]!) / 4
        await this.dispatchClick(x, y, action.button)
      }
    } else if (action.action === 'type') {
      await view.webContents.debugger.sendCommand('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: `function (value) {
          this.focus();
          const setter = Object.getOwnPropertyDescriptor(
            this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
            'value'
          )?.set;
          if (!setter) throw new Error('Element does not accept text');
          setter.call(this, value);
          this.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
          this.dispatchEvent(new Event('change', { bubbles: true }));
        }`,
        arguments: [{ value: action.text }],
        returnByValue: true,
      })
    } else if (action.action === 'key') {
      await view.webContents.debugger.sendCommand('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: 'function () { this.focus(); }',
        returnByValue: true,
      })
      await view.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: action.key,
      })
      await view.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: action.key,
      })
    } else {
      await view.webContents.debugger.sendCommand('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: 'function (deltaY) { this.scrollTop += deltaY; }',
        arguments: [{ value: action.deltaY }],
        returnByValue: true,
      })
    }

    return {
      method: 'accessibility',
      digest: createHash('sha256').update(JSON.stringify({ tree: tree.digest, action })).digest('hex'),
    }
  }

  async capture(): Promise<string> {
    const view = this.ensureView()
    if (!view.webContents.getURL()) throw new Error('Navigate the agent browser before capturing a preview.')
    const previousBounds = view.getBounds()
    const wasVisible = view.getVisible()
    // Chromium does not paint a hidden WebContentsView. Render it for one short
    // frame, capture the backing surface, then restore the renderer-owned layout.
    let image
    try {
      if (!wasVisible) {
        view.setBounds({ x: 0, y: 0, width: previousBounds.width, height: previousBounds.height })
        view.setVisible(true)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      image = await view.webContents.capturePage()
    } finally {
      if (!wasVisible) {
        view.setVisible(false)
        view.setBounds(previousBounds)
      }
    }
    if (image.isEmpty()) throw new Error('The agent browser preview is not ready yet.')
    const size = image.getSize()
    const width = Math.min(420, size.width)
    const height = Math.max(1, Math.round(size.height * (width / Math.max(1, size.width))))
    const preview = width === size.width ? image : image.resize({ width, height, quality: 'good' })
    for (const quality of [45, 30, 20]) {
      const encoded = `data:image/jpeg;base64,${preview.toJPEG(quality).toString('base64')}`
      if (encoded.length <= 60_000) return encoded
    }
    const compact = preview.resize({ width: Math.min(280, width), quality: 'good' })
    return `data:image/jpeg;base64,${compact.toJPEG(15).toString('base64')}`
  }

  destroy(): void {
    if (!this.view) return
    const view = this.view
    this.view = undefined
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) {
      if (view.webContents.debugger.isAttached()) view.webContents.debugger.detach()
      view.webContents.close({ waitForBeforeUnload: false })
    }
  }

  private async accessibilityTree(): Promise<{
    digest: string
    nodes: Array<{
      role: 'button' | 'link' | 'field' | 'menu-item' | 'window'
      name: string
      backendNodeId: number
    }>
  }> {
    const view = this.ensureView()
    if (!view.webContents.getURL()) throw new Error('Navigate the agent browser before observing accessibility.')
    if (!view.webContents.debugger.isAttached()) view.webContents.debugger.attach('1.3')
    await view.webContents.debugger.sendCommand('Accessibility.enable')
    const result = await view.webContents.debugger.sendCommand(
      'Accessibility.getFullAXTree',
      { depth: 32 }
    ) as {
      nodes?: Array<{
        backendDOMNodeId?: number
        ignored?: boolean
        role?: { value?: unknown }
        name?: { value?: unknown }
      }>
    }
    const role = (value: unknown): 'button' | 'link' | 'field' | 'menu-item' | 'window' | undefined => {
      if (value === 'button') return 'button'
      if (value === 'link') return 'link'
      if (value === 'textbox' || value === 'searchbox' || value === 'combobox' || value === 'spinbutton') return 'field'
      if (value === 'menuitem' || value === 'menuitemcheckbox' || value === 'menuitemradio') return 'menu-item'
      if (value === 'RootWebArea' || value === 'dialog' || value === 'window') return 'window'
      return undefined
    }
    const nodes = (result.nodes ?? []).flatMap((node) => {
      const canonicalRole = role(node.role?.value)
      const name = node.name?.value
      return !node.ignored &&
        canonicalRole &&
        typeof name === 'string' &&
        name.trim() &&
        Number.isSafeInteger(node.backendDOMNodeId)
        ? [{
            role: canonicalRole,
            name: name.trim().slice(0, 512),
            backendNodeId: node.backendDOMNodeId!,
          }]
        : []
    }).slice(0, 512)
    const digest = createHash('sha256').update(JSON.stringify(nodes)).digest('hex')
    return { digest, nodes }
  }

  private async dispatchClick(
    x: number,
    y: number,
    button: 'left' | 'right' | 'middle'
  ): Promise<void> {
    const view = this.ensureView()
    await view.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button,
      clickCount: 1,
    })
    await view.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button,
      clickCount: 1,
    })
  }

  private ensureView(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view
    const view = new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })
    view.setBackgroundColor('#101010')
    // Keep a real backing surface even while the native view is hidden behind the
    // renderer-owned browser inspector. Without bounds Chromium produces an empty
    // NativeImage, so the IPC preview cannot render.
    view.setBounds({ x: 0, y: 0, width: 960, height: 600 })
    view.setVisible(false)
    view.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-frame-navigate', (event) => {
      try {
        safeUrl(event.url)
      } catch {
        event.preventDefault()
      }
    })
    this.window.contentView.addChildView(view)
    this.view = view
    return view
  }
}
