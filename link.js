// Joins BloodTune apps over the internet. Runs in a tab of its own (link.html),
// away from either service's page. PeerJS's public server only introduces apps
// that know the same code; after that they talk straight to each other (WebRTC).
(() => {
  if (window.__btLink) return
  const LONGEST = 200000, MOST_GUESTS = 8
  const random = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("")
  const token = random(8)
  let ask = { turn: 0, mode: "off", code: "", server: "" }
  let status = "", why = "", got = []
  let run = 0 // goes up whenever a jam starts or stops, so late answers are dropped
  let keys = null, socket = null, open = false, retryAt = 0, beatAt = 0, taken = 0
  const peers = new Map() // for a host: guest id -> { pc, channel }
  let guest = null // for a guest: { id, pc, channel, joined, tries, since }
  let latest = {}
  let began = 0

  // The code itself never leaves the app. What the server sees is made from it,
  // slowly, so it can't quickly be worked back; and the introductions, which
  // hold addresses, are locked with it.
  const derive = async (code) => {
    const text = new TextEncoder()
    const base = await crypto.subtle.importKey("raw", text.encode(code), "PBKDF2", false, ["deriveBits"])
    const bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: text.encode("bloodtune jam 1"), iterations: 600000 }, base, 384))
    return {
      id: "bloodtune-" + [...bits.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join(""),
      lock: await crypto.subtle.importKey("raw", bits.slice(16), "AES-GCM", false, ["encrypt", "decrypt"]),
    }
  }
  const b64 = (bytes) => btoa(String.fromCharCode(...bytes))
  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  const lock = async (value) => {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, keys.lock, new TextEncoder().encode(JSON.stringify(value)))
    return { iv: b64(iv), data: b64(new Uint8Array(data)) }
  }
  const unlock = async (box) => JSON.parse(new TextDecoder().decode(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(box.iv) }, keys.lock, bytes(box.data))))
  const post = async (type, dst, value) => {
    const payload = { ...(await lock(value)), connectionId: "jam", type: "data" }
    if (socket?.readyState === 1) socket.send(JSON.stringify({ type, dst, payload }))
  }

  const connection = () => new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] })
  // One finished description, instead of a stream of candidates.
  const gathered = (pc) => new Promise((done) => {
    if (pc.iceGatheringState === "complete") return done()
    pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") done() })
    setTimeout(done, 3000)
  })
  const send = (channel, value) => { if (channel?.readyState === "open") channel.send(JSON.stringify(value)) }
  const listen = (channel, from) => {
    channel.onmessage = (e) => {
      if (typeof e.data !== "string" || e.data.length > LONGEST || got.length > 200) return
      if (guest) guest.heard = Date.now()
      try { got.push({ from, at: Date.now(), message: JSON.parse(e.data) }) } catch { /* not ours */ }
    }
  }

  // ---- the host's side: whoever has the code is let straight in
  const drop = (id) => {
    const peer = peers.get(id)
    peers.delete(id)
    peer?.pc.close()
  }
  const welcome = async (id, payload) => {
    let hello
    try { hello = await unlock(payload) } catch { return } // someone without the code
    drop(id) // the same app, back after losing its connection
    if (peers.size >= MOST_GUESTS) return post("ANSWER", id, { no: "That jam is full" })
    const pc = connection()
    const peer = { pc, channel: null }
    peers.set(id, peer)
    pc.ondatachannel = (e) => {
      peer.channel = e.channel
      listen(e.channel, id)
      e.channel.onopen = () => { for (const kind of Object.keys(latest)) send(e.channel, { [kind]: latest[kind] }) }
      e.channel.onclose = () => { if (peers.get(id) === peer) drop(id) }
    }
    pc.onconnectionstatechange = () => { if (pc.connectionState === "failed" && peers.get(id) === peer) drop(id) }
    try {
      await pc.setRemoteDescription({ type: "offer", sdp: hello.sdp })
      await pc.setLocalDescription(await pc.createAnswer())
      await gathered(pc)
      await post("ANSWER", id, { sdp: pc.localDescription.sdp })
    } catch { if (peers.get(id) === peer) drop(id) }
  }

  // ---- the guest's side
  const STRICT = "Can't connect. One of your networks may be too strict."
  const call = async () => {
    const mine = run
    guest.pc?.close()
    guest.since = Date.now()
    guest.answered = false
    const pc = (guest.pc = connection())
    const channel = (guest.channel = pc.createDataChannel("jam"))
    listen(channel, "host")
    channel.onopen = () => {
      guest.joined = true
      guest.heard = Date.now()
      guest.tries = 0
      status = "joined"
    }
    const lost = guest.lost = () => {
      if (mine !== run || guest.pc !== pc || guest.again) return
      if (!guest.joined) return fail(STRICT)
      if (guest.tries >= 3) return fail("Lost the jam")
      guest.tries++
      guest.again = true
      status = "again"
      setTimeout(() => {
        if (mine !== run) return
        guest.again = false
        call()
      }, 1500 * guest.tries)
    }
    channel.onclose = lost
    pc.onconnectionstatechange = () => { if (pc.connectionState === "failed") lost() }
    await pc.setLocalDescription(await pc.createOffer())
    await gathered(pc)
    if (mine === run && guest.pc === pc) post("OFFER", keys.id, { sdp: pc.localDescription.sdp })
  }
  const answered = async (payload) => {
    let reply
    try { reply = await unlock(payload) } catch { return }
    if (!guest) return
    if (reply.no) return fail(String(reply.no).slice(0, 60))
    guest.answered = true
    if (guest.pc.signalingState === "have-local-offer") await guest.pc.setRemoteDescription({ type: "answer", sdp: reply.sdp })
  }

  const close = () => {
    run++
    // A moment for the last words to get out.
    const old = [...peers.values(), ...(guest ? [guest] : [])].map((p) => p.pc)
    setTimeout(() => old.forEach((pc) => pc?.close()), 400)
    peers.clear()
    guest = null
    if (socket) {
      socket.onclose = null
      socket.close()
    }
    socket = null
    open = false
    keys = null
    taken = 0
    latest = {}
    got = []
  }
  const fail = (reason) => {
    close()
    status = "failed"
    why = reason
  }

  const dial = () => {
    const mine = run
    retryAt = Date.now() + 4000
    const id = guest ? guest.id : keys.id
    const ws = (socket = new WebSocket(ask.server + "?" + new URLSearchParams({ key: "peerjs", id, token, version: "1.5.5" })))
    let refused = false
    ws.onmessage = (e) => {
      if (mine !== run || String(e.data).length > LONGEST) return
      let m
      try { m = JSON.parse(e.data) } catch { return }
      if (m.type === "OPEN") {
        open = true
        taken = 0
        if (!guest) status = "ready"
        else if (!guest.pc) call()
      } else if (m.type === "ID-TAKEN") {
        // Most likely this app a moment ago, before Chrome was restarted.
        refused = true
        if (++taken > 20) fail("That code is in use. Reopen BloodTune for a new one.")
      } else if (m.type === "OFFER" && !guest) welcome(String(m.src).slice(0, 80), m.payload)
      else if (m.type === "ANSWER" && guest && m.src === keys.id) answered(m.payload)
      else if (m.type === "EXPIRE" && guest && !guest.answered) {
        if (guest.joined) guest.lost()
        else fail("No jam with that code. Is it switched on?")
      }
    }
    ws.onclose = () => {
      if (mine !== run) return
      const was = open
      socket = null
      open = false
      // Whoever is connected already stays connected without the server.
      if (was || refused) return
      if (guest && !guest.joined) fail("Can't reach the jam service")
      else if (!guest) status = "offline"
    }
  }

  const begin = async () => {
    close()
    status = why = ""
    if (ask.mode === "off") return
    if (ask.mode === "guest") guest = { id: "bloodtune-" + random(16), pc: null, joined: false, tries: 0, since: Date.now() }
    const mine = run
    const made = await derive(ask.code)
    if (mine !== run) return
    keys = made
    dial()
  }

  // Called a few times a second by the app, which also keeps time here: a hidden
  // tab's own timers may be slowed down a lot.
  window.__btLink = (text) => {
    const next = JSON.parse(text)
    if (next.turn !== ask.turn) {
      peers.forEach((p) => send(p.channel, { end: true }))
      ask = next
      begin()
    }
    const fresh = next.turn !== began
    began = next.turn
    const now = Date.now()
    if (keys && !socket && now > retryAt) dial()
    if (open && now - beatAt > 5000) {
      beatAt = now
      socket.send('{"type":"HEARTBEAT"}')
    }
    if (guest && !guest.joined && now - guest.since > 25000) fail(guest.answered ? STRICT : "No answer from that jam")
    // A host speaks several times a second, so silence means it has gone.
    if (status === "joined" && now - guest.heard > 8000) guest.lost()
    else if (status === "again" && !guest.again && now - guest.since > 10000) guest.lost()
    for (const part of next.send || []) {
      if (guest) send(guest.channel, part)
      else {
        Object.assign(latest, part)
        peers.forEach((p) => send(p.channel, part))
      }
    }
    const people = [...peers.values()].filter((p) => p.channel?.readyState === "open").length
    return JSON.stringify({ turn: ask.turn, status, why, fresh, now, people, got: got.splice(0) })
  }
})()

// Time-synced lyrics for services that keep theirs from apps, from LRCLIB, a free
// and open collection. It is told the song's name and nothing else. Asked again
// until the answer is in: "" means not yet.
;(() => {
  const found = new Map()
  window.__btLyrics = (text) => {
    const song = JSON.parse(text)
    if (!found.has(song.id)) {
      found.set(song.id, null)
      if (found.size > 50) found.delete(found.keys().next().value)
      const at = new URLSearchParams(location.hash.slice(1)).get("lyrics") || "https://lrclib.net/api/get"
      const ask = new URLSearchParams({ track_name: song.title, artist_name: song.artist, album_name: song.album, duration: song.seconds })
      fetch(at + "?" + ask, { signal: AbortSignal.timeout(12000), referrerPolicy: "no-referrer" })
        .then((res) => (res.ok ? res.json() : {}))
        .catch(() => ({}))
        .then((got) => found.set(song.id, String(got.syncedLyrics || "").slice(0, 60000)))
    }
    const lrc = found.get(song.id)
    return lrc === null ? "" : JSON.stringify({ id: song.id, lrc })
  }
})()
