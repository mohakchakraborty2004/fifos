import * as THREE from 'three'
import { createPitch, pitch } from '../pitch/index.mjs'
import { chooseKits } from '../identity/index.mjs'
import { effectiveKeeper } from '../contracts/keeper.mjs'
import { clubs } from '../roster/index.mjs'

/** Orthographic match view for browsers without WebGL2. Use B01's actual paint mesh. */
export function createOverview(canvas) {
  const ctx = canvas.getContext('2d')
  const field = createPitch(THREE,new THREE.Scene())
  const vertices = field.lines.geometry.getAttribute('position')
  const paint = new Path2D()
  for (let i=0; i<vertices.count; i+=3) {
    paint.moveTo(vertices.getX(i),vertices.getZ(i))
    paint.lineTo(vertices.getX(i+1),vertices.getZ(i+1))
    paint.lineTo(vertices.getX(i+2),vertices.getZ(i+2))
    paint.closePath()
  }
  field.dispose()
  let scale
  function resize() {
    canvas.width = innerWidth
    canvas.height = innerHeight
    scale = Math.min(innerWidth/(pitch.length+10),innerHeight/(pitch.width+10))
    ctx.setTransform(scale,0,0,scale,innerWidth/2,innerHeight/2)
  }
  function dot(x,z,r,fill,edge) {
    ctx.beginPath()
    ctx.arc(x,z,r,0,2*Math.PI)
    ctx.fillStyle = fill
    ctx.fill()
    ctx.strokeStyle = edge
    ctx.lineWidth = .14
    ctx.stroke()
  }
  function draw(s,_dt,_seat,replay,ballTick,_direct,_players,ballView) {
    const kits = chooseKits(...s.clubs.map(id => clubs.find(c => c.id === id)))
    ctx.fillStyle = '#0c2524'
    ctx.fillRect(-innerWidth/scale,-innerHeight/scale,2*innerWidth/scale,2*innerHeight/scale)
    for (let i=0;i<14;i++) {
      ctx.fillStyle = i%2 ? '#347b4a' : '#307446'
      ctx.fillRect(i*pitch.length/14-pitch.halfLength,-pitch.halfWidth,pitch.length/14,pitch.width)
    }
    ctx.fillStyle = '#e2ffdf'
    ctx.fill(paint)
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = .18
    for (const sign of [-1,1]) ctx.strokeRect(sign*pitch.postX,-pitch.postZ,
      sign*pitch.net.depth,pitch.postZ*2)
    const keepers = [effectiveKeeper(s,0),effectiveKeeper(s,1)]
    for (const p of s.players) {
      if (p.red) continue
      const kit = kits[(p.team ? 'away':'home')+(p===keepers[p.team] ? 'Keeper':'')]
      dot(p.pos.x,p.pos.z,1,kit.primary,kit.secondary)
      ctx.textAlign = 'center'
      ctx.font = 'bold 1.1px system-ui'
      ctx.fillStyle = kit.secondary
      ctx.fillText(p.number,p.pos.x,p.pos.z+.4)
    }
    const {x,y,z} = replay && ballView && Number.isFinite(ballTick) && ballTick>s.tick ? ballView.pos : s.ball.pos
    dot(x,z,.44,'#12251c','#17361e')
    dot(x,z-y*.55,.51,'#ffffff','#17232f')
  }
  resize()
  return {quality:'overhead',draw,resize,dispose(){canvas.width = 0},forward:()=>({x:0,z:-1}),configure(){},
    project:({x,z})=>({x:innerWidth/2+x*scale,y:innerHeight/2+(z-1.6)*scale})}
}
