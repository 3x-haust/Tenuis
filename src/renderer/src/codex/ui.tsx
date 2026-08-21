import styled, { createGlobalStyle, css } from 'styled-components'

export const Global = createGlobalStyle`
  :root {
    color-scheme: dark;
    --canvas: #030303;
    --surface: #070707;
    --surface-subtle: #0b0b0b;
    --surface-hover: #111111;
    --surface-selected: #171717;
    --editor: #050505;
    --editor-line: #101010;
    --editor-text: #dedede;
    --text: #ededed;
    --text-secondary: #bcbcbc;
    --text-tertiary: #a0a0a0;
    --line: #1b1b1b;
    --line-strong: #2b2b2b;
    --accent: #76a7ff;
    --accent-2: #76a7ff;
    --accent-soft: #14213a;
    --positive: #69c28f;
    --positive-soft: #10261a;
    --negative: #ef6b73;
    --negative-soft: #2b1114;
    --warning: #e0a84f;
    --warning-soft: #2a210f;
    --terminal: #030303;
    --terminal-text: #d7d7d7;
    --shadow-window: none;
    --shadow-float: 0 20px 55px rgba(25, 32, 44, .19);
    --mono: "SFMono-Regular", "Cascadia Code", "Roboto Mono", Menlo, Consolas, monospace;
    --sans: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --ui-font-size: 14px;
    --editor-font-size: 14px;
  }

  :root[data-theme='dark'] {
    color-scheme: dark;
    --canvas: #030303;
    --surface: #070707;
    --surface-subtle: #0b0b0b;
    --surface-hover: #111111;
    --surface-selected: #171717;
    --editor: #050505;
    --editor-line: #101010;
    --editor-text: #dedede;
    --text: #ededed;
    --text-secondary: #bcbcbc;
    --text-tertiary: #a0a0a0;
    --line: #1b1b1b;
    --line-strong: #2b2b2b;
    --accent: #76a7ff;
    --accent-2: #76a7ff;
    --accent-soft: #14213a;
    --positive: #69c28f;
    --positive-soft: #10261a;
    --negative: #ef6b73;
    --negative-soft: #2b1114;
    --warning: #e0a84f;
    --warning-soft: #2a210f;
    --terminal: #030303;
    --terminal-text: #d7d7d7;
    --shadow-window: 0 22px 70px rgba(0, 0, 0, .55), 0 0 0 1px rgba(255,255,255,.02);
    --shadow-float: 0 24px 80px rgba(0, 0, 0, .64);
  }

  :root[data-theme='light'] {
    color-scheme: light;
    --canvas: #f3f3f1;
    --surface: #fbfbfa;
    --surface-subtle: #f1f1ef;
    --surface-hover: #e9e9e6;
    --surface-selected: #dfdfdc;
    --editor: #ffffff;
    --editor-line: #f4f4f1;
    --editor-text: #222421;
    --text: #171816;
    --text-secondary: #50534e;
    --text-tertiary: #626761;
    --line: #ddddda;
    --line-strong: #c9cbc6;
    --accent: #386fc6;
    --accent-2: #386fc6;
    --accent-soft: #e4edfb;
    --positive: #28764a;
    --positive-soft: #e2f2e8;
    --negative: #b83c49;
    --negative-soft: #f8e4e6;
    --warning: #765008;
    --warning-soft: #f7edd5;
    --terminal: #171918;
    --terminal-text: #e7e9e6;
    --shadow-window: none;
    --shadow-float: 0 20px 55px rgba(25, 32, 44, .16);
  }

  * { box-sizing: border-box; }
  html, body, #root { width: 100%; height: 100%; margin: 0; overflow: hidden; }
  body { background: var(--canvas); color: var(--text); font-family: var(--sans); font-size: var(--ui-font-size); -webkit-font-smoothing: antialiased; }
  button, input, textarea, select { color: inherit; font: inherit; }
  button { cursor: pointer; min-width: 44px; min-height: 44px; }
  button:disabled { cursor: default; opacity: .48; }
  ::selection { background: color-mix(in srgb, var(--accent) 28%, transparent); }
  * { scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; }
  *::-webkit-scrollbar { width: 9px; height: 9px; }
  *::-webkit-scrollbar-thumb { background: var(--line-strong); border: 3px solid transparent; background-clip: padding-box; border-radius: 20px; }
  :focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 75%, white); outline-offset: 2px; }
`

export const Window = styled.div`
  width: 100%;
  max-width: 100vw;
  height: 100%;
  margin: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: var(--surface);
  box-shadow: var(--shadow-window);
  display: grid;
  grid-template-rows: 30px minmax(0, 1fr);

`

export const TrafficBar = styled.header`
  -webkit-app-region: drag;
  display: grid;
  grid-template-columns: 1fr;
  align-items: center;
  min-width: 0;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 13px;

  > div { display: none; }
  > span { overflow: hidden; padding:0 76px; text-align: center; text-overflow: ellipsis; white-space: nowrap; }
  > .narrow { display:none; }
  button { -webkit-app-region: no-drag; }
  @media (max-width: 620px) {
    padding-inline: 64px;
    > .wide { display:none; }
    > .narrow { display:block;max-width:100%;padding:0; }
  }
`

export const AppGrid = styled.div<{ $left: boolean; $right: boolean; $leftWidth: number; $rightWidth: number; $resizing?: boolean }>`
  position: relative;
  min-width: 0;
  min-height: 0;
  display: grid;
  width:100%;max-width:100%;overflow:hidden;
  grid-template-columns: ${({ $left, $right, $leftWidth, $rightWidth }) => `${$left ? `${$leftWidth}px` : '0px'} minmax(0,1fr) ${$right ? `${$rightWidth}px` : '0px'}`};
  transition:${({$resizing})=>$resizing?'none':'grid-template-columns 220ms cubic-bezier(.2,.8,.2,1)'};
  grid-template-rows: minmax(0,1fr);
  ${({ $resizing }) => $resizing ? 'cursor: col-resize; user-select: none;' : ''}
  ${({ $resizing }) => $resizing ? 'iframe, img { pointer-events: none; }' : ''}
  > nav{opacity:${({$left})=>$left?1:0};transform:translateX(${({$left})=>$left?'0':'-12px'});pointer-events:${({$left})=>$left?'auto':'none'};transition:${({$resizing})=>$resizing?'none':'opacity 180ms ease,transform 220ms cubic-bezier(.2,.8,.2,1)'};}
  > aside{opacity:${({$right})=>$right?1:0};transform:translateX(${({$right})=>$right?'0':'12px'});pointer-events:${({$right})=>$right?'auto':'none'};transition:${({$resizing})=>$resizing?'none':'opacity 180ms ease,transform 220ms cubic-bezier(.2,.8,.2,1)'};}
  @media(prefers-reduced-motion:reduce){transition:none;>nav,>aside{transition:none;}}

  @media (max-width: 760px) {
    grid-template-columns:minmax(0,1fr);
    > nav, > aside { position:absolute;z-index:50;top:0;bottom:0;width:min(86vw,340px);box-shadow:var(--shadow-float); }
    > nav { left:0; }
    > aside { right:0;width:min(92vw,520px); }
  }
  @media (prefers-reduced-motion: reduce) { transition: none; }
`

export const IconButton = styled.button<{ $active?: boolean; $danger?: boolean }>`
  width: 44px;
  height: 44px;
  flex: 0 0 auto;
  display: inline-grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: ${({ $active }) => $active ? 'var(--surface-hover)' : 'transparent'};
  color: ${({ $danger }) => $danger ? 'var(--negative)' : 'var(--text-secondary)'};
  &:hover { background: var(--surface-hover); color: ${({ $danger }) => $danger ? 'var(--negative)' : 'var(--text)'}; }
`

const buttonKind = {
  primary: css`background: var(--text); border-color: var(--text); color: var(--surface); &:hover { opacity: .86; }`,
  secondary: css`background: var(--surface); border-color: var(--line-strong); color: var(--text-secondary); &:hover { background: var(--surface-hover); color: var(--text); }`,
  danger: css`background: var(--negative); border-color: var(--negative); color: white; &:hover { filter: brightness(.94); }`,
  ghost: css`background: transparent; border-color: transparent; color: var(--text-secondary); &:hover { background: var(--surface-hover); color: var(--text); }`,
}

export const Button = styled.button<{ $kind?: keyof typeof buttonKind; $compact?: boolean }>`
  min-height: ${({ $compact }) => $compact ? 36 : 44}px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 ${({ $compact }) => $compact ? 10 : 13}px;
  border: 1px solid;
  border-radius: 9px;
  white-space: nowrap;
  font-size: 13px;
  ${({ $kind = 'secondary' }) => buttonKind[$kind]}
`

export const Badge = styled.span<{ $tone?: 'blue' | 'green' | 'red' | 'amber' | 'neutral' }>`
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 21px;
  padding: 2px 7px;
  border-radius: 7px;
  font-size: 12px;
  line-height: 1;
  color: ${({ $tone }) => $tone === 'green' ? 'var(--positive)' : $tone === 'red' ? 'var(--negative)' : $tone === 'amber' ? 'var(--warning)' : $tone === 'blue' ? 'var(--accent)' : 'var(--text-secondary)'};
  background: ${({ $tone }) => $tone === 'green' ? 'var(--positive-soft)' : $tone === 'red' ? 'var(--negative-soft)' : $tone === 'amber' ? 'var(--warning-soft)' : $tone === 'blue' ? 'var(--accent-soft)' : 'var(--surface-hover)'};
`

export const Panel = styled.section`
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
`

export const PanelTitle = styled.header`
  min-height: 38px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 12px;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
  font-weight: 650;
  > small { color: var(--text-tertiary); font-size:12px; font-weight: 450; }
`

export const Tabs = styled.div`
  display: flex;
  align-items: stretch;
  gap: 19px;
  min-width: 0;
  height: 100%;
  button {
    position: relative;
    padding: 0 1px;
    border: 0;
    background: transparent;
    color: var(--text-tertiary);
    font-size: 13px;
  }
  button:hover, button[aria-selected='true'] { color: var(--text); }
  button[aria-selected='true']::after { content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; border-radius: 2px; background: var(--text); }
`

export const Mono = styled.code`
  font-family: var(--mono);
  font-size: 12px;
`

export const Empty = styled.div`
  min-height: 220px;
  display: grid;
  place-items: center;
  padding: 32px;
  color: var(--text-tertiary);
  text-align: center;
  > div { display: grid; justify-items: center; gap: 10px; max-width: 330px; }
  strong { color: var(--text); font-size: 15px; }
  p { margin: 0; line-height: 1.55; }
`

export const Boot = styled.div`
  width: 100%; height: 100%; display: grid; place-items: center; background: var(--canvas); color: var(--text-secondary);
`

export const Divider = styled.div`height: 1px; background: var(--line);`

export const TextInput = styled.input`
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  &::placeholder { color: var(--text-tertiary); }
`

export const Select = styled.select`
  min-width: 0;
  height: 32px;
  padding: 0 28px 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  &:hover { background: var(--surface-hover); color: var(--text); }
`
