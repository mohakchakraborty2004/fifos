import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { clubs, rosterVersion, selectKits, worldSeed } from '../roster/index.mjs';
import { contrast } from '../roster/kits.mjs';

const all = clubs.flatMap(c => c.players);
const hex = /^#[0-9A-F]{6}$/i;
const attributes = [
  'pace', 'acceleration', 'passing', 'shooting', 'control',
  'strength', 'tackling', 'stamina', 'handling', 'composure',
];

function unique(values) {
  assert.equal(new Set(values).size, values.length, 'Duplicate in ' + values.join(', '));
}

function integer(value, low, high) {
  assert.ok(Number.isInteger(value) && low <= value && value <= high, String(value));
}

test('eight distinct club identities and two-colour crest designs', () => {
  assert.equal(clubs.length, 8);
  assert.deepEqual(clubs.slice(0, 2).map(c => c.id), ['CBA', 'VGR']);
  for (const key of ['id', 'name', 'town', 'stadium', 'supporters']) {
    unique(clubs.map(c => c[key]));
    for (const club of clubs) assert.ok(club[key].trim());
  }
  unique(clubs.map(c => c.tactics.style));
  unique(clubs.map(c => c.crest.motif));
  unique(clubs.map(c => c.crest.silhouette));
  for (const club of clubs) {
    assert.match(club.id, /^[A-Z]{3}$/);
    assert.equal(club.abbr, club.id);
    for (const path of [club.crest.silhouette, club.crest.detail]) assert.match(path, /^M.+Z$/);
    for (const kit of [club.home, club.away, club.keeper]) checkKit(kit);
  }
});

test('184 named identities with varied faces, bodies, origins and complete ratings', () => {
  assert.equal(all.length, 184);
  for (const key of ['id', 'name', 'shortName', 'shirtName']) {
    unique(all.map(p => p[key].trim().toUpperCase()));
  }
  unique(all.map(p => JSON.stringify(p.face)));
  assert.ok(new Set(all.map(p => p.birthplace)).size >= 8);
  assert.ok(new Set(all.map(p => p.build)).size >= 4);
  for (const p of all) {
    assert.match(p.name, /^[A-Z][a-z]+ [A-Z][a-z]+$/);
    assert.doesNotMatch(p.name, /player|unknown|placeholder/i);
    assert.equal(p.shortName, p.name.split(' ')[1]);
    assert.equal(p.shirtName, p.shortName.toUpperCase());
    integer(p.number, 1, 99);
    integer(p.age, 18, 40);
    assert.ok(p.height >= 1.6 && p.height <= 2.1);
    assert.ok(['L', 'R'].includes(p.foot));
    integer(p.weakFoot, 1, 5);
    assert.ok(p.role && p.traits.length && p.traits.every(t => t.trim()));
    assert.ok(Array.isArray(p.secondaryPositions));
    if (p.position !== 'GK') assert.ok(p.secondaryPositions.length);
    assert.ok(!p.secondaryPositions.includes(p.role));
    assert.ok(p.birthplace && p.build && p.face.style);
    for (const color of [p.face.skin, p.face.hair, p.face.eyes]) assert.match(color, hex);
    for (const scale of [p.body.shoulderScale, p.body.legScale, p.body.torsoScale]) {
      assert.ok(scale > 0.8 && scale < 1.2);
    }
    for (const key of attributes) integer(p.attributes[key], 1, 99);
  }
});

for (const club of clubs) {
  test(club.id + ' has a legal XI, complete bench and assigned duties', () => {
    const { players, xi, bench, captain, formation, setPieces } = club;
    assert.equal(players.length, 23);
    unique(players.map(p => p.number));
    const counts = { GK: 0, DF: 0, MF: 0, FW: 0 };
    for (const player of players) {
      assert.ok(player.id.startsWith(club.id + '-'));
      counts[player.position]++;
    }
    assert.deepEqual(counts, { GK: 3, DF: 8, MF: 7, FW: 5 });
    assert.equal(xi.length, 11);
    assert.equal(bench.length, 12);
    unique([...xi, ...bench]);
    assert.deepEqual(new Set([...xi, ...bench]), new Set(players.map(p => p.id)));
    assert.ok(xi.includes(captain));
    for (const duty of ['penalty', 'freeKick', 'leftCorner', 'rightCorner']) {
      assert.ok(xi.includes(setPieces[duty]), duty);
    }
    const lines = formation.split('-').map(Number);
    const defenders = lines[0];
    const midfield = lines.slice(1, -1).reduce((a, b) => a + b);
    const forwards = lines.at(-1);
    assert.deepEqual(xi.map(id => players.find(p => p.id === id).position), [
      'GK', ...Array(defenders).fill('DF'), ...Array(midfield).fill('MF'), ...Array(forwards).fill('FW'),
    ]);
  });
}

test('rival starters and signature traits', () => {
  const [cba, vgr] = clubs;
  assert.equal(cba.name, 'Cinderbay Athletic');
  assert.equal(vgr.name, 'Valeglass Rovers');
  assert.equal(cba.formation, '4-3-3');
  assert.equal(vgr.formation, '4-4-2');
  assert.equal(vgr.home.pattern, 'diagonal-sash');
  const starter = (c, name) => c.players.find(p => p.name === name && c.xi.includes(p.id));
  const sarlo = starter(cba, 'Iven Sarlo');
  assert.equal(sarlo.id, cba.captain);
  assert.equal(sarlo.foot, 'L');
  assert.equal(sarlo.position, 'MF');
  assert.ok(sarlo.traits.includes('switches play early') && sarlo.attributes.passing >= 90);
  const orlen = starter(cba, 'Tavi Orlen');
  assert.equal(orlen.role, 'RW');
  assert.ok(orlen.traits.includes('cuts inside') && orlen.attributes.pace >= 90);
  const vesk = starter(vgr, 'Daro Vesk');
  const partner = vgr.players.find(p => p.role === 'SS' && vgr.xi.includes(p.id));
  assert.equal(vesk.role, 'ST');
  assert.ok(vesk.height > 1.9 && vesk.attributes.strength > 90);
  assert.ok(vesk.attributes.acceleration < partner.attributes.acceleration);
  assert.ok(partner.traits.includes('runs beyond'));
  const aven = starter(vgr, 'Nilo Aven');
  assert.equal(aven.position, 'GK');
  assert.ok(aven.traits.includes('rushes off line') && aven.traits.includes('vulnerable to chips'));
  const kits = selectKits(cba, vgr);
  assert.equal(kits.homeKeeper, cba.keeper);
  assert.equal(kits.awayKeeper, vgr.keeper);
});

function checkKit(kit) {
  for (const key of ['primary', 'secondary', 'shorts', 'socks']) assert.match(kit[key], hex);
  assert.ok(contrast(kit.primary, kit.secondary) >= 4, kit.primary);
}

test('all 64 fixtures separate outfields, both keepers and officials', () => {
  for (const home of clubs) {
    for (const away of clubs) {
      const match = selectKits(home, away);
      assert.equal(match.home, home.home);
      assert.ok([away.home, away.away].includes(match.away));
      for (const key of ['primary', 'shorts', 'socks']) {
        assert.ok(contrast(match.home[key], match.away[key]) >= (key === 'primary' ? 4 : 3));
      }
      const shirts = [match.home, match.away, match.homeKeeper, match.awayKeeper, match.officials];
      for (const [i, kit] of shirts.entries()) {
        checkKit(kit);
        for (const other of shirts.slice(0, i)) {
          const rgb = color => color.slice(1).match(/../g).map(pair => parseInt(pair, 16));
          const a = rgb(kit.primary);
          const b = rgb(other.primary);
          const distance = Math.hypot(...a.map((value, j) => value - b[j]));
          assert.ok(distance >= 150 || contrast(kit.primary, other.primary) >= 3);
        }
      }
    }
  }
});

test('fresh Node process regenerates the entire saved world identically', () => {
  assert.equal(typeof rosterVersion, 'string');
  assert.ok(rosterVersion.length);
  assert.ok(Number.isInteger(worldSeed));
  // A query suffix on index.mjs alone would leave imported squads cached.
  const url = new URL('../roster/index.mjs', import.meta.url);
  const script = 'import { clubs, rosterVersion, worldSeed } from ' + JSON.stringify(url.href)
    + '; process.stdout.write(JSON.stringify({ clubs, rosterVersion, worldSeed }))';
  const reloaded = execFileSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(reloaded), { clubs, rosterVersion, worldSeed });
});
