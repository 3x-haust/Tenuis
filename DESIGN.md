# 3xhaustDesktop Design Contract

This document is the human-readable companion to
`src/renderer/src/design-contract.ts`. The TypeScript contract is authoritative
for measurable values; this document explains how to apply them.

## Identity

3xhaustDesktop is a graphite-and-blue local coding workspace, not a generic chat
client. Its interface
must communicate four traits:

1. **Local authority** — the active project and filesystem boundary are always
   obvious.
2. **Observable execution** — planning, capabilities, approvals, observations,
   queued turns, and failures have visible states.
3. **Quiet precision** — graphite surfaces, cool blue operational accents, and
   compact controls leave visual
   emphasis for code, changes, evidence, and blocking conditions.
4. **Evidence before decoration** — screen area is earned by actionable project
   context, not ornamental cards or invented telemetry.

Green is not a brand or primary-action color. It is reserved for recorded
success status. The `image.png` and `image2.png` files are structural
references only. 3xhaustDesktop
adopts their project-to-chat hierarchy, readable center measure, persistent
composer, and optional context pane. It does not copy product names, logos,
signature colors, wording, icon sequences, composer shapes, browser import,
sharing, commit controls, or other product-specific details.

## Information Architecture

The durable hierarchy is:

```text
Project
  Chat
    Turn
      Capability
        Observation
```

The rebuilt desktop shell has four regions:

- **Project and chat rail** — project switcher, searchable project-scoped
  chats, one clear New thread action, global
  Connections and Settings.
- **Context bar** — active project/chat first, Agent/IDE mode second, runtime state,
  Inspector and command controls.
- **Primary surface** — one readable Agent timeline or one IDE code surface;
  never a dashboard grid.
- **Composer** — current selection/context, route/model/access summary, queued
  count, and submit/cancel action.

The Inspector is contextual, not permanent. Its tabs are Changes, Browser, and
Activity. It opens for selected evidence and closes before it can compress the
primary surface below its minimum width.

## Responsive Layout

| Mode | Viewport | Navigation | Primary | Inspector |
| --- | --- | --- | --- | --- |
| Desktop | 1280px and wider | fixed 240px | fluid, min 680px | resizable 300–480px |
| Compact | 900–1279px | fixed 220px | single surface | overlay drawer |
| Narrow | below 900px | rail or sheet | single surface | modal sheet |

Three compressed columns are forbidden. At compact widths the Inspector
overlays the primary surface and has an explicit close action. At narrow widths
navigation and Inspector are mutually exclusive sheets. The composer remains
reachable and provides matching bottom scroll inset so it never obscures the
last turn.

## Tokens

Only semantic tokens from `DESIGN_CONTRACT.tokens` may define application
color, spacing, type, line height, and radii. Dark and light themes must map to
the same semantic roles. One-off hex values, duplicate root token blocks, and
component-local spacing scales are not allowed.

Typography uses the system sans stack for interface text and a system
monospace stack for code, identifiers, revisions, and measurements. Body text
is at least 13px. Korean, Japanese, and Chinese content uses a line height of at
least 1.5 and must not clip at control boundaries.

## Components and States

Every interactive control has default, hover, focus-visible, pressed, disabled,
and busy treatment. Selection uses at least two cues such as surface plus
weight, marker, icon, or text.

Runtime states are idle, planning, executing, awaiting approval, completed,
failed, cancelled, and unavailable. Queue states are running, queued,
completed, failed, and cancelled. Status is never communicated by color alone.

Required surfaces explicitly cover:

- no project, no chat, and empty file states;
- loading and stale evidence;
- running and FIFO queued turns;
- approval required and policy denied;
- provider/runtime unavailable;
- failed and cancelled execution;
- completed execution with normalized observations.

Disabled actions explain their blocking dependency next to the action. Drafts,
line selections, revisions, and attachments survive Agent/IDE and Inspector
transitions.

## User-visible Copy Boundary

Rendered copy may describe product state, user actions, and domain content.
Internal implementation notes, negative scope directives, prompt instructions,
test setup, and development process language never appear in the product UI.
Internal constraints belong in code, tests, or this document.

## Accessibility

- Body contrast is at least 4.5:1 and large text at least 3:1.
- Targets are at least 32px in the desktop application.
- Focus-visible treatment is at least 2px and is never replaced by hover.
- Keyboard order follows visual order; panes and overlays restore focus.
- Icon-only controls have accessible names and persistent tooltips where useful.
- Reduced-motion preference removes non-essential transitions.
- Status combines text with shape or icon, never color alone.

## Verification Gates

At 1440×900, 1024×768, and 768×900:

- the document has no horizontal overflow;
- panes never overlap unexpectedly;
- active project, chat, Agent/IDE mode, Inspector tab, model/route, runtime,
  capability, skill, and queue state remain discoverable;
- the composer does not obscure the final timeline item;
- English and CJK strings do not clip;
- empty, loading, queued, approval, error, and completed states use product
  language rather than implementation instructions.

Visual references guide structure only. Passing requires observable 3xhaustDesktop
behavior, keyboard use, responsive screenshots, and real Electron interaction.
