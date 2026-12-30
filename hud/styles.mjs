// Mounted in the HUD's shadow root. Size against the match viewport, even in split views.
export const styles = `
:host {
  --ink:#09182b; --paper:#fffae9; --lime:#ceff49; --glass:rgba(9,24,43,.93);
  position:absolute; inset:0; pointer-events:none; user-select:none;
  container-type:size; overflow:hidden; color:var(--paper);
  font:750 16px/1.1 system-ui,sans-serif; font-variant-numeric:tabular-nums;
  text-transform:uppercase; letter-spacing:.025em; text-align:left;
}
:host([hidden]), [hidden], :empty:is(#first,#second,#next) { display:none }
* { box-sizing:border-box }
#board,#card,#signals,#summary,#radar {
  --edge:clamp(7px,2.4cqmin,28px);
  position:absolute; font-size:clamp(11px,1.26cqw,20px);
}
#board { top:var(--edge); left:var(--edge); max-width:76% }
#strip,.team,.identity,.gauge,.heading,.result { display:flex; align-items:center }
#strip,#card,#summary,#network,#radar { border-radius:.3em; box-shadow:0 2px 6px #04132838 }
#strip { width:fit-content; background:var(--ink); overflow:hidden; height:2.12em }
#period,#number,#summary .heading { background:var(--lime); color:var(--ink); font-weight:850 }
#period,#number,#score { display:grid; place-items:center; align-self:stretch }
#period { padding:0 .62em; font-size:.78em }
#clock { padding:0 .55em }
#added { color:var(--lime); padding-right:.5em; font-size:.87em }
.team { gap:.42em; padding:0 .65em; height:100%; background:#1b3046 }
.mark { display:block; flex:none; height:.56em; width:.56em; border:1px solid var(--paper) }
.home { border-radius:50%; background:var(--paper) }
.away { background:var(--ink); outline:1px solid var(--ink) }
#score { background:var(--paper); color:var(--ink); padding:0 .55em; font-weight:900; white-space:pre }
#penalties,#finalPenalties {
  color:var(--lime); background:#1b3046; white-space:nowrap; font-weight:850;
  border-radius:.25em; padding:.32em .6em
}
#penalties { width:fit-content; margin-top:.2em }
#finalPenalties { font-size:.8em }
#calls { margin-top:.3em; font-size:max(10px,.8em) }
#calls div,#network,#name { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
#calls div { background:var(--glass); width:fit-content; max-width:100%; padding:.44em .8em; margin-top:.15em; border-left:.3em solid var(--lime) }
#calls .countdown { background:var(--lime); color:var(--ink); font-weight:850; border-color:var(--ink) }
/* The integration toolbar occupies the upper-right corner, including Skip replay. */
#signals { right:var(--edge); top:calc(1rem + 44px); max-width:40%; font-size:clamp(10px,1cqw,16px) }
#signals div { margin-left:auto; width:fit-content; max-width:100%; padding:.55em .75em }
#network { background:var(--ink); color:#ffdb8d }
#replay { background:var(--lime); color:var(--ink); border-radius:.3em; font-weight:900; margin-top:.3em }
#replay::before { content:'▶'; margin-right:.6em }
#network::before { content:'!'; margin-right:.6em; color:var(--ink); background:#ffdb8d; padding:0 .35em; border-radius:50% }
#card { bottom:var(--edge); left:var(--edge); background:var(--glass); width:min(14em,46%); padding-bottom:.45em; overflow:hidden }
.identity { gap:.5em; background:var(--ink); height:2em; margin-bottom:.38em; padding-right:.55em }
#number { min-width:2.1em; font-size:1.04em }
#next,.gauge { color:#d5e0e9; font-size:max(9px,.68em); letter-spacing:.06em }
#next { margin-left:auto; white-space:nowrap; flex:none }
.gauge { height:1.32em; margin:0 .85em; justify-content:space-between }
.gauge span { width:calc(100% - 3.2em); height:.5em; background:#465568 }
.gauge i { width:var(--fill,0%); display:block; height:100%; background:var(--paper) }
#power i { background:var(--lime) }
#radar { bottom:var(--edge); right:var(--edge); padding:.55em; background:rgba(9,24,43,.68); width:clamp(106px,min(16cqw,39cqh),240px) }
#pitch { position:relative; aspect-ratio:105/68; outline:1px solid #fffae97a }
svg { position:absolute; width:100%; height:100%; stroke:#fffae97a; stroke-width:.6; fill:none }
#players i,#ball { position:absolute; transform:translate(-50%,-50%); height:max(5px,.44em); width:max(5px,.44em) }
#players .home { box-shadow:0 0 0 1px var(--ink) }
#players .selected,#players .next { z-index:1; outline:1px solid var(--paper); outline-offset:2px }
#players .selected { outline:2px solid var(--lime) }
#players .next { outline-style:dashed }
#ball { z-index:2; background:var(--lime); rotate:45deg; transform-origin:top left; box-shadow:0 0 0 1px var(--ink) }
#cursor::before,#players .selected::before {
  content:'';
  position:absolute; width:1em; height:.68em; background:var(--lime);
  clip-path:polygon(0 0,50% 20%,100% 0,50% 100%);
}
#cursor { left:0; top:0; width:1em; height:.68em; filter:drop-shadow(0 1px 1px var(--ink)); font-size:clamp(12px,1.6cqw,24px) }
#players .selected::before { bottom:calc(100% + 5px); left:50%; transform:translateX(-50%); width:.74em; height:.46em }
#summary {
  bottom:var(--edge); left:50%; transform:translateX(-50%); width:min(24em,96%);
  background:var(--glass); overflow:hidden; --row:1.75em
}
#summary:where(:has(#recent:not([hidden]))) { width:min(43em,96%) }
:host(.inline) { position:relative; display:block; container-type:inline-size }
:host(.inline) #summary {
  position:static; transform:none; margin:auto; width:min(50em,100%); font-size:clamp(11px,1.6cqw,17px)
}
.heading { justify-content:space-between; padding:.45em .9em; font-size:max(10px,.83em) }
.result { justify-content:center; gap:.68em; background:var(--ink); font-size:1.18em; padding:.4em 0 }
#finalScore { color:var(--lime); font-weight:900 }
#details { display:flex; text-align:center; font-size:max(10px,.9em) }
#numbers { flex:1.15; min-width:0 }
#recent { flex:1; min-width:0; border-left:1px solid #fffae938 }
.label { padding:.42em; background:#1b3046; letter-spacing:.08em; color:var(--lime) }
#statsTitle { display:grid; grid-template-columns:23% 1fr 23% }
.more::after { content:' ↓' }
.scroll { max-height:calc(4 * var(--row)); overflow:auto; pointer-events:auto; scrollbar-width:thin; scrollbar-color:var(--lime) #1b3046 }
.scroll:focus-visible { outline:2px solid var(--lime); outline-offset:-2px }
table { width:100%; border-spacing:0; table-layout:fixed }
td,th,li { height:var(--row); border-bottom:1px solid #fffae926; padding:0 }
td { width:23% }
th { color:#d5e0e9; font-weight:600 }
tr[title] th { text-decoration:underline dotted; text-underline-offset:.18em; cursor:help }
#controlNote {
  margin:0; padding:.45em .7em; color:#d5e0e9; background:#1b3046; text-transform:none;
  font-weight:550; letter-spacing:normal; line-height:1.25; text-align:center; white-space:pre-line
}
ol { list-style:none; margin:0; padding:0 }
li { height:auto; line-height:var(--row); overflow-wrap:anywhere; padding-inline:.25em }
@media (min-height:690px) {
  @container (min-width:641px) {
    :host(.inline) .scroll { max-height:calc(10 * var(--row)) }
    :host(.inline) #statScroll { max-height:none }
    :host(.inline) #statsHeading::after { content:none }
  }
}
/* A 480 × 270 lobby leaves 85px, or 68px after the rematch message wraps. */
@media (max-height:500px) {
  :host(.inline) { height:100%; min-height:68px; container-type:size; overflow:visible }
}
@container (min-width:390px) and (max-width:640px) {
  :host(.inline) #summary:not([hidden]) {
    display:grid; grid-template-columns:1.15fr 1fr; grid-template-rows:20px auto;
    --row:16px
  }
  :host(.inline) .result { grid-area:1/1; padding:0 .6em; gap:.3em; font-size:12px }
  :host(.inline) #finalScore { margin-inline:auto }
  :host(.inline) #finalPenalties { font-size:10px; padding:.3em .4em; margin-left:auto }
  :host(.inline) .heading { grid-area:1/2; padding:0 .6em; gap:.4em }
  :host(.inline) #details { grid-area:2/1/3/3 }
  :host(.inline) #statsTitle { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
  :host(.inline) #eventsTitle { padding:0; line-height:var(--row) }
  :host(.inline) #events { max-height:calc(3 * var(--row)) }
}
@container (min-width:390px) and (max-width:640px) and (height < 84px) {
  :host(.inline) #statScroll { max-height:calc(3 * var(--row)) }
  :host(.inline) #events { max-height:calc(2 * var(--row)) }
}
@container (width < 390px) {
  #details { display:block }
  #events { max-height:calc(2 * var(--row)) }
}
@container (max-width:600px) {
  #board:has(~ #signals #replay:not([hidden])) { top:calc(1rem + 44px) }
}
@container (max-width:560px) {
  #calls { max-width:50cqw }
  #radar { padding:5px }
}
`
