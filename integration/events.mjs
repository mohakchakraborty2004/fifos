// Prefer recent net hits over routine touches, and official decisions and
// gameplay over cloth history. Never reorder survivors or drop the new event.
export function emitEvent(s,type,data = {}) {
  const event = {...structuredClone(data),type,tick:s.tick,id:s.matchId+':'+(++s.eventSeq)}
  while (s.events.length >= 64) {
    let index = s.events.findIndex(e => s.tick-e.tick > 90 || e.type === 'touch')
    if (index < 0) index = s.events.findIndex(e => e.type === 'net')
    s.events.splice(Math.max(0,index),1)
  }
  s.events.push(event)
  return event
}

// Event envelopes can precede their 20 Hz snapshot. Only the replay cache
// consumes them here. Sound and the official HUD wait for confirmed frames.
export function receiveEvent(sync,replay,msg) {
  if (msg.type !== 'event' || !sync?.receive(msg)) return false
  replay.recordEvent?.(msg.event)
  return true
}
