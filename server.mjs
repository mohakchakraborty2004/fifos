import * as http from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import { createHost } from './host/index.mjs'
import { createLoop } from './runtime/index.mjs'
import { createDirectory } from './rooms/index.mjs'
import { clubs, rosterVersion } from './roster/index.mjs'
import { WS_PATH } from './contracts/index.mjs'
import * as simulation from './integration/simulation.mjs'
import * as codec from './sync/index.mjs'
import * as recovery from './recovery/index.mjs'

const { env } = process
const browserDirs = new Set(('integration contracts runtime roster pitch movement ball input lobby lighting '+
  'stadium identity athlete camera match sync recovery dribble strike duels motion tactics keeper '+
  'offside discipline referee restarts selection hud sound replay lineup').split(' '))

function asset(path) {
  if (path === '/' || path === '/index.html') return 'index.html'
  if (['/node_modules/three/build/three.module.js','/node_modules/three/build/three.core.js'].includes(path)) {
    return path.slice(1)
  }
  if (/^\/node_modules\/three\/examples\/jsm\/(?:[\w-]+\/)+[\w.-]+\.js$/.test(path)) return path.slice(1)
  if (/^\/[a-z]+\/[\w-]+\.(mjs|css)$/.test(path) && browserDirs.has(path.split('/')[1])) return path.slice(1)
}

/** @param {string} value */
function configuredOrigin(value) {
  const url = URL.parse(value)
  if (!url || !['https:','http:'].includes(url.protocol) || /[*,]/.test(value) ||
      (value !== url.origin && value !== url.origin+'/')) {
    throw new TypeError('FIFOS_PUBLIC_ORIGIN must be a single canonical HTTP or HTTPS origin')
  }
  return url.origin
}

/** @param {http.IncomingMessage} req @param {string | undefined} publicOrigin */
function acceptsOrigin(req, publicOrigin) {
  const {origin,host,'sec-websocket-origin':legacy} = req.headers
  // Non-browser clients can omit Origin. Neither an empty nor a null
  // browser origin qualifies. Never infer proxy configuration from headers.
  if (origin === undefined && legacy === undefined) return true
  if (origin !== undefined && legacy !== undefined) return false
  if (publicOrigin) return (origin ?? legacy) === publicOrigin
  if (!host) return false
  const local = URL.parse('http://'+host)
  if (!local) return false
  const authority = host.toLowerCase()
  if (authority !== local.host && authority !== local.hostname+':80') return false
  return (origin ?? legacy) === local.origin
}

export function start({port=Number(env.PORT ?? 8080), testMode=env.FIFOS_TEST_MODE === '1',
                       publicOrigin=env.FIFOS_PUBLIC_ORIGIN}={}) {
  const expected = publicOrigin === undefined ? undefined : configuredOrigin(publicOrigin)
  const stepMs = []
  const server = http.createServer(async (req,res) => {
    const path = req.url.split('?')[0]
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cache-Control','no-store')
    if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end()
    if (testMode && path === '/metrics') {
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({stepMs}))
    }
    const name = asset(path)
    if (!name) return res.writeHead(404).end()
    const mime = name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'text/javascript'
    try {
      const file = await readFile(new URL(name,import.meta.url))
      res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'}).end(file)
    } catch { res.writeHead(404).end() }
  })
  const wss = new WebSocketServer({noServer:true,path:WS_PATH,maxPayload:16384})
  /**
   * @param {http.IncomingMessage} req
   * @param {http.IncomingMessage['socket']} socket
   * @param {Parameters<typeof wss.handleUpgrade>[2]} head
   */
  function upgrade(req,socket,head) {
    if (!acceptsOrigin(req,expected)) {
      socket.once('error',()=>socket.destroy())
      socket.once('finish',()=>socket.destroy())
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    wss.handleUpgrade(req,socket,head,wss.emit.bind(wss,'connection'))
  }
  server.on('upgrade',upgrade)
  const options = testMode ? {testMode:true,onStepMs(ms) {
    stepMs.push(ms)
    if (stepMs.length > 72000) stepMs.splice(0,3600)
  }} : {}
  const host = createHost({wss,simulation,clubs,rosterVersion,createLoop,createDirectory,codec,recovery,options})
  server.listen(port, testMode ? '127.0.0.1' : env.HOST ?? '127.0.0.1')
  return {server, close() {
    server.off('upgrade',upgrade)
    host.close()
    wss.close()
    server.close()
  }}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {server} = start()
  server.on('listening',() => console.log('FIFOS listening on',server.address()))
}
