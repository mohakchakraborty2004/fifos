import { WebSocket } from 'ws'

// Optional server preload for dedicated loopback runs. B05 sends errors
// synchronously from its message listener. Observe that exact request, since
// cumulative acknowledgements can advance past rejected or superseded inputs.
// Keep timing measurements from uninstrumented runs separate.
export function observeRejections(log) {
  const send = WebSocket.prototype.send
  const connections = new WeakMap()
  function observe(socket, data) {
    if (typeof data !== 'string') return
    const trace = connections.get(socket)
    if (!trace) {
      if (!data.includes('"type":"welcome"')) return
      const { seat } = JSON.parse(data)
      const context = { seat }
      connections.set(socket, context)
      socket.prependListener('message', raw => { context.raw = raw })
      socket.on('message', () => { context.raw = undefined })
      return
    }
    if (!trace.raw || !data.includes('"type":"error"')) return
    const error = JSON.parse(data)
    if (error.type !== 'error') return
    const request = JSON.parse(trace.raw)
    if (request.type !== 'input') return
    const { seq, tick, action, edge, matchId } = request.command
    const category = action === 'none' ? 'movement' : action === 'cancel' ? 'cancel' : edge
    const reason = error.code === 'RATE_LIMITED' && error.message.includes('queued')
      ? 'QUEUE_FULL' : error.code
    log({ seat: trace.seat, matchId, seq, tick, action, edge, category, reason })
  }
  WebSocket.prototype.send = function (...args) {
    const result = send.apply(this, args)
    if (['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(this._socket?.remoteAddress)) {
      try { observe(this, args[0]) } catch { log({ observationFailed: true }) }
    }
    return result
  }
  return () => { WebSocket.prototype.send = send }
}

if (process.env.FIFOS_TEST_MODE === '1' && process.env.FIFOS_QA_TRACE === '1') {
  observeRejections(entry => setImmediate(() => console.log('D01', JSON.stringify(entry))))
}
