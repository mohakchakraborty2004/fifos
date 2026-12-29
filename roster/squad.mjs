// Fixed world edition. Only the permanent registration key drives each player's
// stream, so changing a shirt number or reordering a squad cannot reroll anyone.
export const worldSeed = 0x5c71d3a9;

/** @param {string} id @returns {(limit:number) => number} */
function stream(id) {
  let state = worldSeed;
  for (const ch of id) state = Math.imul(state ^ ch.charCodeAt(0), 16777619);
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * limit);
  };
}

const attributeKeys = /** @type {const} */ ([
  'pace', 'acceleration', 'passing', 'shooting', 'control',
  'strength', 'tackling', 'stamina', 'handling', 'composure',
]);
/** @typedef {Record<typeof attributeKeys[number], number>} Attributes */

// Position, secondary roles, characteristic trait, ratings in attributeKeys order.
// Keepers are specialists with no secondary outfield role.
/** @satisfies {Record<string, ['GK'|'DF'|'MF'|'FW', string[], string, number[]]>} */
const profiles = {
  GK: ['GK', [], 'claims crosses',       [54, 59, 61, 16, 54, 78, 31, 65, 83, 79]],
  RB: ['DF', ['RWB', 'RM'], 'overlaps', [81, 79, 73, 52, 72, 69, 76, 86, 13, 69]],
  LB: ['DF', ['LWB', 'LM'], 'overlaps', [80, 81, 74, 51, 74, 68, 75, 85, 14, 70]],
  CB: ['DF', ['DM'], 'marks tightly',   [65, 60, 67, 41, 64, 86, 84, 74, 12, 75]],
  DM: ['MF', ['CM', 'CB'], 'screens',   [70, 72, 79, 60, 75, 81, 82, 84, 13, 80]],
  CM: ['MF', ['DM', 'AM'], 'late runs', [73, 75, 82, 67, 81, 71, 71, 86, 12, 79]],
  AM: ['MF', ['CM', 'SS'], 'slips passes through', [76, 82, 84, 76, 86, 62, 51, 74, 11, 83]],
  RM: ['MF', ['RW', 'RWB'], 'crosses early', [84, 85, 77, 67, 79, 64, 63, 83, 11, 72]],
  LM: ['MF', ['LW', 'LWB'], 'crosses early', [85, 84, 78, 66, 79, 63, 62, 84, 12, 73]],
  RW: ['FW', ['RM', 'LW'], 'runs at defenders', [89, 88, 74, 75, 83, 61, 40, 77, 10, 74]],
  LW: ['FW', ['LM', 'RW'], 'runs at defenders', [88, 89, 73, 76, 84, 60, 41, 78, 11, 73]],
  ST: ['FW', ['SS'], 'attacks near post', [79, 77, 65, 85, 77, 81, 36, 74, 12, 82]],
  SS: ['FW', ['ST', 'AM'], 'runs beyond', [85, 87, 74, 82, 81, 69, 37, 76, 11, 79]],
};

const origins = [
  'Cinderbay', 'Valeglass', 'Brackenweir', 'Orra Spit', 'Dunwake', 'Larkfen',
  'Kestrel Step', 'Violet Quay', 'San Ero', 'Keldu Pass', 'Ishimo', 'Nerak',
  'Yara Sound', 'North Eshen', 'Talun', 'Koro Reach', 'Sola Mesa', 'Mirro Isle',
];

/** @param {ReturnType<typeof stream>} pick @param {number} strength */
function appearance(pick, strength) {
  /** @param {string[]} items */
  const choose = (items) => items[pick(items.length)];
  const build = strength >= 80 ? choose(['broad', 'powerful']) : choose(['lean', 'athletic', 'compact']);
  return {
    build,
    body: {
      shoulderScale: (strength >= 80 ? 105 + pick(10) : 90 + pick(16)) / 100,
      legScale: (94 + pick(13)) / 100,
      torsoScale: (94 + pick(13)) / 100,
    },
    face: {
      skin: choose(['#542F26', '#784031', '#91543A', '#B57350', '#CA8962', '#DFA079', '#EBB48E', '#F3CAA6']),
      hair: choose(['#191414', '#352922', '#513521', '#683621', '#95523A', '#B78346', '#D5B071']),
      style: choose(['buzz', 'crop', 'waves', 'twists', 'coils', 'part', 'bun', 'fade', 'shaved']),
      beard: choose(['none', 'none', 'stubble', 'goatee', 'short']),
      eyes: choose(['#34231D', '#553F2B', '#6E7947', '#58768B']),
      jawScale: (85 + pick(31)) / 100,
      noseScale: (84 + pick(33)) / 100,
      browScale: (88 + pick(25)) / 100,
    },
  };
}

/**
 * @typedef {import('./kits.mjs').ClubKits & {
 *   name:string, town:string, stadium:string, supporters:string, formation:string,
 *   crest:{motif:string, silhouette:string, detail:string},
 *   tactics:{style:string, width:string, press:string, risk:string}
 * }} ClubInfo
 * @typedef {[key:string, name:string, number:number, role:keyof typeof profiles,
 *   age:number, cm:number, foot:'L'|'R', specialty?:(string|string[]), ratings?:Partial<Attributes>]} Entry
 */

/**
 * Registration rows are saved in match order, keeper first, lines right to
 * left, then 12 substitutes. Heights in source rows are in centimetres.
 * @param {ClubInfo} info Club details including tactics and kits
 * @param {Partial<Attributes>} bias Club adjustments to positional ratings
 * @param {[number,number,number,number,number]} duties Shirt numbers for captain, penalty, free kick, left and right corners
 * @param {Entry[]} rows Registration, full name, shirt, role, age, cm, foot, special trait, ratings
 */
export function squad(info, bias, duties, rows) {
  const players = rows.map(([key, name, number, role, age, cm, foot, specialty = [], ratings]) => {
    const id = info.id + '-' + key;
    const pick = stream(id);
    const [position, secondaryPositions, trait, base] = profiles[role];
    const attributes = /** @type {Attributes} */ (Object.fromEntries(attributeKeys.map((stat, i) => {
      const value = base[i] + (bias[stat] ?? 0) + pick(13) - 6;
      return [stat, Math.min(99, Math.max(1, value))];
    })));
    Object.assign(attributes, ratings);
    const shortName = name.slice(name.lastIndexOf(' ') + 1);
    return {
      id, name, shortName, shirtName: shortName.toUpperCase(), number, position, role,
      secondaryPositions: [...secondaryPositions], age, height: cm / 100, foot,
      weakFoot: 2 + pick(4), traits: [trait].concat(specialty), attributes,
      birthplace: pick(4) === 0 ? info.town : origins[pick(origins.length)],
      ...appearance(pick, attributes.strength),
    };
  });

  const ids = players.map(player => player.id);
  const [captain, penalty, freeKick, leftCorner, rightCorner] = duties.map(number => {
    const taker = players.find(player => player.number === number);
    if (!taker) throw new Error(info.id + ' missing shirt ' + number);
    return taker.id;
  });
  return {
    ...info, abbr: info.id, players, xi: ids.slice(0, 11), bench: ids.slice(11),
    captain, setPieces: { penalty, freeKick, leftCorner, rightCorner },
  };
}
