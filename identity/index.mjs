import { selectKits } from '../roster/index.mjs'
import { sewBadge } from './crests.mjs'

export { badge } from './crests.mjs'
export { kitSurface } from './surface.mjs'

/** @typedef {import('../contracts/index.mjs').Kit & {pattern?:string}} Kit */
/** @typedef {import('../contracts/index.mjs').Club} Club */
/** @typedef {import('../contracts/index.mjs').RosterPlayer | import('../contracts/index.mjs').Player} Player */

/**
 * Use the same clash decisions as team selection, including keeper reserves.
 * @param {Parameters<typeof selectKits>[0]} homeClub
 * @param {Parameters<typeof selectKits>[1]} awayClub
 * @returns {{home:Kit, away:Kit, homeKeeper:Kit, awayKeeper:Kit, official:Kit}}
 */
export function chooseKits(homeClub, awayClub) {
  const { home, away, homeKeeper, awayKeeper, officials } = selectKits(homeClub, awayClub)
  return { home, away, homeKeeper, awayKeeper, official: officials }
}

// Each panel is 256 units square. Leave the middle of the back clear for type.
const fronts = new Map([
  ['trim', 'M0 0H82L42 15H0ZM174 0H256V15H214ZM0 21H30L21 24H0ZM226 21H256V24H235Z'],
  ['diagonal-sash', 'M12 0H51L256 236V256H234ZM0 0 222 256H218L0 5Z'],
  ['cuffs', 'M0 0H36L14 76 22 161 0 202ZM256 0H220L242 76 234 161 256 202Z'],
  ['pinstripes', 'M31 0H34V256H31ZM79 0H82V256H79ZM127 0H130V256H127ZM175 0H178V256H175ZM223 0H226V256H223Z'],
  ['chevron', 'M0 45 128 111 256 45V72L128 138 0 72ZM0 80 128 146 256 80V84L128 150 0 84Z'],
  ['shoulders', 'M0 0H94L23 43 0 99ZM256 0H162L233 43 256 99ZM18 64 48 36 29 62ZM238 64 208 36 227 62Z'],
  ['collar', 'M64 0H192L164 48 128 28 92 48Z'],
  ['hoop', 'M0 100H256V120H0ZM0 125H256V128H0Z'],
])

/** @typedef {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} Context */
/** @param {Context} ctx @param {Kit} kit @param {boolean} keeper */
function fabric(ctx, kit, keeper) {
  ctx.fillStyle = kit.primary
  ctx.fillRect(0, 0, 512, 256)
  ctx.fillStyle = kit.secondary

  // Tonal jacquard, with a different cut for keeper shirts. At distance
  // mipmaps average this into the primary rather than a second team colour.
  ctx.globalAlpha = keeper ? .055 : .028
  const rib = new Path2D(keeper
    ? 'M0 0 32 32 0 64V48L16 32 0 16Z'
    : 'M0 0H2V32H0ZM5 0H6V32H5Z')
  const step = keeper ? 64 : 32
  for (let x = 0; x < 512; x += step) {
    for (let y = 0; y < 256; y += step) {
      ctx.save()
      ctx.translate(x, y)
      ctx.fill(rib)
      ctx.restore()
    }
  }
  ctx.globalAlpha = 1

  const pattern = fronts.get(kit.pattern ?? 'plain')
  if (keeper) {
    ctx.fill(new Path2D('M0 0H77L0 62ZM256 0H179L256 62ZM0 74 83 6 76 19 0 81ZM256 74 173 6 180 19 256 81Z'))
  } else if (pattern) {
    ctx.fill(new Path2D(pattern))
  }
  // The sleeve itself uses B10's body material. Carry its cuff colour
  // around the armhole and down into the ventilated side gusset. Topstitch
  // along the same raglan curve used to generate the normal map.
  ctx.save()
  ctx.strokeStyle = kit.secondary
  ctx.lineWidth = 1.4
  ctx.setLineDash([2, 1])
  const raglan = new Path2D('M85.75 0Q41.75 57.5 38.5 115L30.5 256')
  const piping = new Path2D('M0 0H4V87L0 100Z')
  for (const [x, sign] of [[0, 1], [256, -1], [256, 1], [512, -1]]) {
    ctx.setTransform(sign, 0, 0, 1, x, 0)
    ctx.globalAlpha = .26
    ctx.stroke(raglan)
    ctx.globalAlpha = .48
    ctx.fill(piping)
  }
  ctx.restore()

  // Ribbed binding with a narrow inset stripe. Keep the centre of the
  // nape below the model's neck cutout (V ~ .95), even at broadcast LOD.
  ctx.fill(new Path2D('M72 0Q128 75 184 0ZM330 0Q384 44 438 0ZM375 19H393V26H375Z'))
  ctx.fillStyle = kit.primary
  ctx.fill(new Path2D('M356 0Q384 18 412 0Z'))
  ctx.fillStyle = kit.secondary
  ctx.strokeStyle = kit.primary
  ctx.lineWidth = 1.8
  ctx.stroke(new Path2D('M78 0Q128 62 178 0M338 0Q384 34 430 0'))
  ctx.fill(new Path2D('M0 180 7 246H0ZM249 246 256 180 263 246ZM512 180V246H505Z'))
  ctx.fillRect(0, 246, 512, 2)
  ctx.fillRect(0, 253, 512, 1)
}

// Cut-corner squad numerals on a 32 x 60 grid with a common stroke weight.
const numerals = [
  'M7 0H25L32 7V53L25 60H7L0 53V7Z',
  'M4 13 17 0H20V60M5 60H34',
  'M0 12V7L7 0H25L32 7V22L0 49V60H32',
  'M0 0H32V7L14 27H25L32 34V53L25 60H0',
  'M26 60V0H21L0 33V40H34',
  'M32 0H0V26H25L32 33V53L25 60H0',
  'M30 0H7L0 7V53L7 60H25L32 53V33L25 26H0',
  'M0 10V0H32V8L11 60',
  'M7 0H25L32 7V23L25 30H7L0 23V7ZM7 30 0 37V53L7 60H25L32 53V37L25 30',
  'M2 60H25L32 53V7L25 0H7L0 7V27L7 34H32',
]

/** @param {Context} ctx @param {Player} player @param {Club} club */
function lettering(ctx, player, club) {
  const shirt = 'shirtName' in player ? player : club.players.find(p => p.id === player.id)
  ctx.font = '900 26px sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText(shirt?.shirtName ?? '', 384, 65, 138)
  const digits = String(player.number)
  ctx.save()
  ctx.translate(384, 93)
  ctx.scale(1.6, 1.8)
  ctx.translate(-16 - (digits.length - 1) * 23, 0)
  ctx.lineWidth = 7
  ctx.lineJoin = 'bevel'
  ctx.strokeStyle = ctx.fillStyle
  for (const digit of digits) {
    ctx.stroke(new Path2D(numerals[Number(digit)]))
    ctx.translate(46, 0)
  }
  ctx.restore()
}

/**
 * Synchronous sRGB torso atlas for a white material. Viewed from outside,
 * front runs left to right at U 0..0.5, back at U 0.5..1. V 1 is the neck.
 * The caller owns the texture and should dispose it when changing shirts.
 * @param {typeof import('three')} THREE
 * @param {Club} club
 * @param {Kit} kit
 * @param {Player} player
 * @returns {import('three').Texture}
 */
export function kitTexture(THREE, club, kit, player) {
  const canvas = typeof document === 'undefined'
    ? new OffscreenCanvas(512, 256)
    : document.createElement('canvas')
  canvas.width = 512
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Kit texture requires a 2D canvas')
  fabric(ctx, kit, player.position === 'GK')
  sewBadge(ctx, club)
  lettering(ctx, player, club)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.name = `${club.id}-${player.id}-${kit.primary}`
  return texture
}
