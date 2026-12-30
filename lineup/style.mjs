export const style = `
dialog {
  color-scheme: dark; color: #f4f8fa; background: #101c27; padding: 0;
  width: min(940px, 96vw); max-width: 100%; max-height: 96dvh;
  border: 1px solid #394957; border-radius: 16px;
  font: 14px/1.35 system-ui, sans-serif; font-variant-numeric: tabular-nums;
  box-shadow: 0 20px 70px #0007; overscroll-behavior: contain;
  --accent: #c3f871; --muted: #b4c6cf; --rule: #30404e;
}
dialog::backdrop { background: #030d16c7 }
* { box-sizing: border-box }
header, footer, nav, section, label, .tools, .facts, .row, .player { display: flex; align-items: center }
header, footer, .facts { justify-content: space-between; gap: 12px }
header, footer { padding: 14px 20px }
nav, section, .tools { gap: 8px; flex-wrap: wrap }
.tools, .facts { padding: 10px 20px; border-top: 1px solid var(--rule) }
.tools { background: #152431 }
.facts { color: var(--muted); font-size: 13px }
.facts strong { color: var(--accent) }
label { gap: 6px; color: var(--muted); font-size: 13px }
button, select {
  font: inherit; background: #233645; border: 1px solid transparent;
  padding: 8px 12px; color: inherit; border-radius: 8px; cursor: pointer
}
select { color: white; font-weight: 650 }
button:enabled:hover, select:enabled:hover { border-color: var(--accent) }
button:disabled, select:disabled { opacity: .56; cursor: default }
button:focus-visible, select:focus-visible { outline: 3px solid white; outline-offset: 2px }
nav button[aria-pressed=true], button.primary:enabled { color: #112211; background: var(--accent) }
button.primary, nav button { font-weight: 700 }
h1, h2 { margin: 0 }
h1 { font-size: 20px; letter-spacing: -.5px }
h2 { color: var(--muted); font-size: 12px; letter-spacing: 1px; text-transform: uppercase; margin-bottom: 8px }
main { display: grid; grid-template-columns: 1.65fr 1fr; gap: 16px; padding: 0 20px 14px }
.pitch {
  position: relative; display: flex; flex-direction: column-reverse;
  justify-content: space-around; border-radius: 10px; min-height: 390px;
  background: repeating-linear-gradient(#ffffff04 0 10%, #00000005 10% 20%), #15483f;
  border: 1px solid #ffffff47; isolation: isolate; overflow: hidden
}
.pitch::before, .pitch::after, .box, .box::after {
  position: absolute; content: ''; pointer-events: none; left: 50%; transform: translateX(-50%);
  border: 1px solid #ffffff40; z-index: -1
}
.pitch::before { width: 20%; aspect-ratio: 1; border-radius: 50%; top: 50%; transform: translate(-50%, -50%) }
.pitch::after { top: 50%; width: 100%; border-bottom: 0 }
.box { width: 52%; height: 15%; bottom: -1px }
.box::after { width: 50%; height: 45%; bottom: -1px }
.box.far { top: -1px; transform: translateX(-50%) rotate(180deg) }
.row { justify-content: space-around; margin-inline: auto }
.player { gap: 4px; background: transparent; padding: 3px; min-width: 0 }
.row .player { flex-direction: column; width: 20%; flex-shrink: 1; color: #fff; font-size: 12px; gap: 2px }
.name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; max-width: 100%; font-weight: 650 }
.number {
  display: grid; place-items: center; flex: none; min-width: 30px; height: 30px;
  background: var(--shirt); color: var(--ink); border: 1px solid #ffffff88;
  border-radius: 50%; font-size: 14px; font-weight: 800
}
[data-card] .number::after { content: ''; position: absolute; width: 7px; height: 10px; margin: -22px 0 0 23px; background: #ffd339 }
[data-card=red] .number::after { background: #ff5151 }
.energy { background: #07171d; width: 34px; height: 3px; border-radius: 3px }
.energy i { display: block; height: 100%; background: var(--accent) }
.energy.low i { background: #ffad68 }
.bench { display: flex; flex-direction: column; gap: 3px; overflow-y: auto; height: clamp(390px, 53vh, 500px) }
.bench .player { flex: none; gap: 8px; background: #192b39; padding: 5px 8px; text-align: left }
.bench .number { background: #304654; color: white; border: none; min-width: 24px; height: 24px; font-size: 12px }
.role { min-width: 24px; font-size: 12px; color: var(--muted) }
.rating { margin-left: auto; font-size: 12px; white-space: nowrap; color: var(--muted) }
.player[aria-pressed=true] { border-color: var(--accent); background: #112227; color: var(--accent) }
.player[aria-pressed=true] .number { background: var(--accent); color: #122912 }
footer { border-top: 1px solid var(--rule); background: #101c27; position: sticky; bottom: 0 }
footer button { flex: none }
small { display: block; color: var(--muted); font-size: 12px; margin-top: 3px }
@media (min-width: 721px) and (max-height: 695px) {
  header, footer, .tools, .facts { padding-block: 6px }
  .pitch { min-height: 300px }
  .bench { height: max(280px, 96dvh - 238px) }
  .row .player { padding: 1px }
  .row .number { min-width: 25px; height: 25px; font-size: 13px }
  main { padding-bottom: 8px }
}
@media (max-width: 720px) {
  header, footer, .tools, .facts { padding: 10px }
  header, .facts { flex-wrap: wrap; gap: 6px }
  h1 { width: 100%; font-size: 17px }
  main { grid-template-columns: 1fr; padding: 0 10px 10px; gap: 10px }
  .pitch { min-height: 345px }
  .row .player { padding-inline: 1px; font-size: 11px }
  .bench { height: 192px }
  label { flex-direction: column; align-items: start; gap: 2px }
  .tools button { align-self: end; font-size: 13px }
  button, select { padding: 8px }
  footer { font-size: 13px }
}
`
