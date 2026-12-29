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
#board,#card,#network,#summary,#radar {
  --edge:clamp(7px,2.4cqmin,28px);
  position:absolute; font-size:clamp(11px,1.26cqw,20px);
}
#board { top:var(--edge); left:var(--edge); max-width:76% }
#strip,.team,.identity,.gauge,.heading,.result,#stats div { display:flex; align-items:center }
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
#calls { margin-top:.3em; font-size:max(10px,.8em) }
#calls div,#network,#name { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
#calls div { background:var(--glass); width:fit-content; max-width:100%; padding:.44em .8em; margin-top:.15em; border-left:.3em solid var(--lime) }
#calls .countdown { background:var(--lime); color:var(--ink); font-weight:850; border-color:var(--ink) }
#network { right:var(--edge); top:var(--edge); padding:.55em .75em; max-width:26%; background:var(--ink); color:#ffdb8d; font-size:clamp(10px,1cqw,16px) }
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
#summary { bottom:var(--edge); left:50%; transform:translateX(-50%); width:min(22em,90%); background:var(--glass); overflow:hidden }
.heading,#stats div { justify-content:space-between; padding:.55em 1em; font-size:.83em }
.result { justify-content:center; gap:.68em; background:var(--ink); font-size:1.24em; padding:.52em 0 }
#finalScore { color:var(--lime); font-weight:900 }
#stats div { border-top:1px solid #fffae926 }
#stats div span:nth-child(2) { color:#d5e0e9 }
@container (max-width:560px) {
  #network { top:3.4em; max-width:40% }
  #calls { max-width:50cqw }
  #radar { padding:5px }
}
`
