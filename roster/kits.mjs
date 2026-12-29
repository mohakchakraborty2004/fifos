/**
 * Clean shirt by default. Primary and secondary also give the club palette.
 * @param {string} primary
 * @param {string} secondary
 */
export function kit(primary, secondary, shorts = primary, socks = primary, pattern = 'plain') {
  return { primary, secondary, shorts, socks, pattern };
}

/** @typedef {ReturnType<typeof kit>} Kit */
/** @typedef {{id:string, home:Kit, away:Kit, keeper:Kit}} ClubKits */

const reserves = [
  kit('#FF4900', '#271635'), kit('#F03280', '#210D32'),
  kit('#12D6BE', '#092D36'), kit('#7253EC', '#FFFFFF'), kit('#008A50', '#FFFFFF'),
];
const referees = [
  kit('#14161B', '#FFFFFF'), kit('#FF7137', '#201A24'), kit('#BBFF32', '#112727'),
  kit('#38B7FF', '#121632'), kit('#44F646', '#151A14'),
];

/** @param {string} hex */
function rgb(hex) {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

/** @param {string} hex */
function luminance(hex) {
  const [r, g, b] = rgb(hex).map(v => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** @param {string} a @param {string} b */
export function contrast(a, b) {
  const x = luminance(a) + 0.05;
  const y = luminance(b) + 0.05;
  return Math.max(x, y) / Math.min(x, y);
}

// Outfields must separate even in grayscale. For the other three shirts
// allow either strong hue separation or a large difference in lightness.
/** @param {string} a @param {string} b */
function distinct(a, b) {
  const [r, g, bl] = rgb(a);
  const [r2, g2, bl2] = rgb(b);
  return Math.hypot(r - r2, g - g2, bl - bl2) >= 150 || contrast(a, b) >= 3;
}

/**
 * Prefer both first strips if legible, then change the visitors. Keeper
 * alternates and officials are chosen jointly, including for mirror matches.
 * @param {ClubKits} home Home club
 * @param {ClubKits} away Visiting club
 */
export function selectKits(home, away) {
  for (const h of [home.home, home.away]) {
    for (const a of [away.home, away.away]) {
      if (contrast(h.primary, a.primary) < 4 || contrast(h.shorts, a.shorts) < 3 || contrast(h.socks, a.socks) < 3) continue;
      for (const hk of [home.keeper, ...reserves]) {
        if (![h, a].every(k => distinct(k.primary, hk.primary))) continue;
        for (const ak of [away.keeper, ...reserves]) {
          if (![h, a, hk].every(k => distinct(k.primary, ak.primary))) continue;
          const officials = referees.find(ref => [h, a, hk, ak].every(k => distinct(k.primary, ref.primary)));
          if (officials) return { home: h, away: a, homeKeeper: hk, awayKeeper: ak, officials };
        }
      }
    }
  }
  throw new Error('No readable kits for ' + home.id + ' vs ' + away.id);
}
