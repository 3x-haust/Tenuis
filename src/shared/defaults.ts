import type { AppState, Model, Provider } from './types'

export const BUILTIN_PROVIDERS: Provider[] = [
  {
    id: 'provider-openai-codex',
    name: 'OpenAI Codex',
    kind: 'openai-codex',
    baseUrl: 'https://chatgpt.com',
    enabled: true,
    builtin: true
  },
  {
    id: 'provider-openai',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com',
    enabled: true,
    builtin: true
  },
  {
    id: 'provider-anthropic',
    name: 'Anthropic',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    enabled: true,
    builtin: true
  },
  {
    id: 'provider-google',
    name: 'Google',
    kind: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com',
    enabled: true,
    builtin: true
  },
  {
    id: 'provider-openrouter',
    name: 'OpenRouter',
    kind: 'openrouter',
    baseUrl: 'https://openrouter.ai/api',
    enabled: true,
    builtin: true
  }
]

export const BUILTIN_MODELS: Model[] = [
  {
    id: 'model-gpt-5-6-terra',
    providerId: 'provider-openai-codex',
    remoteId: 'gpt-5.6-terra',
    name: 'GPT-5.6 Terra',
    contextWindow: 400000,
    inputCostPerMillion: 0,
    outputCostPerMillion: 0,
    supportsTools: true,
    supportsImages: true,
    supportsComputerUse: true,
    enabled: true,
    favorite: true,
    fallbackModelIds: ['model-gpt-5', 'model-claude-sonnet']
  },
  {
    id: 'model-gpt-5',
    providerId: 'provider-openai',
    remoteId: 'gpt-5',
    name: 'GPT-5',
    contextWindow: 400000,
    inputCostPerMillion: 1.25,
    outputCostPerMillion: 10,
    supportsTools: true,
    supportsImages: true,
    supportsComputerUse: true,
    enabled: true,
    favorite: true,
    fallbackModelIds: ['model-claude-sonnet', 'model-gemini-pro']
  },
  {
    id: 'model-claude-sonnet',
    providerId: 'provider-anthropic',
    remoteId: 'claude-sonnet-4-5',
    name: 'Claude Sonnet',
    contextWindow: 200000,
    inputCostPerMillion: 3,
    outputCostPerMillion: 15,
    supportsTools: true,
    supportsImages: true,
    supportsComputerUse: true,
    enabled: true,
    favorite: true,
    fallbackModelIds: ['model-gpt-5', 'model-gemini-pro']
  },
  {
    id: 'model-gemini-pro',
    providerId: 'provider-google',
    remoteId: 'gemini-2.5-pro',
    name: 'Gemini Pro',
    contextWindow: 1000000,
    inputCostPerMillion: 1.25,
    outputCostPerMillion: 10,
    supportsTools: true,
    supportsImages: true,
    supportsComputerUse: false,
    enabled: true,
    favorite: false,
    fallbackModelIds: ['model-gpt-5']
  }
]

export const DEFAULT_STATE: AppState = {
  selection: { kind: 'new-general-chat' },
  providers: BUILTIN_PROVIDERS,
  models: BUILTIN_MODELS,
  accounts: [],
  pools: [],
  projects: [],
  tasks: [],
  checkpoints: [],
  reviewComments: [],
  memories: [],
  skills: [],
  mcpServers: [],
  settings: {
    theme: 'dark',
    density: 'comfortable',
    defaultModelId: 'auto',
    reviewModelId: 'same',
    planningMode: 'show',
    harnessTokenLimit: 5000,
    interfaceFontSize: 14,
    editorFontSize: 14,
    shortcuts: {
      newTask: 'Mod+N',
      toggleSidebar: 'Mod+B',
      toggleInspector: 'Mod+Shift+B',
      toggleAgentCode: 'Mod+Shift+A',
      quickOpen: 'Mod+P',
      workspaceSearch: 'Mod+Shift+F',
      toggleTerminal: 'Mod+`',
      openSettings: 'Mod+,',
    },
    permissions: {
      readFiles: 'allow',
      writeFiles: 'ask',
      deleteFiles: 'ask',
      terminal: 'ask',
      git: 'ask',
      network: 'allow',
      externalTools: 'ask',
      computerUse: 'ask',
      outsideProject: 'deny'
    }
  }
}
