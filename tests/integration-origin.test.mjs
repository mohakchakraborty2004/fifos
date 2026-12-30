import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { start } from '../server.mjs'

async function listen(t, publicOrigin) {
  const host = start({ port:0, testMode:true, publicOrigin })
  t.after(host.close)
  await once(host.server,'listening')
  const address = '127.0.0.1:'+host.server.address().port
  return { url:'ws://'+address+'/ws', origin:'http://'+address }
}

async function createRoom(url, origin, headers={}) {
  const socket = new WebSocket(url,{origin,headers,handshakeTimeout:3000})
  try {
    await once(socket,'open')
    socket.send(JSON.stringify({v:1,type:'create',nickname:'Home'}))
    const [data] = await once(socket,'message')
    assert.equal(JSON.parse(data).type,'welcome')
  } finally {
    socket.terminate()
  }
}

test('direct upgrades accept the local page and clients without Origin', {timeout:10000}, async t=>{
  const {url,origin} = await listen(t)
  await createRoom(url,origin)
  await createRoom(url)
  await createRoom(url,'http://[::1]:8080',{Host:'[::1]:8080'})
  await createRoom(url,'http://game.example',{Host:'Game.Example:80'})
  await assert.rejects(createRoom(url+'/elsewhere',origin),/Unexpected server response: 400/)
})

test('cross-origin upgrades fail before a WebSocket opens, including null and malformed origins', async t=>{
  const {url,origin} = await listen(t)
  for (const other of ['null','https://unrelated.example',origin.replace('http:', 'https:'),
    'http://127.0.0.1',origin+'/',origin+'/path',origin+'?query',origin+'#fragment',
    origin.replace('//','//name@'),origin+' '+origin]) {
    await assert.rejects(createRoom(url,other),/Unexpected server response: 403/,other)
  }
  for (const headers of [{Origin:''},{Origin:[origin,origin]},
    {'Sec-WebSocket-Origin':'https://unrelated.example'},
    {Origin:origin,'Sec-WebSocket-Origin':'https://unrelated.example'},
    {Origin:'https://public.example',Forwarded:'host=public.example;proto=https',
     'X-Forwarded-Host':'public.example','X-Forwarded-Proto':'https'}]) {
    await assert.rejects(createRoom(url,undefined,headers),/Unexpected server response: 403/)
  }
  await createRoom(url,origin)
})

test('a configured HTTPS origin replaces the internal HTTP origin even when the proxy rewrites Host', async t=>{
  const external = 'https://play.example.org:8443'
  const {url,origin} = await listen(t,external)
  await createRoom(url,external)
  await createRoom(url)
  for (const other of [origin,'https://play.example.org','http://play.example.org:8443',
    'https://play.example.org.example:8443']) {
    await assert.rejects(createRoom(url,other),/Unexpected server response: 403/)
  }
})

test('an invalid public origin fails at startup',()=>{
  for (const value of ['', '*','null','example.org','file:///','wss://play.example.org',
    'https://*.example.org','https://me@play.example.org','https://play.example.org/path','https://play.example.org?x',
    'https://play.example.org#frag','https://a.example,https://b.example']) {
    assert.throws(()=>start({port:0,publicOrigin:value}).close(),/FIFOS_PUBLIC_ORIGIN/,value)
  }
})
