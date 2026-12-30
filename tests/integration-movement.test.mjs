import {createPractice} from '../integration/practice.mjs'
import {createInput} from '../input/index.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {create,step} from '../integration/simulation.mjs'
import {createMatch} from '../host/match.mjs'
import {createLoop} from '../runtime/index.mjs'
import {encodeSnapshot} from '../sync/index.mjs'
import {matchFactory} from '../sim-qa/match.mjs'
import {command,place,xy} from '../sim-qa/support.mjs'

test('paired movement samples preserve both sprints and acknowledge only real inputs',async t=>{
  t.mock.timers.enable({apis:['Date'],now:100000})
  const make = await matchFactory(42)
  function run(batch) {
    const {s,runner,marker} = make()
    // Both players have open space and remain the nearest on their teams.
    place(runner,-4,0).facing = xy(-1)
    place(marker,4,0).facing = xy(1)
    const ack = []
    let loop
    const host = createMatch({
      config:{},monotonicNow:()=>Date.now(),simulation:{create:()=>s,step},codec:{encodeSnapshot},
      seats:[{socket:1},{socket:2}],createLoop(options){return loop=createLoop(options)},
      send(socket,packet) { ack[socket-1]=packet.ack },
      changed:assert.fail,failed:assert.fail
    })
    for (let i=0;i<120;i++) {
      if (i%batch===0) {
        for (let seq=i+1;seq<=i+batch;seq++) for (const seat of [0,1]) {
          host.input(seat,command(s,seat,{seq,tick:seq,move:xy(seat?1:-1),sprint:true}))
        }
      }
      loop.advance(1/60)
      t.mock.timers.tick(17)
      assert.deepEqual(s.selected,[runner.id,marker.id])
      if (s.tick%3===0) {
        const consumed = Math.ceil(s.tick/batch)*batch
        assert.deepEqual(ack,[consumed,consumed])
      }
    }
    assert.deepEqual(s.events,[])
    assert.ok(-runner.pos.x-4>11 && marker.pos.x-4>11)
    t.diagnostic(`Batch ${batch}: home ${(-runner.pos.x-4).toFixed(4)} m, away ${(marker.pos.x-4).toFixed(4)} m`)
    host.stop()
    return s
  }
  assert.deepEqual(run(1),run(2))
})

test('only an unchanged live selection can use a movement gap, without affecting selection or actions',async()=>{
  const make = await matchFactory(42)
  for (const seat of [0,1]) {
    const {s,teams} = make()
    const id = s.selected[seat]
    const carry = [null,null]
    const move = xy(seat?1:-1)
    carry[seat] = {playerId:id,move,sprint:true}
    const idle = [null,null]
    const connected = [true,true]
    const run = (input=idle,online=connected,gap=undefined) => {
      const state = structuredClone(s)
      step(state,input,online,gap)
      return state
    }
    const p = state => state.players.find(player=>player.id===id)
    const real = action => {
      const inputs = [null,null]
      inputs[seat] = command(s,seat,action)
      return inputs
    }
    const held = run(idle,connected,carry)
    assert.deepEqual(p(held),p(run(real({move,sprint:true}))))
    assert.notDeepEqual(p(held).vel,p(run()).vel)
    assert.deepEqual(held.nextSelected,run().nextSelected)
    assert.deepEqual(held.events,[])
    carry[seat].shield = true
    carry[seat].aim = xy(0,-1)
    for (const input of [real({}),real({matchId:'previous'}),real({action:'switch',edge:'press'})]) {
      assert.deepEqual(run(input,connected,carry),run(input))
    }
    const offline = [...connected]
    offline[seat] = false
    assert.deepEqual(run(idle,offline,carry),run(idle,offline))
    // Host saw the old ID at tick start, then C13 selects a closer player.
    const nearer = teams[seat][5]
    place(nearer,seat?3:-3,0)
    const switched = run(idle,connected,carry)
    assert.equal(switched.selected[seat],nearer.id)
    assert.deepEqual(switched,run())
  }
})

for (const team of [0,1]) {
  test('goal kick charge stays with connected seat '+team+' but never blocks its AI replacement',()=>{
    const s = create({clubs:['CBA','VGR'],matchId:'goal-kick',seed:42})
    s.phase = 'restart'
    s.restart = {kind:'goalKick',team,pos:xy(-47*s.attack[team],7)}
    const inputs = [null,null]
    inputs[team] = command(s,team,{action:'pass',edge:'press',held:.3})
    step(s,inputs)
    const {takerId,charge} = structuredClone(s.restart)
    assert.equal(charge.held,.3)
    const connected = [true,true]
    connected[1-team] = false
    for (let i=0;i<6;i++) step(s,undefined,connected)
    assert.deepEqual(s.restart.charge,charge)
    assert.equal(s.selected[team],takerId)

    const manual = structuredClone(s)
    inputs[team] = command(manual,team,{action:'pass',edge:'release'})
    step(manual,inputs,connected)
    assert.equal(manual.phase,'live')
    assert.equal(manual.lastTouch.kind,'pass')
    assert.equal(manual.events.filter(e=>e.type==='kick').length,1)

    connected[team] = false
    connected[1-team] = true
    step(s,undefined,connected)
    assert.equal(s.restart.charge,undefined)
    while (s.phase==='restart' && s.tick<62) step(s,undefined,connected)
    assert.equal(s.tick,61)
    assert.equal(s.phase,'live')
    assert.equal(s.lastTouch.playerId,takerId)
    assert.equal(s.lastTouch.kind,'loft')
    for (let i=0;i<12;i++) step(s)
    assert.equal(s.events.filter(e=>e.type==='kick').length,1)
  })
}

for (const team of [0,1]) {
  test('goal kick handoff after the delay signal respects the last legal tick for seat '+team,()=>{
    const s = create({clubs:['CBA','VGR'],matchId:'late-goal-kick',seed:42})
    s.phase = 'restart'
    s.restart = {kind:'goalKick',team,pos:xy(-47*s.attack[team],7)}
    const inputs = [null,null]
    inputs[team] = command(s,team,{action:'pass',edge:'press',held:.3})
    step(s,inputs)
    while (s.tick<481) step(s)
    assert.equal(s.restart.delaySignalled,true)
    assert.equal(s.discipline.countdown.seconds,5)
    const {takerId} = s.restart
    const connected = [true,true]
    connected[team] = false
    for (const tick of [482,780]) {
      while (s.tick<tick-1) step(s)
      assert.equal(s.restart.charge.held,.3)
      const handed = structuredClone(s)
      step(handed,undefined,connected)
      assert.equal(handed.phase,'live')
      assert.equal(handed.lastTouch.playerId,takerId)
      assert.equal(handed.lastTouch.kind,'loft')
      assert.equal(handed.lastTouch.tick,tick)
      for (let i=0;i<12;i++) step(handed)
      assert.equal(handed.events.filter(e=>e.type==='kick').length,1)
      assert.equal(handed.phase,'live')
    }

    // The human retains the same choice at tick 780. Neither a disconnect
    // nor an idle tick may extend the original deadline at tick 781.
    const manual = structuredClone(s)
    inputs[team] = command(manual,team,{action:'pass',edge:'release'})
    step(manual,inputs)
    assert.equal(manual.phase,'live')
    assert.equal(manual.lastTouch.kind,'pass')
    step(s)
    step(s,undefined,connected)
    assert.equal(s.tick,781)
    assert.equal(s.restart.kind,'corner')
    assert.equal(s.restart.team,1-team)
    assert.equal(s.events.filter(e=>e.type==='kick').length,0)
  })
}

function keyboard(target,code,down=true) {
  target.dispatchEvent(Object.assign(new Event(down?'keydown':'keyup',{cancelable:true}),{code}))
}

test('a confirmed one-two stays with the authoritative match across a seat restore',t=>{
  function play({restore=false,ordinary=false}={}) {
    const s=createPractice({seed:42}).getState()
    const seats=[{socket:1},null]
    const target=new EventTarget()
    const input=createInput({target})
    let loop, snapshot, control
    const host=createMatch({
      config:{},monotonicNow:()=>s.tick*1000/60,simulation:{create:()=>s,step},codec:{encodeSnapshot},
      seats,createLoop(options){return loop=createLoop(options)},
      send(socket,packet) { if (packet.type==='snapshot') snapshot=structuredClone(packet) },
      changed:assert.fail,failed:assert.fail
    })
    for (let tick=1;tick<=123;tick++) {
      if (tick===32 || tick===33) {
        if (!ordinary) keyboard(target,'KeyE',tick===32)
        keyboard(target,'KeyJ',tick===32)
      }
      if (tick===80) {
        seats[0].socket=null
        host.clear(0)
      }
      if (tick===83) {
        seats[0].socket=2
        if (restore) {
          host.restore(0)
          assert.equal(snapshot.state.tick,82)
          assert.deepEqual(snapshot.state.players,s.players)
          assert.equal(snapshot.state.selected[0],'CBA-osk')
        }
      }
      const c=seats[0].socket ? input.sample({tick,matchId:s.matchId,attacking:true}) : null
      if (c) host.input(0,c)
      loop.advance(1/60)
      if (tick===33) {
        assert.equal(s.lastTouch.tick,tick)
        assert.equal(s.lastTouch.kind,ordinary?'pass':'oneTwo')
        // Replay the exact kick velocity, spin and position without the run request.
        control=structuredClone(s)
        control.lastTouch.kind='pass'
        control.events.findLast(e=>e.type==='kick').kind='pass'
      } else if (tick>33) {
        step(control,[c,null],[!!c,false])
        if (tick<58) assert.deepEqual(s.players,control.players)
      }
    }
    input.dispose()
    host.stop()
    const depth=state=>state.players.find(p=>p.id==='CBA-sar').pos.x
    assert.equal(s.selected[0],'CBA-osk')
    assert.equal(s.lastTouch.playerId,'CBA-osk')
    assert.equal(s.lastTouch.kind,'dribble')
    const gain=depth(s)-depth(control)
    t.diagnostic(JSON.stringify({restore,ordinary,gain}))
    if (ordinary) assert.deepEqual(s.players,control.players)
    else assert.ok(gain>2)
    return s
  }
  assert.deepEqual(play({restore:true}),play())
  play({ordinary:true,restore:true})
})

test('shield and directional aim keep their cadence through real host input gaps',async t=>{
  const make = await matchFactory(42)
  function run(every,moving) {
    const {s,runner,marker} = make()
    place(runner,4,0)
    place(marker,-4,0)
    const inputs = ['KeyD','KeyA'].map(key=>{
      const target = new EventTarget()
      const input = createInput({target})
      assert.equal(input.getBindings().shield.key,'KeyC')
      for (const code of ['KeyC','ArrowUp',...(moving?[key]:[])]) keyboard(target,code)
      return {input,target}
    })
    let loop
    const ack = []
    const host = createMatch({
      config:{},monotonicNow:()=>s.tick*1000/60,simulation:{create:()=>s,step},codec:{encodeSnapshot},
      seats:[{socket:1},{socket:2}],createLoop(options){return loop=createLoop(options)},
      send(socket,packet) { ack[socket-1]=packet.ack },
      changed:assert.fail,failed:assert.fail
    })
    const frames = []
    const ticks = moving ? 60 : 12
    for (let i=0;i<ticks+6;i++) {
      if (i%every===0) inputs.forEach(({input,target},seat)=>{
        if (i===ticks) keyboard(target,'KeyC',false)
        const c = input.sample({tick:i+1,matchId:s.matchId,attacking:true,forward:xy(0,-1),dt:every/60})
        assert.equal(c.shield,i<ticks)
        assert.equal(c.action,'none')
        assert.deepEqual(c.aim,xy(0,-1))
        host.input(seat,c)
      })
      loop.advance(1/60)
      assert.deepEqual(s.selected,[runner.id,marker.id])
      if (s.tick%3===0) assert.deepEqual(ack,[1,1].map(()=>1+Math.floor(i/every)))
      frames.push([runner,marker].map(p=>[p.facing.x,p.facing.z,p.pos.x,p.pos.z,p.stride]))
    }
    host.stop()
    inputs.forEach(({input})=>input.dispose())
    assert.deepEqual(s.events,[])
    for (const [x,z] of frames[ticks-1]) assert.ok(Math.abs(x)<.01 && z<-.99)
    if (moving) for (const [x] of frames.at(-1)) assert.ok(Math.abs(x)>.3)
    return frames
  }
  for(const moving of [true,false]){
    const full=run(1,moving), half=run(2,moving), third=run(3,moving)
    assert.deepEqual(half,full)
    assert.deepEqual(third,full)
  }
})

test('a shield held before a keeper role change cannot steer the new keeper on a gap',async()=>{
  const make = await matchFactory(42)
  for (const team of [0,1]) for (const red of [false,true]) {
    const {s,teams} = make()
    const natural = teams[team].find(p=>p.position==='GK')
    natural.red = red
    const keeper = red ? teams[team].find(p=>!p.red) : natural
    place(keeper,-49*s.attack[team],0)
    s.selected[team]=keeper.id
    s.ball.heldBy=keeper.id
    s.ball.pos={...keeper.pos,y:1.1}
    const run = shield=>{
      const state=structuredClone(s)
      const carry=[null,null]
      carry[team]={playerId:keeper.id,move:xy(s.attack[team]),sprint:false,shield,aim:xy(0,-1)}
      step(state,undefined,undefined,carry)
      assert.equal(state.selected[team],keeper.id)
      assert.ok(state.players.find(p=>p.id===keeper.id).keeper)
      return state
    }
    assert.deepEqual(run(true),run(false))
  }
})

test('old shield and movement do not cross a restart or steer a replacement',async()=>{
  const make=await matchFactory(42)
  for (const team of [0,1]) {
    const {s,teams}=make()
    const id=s.selected[team]
    const carry=[null,null]
    carry[team]={playerId:id,move:xy(1),shield:true,aim:xy(0,-1),sprint:false}
    const check=()=>{
      const clean=structuredClone(s),gap=structuredClone(s)
      step(clean)
      step(gap,undefined,undefined,carry)
      assert.deepEqual(gap,clean)
    }
    const replacement=teams[team][5]
    s.selected[team]=replacement.id
    place(replacement,-3,0)
    check()
    s.selected[team]=id
    s.phase='restart'
    s.restart={kind:'direct',team,pos:xy(-20,0)}
    check()
  }
})

test('a stationary penalty taker recovers at rest and can move again after the shot',()=>{
  for (const team of [0,1]) {
    const initial=create({clubs:['CBA','VGR'],matchId:'planted',seed:42})
    const sign=initial.attack[team]
    initial.phase='restart'
    initial.restart={kind:'penalty',team,pos:xy(41.5*sign)}
    step(initial,[null,null],[true,true])
    const id=initial.restart.takerId
    const taker=s=>s.players.find(p=>p.id===id)
    Object.assign(taker(initial),{stamina:.51,balance:.7,recovery:2/60,stride:.3})
    function play(stance) {
      const s=structuredClone(initial)
      const p=taker(s)
      function input(fields) {
        const c=command(s,team,fields)
        step(s,team?[null,c]:[c,null],[true,true])
      }
      const trace=[]
      for (let i=0;i<6;i++) {
        input({...stance,action:'shot',edge:i?'hold':'press',held:.1})
        trace.push(structuredClone(p))
      }
      input({action:'cancel',edge:'press'})
      assert.equal(s.restart.charge,undefined)
      assert.equal(p.recovery,0)
      assert.ok(p.stamina>.51 && p.balance>.7)
      assert.equal(p.stride,.3)
      input({action:'shot',edge:'release',held:.5,aim:xy(.6*sign,.8),move:xy(0,1)})
      assert.equal(s.phase,'live')
      assert.equal(s.lastTouch.playerId,id)
      assert.equal(s.lastTouch.tick,s.tick)
      assert.ok(s.ball.vel.z>7 && sign*s.ball.spin.y>27)
      assert.equal(p.stride,.3)
      const spot={...p.pos}
      for (let i=0;i<15;i++) input({move:xy(0,-1)})
      assert.equal(s.selected[team],id)
      assert.ok(p.pos.z<spot.z && p.stride>.3)
      return trace
    }
    const standing=play({})
    assert.deepEqual(play({move:xy(.6,.8),sprint:true}),standing)
    assert.deepEqual(play({move:xy(-.6,-.8),shield:true,aim:xy(0,-1)}),standing)
  }
})

for (const team of /** @type {const} */ ([0,1])) {
  test('host charge stays with the player selected at receipt for seat '+team,async()=>{
    const {s,teams}= (await matchFactory(42))()
    const sign=s.attack[team]
    const receiver=teams[team][7]
    s.selected[team]=teams[team][8].id
    place(receiver,30*sign,0).facing=xy(sign)
    s.ball.pos={x:30.62*sign,y:.11,z:0}
    const run=(held=0,validated=false,samePlayer=false)=>{
      const state=structuredClone(s)
      if (samePlayer) state.selected[team]=receiver.id
      const c=Object.freeze(command(state,team,{action:'power',edge:'release',held}))
      step(state,team?[null,c]:[c,null],[true,true],[null,null],validated)
      assert.equal(state.selected[team],receiver.id)
      assert.equal(state.lastTouch?.playerId,receiver.id)
      assert.equal(c.held,held)
      return state.ball.vel
    }
    const tap=run()
    assert.deepEqual(run(.7,true),tap)
    assert.notDeepEqual(run(.7,false),tap)
    assert.deepEqual(run(.7,true,true),run(.7,false,true))
  })

  test('only validated human releases bypass legacy restart charge for seat '+team,async()=>{
    const {s}= (await matchFactory(42))()
    s.phase='restart'
    s.restart={kind:'direct',team,pos:xy(30*s.attack[team])}
    step(s)
    const hold=command(s,team,{action:'shot',edge:'hold',held:.5})
    step(s,team?[null,hold]:[hold,null])
    const run=(validated=false,held=0,connected=true,carry=false)=>{
      const state=structuredClone(s)
      const release=Object.freeze(command(state,team,{seq:0,action:'shot',edge:'release',held}))
      const seats=[true,true]
      seats[team]=connected
      step(state,team?[null,release]:[release,null],seats,carry?[null,null]:undefined,validated)
      return state
    }
    const tap=run(true)
    assert.equal(tap.lastTouch?.kind,'shot')
    assert.notDeepEqual(tap.ball.vel,run().ball.vel)
    assert.deepEqual(run(false,0,true,true),run())
    assert.deepEqual(run(true,.5).ball.vel,run().ball.vel)
    assert.deepEqual(run(true,0,false),run(false,0,false))
  })
}
