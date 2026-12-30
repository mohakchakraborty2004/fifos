import {weightedKicks,impulse,prediction,diveRange} from './flight.mjs'
import {contacts} from './contacts.mjs'
import {openingCases} from './opening.mjs'
import {matchFactory} from './match.mjs'
import {physics} from './physics.mjs'
import {lines} from './lines.mjs'
import {rules,duels,priorOffence,delays,otherCorners,lineSaves,advantageGoal} from './rules.mjs'
import {drills,additionalDrills,pressure,practice,groundPass} from './drills.mjs'
import {knockout,shootoutSaves,retake} from './knockout.mjs'

export {throughReleases,playPracticeSlide,playCurvedShot,playOpeningGoal} from './opening.mjs'

const probes = {...physics,...lines,...rules,knockout,...duels,...drills,'prior-offence':priorOffence,
  ...additionalDrills,...delays,'shootout-saves':shootoutSaves,retake,pressure,...otherCorners,practice,...lineSaves,
  'ground-pass':groundPass,'advantage-goal':advantageGoal,...openingCases,...contacts,
  'weighted-kicks':weightedKicks,'dive-range':diveRange,impulse,prediction}
const integrated = new Set([...Object.keys(physics),'goal-line','touch-line','fast-goal',...Object.keys(drills),
  ...Object.keys(additionalDrills),'throw-delay','goal-kick-delay','shootout-saves','pressure','practice',
  'ground-pass','advantage-goal',...Object.keys(openingCases),...Object.keys(contacts),
  'weighted-kicks','dive-range','prediction'])

/** Stable case identifiers and default seeds for node:test and browser callers. */
export function listCases() {
  return Object.keys(probes).map((id,i) => ({
    id, seed: 20260001 + i,
    scope: integrated.has(id) ? 'integrated' : ['knockout','retake'].includes(id) ? 'mixed' : 'pipeline'
  }))
}

/**
 * Run one case against production modules. No optional stand-ins or clock reads.
 * @param {string} id
 * @param {number} [seed] unsigned 32-bit match seed
 */
export async function runCase(id, seed) {
  const entry = listCases().find(c => c.id === id)
  if (!entry) throw new RangeError('Unknown D02 case ' + id)
  seed ??= entry.seed
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Expected uint32 seed')
  let match
  try {
    const createMatch = await matchFactory(seed)
    const make = settings => {
      match = createMatch(settings)
      return match
    }
    return {...entry,seed,actual:await probes[id](make,seed)}
  } catch (error) {
    const details = match ? ' ' + JSON.stringify(match.details()) : ''
    error.message = `D02 ${entry.scope} ${id} seed=${seed} ${error.message}${details}`
    throw error
  }
}

/** Opt-in skinned mesh scan. Leave Three.js unloaded for simulation-only callers. */
export async function inspectSlide(seed=42) {
  const {scanSlide} = await import('./slide.mjs')
  return scanSlide(seed)
}

/** Opt-in measurements on confirmed opening-drill dribbles and cutbacks. */
export async function inspectBootContacts(seed=42,options) {
  const {scanBootContacts} = await import('./boot-contacts.mjs')
  return scanBootContacts(seed,options)
}

export {playDuel} from './duel-inputs.mjs'

/** Actual 11v11 input timeline. Load Three only when measuring motion. */
export async function inspectDuel(seed=42,route='inside',options) {
  const {scanDuel} = await import('./duel.mjs')
  return scanDuel(seed,route,options)
}

export {playLocomotion,locomotionRoutes} from './locomotion-inputs.mjs'

/** Optional multi-rate locomotion measurements with both B10 meshes. */
export async function inspectLocomotion(seed=42,route='stride',options) {
  const {scanLocomotion}=await import('./locomotion.mjs')
  return scanLocomotion(seed,route,options)
}

export {playPassTransfer} from './locomotion-inputs.mjs'

export async function inspectPassTransfer(seed=42,release=41,options){
  const {scanPassTransfer}=await import('./pass-transfer.mjs')
  return scanPassTransfer(seed,release,options)
}
