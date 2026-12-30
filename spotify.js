// Runs inside open.spotify.com and speaks the same commands as apple.js, using
// Spotify's Web API. The tab's own web player is the device that makes sound.
(() => {
  if (window.__bloodtune) return
  const { art, wantArt, wantBackdrop } = window.__btArt
  const at = window.__btSpotify || {
    api: "https://api.spotify.com/v1",
    authorize: "https://accounts.spotify.com/authorize",
    token: "https://accounts.spotify.com/api/token",
  }
  const REDIRECT = "http://127.0.0.1:8788/callback"
  const SCOPES = "user-read-playback-state user-modify-playback-state user-library-read user-library-modify playlist-read-private playlist-read-collaborative user-top-read user-read-recently-played"

  const state = { results: [], playlists: [], favorites: [], favoritesLabel: "", charts: [], found: [], listing: [], shown: null, artists: [], albums: [], artist: null, copy: "", error: "", busy: false, loaded: false, player: null, seen: 0, connecting: false }
  const saved = new Set()
  const stored = () => JSON.parse(localStorage.getItem("bloodtune") || "{}")
  const store = (more) => localStorage.setItem("bloodtune", JSON.stringify({ ...stored(), ...more }))
  let access = { token: "", until: 0 }

  const trade = async (form) => {
    const res = await fetch(at.token, { method: "POST", body: new URLSearchParams(form) })
    if (!res.ok) throw new Error("Spotify refused the sign-in")
    const got = await res.json()
    access = { token: got.access_token, until: Date.now() + (got.expires_in - 60) * 1000 }
    if (got.refresh_token) store({ refresh: got.refresh_token })
  }

  // Sends the tab to Spotify's sign-in page (PKCE, so there is no secret).
  const connect = async (client) => {
    if (stored().refresh && stored().client === client && stored().scope === SCOPES) return
    const text = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")
    const verifier = text(crypto.getRandomValues(new Uint8Array(48)))
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
    store({ client, verifier, refresh: "", scope: SCOPES })
    location.assign(at.authorize + "?" + new URLSearchParams({
      response_type: "code", client_id: client, scope: SCOPES, redirect_uri: REDIRECT,
      code_challenge_method: "S256", code_challenge: text(new Uint8Array(hash)),
    }))
  }

  const finish = async (code) => {
    if (state.connecting || stored().refresh) return
    state.connecting = true
    try {
      await trade({ grant_type: "authorization_code", code, redirect_uri: REDIRECT,
        client_id: stored().client, code_verifier: stored().verifier })
    } catch (e) { state.error = e.message }
    state.connecting = false
  }

  const api = async (method, path, params, body) => {
    if (Date.now() > access.until)
      await trade({ grant_type: "refresh_token", refresh_token: stored().refresh, client_id: stored().client })
    const query = params ? "?" + new URLSearchParams(params) : ""
    const res = await fetch(at.api + path + query, {
      method, headers: { Authorization: "Bearer " + access.token }, body: body && JSON.stringify(body),
    })
    if (res.status === 403) throw new Error("Spotify needs Premium for this")
    if (res.status === 429) throw new Error("Spotify says slow down")
    if (!res.ok) throw new Error("Spotify error " + res.status)
    const text = await res.text()
    try { return text ? JSON.parse(text) : null } catch { return null }
  }

  const run = async (work) => {
    state.busy = true
    state.error = ""
    try { await work() } catch (e) { state.error = String(e?.message || e) }
    state.busy = false
    state.seen = 0
  }

  const picture = (track, wide) => {
    const images = track?.album?.images || []
    return (images.find((i) => i.width && i.width <= wide) || images[0])?.url || ""
  }
  const songs = (tracks) => tracks.filter(Boolean).map((t) => ({
    id: t.id, title: t.name, artist: t.artists.map((a) => a.name).join(", "),
    art: picture(t, 300), seconds: Math.round(t.duration_ms / 1000),
  }))
  const find = async (term, limit) =>
    songs((await api("GET", "/search", { q: term, type: "track", limit })).tracks.items)

  // The web player in this tab, or whatever is already playing.
  const device = async () => {
    const { devices } = await api("GET", "/me/player/devices")
    // A Spotify app open on this computer sounds as good as or better than the
    // web player, so it comes first.
    const web = (d) => /web player/i.test(d.name)
    const pick = devices.find((d) => d.type === "Computer" && !web(d)) || devices.find(web) ||
      devices.find((d) => d.is_active) || devices[0]
    if (!pick) throw new Error("Press play once in the Spotify window, then try again")
    return pick.id
  }
  const start = async (ids, position, ms = 0) => api("PUT", "/me/player/play", { device_id: await device() },
    { uris: ids.map((id) => "spotify:track:" + id), offset: { position }, position_ms: ms })

  const poll = () => {
    if (!stored().refresh || Date.now() - state.seen < 2000) return
    state.seen = Date.now()
    api("GET", "/me/player").then((p) => { state.player = p && { ...p, read: Date.now() } })
      .catch((e) => { state.error = e.message })
  }

  let shuffle = false
  const { base, keep, shuffled, makeQueue, queueCommands } = window.__btOrder
  const queue = makeQueue(state, () => state.player?.item, (s) =>
    s.id === state.player.item.id || s.id === state.player.item.linked_from?.id)
  const jump = (index) => {
    queue.fresh(index)
    return start(state.results.map((s) => s.id), index)
  }
  // Spotify can't have its queue edited either, and can't be told what to play
  // next without piling songs up, so an edited queue is handed over whole when
  // the song ends or is skipped.
  const skip = async () => {
    if (!queue.changed) return api("POST", "/me/player/next")
    if (queue.next()) return jump(queue.at() + 1)
    if (autoplay && (await goOn())) return
    if (state.player?.repeat_state === "context" && state.results.length) return jump(0)
    queue.fresh(queue.at())
    return api("PUT", "/me/player/pause")
  }
  // Autoplay: at the end of the queue, more by the same artist and in the same vein.
  let autoplay = false
  const goOn = async () => {
    const item = state.player?.item
    if (!item) return false
    const who = item.artists[0]
    const genre = (await api("GET", "/artists/" + who.id).catch(() => null))?.genres?.[0]
    const got = await Promise.all([stationSongs("artist", who.name), genre ? stationSongs("genre", genre) : []])
    const more = mixed(got.flat().filter((s) => !state.results.some((r) => r.id === s.id))).slice(0, 25)
    if (!more.length) return false
    const at = state.results.length
    state.results = [...state.results, ...more]
    await jump(at)
    return true
  }

  // Auto blend: the end of a song is turned down and the next one up. Spotify
  // takes a volume change about once a second, so it goes in steps.
  const blend = { on: false, volume: 100, level: 1, busy: false }
  const fadeTo = async (level) => {
    blend.level = level
    await api("PUT", "/me/player/volume", { volume_percent: Math.round(blend.volume * level) })
  }
  const fade = (left, at) => {
    if (!blend.on || away || blend.busy || !state.player?.is_playing) return
    const level = left < 6000 ? Math.max(0.15, left / 6000) : at < 4000 ? Math.max(0.3, at / 4000) : 1
    if (Math.abs(level - blend.level) < 0.12 && !(level === 1 && blend.level < 1)) return
    blend.busy = true
    fadeTo(level).catch(() => {}).then(() => { setTimeout(() => { blend.busy = false }, 900) })
  }

  let leading = false
  const lead = (left) => {
    // Playing along with a jam, the host's queue decides.
    if (away) return
    const last = autoplay && !queue.next()
    if (!(queue.changed || last) || leading || !state.player?.is_playing || left > 900 || state.player.repeat_state === "track") return
    leading = true
    run(last ? async () => { if (!(await goOn())) await skip() } : skip).then(() => { setTimeout(() => { leading = false }, 2500) })
  }

  const reorder = async () => {
    const list = base(state.results)
    if (!list.length) return
    const p = state.player
    const current = (s) => s.id === p?.item?.id || s.id === p?.item?.linked_from?.id
    const at = list.findIndex(current)
    state.results = keep(list, shuffle ? shuffled(list, Math.max(0, at)) : list)
    if (at < 0) return
    const position = p.progress_ms + (p.is_playing ? Date.now() - p.read : 0)
    queue.fresh(state.results.findIndex(current))
    await start(state.results.map((s) => s.id), queue.last, Math.floor(position))
    if (!p.is_playing) await api("PUT", "/me/player/pause")
  }

  const named = (list) => list.filter(Boolean).map((a) => ({ id: a.id, name: a.name, art: a.images?.at(-1)?.url || "" }))

  // Spotify no longer lists an artist's top songs to new apps, so their songs
  // come from a search for their name, up to 100.
  const showArtist = async (who) => {
    state.artist = named([who])[0]
    state.albums = []
    state.listing = []
    state.shown = null
    const albums = await api("GET", "/artists/" + who.id + "/albums", { include_groups: "album,single", limit: 10 })
    state.albums = named(albums.items)
    const tracks = []
    for (let offset = 0; offset < 100; offset += 10) {
      const got = await api("GET", "/search", { q: 'artist:"' + who.name + '"', type: "track", limit: 10, offset })
      tracks.push(...got.tracks.items.filter((t) => t.artists.some((a) => a.id === who.id)))
      state.listing = songs(tracks)
      if (!got.tracks.next) break
    }
  }

  const { makePages, section, monster } = window.__btPages
  const pages = makePages()
  const names = (list) => (list || []).map((a) => a.name).join(", ")
  const image = (x) => x?.images?.[0]?.url || ""
  const albumCard = (a, label = "") => a && ({
    key: "albums:" + a.id, name: a.name, by: names(a.artists), note: names(a.artists), art: image(a),
    label: label || (Date.now() - Date.parse(a.release_date) < 60 * 86400000 ? "New Release" : "Picked for You"),
  })
  const songCard = (t) => {
    const song = songs([t])[0]
    return { key: "songs:" + t.id, name: t.name, by: song.artist, art: picture(t, 640), explicit: t.explicit, song }
  }
  const artistCard = (a) => ({ key: "artists:" + a.id, name: a.name, by: "Artist", art: image(a) })
  const playlistCard = (p) => ({
    key: "playlists:" + p.id, name: p.name, by: p.owner?.display_name || "Playlist", label: "Your Playlist",
    note: String(p.description || "").replace(/<[^>]*>/g, ""), art: image(p),
  })
  // Spotify gives apps no stations, so these are made here: songs by an artist, or
  // of a genre, in no order.
  const artistStation = (a) => ({ ...artistCard(a), key: "stations:artist:" + a.name, by: "Radio Station", label: "Featuring " + a.name })
  const genreStation = (genre) => ({ key: "stations:genre:" + genre, name: capital(genre), by: "Radio Station", ...monster(genre) })
  // Moods, and what Spotify files their songs under.
  const MOODS = { "Chill": "chill", "Feel Good": "happy", "Energy": "work-out", "Heartbreak": "emo", "Feeling Blue": "sad", "Relax": "ambient", "Focus": "study", "Party": "party", "Sleep": "sleep", "Love": "romance" }
  const moodStation = (mood) => ({ key: "stations:mood:" + mood, name: mood, by: "Radio Station", ...monster(mood) })
  const capital = (text) => text.replace(/(^|[\s-])\S/g, (c) => c.toUpperCase())
  const albumsOf = (tracks) => tracks.map((t) => t?.album).filter(Boolean)

  // Spotify keeps its own Home from apps, so this one is put together from what
  // you play. Any part it refuses is left out.
  const findHome = async () => {
    let failed = null
    const part = async (work, none = []) => { try { return await work() } catch (e) { failed = e; return none } }
    const items = async (path, params) => ((await api("GET", path, params)).items || []).filter(Boolean)
    const search = async (q, type) => ((await api("GET", "/search", { q, type, limit: 10 }))[type + "s"]?.items || []).filter(Boolean)
    const [artists, lately, always, recent, lists, fresh] = await Promise.all([
      part(() => items("/me/top/artists", { limit: 20 })),
      part(() => items("/me/top/tracks", { time_range: "short_term", limit: 20 })),
      part(() => items("/me/top/tracks", { time_range: "long_term", limit: 40 })),
      part(async () => (await items("/me/player/recently-played", { limit: 40 })).map((i) => i.track)),
      part(() => items("/me/playlists", { limit: 20 })),
      part(() => search("tag:new", "album")),
    ])
    const known = new Set([...artists, ...lately.flatMap((t) => t.artists), ...always.flatMap((t) => t.artists)].map((a) => a.id))
    const heard = new Set([...lately, ...always].map((t) => t.id))
    const newer = lately.filter((t) => !always.some((o) => o.id === t.id))
    const older = always.filter((t) => !lately.some((o) => o.id === t.id))
    const genres = [...new Set(artists.flatMap((a) => a.genres || []))].slice(0, 3)
    const from = await Promise.all(artists.slice(0, 2).map((a) =>
      part(() => items("/artists/" + a.id + "/albums", { include_groups: "album,single", limit: 10 }))))
    const byGenre = await Promise.all(genres.map((g) => part(() => search('genre:"' + g + '"', "track"))))
    const others = byGenre.flat().filter((t) => !heard.has(t.id) && !t.artists.some((a) => known.has(a.id)))
    const strangers = genres.length ? (await part(() => search('genre:"' + genres[0] + '"', "artist"))).filter((a) => !known.has(a.id)) : []

    // Only the moods it has songs for.
    const moods = await Promise.all(Object.keys(MOODS).map((mood) => part(async () =>
      (await search('genre:"' + MOODS[mood] + '"', "track")).length >= 5 ? moodStation(mood) : null, null)))

    const picks = []
    const best = [artists.slice(0, 2).map((a) => ({ ...artistStation(a), name: a.name + " Station" })), from.map((l) => albumCard(l[0])), lists.slice(0, 3).map(playlistCard),
      fresh.slice(0, 2).map((a) => albumCard(a)), albumsOf(newer).slice(0, 2).map((a) => albumCard(a))]
    for (let n = 0; n < 3; n++) picks.push(...best.map((l) => l[n]).filter(Boolean))
    const genreRow = (n) => genres[n] && section(capital(genres[n]), "small", albumsOf(byGenre[n]).map((a) => albumCard(a)))
    const more = (n) => artists[n] && { ...section("More From " + artists[n].name, "small", (from[n] || []).map((a) => albumCard(a))), icon: image(artists[n]) }
    const rows = [
      section("Top Picks for You", "big", picks),
      section("Recently Played", "small", albumsOf(recent).map((a) => albumCard(a))),
      more(0),
      section("Your Playlists", "big", lists.map(playlistCard)),
      genreRow(0),
      section("Stations for You", "small", stationsFor(genres)),
      section("Back In Rotation", "small", older.map(songCard)),
      section("Find Your Mood", "small", moods.filter(Boolean)),
      section("New Releases for You", "small", fresh.map((a) => albumCard(a))),
      more(1), genreRow(1),
      section("Favorite Artists", "round", artists.map(artistStation)),
      section("Your Top Music", "small", always.map(songCard)),
      section("Artists You Might Like", "round", strangers.map(artistCard)),
      section("Songs You Might Like", "small", others.map(songCard)),
    ].filter(Boolean)
    pages.set("home", rows)
    if (failed && !pages.home.length) throw failed
  }
  const stationsFor = (genres) => [
    { key: "stations:mine:", name: "Your Station", by: "Radio Station", ...monster("Your Station") },
    ...genres.map(genreStation),
  ]

  const homeRow = (title) => pages.home.find((r) => r.title === title)
  const findFresh = async () => {
    const more = await Promise.all([0, 10, 20].map((offset) => api("GET", "/search", { q: "tag:new", type: "album", limit: 10, offset }).catch(() => null)))
    const albums = more.flatMap((g) => g?.albums?.items || []).filter(Boolean)
    pages.set("new", [
      section("New This Week", "big", albums.slice(0, 8).map((a) => albumCard(a, "New Release"))),
      section("More New Albums", "small", albums.slice(8).map((a) => albumCard(a))),
      homeRow("Songs You Might Like"), homeRow("Artists You Might Like"),
    ].filter(Boolean).map((r) => ({ ...r })))
  }
  const findRadio = async () => {
    pages.set("radio", [homeRow("Stations for You"), homeRow("Find Your Mood"), homeRow("Favorite Artists")].filter(Boolean).map((r) => ({ ...r })))
  }

  // Songs for a station: `kind` is "mine", "artist", "genre" or "mood".
  const stationSongs = async (kind, name) => {
    if (kind === "mine") {
      const got = await Promise.all(["short_term", "medium_term", "long_term"].map((time_range) => api("GET", "/me/top/tracks", { time_range, limit: 30 })))
      return songs(got.flatMap((g) => g.items))
    }
    if (kind === "mood") [kind, name] = ["genre", MOODS[name] || name]
    const q = kind + ':"' + name.replace(/"/g, "") + '"'
    const got = await Promise.all([0, 10, 20, 30].map((offset) => api("GET", "/search", { q, type: "track", limit: 10, offset }).catch(() => null)))
    return songs(got.flatMap((g) => g?.tracks?.items || []))
  }
  const mixed = (list) => {
    const seen = new Set()
    const once = list.filter((s) => !seen.has(s.id) && seen.add(s.id))
    return once.length ? shuffled(once, Math.floor(Math.random() * once.length)) : []
  }

  // The playlist or album whose page is being filled.
  const show = (id, among) => {
    const it = among.find((p) => String(p.id) === String(id))
    state.shown = it ? { name: it.name, art: it.art } : null
    state.listing = []
  }

  // Typing starts a search each time it pauses; only the newest may answer.
  let searches = 0

  // A page is found once, and again when an hour old.
  const filled = {}
  const fill = (name, find) => {
    // Said again, for an app that was opened after the page was.
    if (Date.now() - (filled[name] || 0) < 3600000) return void pages.rev++
    filled[name] = Date.now()
    run(async () => {
      try {
        // The others take rows from Home.
        if (name !== "home" && !pages.home.length) await findHome()
        await find()
      } catch (e) {
        // Tried again before long.
        filled[name] = Date.now() - 3580000
        throw e
      }
    })
  }

  const { health, runChecks, need, fingerprint } = window.__btHealth
  const check = () => {
    let artist, album
    return runChecks([
      ["Signed in", async () => need((await api("GET", "/me/player/devices")).devices, "device") && ""],
      ["Search", async () => {
        const got = await api("GET", "/search", { q: "love", type: "track,artist", limit: 5 })
        need(got.tracks?.items, "songs")
        artist = need(got.artists?.items, "artists")[0].id
      }],
      ["Library", async () => need((await api("GET", "/me/tracks", { limit: 5 })).items, "songs") && ""],
      ["Playlists", async () => need((await api("GET", "/me/playlists", { limit: 5 })).items, "playlists") && ""],
      ["Artist pages", async () => {
        const got = await api("GET", "/artists/" + artist + "/albums", { limit: 5 })
        album = need(got.items, "albums")[0].id
      }],
      ["Albums", async () => need((await api("GET", "/albums/" + album)).tracks?.items, "tracks") && ""],
      ["Home", async () => {
        need((await api("GET", "/search", { q: "tag:new", type: "album", limit: 5 })).albums?.items, "releases")
        need((await api("GET", "/me/top/tracks", { limit: 5 })).items, "top songs")
      }],
    ])
  }

  const listPlaylist = async (id) => {
    const tracks = []
    for (let offset = 0; offset < 500; offset += 50) {
      const got = await api("GET", "/playlists/" + encodeURIComponent(id) + "/items", { limit: 50, offset })
      // Spotify renamed `track` to `item` here; accept either.
      tracks.push(...got.items.map((i) => i.item || i.track).filter((t) => t?.album))
      if (!got.next) break
    }
    state.listing = songs(tracks)
  }

  const commands = {
    check: () => check(),
    search: (term) => run(async () => {
      const mine = ++searches
      const got = await api("GET", "/search", { q: term, type: "track,artist", limit: 10 })
      if (mine !== searches) return
      state.found = songs(got.tracks.items)
      state.artists = named((got.artists?.items || []).slice(0, 3))
    }),
    artist: (id) => run(async () => showArtist(await api("GET", "/artists/" + encodeURIComponent(id)))),
    artistNamed: (name) => run(async () => {
      const got = await api("GET", "/search", { q: name.split(", ")[0], type: "artist", limit: 1 })
      const found = got.artists?.items?.[0]
      if (!found) throw new Error("No artist page for " + name)
      await showArtist(found)
    }),
    top: () => run(async () => {
      const top = await api("GET", "/me/top/tracks", { time_range: "long_term", limit: 25 })
      state.charts = songs(top.items)
    }),
    home: () => fill("home", findHome),
    fresh: () => fill("new", findFresh),
    radio: () => fill("radio", findRadio),
    station: (id) => run(async () => {
      const [kind, ...name] = id.split(":")
      const list = mixed(await stationSongs(kind, name.join(":")))
      if (!list.length) throw new Error("Nothing to play for this station")
      state.results = list
      await jump(0)
    }),
    pick: (key) => run(async () => {
      const [type, id] = key.split(":")
      const card = pages.find(key)
      show(id, card ? [{ id, name: card.name, art: card.art }] : [])
      if (type === "playlists") return listPlaylist(id)
      const album = await api("GET", "/albums/" + encodeURIComponent(id))
      state.listing = songs(album.tracks.items.map((t) => ({ ...t, album })))
    }),
    album: (id) => run(async () => {
      show(id, state.albums)
      const album = await api("GET", "/albums/" + encodeURIComponent(id))
      state.listing = songs(album.tracks.items.map((t) => ({ ...t, album })))
    }),
    library: () => run(async () => {
      const got = await api("GET", "/me/tracks", { limit: 50 })
      state.results = songs(got.items.map((i) => i.track))
    }),
    play: (index) => run(() => {
      let first = Number(index)
      if (shuffle) {
        const list = state.results
        state.results = keep(base(list), shuffled(list, first))
        first = 0
      }
      return jump(first)
    }),
    toggle: () => run(async () => {
      if (state.player?.is_playing) return api("PUT", "/me/player/pause")
      return api("PUT", "/me/player/play", { device_id: await device() })
    }),
    next: () => run(skip),
    previous: () => run(() => {
      if (!queue.changed) return api("POST", "/me/player/previous")
      return queue.at() > 0 ? jump(queue.at() - 1) : api("PUT", "/me/player/seek", { position_ms: 0 })
    }),
    seek: (second) => run(() => api("PUT", "/me/player/seek", { position_ms: Number(second) * 1000 })),
    volume: (percent) => run(() => {
      blend.volume = Number(percent)
      return fadeTo(1)
    }),
    shuffle: () => run(async () => {
      shuffle = !shuffle
      // Ordered here, so the list shows it; Spotify's own shuffle stays off.
      if (state.player?.shuffle_state) await api("PUT", "/me/player/shuffle", { state: false })
      await reorder()
    }),
    repeat: () => run(() => api("PUT", "/me/player/repeat", {
      state: { off: "context", context: "track", track: "off" }[state.player?.repeat_state || "off"],
    })),
    save: () => run(async () => {
      const item = state.player?.item
      if (!item) return
      await api("PUT", "/me/library", { uris: "spotify:track:" + item.id })
      saved.add(item.id)
    }),
    share: () => run(() => {
      const url = state.player?.item?.external_urls?.spotify
      if (!url) throw new Error("No link for this song")
      state.copy = url
    }),
    playlists: () => run(async () => {
      const got = await api("GET", "/me/playlists", { limit: 50 })
      state.playlists = got.items.filter(Boolean).map((p) => ({ id: p.id, name: p.name, art: p.images?.at(-1)?.url || "" }))
      try {
        const top = await api("GET", "/me/top/tracks", { limit: 25 })
        state.favorites = songs(top.items)
        state.favoritesLabel = "Your top songs"
      } catch (e) {
        state.favorites = []
      }
    }),
    open: (id) => run(async () => {
      show(id, state.playlists)
      await listPlaylist(id)
    }),
    autoplay: () => run(() => { autoplay = !autoplay }),
    blend: () => run(async () => {
      blend.on = !blend.on
      if (blend.on) blend.volume = state.player?.device?.volume_percent ?? 100
      else if (blend.level < 1) await fadeTo(1)
      state.error = blend.on ? "Auto blend on: songs fade into each other" : "Auto blend off"
    }),
  }

  Object.assign(commands, queueCommands(state, queue))

  // A song picked on a page brings its whole list into the queue.
  commands.playFound = (index) => {
    state.results = [...state.found]
    commands.play(index)
  }
  commands.playFavorite = (index) => {
    state.results = [...state.favorites]
    commands.play(index)
  }
  commands.playChart = (index) => {
    state.results = [...state.charts]
    commands.play(index)
  }
  commands.playCard = (key) => {
    const { list, at } = pages.songs(key)
    if (at < 0) return
    state.results = [...list]
    commands.play(at)
  }
  commands.playListed = (index) => {
    state.results = [...state.listing]
    commands.play(index)
  }

  const row = (s, i) => ({
    id: s.id, title: s.title, artist: s.artist, art: i < 150 ? wantArt(s.art, 96) : "", seconds: s.seconds,
  })

  const { makeJam, makeFollower, sameSong } = window.__btJam
  const { nearby } = window.__btWords
  const words = { id: "", lines: [] }
  window.__bloodtuneLyrics = (text) => {
    const { id, lrc } = JSON.parse(text)
    const lines = String(lrc).split("\n").map((line) => /^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/.exec(line)).filter(Boolean)
      .map(([, m, s, words]) => ({ at: Number(m) * 60 + Number(s), text: words }))
    Object.assign(words, { id, lines })
    return ""
  }
  const playhead = () => {
    const p = state.player
    return p ? (p.progress_ms + (p.is_playing ? Date.now() - p.read : 0)) / 1000 : 0
  }
  const findSong = async (wanted) => {
    if (wanted.service === "spotify") return { ...wanted }
    return sameSong(await find(wanted.title + " " + wanted.artist, 10), wanted)
  }
  // Acts, then looks again soon: Spotify is only asked every two seconds.
  const act = async (work) => {
    await work()
    state.seen = Date.now() - 1500
  }
  let away = null
  const follower = makeFollower({
    at: playhead,
    playing: () => !!state.player?.is_playing,
    // Its answers lag, so a song just started is taken as playing.
    loaded: () => !!away && (Date.now() - away.since < 5000 || state.player?.item?.id === away.song || state.player?.item?.linked_from?.id === away.song),
    load: async (now) => {
      away ||= { at: queue.at() }
      Object.assign(away, { song: "", since: 0 })
      const song = await findSong(now)
      if (!away) return
      if (!song) throw new Error("Couldn't find " + now.title + " here")
      queue.fresh(-1)
      if (!now.playing) return Object.assign(away, { song: song.id, since: Infinity })
      await start([song.id], 0, Math.floor(now.position * 1000))
      if (!away) return
      Object.assign(away, { song: song.id, since: Date.now() })
      state.player = { ...state.player, item: null, is_playing: true, progress_ms: now.position * 1000, read: Date.now() }
      state.seen = Date.now() - 1000
    },
    play: () => act(() => (away.since === Infinity
      ? start([away.song], 0).then(() => { away.since = Date.now() })
      : api("PUT", "/me/player/play", {}))),
    pause: () => act(() => api("PUT", "/me/player/pause")),
    seek: (second) => act(() => api("PUT", "/me/player/seek", { position_ms: Math.max(0, Math.floor(second * 1000)) })),
    failed: (why) => { state.error = why },
  }, 1.2)
  const party = makeJam({
    service: "spotify", state, queue, pages, commands, find: findSong,
    now: () => {
      const p = state.player, item = p?.item
      return {
        id: item?.id || "", catalog: item?.id || "", title: item?.name || "", artist: item?.artists.map((a) => a.name).join(", ") || "",
        art: picture(item, 640), playing: !!p?.is_playing, position: playhead(), duration: (item?.duration_ms || 0) / 1000,
        shuffle, repeat: { off: 0, track: 1, context: 2 }[p?.repeat_state] || 0,
      }
    },
    follow: follower.follow,
    unfollow: () => {
      follower.forget()
      if (away) queue.fresh(Math.max(0, away.at))
      away = null
      return api("PUT", "/me/player/pause").catch(() => {})
    },
  })

  window.__bloodtune = (command, argument) => {
    const signedIn = !!stored().refresh
    if (command === "connect") connect(argument).catch((e) => { state.error = e.message })
    else if (command === "code") finish(argument)
    else if (signedIn && !party.route(command, argument) && commands[command]) commands[command](argument)
    if (signedIn) poll()
    if (signedIn && !state.loaded && !state.busy) {
      state.loaded = true
      if (!state.results.length) commands.library()
    }
    const p = state.player, item = p?.item
    const duration = Math.floor((item?.duration_ms || 0) / 1000)
    const moved = p?.is_playing ? Date.now() - p.read : 0
    const cover = picture(item, 640)
    if (item) {
      const at = (p.progress_ms || 0) + moved
      lead(item.duration_ms - at)
      fade(item.duration_ms - at, at)
    }
    return JSON.stringify(party.dress({
      ready: true,
      signed_in: signedIn,
      playing: !!p?.is_playing,
      busy: state.busy,
      error: state.error,
      title: item?.name || "",
      artist: item?.artists.map((a) => a.name).join(", ") || "",
      cover: wantArt(cover, 480),
      backdrop: wantBackdrop(cover),
      position: Math.min(duration, Math.floor(((p?.progress_ms || 0) + moved) / 1000)),
      duration,
      fingerprint: fingerprint("spotify"),
      checks: health.results,
      checking: health.running,
      queue_from: queue.at() + 1,
      results: state.results.map((s) => ({
        id: s.id, title: s.title, artist: s.artist, art: wantArt(s.art, 144), seconds: s.seconds,
      })),
      found: state.found.map(row),
      listing: state.listing.map(row),
      charts_label: "Your top songs",
      charts_note: "From Spotify, over about a year",
      ...pages.news(),
      listing_name: state.shown?.name || "",
      charts: state.charts.map(row),
      favorites: state.favorites.map(row),
      favorites_label: state.favoritesLabel,
      listing_art: state.shown ? wantArt(state.shown.art, 192) : "",
      artists: state.artists.map((a) => ({ id: a.id, name: a.name, art: wantArt(a.art, 96) })),
      albums: state.albums.map((a) => ({ id: a.id, name: a.name, art: wantArt(a.art, 192) })),
      artist_name: state.artist?.name || "",
      artist_art: state.artist ? wantArt(state.artist.art, 192) : "",
      playlists: state.playlists.map((p) => ({ id: p.id, name: p.name, art: wantArt(p.art, 96) })),
      copy: ((c) => { state.copy = ""; return c })(state.copy),
      images: art.ready.splice(0, 12),
      shuffle,
      repeat: { off: 0, track: 1, context: 2 }[p?.repeat_state] || 0,
      saved: saved.has(item?.id),
      volume: blend.on ? blend.volume : p?.device?.volume_percent ?? 100,
      autoplay,
      blend: blend.on,
      jam_added: jam.added,
      lyrics: words.lines.length ? nearby(words.lines, playhead()) : [],
      lyrics_note: !item ? "Play a song to see its lyrics" : words.id !== item.id ? "Loading lyrics" : words.lines.length ? "" : "No lyrics for this song",
      // Spotify keeps lyrics from apps, so the app looks this song up elsewhere.
      lyrics_wanted: item && words.id !== item.id ? JSON.stringify({ id: item.id, title: item.name, artist: item.artists[0]?.name || "", album: item.album?.name || "", seconds: duration }) : "",
    }, wantArt, wantBackdrop, row))
  }

  // Guests of a jam have their own search results, and may only add from them.
  const jam = { results: [], busy: false, added: 0 }
  const jamCommands = {
    search: async (term) => {
      jam.busy = true
      try { jam.results = await find(term, 10) } finally { jam.busy = false }
    },
    add: async (id) => {
      const song = jam.results.find((s) => s.id === id)
      if (!song) return
      if (state.player?.item) await api("POST", "/me/player/queue", { uri: "spotify:track:" + id })
      else await start([id], 0)
      if (!state.results.some((s) => s.id === id)) state.results.push(song)
      jam.added++
    },
  }
  window.__bloodtuneJam = (command, argument) => {
    if (stored().refresh && jamCommands[command])
      jamCommands[command](argument).catch((e) => { state.error = e.message })
    const item = state.player?.item
    return JSON.stringify({
      busy: jam.busy,
      now: item ? item.name + " - " + item.artists.map((a) => a.name).join(", ") : "",
      results: jam.results.map((s) => ({ id: s.id, title: s.title, artist: s.artist })),
    })
  }
})()
