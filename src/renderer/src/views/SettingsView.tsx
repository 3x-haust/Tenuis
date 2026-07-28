import { Download, KeyRound, LockKeyhole, Settings2, Upload } from 'lucide-react'
import type { AppSettings, PermissionMode } from '../../../shared/types'
import { approximateTokens, SYSTEM_HARNESS } from '../../../shared/harness'
import { useApp } from '../app-context'
import { Button, PageHeader, SettingsHint } from '../components'

const PERMISSION_LABELS: Array<[keyof AppSettings['permissions'], string]> = [
  ['readFiles', 'Read project files'],
  ['writeFiles', 'Write project files'],
  ['deleteFiles', 'Delete files'],
  ['terminal', 'Run terminal commands'],
  ['git', 'Run Git operations'],
  ['network', 'Use provider networks'],
  ['externalTools', 'Use external tools'],
  ['outsideProject', 'Access outside the project']
]

export function SettingsView() {
  const { state, saveState, refresh } = useApp()

  async function updateSettings(update: Partial<AppSettings>) {
    const next = structuredClone(state)
    next.settings = { ...next.settings, ...update }
    await saveState(next)
  }

  async function updatePermission(key: keyof AppSettings['permissions'], value: PermissionMode) {
    const next = structuredClone(state)
    next.settings.permissions[key] = value
    await saveState(next)
  }

  async function importState() {
    await window.tenuis.state.import()
    await refresh()
  }

  return (
    <div className="page settings-page">
      <PageHeader
        eyebrow="Workspace policy"
        title="Settings"
        description="Defaults are local and can be overridden for individual projects and tasks."
      />
      <div className="settings-layout">
        <section className="settings-section">
          <header>
            <span className="settings-section-icon">
              <Settings2 size={17} />
            </span>
            <div>
              <h2>Workspace defaults</h2>
              <p>Choose how new tasks start and how the interface behaves.</p>
            </div>
          </header>
          <div className="settings-fields">
            <label>
              <span>
                Theme
                <small>Appearance across the desktop app</small>
              </span>
              <select
                onChange={(event) => void updateSettings({ theme: event.target.value as AppSettings['theme'] })}
                value={state.settings.theme}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
                <option value="system">System</option>
              </select>
            </label>
            <label>
              <span>
                Density
                <small>Spacing for lists and controls</small>
              </span>
              <select
                onChange={(event) => void updateSettings({ density: event.target.value as AppSettings['density'] })}
                value={state.settings.density}
              >
                <option value="comfortable">Comfortable</option>
                <option value="compact">Compact</option>
              </select>
            </label>
            <label>
              <span>
                Default model
                <small>Used when a project has no override</small>
              </span>
              <select
                onChange={(event) => void updateSettings({ defaultModelId: event.target.value })}
                value={state.settings.defaultModelId}
              >
                <option value="auto">Auto</option>
                {state.models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>
                Change approval
                <small>Control when generated changes reach disk</small>
              </span>
              <select
                onChange={(event) =>
                  void updateSettings({ planningMode: event.target.value as AppSettings['planningMode'] })
                }
                value={state.settings.planningMode}
              >
                <option value="direct">Apply after completion</option>
                <option value="show">Show progress and apply</option>
                <option value="approve">Approve generated changes</option>
                <option value="approve-write">Approve before file writes</option>
              </select>
            </label>
          </div>
        </section>

        <section className="settings-section">
          <header>
            <span className="settings-section-icon">
              <LockKeyhole size={17} />
            </span>
            <div>
              <h2>Permissions</h2>
              <p>Set the default boundary for local and external actions.</p>
            </div>
          </header>
          <div className="permission-list">
            {PERMISSION_LABELS.map(([key, label]) => (
              <div key={key}>
                <span>{label}</span>
                <div className="permission-control">
                  {(['allow', 'ask', 'deny'] as PermissionMode[]).map((value) => (
                    <button
                      className={state.settings.permissions[key] === value ? 'active' : ''}
                      key={value}
                      onClick={() => void updatePermission(key, value)}
                      type="button"
                    >
                      {value}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="settings-section">
          <header>
            <span className="settings-section-icon">
              <KeyRound size={17} />
            </span>
            <div>
              <h2>Harness and budgets</h2>
              <p>Keep instructions legible and provider spend bounded.</p>
            </div>
          </header>
          <div className="settings-fields">
            <label>
              <span>
                Harness token limit
                <small>{approximateTokens(SYSTEM_HARNESS)} tokens currently used</small>
              </span>
              <input
                max={5000}
                min={1000}
                onChange={(event) => void updateSettings({ harnessTokenLimit: Number(event.target.value) })}
                type="number"
                value={state.settings.harnessTokenLimit}
              />
            </label>
            <label>
              <span>
                Task budget
                <small>Optional API cost ceiling in USD</small>
              </span>
              <input
                min={0}
                onChange={(event) =>
                  void updateSettings({
                    taskBudgetUsd: event.target.value ? Number(event.target.value) : undefined
                  })
                }
                placeholder="No limit"
                step="0.25"
                type="number"
                value={state.settings.taskBudgetUsd ?? ''}
              />
            </label>
          </div>
          <SettingsHint>
            The shared harness stays below the configured ceiling. Project context and history are measured separately.
          </SettingsHint>
        </section>

        <section className="settings-section">
          <header>
            <span className="settings-section-icon">
              <Download size={17} />
            </span>
            <div>
              <h2>Portable settings</h2>
              <p>Move workspace configuration without exporting credentials.</p>
            </div>
          </header>
          <div className="settings-actions">
            <Button onClick={() => void window.tenuis.state.export()}>
              <Download size={14} /> Export settings
            </Button>
            <Button onClick={() => void importState()}>
              <Upload size={14} /> Import settings
            </Button>
          </div>
        </section>
      </div>
    </div>
  )
}
