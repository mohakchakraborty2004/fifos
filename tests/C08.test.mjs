import test from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { planKeepers, keeperContacts } from '../keeper/index.mjs'

const dt = 1/60
const feet = () => ({x:0,z:0})

function fixture({keeperX=-51, x=-43, y=1, z=0, vx=-16, vy=2.3, vz=0, spin=0} = {}) {
  const pos = {x:keeperX,z:0}
  const p = {
    id:'GK0', team:0, position:'GK', role:'GK', number:1,
    attributes:{handling:84,pace:65,acceleration:70,stamina:80,strength:80,control:70,
      passing:65,shooting:30,tackling:38,composure:84},
    pos, vel:feet(), facing:{x:1,z:0}, home:{...pos}, stamina:1, balance:1, stride:0,
    recovery:0, yellow:0, red:false
  }
  return {
    matchId:'C08', tick:0, phase:'live', period:1, seed:1, attack:[1,-1],
    clock:0, added:0, score:[0,0], players:[p], settings:{weather:'dry',stadium:'Harbour',
      halfSeconds:360,knockout:false}, clubs:['CBA','VGR'], selected:['DF0','FW1'],
    nextSelected:['DF0','FW1'], restart:null, advantage:null, offside:null, events:[],
    stats:[{},{}], possession:1, lastTouch:null,
    ball:{pos:{x,y,z},vel:{x:vx,y:vy,z:vz},spin:{x:0,y:spin,z:0},heldBy:null}
  }
}

function tick(s, commands = {}, movePlayer) {
  const ctx = {commands, dt, contacts:[], touches:[], evidence:[], clubs:[],
    prevBall:{...s.ball.pos}, path:[], rng:() => 0.5, emit:() => assert.fail('unconfirmed event')}
  s.tick++
  const before = structuredClone(s.ball)
  planKeepers(s,ctx)
  // Unit scenarios hold the feet fixed to isolate glove travel.
  if (movePlayer) for (const p of s.players) movePlayer(p,ctx.commands[p.id],ctx)
  keeperContacts(s,ctx)
  assert.deepEqual(ctx.touches,[])
  assert.deepEqual(s.ball,{...before,heldBy:s.ball.heldBy})
  assert.ok(ctx.contacts.length <= 1)
  return ctx
}

// Small C04 launch / B02 free-flight fixture. Independently check the sphere
// separation at the proposed contact time. No synthetic touch on a miss.
function flight(s, limit=120, movePlayer) {
  for (let i=0; i<limit; i++) {
    const {contacts:[c]} = tick(s,{},movePlayer)
    const {pos:b, vel:v} = s.ball
    if (c) {
      assert.ok(c.t >= 0 && c.t <= 1 && c.save)
      const t = c.t * dt
      const separation = Math.hypot(b.x+v.x*t-c.pos.x,b.y+v.y*t-c.pos.y,b.z+v.z*t-c.pos.z)
      assert.ok(separation <= 0.11+c.radius+1e-9)
      assert.ok(c.radius <= 0.14 && Math.hypot(c.vel.x,c.vel.y,c.vel.z) <= (movePlayer ? 17 : 7.5)+1e-9)
      assert.equal(s.ball.heldBy,null)
      return c
    }
    b.x += v.x*dt
    b.z += v.z*dt
    b.y = Math.max(0.11,b.y + v.y*dt - 9.81*dt*dt/2)
    v.y = b.y === 0.11 ? 0 : v.y - 9.81*dt
    if (Math.abs(b.x) > 52.61) return null
  }
  return null
}

// B02 owns these writes. This test double confirms exactly one valid touch.
function confirm(s, c) {
  s.lastTouch = {tick:s.tick, playerId:c.playerId, team:c.team, kind:c.kind, t:c.t,
    pos:{...s.ball.pos}, save:c.save, deliberate:c.deliberate}
  for (const axis of ['x','y','z']) s.ball.vel[axis] += c.impulse[axis] / 0.43
  if (c.kind === 'catch') s.ball.heldBy = c.playerId
}

test('catch requires confirmation, then the AI distributes once from the held ball', () => {
  const s = fixture()
  const c = flight(s)
  assert.equal(c.kind,'catch')
  const miss = structuredClone(s)
  miss.ball.pos.z = 4
  tick(miss)
  assert.equal(miss.ball.heldBy,null)
  confirm(s,c)
  s.ball.pos = {x:-50.6,y:1.2,z:0}
  const receiver = {...s.players[0],position:'DF',id:'DF0',pos:{x:-35,z:-6}}
  s.players.push(receiver)
  let release
  for (let i=0; i<120 && !release; i++) release = tick(s).contacts[0]
  assert.equal(release.kind,'throw')
  assert.equal(s.ball.heldBy,null)
  assert.equal(release.deliberate,true)
  assert.equal(release.save,false)
  assert.deepEqual(release.pos,s.ball.pos)
  assert.ok(release.impulse.x > 0 && release.impulse.z < 0)
  confirm(s,release)
  assert.deepEqual(tick(s).contacts,[])
})

test('driven shot spills live, recovers and can make a second save', () => {
  const s = fixture({x:-40,vx:-31,vy:1.7})
  const c = flight(s)
  assert.equal(c.kind,'parry')
  confirm(s,c)
  assert.equal(s.ball.heldBy,null)
  assert.ok(s.ball.vel.x > 0 && Math.abs(s.ball.vel.z) > 1)
  assert.deepEqual(tick(s).contacts,[])
  s.ball = fixture({x:-45,vx:-12,vy:2}).ball
  s.lastTouch = {playerId:'FW1',team:1,kind:'shot',tick:s.tick,t:0,deliberate:true,save:false,pos:s.ball.pos}
  assert.equal(flight(s).kind,'catch')
})

test('chip clears an advanced keeper and drops below the bar', () => {
  const s = fixture({keeperX:-44,x:-35,y:0.11,vx:-13,vy:7.8})
  assert.equal(flight(s),null)
  assert.ok(s.ball.pos.x < -52.61 && s.ball.pos.y < 2.33 && s.ball.pos.y > 0.11)
})

test('a late shot inside the post beats a keeper at full stretch', () => {
  const s = fixture({x:-41,vx:-31,z:3.3,vy:1.6})
  assert.equal(flight(s),null)
  assert.ok(s.ball.pos.x < -52.61)
  assert.ok(s.players[0].keeper.dive > 0)
  assert.ok(Math.abs(s.players[0].keeper.hand.z) < 2.1)
})

test('lateral dive, low smother, high tip and cross punch have finite reach', () => {
  const wide = fixture({z:1.4,vx:-13})
  assert.equal(flight(wide).kind,'catch')
  assert.equal(wide.players[0].keeper.mode,'dive')
  assert.equal(flight(fixture({x:-46,y:0.11,vx:-7,vy:0})).kind,'catch')
  assert.equal(flight(fixture({y:2.22,vy:2.35})).kind,'tip')
  assert.equal(flight(fixture({x:-50.58,y:1.9,z:-8,vx:0,vy:2.45,vz:16})).kind,'punch')
  assert.equal(flight(fixture({spin:80})).kind,'parry')
})

test('reaction accounts for sight lines and momentum, preserves manual input', () => {
  const s = fixture({z:1.4})
  const screened = structuredClone(s)
  screened.players.push({...s.players[0],id:'DF0',position:'DF',pos:{x:-47,z:0.7}})
  const wrong = structuredClone(s)
  wrong.players[0].vel.z = -3
  const manual = {action:'none',move:{x:0,z:-1},aim:{x:1,z:0}}
  assert.equal(tick(s,{GK0:manual}).commands.GK0,manual)
  tick(screened)
  tick(wrong)
  assert.ok(screened.players[0].keeper.delay > s.players[0].keeper.delay)
  assert.ok(wrong.players[0].keeper.delay > s.players[0].keeper.delay)
})

test('position follows angle, cover, rush and end changes', () => {
  const s = fixture({keeperX:-50,x:-31,z:7,vx:0,vy:0})
  const base = tick(s).commands.GK0
  assert.ok(base.move.z > 0 && base.move.x > 0)
  s.players.push({...s.players[0],id:'DF0',position:'DF',pos:{x:-40.5,z:3.5}})
  assert.ok(tick(s).commands.GK0.move.x < base.move.x)
  assert.equal(tick(s,{DF0:{action:'rush',edge:'hold'}}).commands.GK0.sprint,true)
  s.attack = [-1,1]
  s.players[0].pos.x = 50
  s.ball.pos.x = 31
  assert.ok(tick(s).commands.GK0.move.x < 0)
})

test('no glove intervention outside the box, on a backpass or at a restart', () => {
  const outside = fixture({keeperX:-34,x:-27})
  const pass = fixture()
  pass.lastTouch = {team:0,kind:'pass',deliberate:true,save:false,playerId:'DF0'}
  const restart = fixture()
  restart.phase = 'restart'
  for (const s of [outside,pass,restart]) assert.equal(flight(s),null)
})

test('manual early release and idle-controller deadline both produce a throw', () => {
  for (const early of [false,true]) {
    const s = fixture()
    s.ball.heldBy = 'GK0'
    s.ball.pos = {x:-50.6,y:1.2,z:0}
    const cmd = {action:early ? 'pass' : 'none',edge:'release',aim:{x:1,z:1}}
    let c
    for (let i=0; i<310 && !c; i++) c = tick(s,{GK0:cmd}).contacts[0]
    assert.equal(c.kind,'throw')
    assert.ok(early ? s.tick === 1 : s.tick >= 300 && s.tick <= 301)
  }
})

test('shootout attempts alternate keepers at +X even after a change of ends', () => {
  for (const attempt of [1,2]) {
    const s = fixture({keeperX:52.5, x:41.5, vx:16, vy:3})
    s.phase = 'shootout'
    s.shootout = {attempt}
    s.attack = attempt === 1 ? [-1,1] : [1,-1]
    s.players.push({...s.players[0],id:'GK1',team:1})
    const c = flight(s)
    assert.equal(c.kind,'catch')
    assert.equal(c.team,attempt % 2)
    assert.ok(c.pos.x < 52.5 && c.pos.x > 52)
    confirm(s,c)
    const release = {action:'pass',edge:'release',aim:{x:-1,z:0}}
    assert.deepEqual(tick(s,{[c.playerId]:release}).contacts,[])
  }
})

test('in-flight snapshot reproduces a dive and its exact tick fraction', () => {
  const s = fixture({z:1.55})
  for (let i=0; i<17; i++) flight(s,1)
  assert.equal(s.players[0].keeper.mode,'dive')
  const replay = JSON.parse(JSON.stringify(s))
  const c = flight(s)
  assert.equal(c.save,true)
  assert.deepEqual(flight(replay),c)
})

// Also exercise the actual launch and movement planners in an integrated tree.
if (['strike','movement'].every(dir => existsSync(new URL(`../${dir}/index.mjs`, import.meta.url)))) {
  test('C04 launches against B03 footwork with fixture ball flight', async () => {
    const {planStrikes} = await import('../strike/index.mjs')
    const {movePlayer} = await import('../movement/index.mjs')
    for (const [action,held,opts,expected] of [
      ['shot',0,{x:-41},'catch'],
      ['power',0.7,{x:-41},'parry'],
      ['chip',0.51,{x:-31,keeperX:-41},null],
      ['power',0.7,{x:-42,z:3.3},null]
    ]) {
      const s = fixture({y:0.11,vy:0,vx:0,...opts})
      const shooter = {...s.players[0],position:'FW',id:'FW1',team:1,
        pos:{x:opts.x+0.5,z:opts.z??0}, facing:{x:-1,z:0},attributes:{...s.players[0].attributes,shooting:49}}
      s.players.push(shooter)
      const cmd = {matchId:s.matchId,tick:1,seq:1,action,edge:'release',held,assist:0,aim:{x:-1,z:0},move:feet()}
      const ctx = tick(s,{FW1:cmd},movePlayer)
      planStrikes(s,ctx)
      const kick = ctx.contacts[0]
      assert.equal(kick.kind,action)
      confirm(s,{...kick,save:false,deliberate:true})
      s.ball.spin = kick.spin
      const c = flight(s,120,movePlayer)
      assert.equal(c?.kind ?? null,expected)
      if (!expected) assert.ok(s.ball.pos.x < -52.61 && s.ball.pos.y < 2.33)
    }
  })
}
