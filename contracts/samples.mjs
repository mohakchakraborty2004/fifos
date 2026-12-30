// @ts-check
import { DEFAULT_SETTINGS, PROTOCOL_VERSION as v, RECONNECT_MS } from './index.mjs'
import { clubs, rosterVersion } from '../roster/index.mjs'

// Static contract examples only. No match or practice code consumes these frames.
const anchors = [[-49,0],[-32,-22],[-33,-8],[-33,8],[-32,22],[-19,0],
  [-12,-12],[-12,12],[-5,-21],[-3,0],[-5,21]]

/** @returns {import('./index.mjs').Player[]} */
function examplePlayers() {
  return /** @type {const} */ ([0, 1]).flatMap(team => {
    const sign = team === 0 ? 1 : -1
    const club = clubs[team]
    return club.xi.map((id, i) => {
      const player = club.players.find(p => p.id === id)
      if (!player) throw new Error('Missing fixture player ' + id)
      const { position, role, number, attributes } = player
      const [x,z] = anchors[i]
      const pos = { x: sign*x, z }
      return { id, team, position, role, number, attributes: /** @type {import('./index.mjs').Attributes} */ ({...attributes}), pos,
        home: {...pos}, vel: {x:0,z:0}, facing: {x:sign,z:0}, stamina:1, balance:1,
        stride:0, recovery:0, yellow:0, red:false }
    })
  })
}

export function samples() {
  const matchId = 'sample-1'
  const serverTime = 1800000000000
  const settings = { ...DEFAULT_SETTINGS }
  /** @type {(nickname:string,clubId:string)=>import('./index.mjs').Seat} */
  const seat = (nickname,clubId) => ({nickname,connected:true,clubId,ready:true,loaded:false})
  const home = seat('Ada','CBA')
  const away = seat('Paz','VGR')
  /** @type {import('./index.mjs').Room} */
  const room = {code:'K6M9QX', paired:true, seats:[home,away], settings, phase:'lobby'}
  /** @type {import('./index.mjs').State} */
  const live = {
    matchId, seed:42, tick:600, phase:'live', period:1, clock:10, added:0,
    score:[0,0], attack:[1,-1], settings, clubs:['CBA','VGR'], players:examplePlayers(),
    ball:{pos:{x:-2,y:0.11,z:0},vel:{x:12,y:0,z:0},spin:{x:0,y:0,z:-10}},
    lastTouch:null, possession:0, selected:[clubs[0].xi[9],clubs[1].xi[9]],
    nextSelected:[clubs[0].xi[8],clubs[1].xi[8]], restart:null, advantage:null,
    offside:null, events:[], stats:[{},{}]
  }
  /** @type {import('./index.mjs').Command} */
  const command = {tick:601,seq:4,matchId,move:{x:1,z:0},aim:{x:1,z:0},
    action:'through',edge:'release',held:0.2,sprint:false,shield:false,assist:0.5}
  const goal = structuredClone(live)
  goal.tick = 840
  goal.clock = 14
  goal.phase = 'goal'
  goal.score = [1,0]
  goal.ball.pos = {x:52.8,y:1,z:0}
  goal.events.push({id:matchId+':1',tick:840,type:'goal',team:0,playerId:live.selected[0]})
  const restart = structuredClone(goal)
  restart.tick = 1020
  restart.phase = 'restart'
  restart.restart = {kind:'kickoff',team:1,pos:{x:0,z:0},takerId:live.selected[1]}
  restart.possession = 1
  restart.ball = {pos:{x:0,y:0.11,z:0},vel:{x:0,y:0,z:0},spin:{x:0,y:0,z:0}}
  restart.events.push({id:matchId+':2',tick:1020,type:'restart',team:1})
  /** @type {import('./index.mjs').ServerMessage} */
  const lobby = {v,type:'lobby',room}
  /** @type {import('./index.mjs').ServerMessage} */
  const load = {v,type:'load',matchId,seed:live.seed,rosterVersion,room:{...room,phase:'loading',matchId}}
  /** @type {(import('./index.mjs').ServerMessage|import('./index.mjs').ClientMessage)[]} */
  const reconnect = [
    {v,type:'disconnect',seat:1,serverTime,until:serverTime+RECONNECT_MS},
    {v,type:'resume',token:'sample-only'},
    {v,type:'welcome',seat:1,token:'sample-fresh',room:{...room,matchId,phase:'live',
      seats:[{...home,loaded:true},{...away,loaded:true}]}},
    {v,type:'snapshot',state:live,ack:3,serverTime:serverTime+500}
  ]
  return {lobby,load,live,command,goal,restart,reconnect}
}
