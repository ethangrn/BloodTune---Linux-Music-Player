// Sends every command the app can send to both services' scripts, against
// stand-ins, and reports any that fail.   node tests/commands.js
const fs = require("fs")
const path = require("path")
const root = path.join(__dirname, "..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8")
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const expect = (ok, what) => {
  if (!ok) failures++
  console.log((ok ? "  ok    " : "  FAIL  ") + what)
}

const anything = () => new Proxy(function () {}, {
  get: (_, k) => (k === "data" ? [] : k === "src" || k === Symbol.toPrimitive ? () => "" : anything()),
  apply: () => anything(), set: () => true,
})

async function run(service) {
  console.log(service)
  const ids = ["1", "2", "3"]
  let queue = [], at = 0, playing = false, pos = 30, volume = 1
  const calls = []
  global.document = { createElement: () => anything(), scripts: [], body: anything() }
  global.btoa = () => ""
  global.Image = class {}
  const window = (global.window = {})

  if (service === "apple") {
    const song = (id) => ({ id, type: "songs", attributes: { name: "Song " + id, artistName: "Artist", durationInMillis: 100000, previews: [{ url: "p" + id }], url: "u" + id } })
    const item = { id: "p.1", type: "playlists", attributes: { name: "Favorite Songs" } }
    const api = async (p) => {
      calls.push(p)
      if (p.endsWith("/search")) return { data: { results: { songs: { data: ids.map(song) }, artists: { data: [{ id: "9", attributes: { name: "Artist" } }] } } } }
      if (p.endsWith("/charts")) return { data: { results: { songs: [{ data: ids.map(song) }] } } }
      if (p.endsWith("/recommendations")) return { data: { data: [{ relationships: { contents: { data: [item] } } }] } }
      if (p.endsWith("/lyrics")) return { data: { data: [{ attributes: { ttml: "<tt/>" } }] } }
      if (p.endsWith("/artists/9")) return { data: { data: [{ id: "9", attributes: { name: "Artist" } }] } }
      if (p.endsWith("/playlists") || p.endsWith("/albums")) return { data: { data: [item] } }
      return { data: { data: ids.map(song) } }
    }
    const player = {
      storefrontId: "us", isAuthorized: true, shuffleMode: 0, repeatMode: 0, autoplayEnabled: false,
      get isPlaying() { return playing }, get volume() { return volume }, set volume(v) { volume = v },
      get nowPlayingItem() { return queue[at] && { id: queue[at], title: "Song " + queue[at], artistName: "Artist", attributes: {} } },
      get currentPlaybackTime() { return pos }, currentPlaybackDuration: 100,
      api: { music: api }, setQueue: async (q) => { queue = q.songs; at = q.startWith || 0 },
      play: async () => { playing = true }, pause: async () => { playing = false },
      skipToNextItem: async () => { at = (at + 1) % queue.length }, skipToPreviousItem: async () => { at = (at + queue.length - 1) % queue.length },
      seekToTime: async (s) => { pos = s }, playLater: async ({ song: id }) => { queue.push(id) },
    }
    window.MusicKit = { getInstance: () => player, version: "3" }
    global.DOMParser = class { parseFromString() { return { getElementsByTagName: () => [{ getAttribute: () => "1.0", textContent: "words" }] } } }
  } else {
    const track = (id) => ({ id, name: "Song " + id, duration_ms: 100000, artists: [{ id: "9", name: "Artist" }], album: { images: [] }, external_urls: { spotify: "u" + id } })
    global.localStorage = { getItem: () => JSON.stringify({ refresh: "r", client: "c" }), setItem() {} }
    global.fetch = async (url, o = {}) => {
      const u = new URL(url), p = u.pathname.replace("/v1", ""), method = o.method || "GET"
      calls.push(method + " " + p)
      let body = null
      if (p === "/api/token") body = { access_token: "a", expires_in: 3600 }
      else if (p === "/search") body = { tracks: { items: ids.map(track) }, artists: { items: [{ id: "9", name: "Artist" }] }, albums: { items: [{ id: "al", name: "Album" }] } }
      else if (p === "/me/tracks") body = { items: ids.map((i) => ({ track: track(i) })) }
      else if (p === "/me/top/tracks") body = { items: ids.map(track) }
      else if (p === "/me/playlists") body = { items: [{ id: "pl", name: "Mine" }] }
      else if (p.endsWith("/items")) body = { items: ids.map((i) => ({ item: track(i) })) }
      else if (p === "/artists/9") body = { id: "9", name: "Artist" }
      else if (p.endsWith("/albums")) body = { items: [{ id: "al", name: "Album" }] }
      else if (p.startsWith("/albums/")) body = { images: [], tracks: { items: ids.map(track) } }
      else if (p === "/me/player/devices") body = { devices: [{ id: "d", name: "Web Player", type: "Computer" }] }
      else if (p === "/me/player" && method === "GET") body = queue.length ? { item: track(queue[at]), is_playing: playing, progress_ms: pos * 1000, device: { volume_percent: volume * 100 } } : null
      else if (p === "/me/player/play") { if (o.body) { const b = JSON.parse(o.body); queue = b.uris.map((x) => x.split(":")[2]); at = b.offset.position } playing = true }
      else if (p === "/me/player/pause") playing = false
      return { ok: true, status: 200, json: async () => body, text: async () => (body ? JSON.stringify(body) : "") }
    }
  }

  eval(read("art.js"))
  eval(read(service + ".js"))
  const snap = () => JSON.parse(window.__bloodtune("state"))
  const send = async (command, arg) => {
    window.__bloodtune(command, arg)
    await wait(40)
    const s = snap()
    // Auto blend announces itself in the same place errors go.
    expect(!s.error || /^Auto blend/.test(s.error), command + (s.error ? ": " + s.error : ""))
    return snap()
  }

  let s = await send("library")
  expect(s.results.length === 3, "library fills the queue")
  s = await send("search", "love"); expect(s.found.length === 3 && s.results.length === 3, "search leaves the queue alone")
  await send("playFound", 1); await wait(2100); s = snap(); await wait(40); s = snap()
  expect(s.playing && s.title === "Song 2", "a found song plays")
  await send("toggle"); await send("toggle"); await send("next"); await send("previous")
  await send("seek", 40); await send("volume", 50); await send("shuffle"); await send("shuffle"); await send("repeat")
  s = await send("playlists"); expect(s.playlists.length === 1 && s.favorites.length === 3, "playlists and favorites")
  s = await send("open", s.playlists[0].id); expect(s.listing.length === 3, "a playlist opens")
  await send("playListed", 0); await send("playFavorite", 0)
  s = await send("artist", "9"); expect(s.artist_name === "Artist" && s.listing.length === 3, "artist page")
  await send("artistNamed", "Artist")
  s = await send("album", s.albums[0].id); expect(s.listing.length === 3, "album opens")
  s = await send("discover"); expect(s.picks.length === 1 && s.charts.length === 3, "discover")
  await send("pick", s.picks[0].id); await send("playChart", 0)
  await send("save"); await send("share")
  if (service === "apple") { await send("blend"); await send("autoplay"); await send("blend") }
  await send("clear")
  const before = JSON.stringify([queue, at, playing])
  await send("check"); await wait(200); s = snap()
  expect(s.checks.length >= 7 && s.checks.every((c) => c.ok), "health check passes: " + s.checks.filter((c) => !c.ok).map((c) => c.name + " (" + c.detail + ")").join(", "))
  expect(JSON.stringify([queue, at, playing]) === before, "health check played and changed nothing")

  window.__bloodtuneJam("search", "love"); await wait(40)
  const jam = JSON.parse(window.__bloodtuneJam("state"))
  expect(jam.results.length === 3, "jam search")
  window.__bloodtuneJam("add", jam.results[0].id); await wait(40)
  expect(snap().jam_added === 1, "jam add")
}

;(async () => {
  await run("apple")
  await run("spotify")
  console.log(failures ? failures + " failed" : "all passed")
  process.exit(failures ? 1 : 0)
})()
