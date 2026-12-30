// @ts-check
/**
 * FIFOS 1.0. Shared browser/server vocabulary. Plain JSON except for Context.
 * Metres from centre, seconds, +Y up, +Z near camera, +X home attack H1.
 * Team 0 is home. Each tuple is in team order. Presentation is read-only.
 */
export const VERSION = '1.0'
export const PROTOCOL_VERSION = 1
export const WS_PATH = '/ws'
export const TICK_HZ = 60
export const DT = 1 / TICK_HZ
export const REPLICATION_HZ = 20
export const RECONNECT_MS = 45_000
export const DEFAULT_SETTINGS = Object.freeze({
  halfSeconds: 360, knockout: false, weather: 'dry', stadium: 'Harbour'
})

/** @typedef {0|1} Team */
/** @typedef {{x:number,z:number}} V2 */
/** @typedef {{x:number,y:number,z:number}} V3 */
/** @typedef {'GK'|'DF'|'MF'|'FW'} Position */
/** @typedef {{halfSeconds:number,knockout:boolean,weather:string,stadium:string}} Settings */
/** @typedef {{primary:string,secondary:string,shorts:string,socks:string}} Kit Hex colours. */
/**
 * @typedef {Object} Attributes Ratings 1..99
 * @property {number} pace
 * @property {number} acceleration
 * @property {number} passing
 * @property {number} shooting
 * @property {number} control
 * @property {number} strength
 * @property {number} tackling
 * @property {number} stamina
 * @property {number} handling
 * @property {number} composure
 */
/**
 * @typedef {Object} RosterPlayer
 * @property {string} id Stable across matches
 * @property {string} name
 * @property {string} shortName
 * @property {string} shirtName
 * @property {number} number
 * @property {Position} position
 * @property {string} role
 * @property {number} height Metres
 * @property {string} foot
 * @property {Attributes} attributes
 */
/**
 * @typedef {Object} Club
 * @property {string} id Same as abbr
 * @property {string} name
 * @property {string} abbr
 * @property {Kit} home
 * @property {Kit} away
 * @property {Kit} keeper
 * @property {string} formation
 * @property {RosterPlayer[]} players
 * @property {string[]} xi Player IDs
 * @property {string} captain Player ID
 */
/**
 * @typedef {Object} Impact Authoritative contact onset. Direction is a world-space unit vector.
 * @property {number} tick
 * @property {number} dx
 * @property {number} dz
 * @property {number} strength 0..1
 * @property {'pressure'|'stumble'|'fall'|'slide'} kind
 * @property {number} durationTicks
 */
/**
 * @typedef {Object} Player
 * @property {string} id
 * @property {Team} team
 * @property {Position} position
 * @property {string} role
 * @property {number} number
 * @property {Attributes} attributes
 * @property {V2} pos
 * @property {V2} vel
 * @property {V2} facing Unit vector
 * @property {V2} home
 * @property {number} stamina 0..1
 * @property {number} balance 0..1
 * @property {number} stride 0..1
 * @property {number} recovery Seconds
 * @property {Impact} [impact]
 * @property {{target?:(V3 & {t:number})|null} & Record<string,unknown>} [keeper] World intercept, t seconds to arrival
 * @property {number} yellow
 * @property {boolean} red
 */
/** @typedef {'setup'|'countdown'|'kickoff'|'live'|'stoppage'|'restart'|'goal'|'halftime'|'extra'|'shootout'|'fulltime'} Phase */
/** @typedef {'kickoff'|'throw'|'goalKick'|'corner'|'drop'|'direct'|'indirect'|'penalty'} RestartKind */
/** @typedef {{kind:RestartKind,team:Team,pos:V2,takerId?:string}} Restart */
/** @typedef {{playerId:string,color:'yellow'|'red',reason:string}} Card */
/** @typedef {{type:'goal'|'restart'|'play'|'advantage'|'card'|'miss',shootout?:boolean,attempt?:number,penaltyComplete?:boolean,team:Team,reason:string,playerId?:string,restart?:Restart,t?:number,cards?:Card[]}} Decision */
/** @typedef {'kick'|'touch'|'tackle'|'save'|'net'|'post'|'whistle'|'goal'|'card'|'restart'|'sub'|'half'|'fulltime'} EventType */
/** @typedef {'L'|'R'} Foot Anatomical side, independent of the direction of attack. */
/** @typedef {{type:'net',id:string,tick:number,t:number,part:'side'|'back'|'roof',pos:V3,normal:V3,speed:number}} NetHit */
/** @typedef {{id:string,tick:number,type:EventType,playerId?:string,team?:Team,pos?:V2|V3,t?:number,foot?:Foot,contactPoint?:V3} & Record<string,unknown>} Event */
/** @typedef {{playerId:string,team:Team,kind:string,tick:number,t:number,pos:V3,deliberate:boolean,save:boolean,foot?:Foot,contactPoint?:V3}} Touch */
/** @typedef {{pos:V3,vel:V3,spin:V3,heldBy?:string|null}} Ball */
/**
 * @typedef {Object} State
 * @property {string} matchId
 * @property {number} seed Unsigned integer
 * @property {number} [countdown] Seconds to kickoff
 * @property {number} tick Integer at 60 Hz
 * @property {Phase} phase
 * @property {1|2|3|4} period
 * @property {number} clock Game seconds in this period
 * @property {number} added Game seconds
 * @property {[number,number]} score Lifecycle alone updates score on a referee decision
 * @property {[1,-1]|[-1,1]} attack
 * @property {Settings} settings
 * @property {[string,string]} clubs
 * @property {Player[]} players
 * @property {Ball} ball
 * @property {Touch|null} lastTouch
 * @property {Team|null} possession
 * @property {[string,string]} selected
 * @property {[string,string]} nextSelected
 * @property {Restart|null} restart
 * @property {(Restart & {tick:number,t:number,otherTouched:boolean,dropFirstPlayerId?:string})|null} [lastRestart]
 * @property {{score:[number,number],team:Team,takerId:string,attempt:number,kicks:object[]}|null} [shootout]
 * @property {boolean} [penaltyExtended]
 * @property {object|null} advantage
 * @property {object|null} offside
 * @property {Event[]} events
 * @property {[object,object]} stats
 */
/** @typedef {'none'|'pass'|'driven'|'through'|'loft'|'cross'|'cutback'|'oneTwo'|'shot'|'placed'|'power'|'chip'|'volley'|'header'|'tackle'|'slide'|'shoulder'|'contain'|'rush'|'switch'|'run'|'cancel'} Action */
/**
 * @typedef {Object} Command AI and human use the same commands
 * @property {number} tick
 * @property {number} seq Strictly increasing for this match and seat
 * @property {string} matchId
 * @property {V2} move
 * @property {V2} aim
 * @property {Action} action
 * @property {'press'|'release'|'hold'} edge
 * @property {number} held Seconds
 * @property {boolean} sprint
 * @property {boolean} shield
 * @property {number} assist 0..1
 */
/**
 * @typedef {Object} Contact
 * @property {string} playerId
 * @property {Team} team
 * @property {string} kind
 * @property {number} t Tick fraction 0..1
 * @property {V3} pos Collider centre at t
 * @property {Foot} [foot] Omit for headers, hands and unknown contacts
 * @property {number} radius
 * @property {V3} vel Collider m/s
 * @property {boolean} [save]
 * @property {boolean} [deliberate]
 * @property {V3} [impulse] Net momentum change in N s, applied once
 * @property {V3} [spin] Absolute world target in rad/s
 * @property {string} id
 */
/**
 * @typedef {Object} KeeperContactEvidence Opposing body contact while the keeper retains hand control
 * @property {'keeperContact'} type
 * @property {string} playerId Opponent
 * @property {Team} team Opponent's team
 * @property {string} victimId Keeper holding the ball
 * @property {V2} pos Opponent's position before separation
 * @property {number} t Estimated pair contact fraction in this tick
 * @property {number} depth Overlap in metres before separation
 * @property {number} playerIn Opponent velocity toward the keeper in m/s, signed
 * @property {number} keeperIn Keeper velocity toward the opponent in m/s, signed
 * @property {number} speed Opponent ground speed in m/s
 * @property {number} moveStrength Command magnitude capped at one, zero during recovery
 * @property {number} drive Inward component of the unit-limited move command, zero during recovery
 */
/**
 * @typedef {Object} KeeperApproachEvidence One movement report per opposing player during hand control
 * @property {'keeperApproach'} type
 * @property {string} playerId Opponent
 * @property {Team} team Opponent's team
 * @property {string} victimId Keeper holding the ball
 * @property {number} preIn Inward velocity after movement, before collisions, in m/s
 * @property {number} targetIn Desired inward velocity from movement in m/s
 * @property {number} deltaIn Net inward velocity change from bodies other than the holder in m/s
 */
/**
 * @typedef {Object} Context Per tick. Only physics integrates ball and writes touches and lastTouch.
 * @property {number} tick Authoritative simulation tick
 * @property {{tick:number}|null} [pendingPenalty] Private origin of an unresolved non-shootout penalty
 * @property {boolean} [penaltyExtended] B12 projected extension on this tick, before the referee rules
 * @property {Team} [advantageFoulTeam] Offending team when a goal or boundary restart supersedes this tick’s advantage
 * @property {boolean} [disciplineEnabled]
 * @property {(s:State,seat:Team,outId:string,inId:string,ctx:Context)=>{ok:boolean,reason?:string}} [substitute]
 * @property {number} dt
 * @property {()=>number} rng Seeded [0,1)
 * @property {(type:EventType,data?:object)=>Event} emit
 * @property {Record<string,Command>} commands
 * @property {Contact[]} contacts
 * @property {Touch[]} touches
 * @property {object[]} evidence Includes KeeperContactEvidence and KeeperApproachEvidence during hand control
 * @property {boolean} [authoritativeHeld] An accepted human taker command has a host-bounded duration, including zero.
 * @property {Map<string,V2>} [keeperTargets] Desired world velocities in m/s by player ID before applying traction on a held-ball step
 * @property {ReadonlySet<string>} [recoveryLocked] Players whose movement input was locked on entry to a held-ball step
 * @property {V3} prevBall
 * @property {number} [ballSampleAt] Fraction of this tick to sample at advantage expiry, inclusive of 0 and 1
 * @property {{t:number,pos:V3,vel:V3,heldBy:string|null}} [ballSample] Ball at the requested instant, after simultaneous contacts
 * @property {Team|null} [prevPossession] Team in control at tick start, explicitly null for a loose ball
 * @property {Touch|null} [prevLastTouch] Last touch before physics, explicitly null if none. Older contexts may omit it.
 * @property {{pos:V3,t:number}[]} path
 * @property {Club[]} clubs
 */
/** @typedef {{nickname:string,connected:boolean,clubId:string|null,ready:boolean,loaded:boolean,swap?:boolean,rematch?:boolean,tacticsSeq?:number,lineup?:{xi:string[],formation:string,width:string}}} Seat */
/** @typedef {{code:string,hostSeat?:Team,paired:boolean,seats:[Seat|null,Seat|null],settings:Settings,phase:string,matchId?:string}} Room Public fields only. Paired codes stay sealed after a seat leaves. */
/**
 * @typedef {{v:1} & (
 *   {type:'create',nickname:string} | {type:'join',code:string,nickname:string} |
 *   {type:'resume',token:string} | {type:'resumed',resumeId:string} | {type:'choose',clubId:string} |
 *   {type:'settings',settings:{halfSeconds?:number,knockout?:boolean,weather?:string,stadium?:'Harbour'}} | {type:'ready',ready:boolean} |
 *   {type:'loaded',matchId:string} | {type:'input',command:Command} |
 *   {type:'ping',time:number} | ({type:'tactics'} & Record<string,unknown>) |
 *   {type:'swap'|'pause'|'rematch'|'changeTeams'|'leave'|'forfeit'|'skip'}
 * )} ClientMessage
 */
/** @typedef {{v:1,type:'snapshot',state:State,ack:number,serverTime:number,revision?:number,inputSeq?:number}} Snapshot */
/** @typedef {{v:1,type:'delta',matchId:string,tick:number,baseTick:number,patch:Partial<State>,ack:number,serverTime:number,revision?:number}} Delta Shallow replace at matching baseTick. */
/**
 * @typedef {Snapshot | Delta | ({v:1} & (
 *   {type:'welcome',seat:Team,token:string,room:Room,resumeId?:string} | {type:'resumed',resumeId:string} |
 *   {type:'lobby',room:Room} |
 *   {type:'error',code:string,message:string} |
 *   {type:'load',matchId:string,seed:number,rosterVersion:string,room:Room} |
 *   {type:'event',event:Event} | {type:'pong',time:number} |
 *   {type:'disconnect',seat:Team,until:number,serverTime:number} | {type:'closed',reason:string}
 * ))} ServerMessage Times are epoch milliseconds. De-duplicate event IDs across all messages.
 */

export const JOINTS = Object.freeze([
  'hips', 'spine', 'chest', 'neck', 'head',
  ...['left', 'right'].flatMap(side =>
    ['Shoulder', 'Arm', 'ForeArm', 'Hand', 'UpLeg', 'Leg', 'Foot', 'Toe'].map(name => side + name))
])
