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
  let station = "", replay = true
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
      if (p.endsWith("/music-summaries")) {
        if (!replay) throw new Error("not eligible")
        const entries = (kind, list) => ({ data: list.map((id) => ({ relationships: { [kind]: { data: [{ id }] } } })) })
        return { data: { data: [{ attributes: { year: 2026 }, views: { "top-songs": entries("song", ["3", "1"]), "top-artists": entries("artist", ["9"]) } }] } }
      }
      if (p.endsWith("/stations")) return { data: { data: [{ id: "ra.me", type: "stations", attributes: { name: "My Station" } }] } }
      if (p.endsWith("/similar-artists")) return { data: { data: [{ id: "9", attributes: { name: "Artist" } }, { id: "8", attributes: { name: "New One" } }] } }
      if (p.endsWith("/artists/8/view/top-songs")) return { data: { data: ["7", "6", "5"].map((id) => ({ ...song(id), attributes: { ...song(id).attributes, artistName: "New One" } })) } }
      if (p.endsWith("/us/artists")) return { data: { data: [{ id: "9", attributes: { name: "Artist" } }] } }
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
      api: { music: api }, setQueue: async (q) => { station = q.station || ""; queue = q.songs || ["1"]; at = q.startWith || 0 },
      play: async () => { playing = true }, pause: async () => { playing = false },
      skipToNextItem: async () => { at = (at + 1) % queue.length }, skipToPreviousItem: async () => { at = (at + queue.length - 1) % queue.length },
      seekToTime: async (s) => { pos = s }, playNext: async ({ song: id }) => { queue.splice(at + 1, 0, id) }, stop: async () => { playing = false }, playLater: async ({ song: id }) => { queue.push(id) },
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
      else if (p === "/me/top/artists") body = { items: [{ id: "1", name: "Mine", genres: ["pop"] }] }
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
    expect(!s.error || /^(Auto blend|Playing next|Added to)/.test(s.error), command + (s.error ? ": " + s.error : ""))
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
  s = await send("top")
  if (service === "apple") expect(s.charts.map((c) => c.id).join() === "3,1" && /Replay 2026/.test(s.charts_note), "top songs come from Replay, in its order")
  else expect(s.charts.length === 3, "top songs")
  s = await send("discover"); expect(s.picks.length === 1 && s.like_artists.length === 1 && s.like_songs.length >= 2, "discover")
  await send("playLike", 0)
  if (service === "apple") {
    expect(s.like_artists[0].name === "New One" && s.like_songs.map((c) => c.id).join() === "7,6", "only artists not already played are suggested")
    expect(s.stations.length === 1, "personal station")
    await send("station", s.stations[0].id); expect(station === "ra.me", "a station plays")
  }
  await send("pick", s.picks[0].id); await send("playChart", 0)
  await send("save"); await send("share")
  if (service === "apple") { await send("blend"); await send("autoplay"); await send("blend") }
  await editing(service, send, snap, { queue: () => queue, at: () => at, end: (s) => { pos = 100 - s }, start: () => { pos = 30 } })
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

// The queue is edited while a song plays, and the player has to follow.
async function editing(service, send, snap, player) {
  const order = (s) => s.results.slice(s.queue_from).map((x) => x.id).join()
  await send("search", "love")
  let s = await send("playFound", 0)
  await wait(service === "spotify" ? 2100 : 0); snap(); await wait(40)
  expect(order(snap()) === "2,3", "the queue shows what is still to come")
  const before = player.queue().join()
  s = await send("move", "2,1"); expect(order(s) === "3,2", "a song moves up")
  if (service === "spotify") expect(player.queue().join() === before, "an edit does not disturb the song playing")
  else { await wait(250); expect(player.at() === 0 && player.queue()[1] === "3", "the moved song is next in the player, without restarting") }
  s = await send("queueLast", "3"); expect(order(s) === "2,3", "a waiting song goes to the end, not in twice")
  s = await send("queueNext", "3"); expect(order(s) === "3,2", "and to the top")
  s = await send("remove", 2); expect(order(s) === "3", "a song is removed")
  s = await send("remove", 0); expect(order(s) === "3", "the playing song is not")
  s = await send("next"); await wait(service === "spotify" ? 2100 : 0); snap(); await wait(40); s = snap()
  expect(s.title === "Song 3" && order(s) === "", "next follows the edited queue")
  s = await send("queueNext", "2"); s = await send("shuffle"); s = await send("queueLast", "1"); s = await send("shuffle")
  expect(s.results.length === 3 && new Set(s.results.map((x) => x.id)).size === 3, "edits last through shuffle")
  // Repeat was left on this song further up.
  if (service === "apple") { await send("repeat"); await send("repeat") }
  await send("play", 0); await send("clear"); player.end(0.3)
  await wait(service === "spotify" ? 2100 : 0); snap(); await wait(service === "spotify" ? 600 : 500); snap(); await wait(2100); snap(); await wait(40)
  expect(!snap().playing, "a cleared queue stops after its last song")
  player.start()
  await send("search", "love"); await send("playFound", 0)
}

// Without Replay, the list is BloodTune's own count of what was really heard.
async function counting() {
  console.log("counting plays")
  let stored = null, now = 1e12
  const real = Date.now
  Date.now = () => now
  global.localStorage = { getItem: () => stored, setItem: (_, v) => { stored = v } }
  const window = (global.window = {})
  global.document = { createElement: () => anything(), scripts: [], body: anything() }
  eval(read("art.js"))
  const { hear, played } = window.__btPlays
  const listen = (id, seconds, playing = true, from = 0) => {
    for (let t = 0; t <= seconds; t += 0.5, now += 500) hear({ id, title: id, artist: "A", art: "", seconds: 200 }, playing, from + t)
  }
  listen("a", 10); expect(played().length === 0, "ten seconds is not a play")
  listen("b", 60, false); expect(played().length === 0, "a paused song is not a play")
  listen("a", 100); expect(played()[0].plays === 1, "a play counts once")
  listen("a", 100); expect(played()[0].plays === 2, "a repeat counts again")
  listen("b", 40); expect(played().map((s) => s.id).join() === "a,b", "the most played comes first")
  expect(JSON.parse(stored)[0].plays === 2, "counts are kept")
  Date.now = real
}

;(async () => {
  await run("apple")
  await counting()
  await run("spotify")
  console.log(failures ? failures + " failed" : "all passed")
  process.exit(failures ? 1 : 0)
})()
