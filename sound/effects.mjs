// Original mono effects. Web Audio resamples this small bank to the device rate.
const rate = 24000
/** @typedef {(t:number) => number} Sample */
const tau = 2 * Math.PI

/** Local noise source. Audio never advances the simulation's random stream.
 * @param {number} seed
 */
function noise(seed) {
  return () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return seed / 2147483648
  }
}

/** Damped resonator, driven by noise for the bands of a crowd or a scrape.
 * @param {number} hz @param {number} width @returns {(input:number) => number}
 */
function band(hz, width) {
  const r = Math.exp(-Math.PI * width / rate)
  const angle = tau * hz / rate
  const a = 2 * r * Math.cos(angle)
  const b = r * r
  const gain = Math.sin(angle) * Math.sqrt(2 * (1 - b))
  let last = 0, prev = 0
  return input => {
    const next = gain * input + a * last - b * prev
    prev = last
    last = next
    return next
  }
}

// A short boot transient, falling ball resonance and a longer brush of grass.
// Parameters are pitch (Hz), body, snap, scuff and scuff decay (seconds).
const contacts = {
  kick:   [93, 0.53, 0.46, 0.14, 0.045],
  touch:  [126, 0.23, 0.19, 0.06, 0.028],
  save:   [82, 0.32, 0.68, 0.09, 0.038],
  tackle: [71, 0.36, 0.27, 0.33, 0.102]
}

/** @param {number[]} parameters @returns {Sample} */
function contact([pitch, body, snap, scuff, decay]) {
  const random = noise(pitch)
  const leather = band(940, 620)
  const grass = band(3100, 1700)
  return t => {
    const x = random()
    const phase = tau * pitch * (t + 0.019 * (1 - Math.exp(-65 * t)))
    return body * Math.sin(phase) * Math.exp(-25 * t)
      + snap * leather(x) * Math.exp(-132 * t)
      + scuff * grass(x) * Math.exp(-t / decay) * (0.75 + 0.25 * Math.sin(108 * t))
  }
}

/** @returns {Sample} */
function post() {
  const strike = contact(contacts.kick)
  return t => strike(t) * 0.7
    + 0.19 * Math.sin(tau * 449 * t) * Math.exp(-5 * t)
    + 0.14 * Math.sin(tau * 1213 * t) * Math.exp(-9 * t)
    + 0.12 * Math.sin(tau * 2082 * t) * Math.exp(-18 * t)
}

/** @returns {Sample} */
function net() {
  const random = noise(8761)
  const mesh = band(2360, 1500)
  const cord = band(490, 190)
  let tension = 0
  return t => {
    // Strings take up slack in a flurry, then settle.
    if (random() > 0.989) tension = 1
    tension *= 0.986
    const x = random()
    return (mesh(x) * (0.13 + 0.37 * tension) + cord(x) * 0.11) * Math.exp(-8 * t)
  }
}

/** @returns {Sample} */
function whistle() {
  const random = noise(717)
  let phase = 0
  return t => {
    const flutter = Math.sin(tau * 31 * t)
    const hz = 3340 + 26 * flutter - 370 * Math.exp(-95 * t) - 200 * t
    phase += tau * hz / rate
    return (0.095 * Math.sin(phase) + 0.052 * Math.sin(phase * 1.029) + 0.025 * random())
      * (0.82 + 0.18 * flutter) * Math.min(1, t * 70, (0.47 - t) * 12)
  }
}

/** @param {number} seed @param {number} excitement @returns {Sample} */
function stands(seed, excitement) {
  const random = noise(seed)
  const low = band(260, 145)
  const vowel = band(550 + excitement * 260, 185)
  const bright = band(1210 + excitement * 420, 360)
  const air = band(3100, 1150)
  // Scattered calls move independently inside the broad wash of voices.
  const calls = Array.from({ length: 6 }, () => ({
    x: 1, y: 0, cos: 1, sin: 0, level: 0,
    pitch: 265 + 85 * random() + 150 * excitement,
    speed: 3 + random(), offset: 3 * random()
  }))
  let frame = 0
  return t => {
    const x = random()
    let voices = 0
    // Update pitch at 100 Hz and rotate the oscillator per sample.
    const tune = frame++ % (rate / 100) === 0
    for (const call of calls) {
      if (tune) {
        const sway = Math.sin(t * call.speed + call.offset)
        const step = tau * call.pitch * (1 + 0.17 * sway + 0.04 * random()) / rate
        call.sin = Math.sin(step)
        call.cos = Math.cos(step)
        call.level = 1 + sway
      }
      const next = call.x * call.cos - call.y * call.sin
      call.y = call.x * call.sin + call.y * call.cos
      call.x = next
      voices += call.y * call.level
    }
    return 0.14 * low(x) + 0.16 * vowel(x) + 0.09 * bright(x)
      + (0.035 + 0.05 * excitement) * air(x) + 0.012 * voices
  }
}

/** @param {number} excitement @param {number} attack @param {number} decay @returns {Sample} */
function reaction(excitement, attack, decay) {
  const crowd = stands(901 + attack * 1000, excitement)
  return t => crowd(t) * Math.min(1, t / attack) * Math.exp(-Math.max(0, t - attack) / decay)
}

/** @param {BaseAudioContext} context */
export function createEffects(context) {
  /** @param {number} seconds @param {Sample} sample */
  function render(seconds, sample) {
    const buffer = context.createBuffer(1, Math.round(seconds * rate), rate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < data.length; i++) {
      data[i] = sample(i / rate) * Math.min(1, i / 12, (data.length - i - 1) / 480)
    }
    return buffer
  }

  // Crossfade the tail back over the head for a seamless stereo ambience.
  const bed = context.createBuffer(2, 6 * rate, rate)
  for (let channel = 0; channel < 2; channel++) {
    const data = bed.getChannelData(channel)
    const sample = stands(371 + channel, 0)
    for (let i = 0; i < data.length; i++) data[i] = sample(i / rate)
    for (let i = 0; i < rate; i++) {
      const angle = i / rate * Math.PI / 2
      data[i] = data[i] * Math.sin(angle) + sample(6 + i / rate) * Math.cos(angle)
    }
  }

  return {
    bed,
    kick: render(0.24, contact(contacts.kick)),
    touch: render(0.2, contact(contacts.touch)),
    save: render(0.24, contact(contacts.save)),
    tackle: render(0.53, contact(contacts.tackle)),
    post: render(1.05, post()),
    net: render(0.54, net()),
    whistle: render(0.47, whistle()),
    rise: render(1.65, reaction(0.46, 0.42, 0.42)),
    gasp: render(1.3, reaction(0.73, 0.08, 0.27)),
    roar: render(4.5, reaction(1, 0.23, 1.45))
  }
}
