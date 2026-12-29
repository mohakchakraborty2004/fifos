// One shared sheet. Portraits occupy six rows, shirts and limbs the last
// two. Each portrait has a front, three-quarter and profile view. The
// lighting and parallax of the body come from the individual seated rig.
export function supporterArt(T) {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1024
  const c = canvas.getContext('2d')
  let seed = 19377
  function noise() {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 4294967296
  }
  function tile(index, paint) {
    c.save()
    c.translate(index % 8 * 128, Math.floor(index / 8) * 128)
    c.beginPath()
    c.rect(2, 2, 124, 124)
    c.clip()
    paint()
    c.restore()
  }
  function oval(fill, x, y, w, h, angle = 0) {
    c.fillStyle = fill
    c.beginPath()
    c.ellipse(x, y, w, h, angle, 0, Math.PI * 2)
    c.fill()
  }
  function path(style, points, width) {
    c.beginPath()
    for (const point of points) {
      if (point.length === 2) c.lineTo(...point)
      else c.quadraticCurveTo(...point)
    }
    if (width) {
      c.strokeStyle = style
      c.lineWidth = width
      c.lineJoin = c.lineCap = 'round'
      c.stroke()
    } else {
      c.fillStyle = style
      c.fill()
    }
  }
  function gradient(x, y, w, h, colours) {
    const g = c.createLinearGradient(x, y, w, h)
    colours.forEach((v, i) => g.addColorStop(i / (colours.length - 1), v))
    return g
  }

  function portrait(style, angle) {
    const hair = ['#251d1b','#2c201c','#18151b','#825332','#171416','#3b261b',
      '#20181a','#b48957','#242228','#52342b','#4a3229','#afa7a1',
      '#211d21','#ad6c44','#1c191a','#553529'][style]
    const long = [1,5,7,10,13].includes(style)
    const curls = [2,6,9,13].includes(style)
    const cap = style === 4 || style === 12
    const beard = [0,6,11,15].includes(style)
    const centre = 64 - angle * 9
    const nose = centre + 17 * angle
    const face = gradient(29,91,95,41,['#73463c','#be8272','#e8b395','#ffd6b4'])
    const shadow = 'rgba(63,26,21,.36)'
    c.translate(64,0)
    c.scale(.93 + .04 * (style % 5),1)
    c.translate(-64,0)
    if (long) oval(hair,centre-5,76,41,57,-.09)
    if (style === 5 || style === 14) oval(hair,centre-23,24,17,17)
    path('#87523f',[[48,78],[79,76],[85,116],[63,124],[41,116]])
    oval(shadow,63,91,18,16)
    oval(face,centre,57,34,41)
    const jaw = centre + angle*7
    path(face,[[centre-32,59],[centre-27,90,jaw-10,100],[jaw+7,107,jaw+18,99],
      [centre+34,87,centre+34,57]])
    if (angle===2) path('#eab088',[[nose-6,52],[nose+8,73],[nose-5,76]])
    if (beard) {
      path(hair,[[centre-32,62],[jaw-18,87,jaw+6,86],[centre+29,85,centre+32,66],
        [centre+30,99,jaw+10,104],[centre-21,104,centre-32,62]])
    }
    if (style !== 8) {
      oval(hair,centre-8,34,29,23)
      oval(hair,centre+6,32,31,style%3 ? 14 : 9,style%2 ? .2 : -.18)
      oval(hair,centre-27,51,9,21,-.25)
      if (!angle) oval(hair,centre+29,49,6,14,.15)
      if (curls) for (let k=0;k<52;k++) {
        const a = noise()*3.8-.45
        oval(hair,centre+32*Math.cos(a),40-22*Math.sin(a),6+noise()*6,5+noise()*7)
      }
      oval('rgba(255,230,202,.13)', centre-6,25,22,4,-.23)
    }
    if (cap) {
      const colour = style===4 ? '#264e60' : '#87374a'
      oval(colour,centre,31,37,21)
      oval('#171e29',centre+13,45,43,6,.05)
      oval(colour,centre+13,42,44,5,.05)
    }
    const ear = centre - 31 + 8*angle
    oval('#b97a5a',ear,68,6,10,-.3)
    oval(shadow,ear,68,3,6)
    if (!angle) oval('#ce8e6e',centre+33,67,4,9)
    for (const side of [-1,1]) {
      if (side === 1 && angle === 2) continue
      const x = nose + side * (14-angle*2) - angle*3
      oval(shadow,x,60,10,5)
      path('#422f2a',[[x-9,55],[x,50,x+8,55]],3)
      oval('#392521',x,61,5,2.3)
      if (style===3 || style===10) oval('#26202a',x,60,12,8)
    }
    path(shadow,[[nose-3,62],[nose-4,75],[nose+4,75]],3)
    path('#ffce9d',[[nose+1,60],[nose+4,71]],3)
    oval('#592e29',nose-angle*3,85,8-angle*2,style%3 ? 2 : 4,.06)
    if (beard) path(hair,[[nose-12,85],[nose,77,nose+8,84]],4)
    if (long) oval(hair,ear-5,84,8,36,.12)
  }

  function jacket(style) {
    const shirt = gradient(4,70,121,22,['#54596c','#c3c4cb','#ffffff','#7c8799'])
    const ink = '#46485a', light = '#ffffff'
    path(shirt,[[40,5],[89,5],[112,13,122,30],[114,119],[65,126,14,119],[6,30],[10,14,40,5]])
    path('rgba(10,18,29,.28)',[[10,39],[34,81],[25,96],[19,70]])
    path('rgba(15,21,32,.16)',[[102,21],[114,86],[78,97],[98,77]])
    if (style===1 || style===8) for (let x=22;x<118;x+=34) {
      path(ink,[[x,15],[x+2,119]],13)
    }
    if (style===5 || style===9) path(ink,[[11,43],[117,43]],21)
    if (style===3 || style===7) path(ink,[[64,15],[64,117]],4)
    if (style===2 || style===4) path(ink,[[26,12],[99,109]],19)
    path(ink,[[39,9],[64,style%2 ? 35 : 22],[89,9]],8)
    if (style%3) oval(light,91,36,6,5)
    for (let k=0;k<7;k++) {
      const x=noise()*74+21, y=54+noise()*48
      path('rgba(8,9,18,.21)',[[x,y],[x+14,y+3,x+25,y-3]],3)
    }
    if (style===4 || style===6 || style===11) {
      path(ink,[[19,19],[38,16],[47,91]],17)
      path(ink,[[105,19],[89,14],[76,77]],15)
      for (let k=0;k<4;k++) {
        path(light,[[32+k*2,27+k*18],[45+k*2,25+k*18]],7)
        path(light,[[80-k*3,24+k*15],[93-k*3,26+k*15]],6)
      }
    }
  }

  for (let angle=0;angle<3;angle++) for (let style=0;style<16;style++) {
    tile(angle*16+style,()=>portrait(style,angle))
  }
  for (let i=0;i<12;i++) tile(48+i,()=>jacket(i))
  for (const i of [60,61,62,63]) tile(i,()=>{
    const skin = i===61 || i===62
    const fill = gradient(5,55,120,63,skin ? ['#805149','#e8af96','#ffceb5','#a56753']
      : ['#777b85','#fafaff','#e9eded','#8d9098'])
    if (i===62) {
      oval(fill,63,64,43,54)
      oval(fill,98,74,16,29,.27)
      for (let i=0;i<3;i++) path('rgba(95,49,40,.46)',[[30,39+12*i],[60,41+12*i]],4)
    } else {
      c.fillStyle = fill
      c.beginPath()
      c.roundRect(6,4,116,120,[35,35,18,18])
      c.fill()
    }
  })
  const atlas = new T.CanvasTexture(canvas)
  // Sample the original paint values. A square in the shader approximates
  // linear reflectance and keeps antialiased edge colours through mipmaps.
  atlas.minFilter = T.LinearMipmapNearestFilter
  atlas.name = 'Harbour supporters'
  return atlas
}
