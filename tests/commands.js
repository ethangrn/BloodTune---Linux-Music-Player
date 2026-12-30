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
    const api = async (p, o = {}) => {
      calls.push(p)
      if (p.endsWith("/search") && o.types === "stations") return { data: { results: { stations: { data: ["Chill", "Feeling Blue"].map((name, i) => ({ id: "ra.q-m" + i, type: "stations", attributes: { name } })) } } } }
      if (p.endsWith("/search")) return { data: { results: { songs: { data: ids.map(song) }, artists: { data: [{ id: "9", attributes: { name: "Artist" } }] } } } }
      if (p.endsWith("/music-summaries")) {
        if (!replay) throw new Error("not eligible")
        const entries = (kind, list) => ({ data: list.map((id) => ({ relationships: { [kind]: { data: [{ id }] } } })) })
        return { data: { data: [{ attributes: { year: 2026 }, views: { "top-songs": entries("song", ["3", "1"]), "top-artists": entries("artist", ["9"]) } }] } }
      }
      if (p.endsWith("/recent/played")) return { data: { data: [{ id: "l.1", type: "library-albums", attributes: { name: "Mine" } }] } }
      if (p.endsWith("/stations")) return { data: { data: [{ id: "ra.me", type: "stations", attributes: { name: "My Station" } }] } }
      if (p.endsWith("/similar-artists")) return { data: { data: [{ id: "9", attributes: { name: "Artist" } }, { id: "8", attributes: { name: "New One" } }] } }
      if (p.endsWith("/artists/8/view/top-songs")) return { data: { data: ["7", "6", "5"].map((id) => ({ ...song(id), attributes: { ...song(id).attributes, artistName: "New One" } })) } }
      if (p.endsWith("/us/artists")) return { data: { data: [{ id: "9", attributes: { name: "Artist" } }] } }
      if (p.endsWith("/recommendations")) return { data: { data: [{ attributes: { title: { stringForDisplay: "Top Picks for You" } }, relationships: { contents: { data: [item, ...[["ra.u-1", "Sam\u2019s Station"], ["ra.q-2", "Discovery Station"], ["ra.q-3", "Something Else"], ["ra.12", "Nova & Similar Artists Station"], ["ra.13", "Low Tide Station"], ["ra.l", "Live One"]].map(([id, name]) => ({ id, type: "stations", attributes: { name, isLive: id === "ra.l" } }))] } } }, { attributes: { title: { stringForDisplay: "More Like Low Tide" } }, relationships: { contents: { data: [{ id: "77", type: "albums", attributes: { name: "Album", artistName: "Artist", contentRating: "explicit" } }, { id: "?" }] } } }, { attributes: { title: { stringForDisplay: "Nothing Here" } }, relationships: { contents: { data: [] } } }] } }
      if (p.endsWith("/charts")) return { data: { results: { albums: [{ name: "Top Albums", data: [{ id: "78", type: "albums", attributes: { name: "Big" } }] }] } } }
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
      else if (p === "/search" && /^genre/.test(u.searchParams.get("q"))) body = { tracks: { items: ["7", "6", "5", "71", "72"].map((i) => ({ ...track(i), artists: [{ id: "8", name: "New One" }], album: { id: "a" + i, name: "Album " + i, images: [] } })) }, artists: { items: [{ id: "8", name: "New One" }] } }
      else if (p === "/me/player/recently-played") body = { items: ids.map((i) => ({ track: { ...track(i), album: { id: "al", name: "Album", images: [] } } })) }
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
  eval(read("pages.js"))
  eval(read("jam.js"))
  eval(read(service + ".js"))
  const pages = {}
  const snap = (command = "state", arg) => {
    const now = JSON.parse(window.__bloodtune(command, arg))
    if (now.home) Object.assign(pages, { home: now.home, fresh: now.fresh, radio: now.radio })
    return now
  }
  const send = async (command, arg) => {
    snap(command, arg)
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
  await send("home"); await wait(200); snap()
  const row = (title) => pages.home.find((r) => r.title === title)
  expect(row("Recently Played") && row("Artists You Might Like") && row("Songs You Might Like"), "home: " + pages.home.map((r) => (r.over + " " + r.title).trim() + " " + r.cards.length).join(", "))
  expect(pages.home.every((r) => r.cards.length) && snap().home === undefined, "no row is empty, and home is sent once")
  if (service === "apple") {
    expect(pages.home[0].title === "Top Picks for You" && pages.home[0].kind === "big" && row("Low Tide").over === "More Like" && row("Low Tide").cards.length === 1 && row("Low Tide").cards[0].explicit, "Apple's rows, in Apple's order")
    expect(row("Artists You Might Like").cards[0].name === "New One" && row("Songs You Might Like").cards.map((c) => c.key).join() === "songs:7,songs:6", "only artists not already played are suggested")
  }
  const face = (title, name) => row(title)?.cards.find((c) => c.name === name)?.art
  expect(face("Find Your Mood", "Chill") === "monster:chill" && face("Find Your Mood", "Feeling Blue") === "monster:feeling-blue", "moods have monsters")
  if (service === "apple") {
    expect(row("Find Your Mood").cards.length === 2, "only the moods Apple has are shown")
    expect(face("Top Picks for You", "Sam\u2019s Station") === "monster:your-station" && face("Top Picks for You", "Discovery Station") === "monster:discovery-station" && /^monster:(vinyl|cactus)$/.test(face("Top Picks for You", "Something Else")), "so do stations with no artist")
    expect(["Nova & Similar Artists Station", "Low Tide Station", "Live One"].every((n) => !/^monster/.test(face("Top Picks for You", n))), "but an artist's, a song's and live radio keep their picture")
  } else expect(face("Stations for You", "Your Station") === "monster:your-station" && /^monster:/.test(face("Stations for You", "Pop")) && !/^monster/.test(row("Favorite Artists").cards[0].art), "so do stations with no artist, but not an artist's")
  await send("playCard", row("Songs You Might Like").cards[1].key); await wait(service === "spotify" ? 2100 : 0); snap(); await wait(40)
  expect(snap().title === row("Songs You Might Like").cards[1].name, "a song card plays")
  await send("fresh"); await send("radio"); await wait(60); snap()
  for (const name of ["fresh", "radio"]) expect(pages[name].length && pages[name].every((r) => r.cards.length), name + ": " + pages[name].map((r) => r.title + " " + r.cards.length).join(", "))
  if (service === "apple") {
    await send("station", "ra.me"); expect(station === "ra.me", "a station plays")
    await send("pick", "library-albums:l.1"); expect(calls.at(-1) === "/v1/me/library/albums/l.1/tracks", "an album of your own opens")
    await send("pick", "albums:77")
  } else {
    for (const id of ["mine", "artist:Artist", "genre:pop", "mood:Chill"]) { s = await send("station", id); expect(s.results.length >= 3, "a station of " + id) }
    s = await send("pick", "albums:al"); expect(s.listing.length === 3, "a card opens")
  }
  await send("playChart", 0)
  await send("save"); await send("share")
  await send("blend"); await send("autoplay"); await send("blend"); await send("autoplay"); if (service === "apple") await send("autoplay")
  if (service === "spotify") {
    await wait(2100); snap(); await wait(40)
    const wanted = JSON.parse(snap().lyrics_wanted)
    window.__bloodtuneLyrics(JSON.stringify({ id: wanted.id, lrc: "[00:01.00] one\n[00:29.50] two\n[01:30.00] three" }))
    s = snap(); expect(!s.lyrics_wanted && s.lyrics.length === 3 && !s.lyrics_note, "lyrics looked up elsewhere show")
  }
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

// A host and a guest, each with a pretend service, and the news carried by hand.
async function jams() {
  console.log("jams")
  global.document = { createElement: () => anything(), scripts: [], body: anything() }
  const app = (service, ids) => {
    const window = (global.window = {})
    eval(read("art.js"))
    eval(read("pages.js"))
    eval(read("jam.js"))
    const song = (id) => ({ id: service + id, title: "Song " + id, artist: "Artist", art: "", seconds: 100 })
    const state = { results: ids.map(song), found: [], listing: [], favorites: [], charts: [], error: "" }
    const me = { state, song, at: 0, playing: false, pos: 10, did: [], seeks: 0, loads: [] }
    me.queue = window.__btOrder.makeQueue(state, () => state.results[me.at], (s) => s === state.results[me.at])
    const commands = {
      ...window.__btOrder.queueCommands(state, me.queue),
      toggle: () => { me.playing = !me.playing }, seek: (s) => { me.pos = s }, play: (i) => { me.at = Number(i) },
      next: () => { me.at++ }, previous: () => { me.at-- }, shuffle() {}, repeat() {}, volume: (v) => { me.volume = v },
      save: () => { me.did.push("save") },
    }
    const follower = window.__btJam.makeFollower({
      at: () => me.pos, playing: () => me.playing, loaded: () => me.loads.length > 0,
      load: async (now) => { me.loads.push(now.title); me.playing = now.playing; me.pos = 0 },
      play: async () => { me.playing = true }, pause: async () => { me.playing = false }, seek: async (s) => { me.seeks++; me.pos = s }, failed() {},
    })
    me.jam = window.__btJam.makeJam({
      service, state, queue: me.queue, pages: (me.pages = window.__btPages.makePages()), commands, follow: follower.follow, unfollow: () => { me.left = true },
      find: async (w) => window.__btJam.sameSong([4, 5, 6].map(song), w),
      now: () => ({ ...(state.results[me.at] || {}), playing: me.playing, position: me.pos, duration: 100, shuffle: false, repeat: 0 }),
    })
    me.press = (c, a) => me.jam.route(c, a) || (commands[c]?.(a), false)
    me.sees = () => me.jam.dress({ results: [] }, (u) => u, () => "", (s) => ({ id: s.id, title: s.title }))
    return me
  }
  const host = app("apple", [1, 2, 3]), guest = app("spotify", [7, 8])
  let status = "ready"
  const carry = async () => {
    for (let i = 0; i < 3; i++) {
      const h = JSON.parse(host.jam.give()), g = JSON.parse(guest.jam.give()), now = Date.now()
      const got = (list) => list.map((message) => ({ at: now, message }))
      host.jam.take(JSON.stringify({ turn: h.turn, status, people: 1, now, got: got(g.send) }))
      guest.jam.take(JSON.stringify({ turn: g.turn, status: "joined", now, got: got(h.send) }))
      await wait(5)
    }
  }
  const titles = () => guest.sees().results.map((s) => s.title.slice(5)).join()
  host.press("jamStart", "abc234|ws://x"); host.playing = true
  guest.press("jamJoin", "nope|ws://x"); expect(!guest.jam.trying && /6 letters/.test(guest.jam.note), "a code of the wrong length is not tried")
  guest.press("jamJoin", "ABC 234|ws://x"); expect(JSON.parse(guest.jam.give()).code === "abc234", "a code can be typed with capitals and a space")
  await carry()
  expect(guest.jam.joined && titles() === "2,3" && guest.sees().title === "Song 1", "the guest sees the host's song and queue")
  expect(guest.loads.join() === "Song 1" && guest.playing && Math.abs(guest.pos - host.pos) < 1, "and hears it from the same place")
  guest.press("move", "1,0"); expect(titles() === "3,2", "a guest's move shows at once")
  await carry(); expect(host.state.results.map((s) => s.title.slice(5)).join() === "1,3,2" && titles() === "3,2", "a guest moves a song")
  guest.press("remove", "1"); await carry(); expect(titles() === "3", "a guest removes a song")
  guest.state.found = [guest.song(5), guest.song(6), guest.song(9)]
  guest.press("queueLast", "spotify5"); guest.press("queueNext", "spotify6"); await carry()
  expect(titles() === "6,3,5" && host.state.results[1].id === "apple6", "a guest's songs are found in the host's service")
  guest.press("queueLast", "spotify9"); await carry(); expect(titles() === "6,3,5", "one the host doesn't have is left out")
  guest.press("next"); await carry(); expect(guest.sees().title === "Song 6" && guest.loads.at(-1) === "Song 6", "a guest skips, for everyone")
  guest.press("toggle"); expect(!guest.sees().playing, "a pause shows at once")
  await carry(); expect(!host.playing && !guest.playing, "a guest pauses, for everyone")
  guest.press("volume", 20); expect(guest.volume === 20 && host.volume === undefined, "the volume is your own")
  guest.press("playFound", 1); await carry(); expect(host.state.results[host.at].title === "Song 6", "a guest plays a song now")
  const before = host.did.length
  host.jam.take(JSON.stringify({ turn: JSON.parse(host.jam.give()).turn, status, people: 1, now: 0, got: [{ at: 0, message: { do: "save" } }, { at: 0, message: { do: "constructor" } }, { at: 0, message: null }] }))
  expect(host.did.length === before, "a guest can do nothing else")
  guest.jam.take(JSON.stringify({ turn: JSON.parse(guest.jam.give()).turn, status: "joined", now: 0, got: [{ at: 0, message: { end: true } }] }))
  expect(!guest.jam.joined && guest.left && guest.jam.note === "The jam has ended", "the end of the jam gives the guest their own queue back")
  host.press("jamStop"); expect(JSON.parse(host.jam.give()).mode === "off", "the switch turns it off")
}

;(async () => {
  // One part alone, if asked for:  node tests/commands.js jams
  const parts = { apple: () => run("apple"), counting, spotify: () => run("spotify"), jams }
  for (const name in parts) if (!process.argv[2] || process.argv[2] === name) await parts[name]()
  console.log(failures ? failures + " failed" : "all passed")
  process.exit(failures ? 1 : 0)
})()
