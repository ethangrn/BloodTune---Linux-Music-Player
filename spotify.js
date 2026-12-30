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
  const SCOPES = "user-read-playback-state user-modify-playback-state user-library-read user-library-modify playlist-read-private playlist-read-collaborative user-top-read"

  const state = { results: [], playlists: [], favorites: [], favoritesLabel: "", picks: [], charts: [], likeArtists: [], likeSongs: [], discovered: 0, found: [], listing: [], shown: null, artists: [], albums: [], artist: null, copy: "", error: "", busy: false, loaded: false, player: null, seen: 0, connecting: false }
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
    if (state.player?.repeat_state === "context" && state.results.length) return jump(0)
    queue.fresh(queue.at())
    return api("PUT", "/me/player/pause")
  }
  let leading = false
  const lead = (left) => {
    if (!queue.changed || leading || !state.player?.is_playing || left > 900 || state.player.repeat_state === "track") return
    leading = true
    run(skip).then(() => { setTimeout(() => { leading = false }, 2500) })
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

  // The Discover page. Spotify keeps its stations and recommendations from new
  // apps, so this looks for others in the genres of the artists you play most.
  const findNew = async () => {
    const fresh = await api("GET", "/search", { q: "tag:new", type: "album", limit: 9 })
    state.picks = named(fresh.albums.items)
    const mine = (await api("GET", "/me/top/artists", { limit: 50 })).items
    const known = new Set(mine.map((a) => a.id))
    const genres = [...new Set(mine.flatMap((a) => a.genres || []))].slice(0, 4)
    const artists = []
    const tracks = []
    for (const genre of genres) {
      const got = await api("GET", "/search", { q: 'genre:"' + genre + '"', type: "track,artist", limit: 10 })
      artists.push(...(got.artists?.items || []).filter((a) => a && !known.has(a.id) && known.add(a.id)).slice(0, 3))
      tracks.push(...(got.tracks?.items || []).filter((t) => t && !tracks.some((o) => o.id === t.id) &&
        !t.artists.some((a) => mine.some((o) => o.id === a.id))).slice(0, 4))
    }
    state.likeArtists = named(artists).slice(0, 9)
    state.likeSongs = songs(tracks)
  }

  // The playlist or album whose page is being filled.
  const show = (id, among) => {
    const it = among.find((p) => String(p.id) === String(id))
    state.shown = it ? { name: it.name, art: it.art } : null
    state.listing = []
  }

  // Typing starts a search each time it pauses; only the newest may answer.
  let searches = 0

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
      ["Discover", async () => {
        need((await api("GET", "/search", { q: "tag:new", type: "album", limit: 5 })).albums?.items, "releases")
        need((await api("GET", "/me/top/tracks", { limit: 5 })).items, "top songs")
      }],
    ])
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
    discover: () => {
      if (Date.now() - state.discovered < 3600000) return
      state.discovered = Date.now()
      run(async () => {
        try { await findNew() } catch (e) {
          state.discovered = 0
          throw e
        }
      })
    },
    pick: (id) => run(async () => {
      show(id, state.picks)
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
    volume: (percent) => run(() => api("PUT", "/me/player/volume", { volume_percent: percent })),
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
      const tracks = []
      for (let offset = 0; offset < 500; offset += 50) {
        const got = await api("GET", "/playlists/" + encodeURIComponent(id) + "/items", { limit: 50, offset })
        // Spotify renamed `track` to `item` here; accept either.
        tracks.push(...got.items.map((i) => i.item || i.track).filter((t) => t?.album))
        if (!got.next) break
      }
      state.listing = songs(tracks)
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
  commands.playLike = (index) => {
    state.results = [...state.likeSongs]
    commands.play(index)
  }
  commands.playListed = (index) => {
    state.results = [...state.listing]
    commands.play(index)
  }

  const row = (s, i) => ({
    id: s.id, title: s.title, artist: s.artist, art: i < 150 ? wantArt(s.art, 96) : "", seconds: s.seconds,
  })

  const { makeJam, makeFollower, sameSong } = window.__btJam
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
    service: "spotify", state, queue, commands, find: findSong,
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
    if (item) lead(item.duration_ms - (p.progress_ms || 0) - moved)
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
      picks_label: "New releases",
      charts_label: "Your top songs",
      charts_note: "From Spotify, over about a year",
      like_artists: state.likeArtists.map((a) => ({ id: a.id, name: a.name, art: wantArt(a.art, 192) })),
      like_songs: state.likeSongs.map(row),
      listing_name: state.shown?.name || "",
      picks: state.picks.map((p) => ({ id: p.id, name: p.name, art: wantArt(p.art, 192) })),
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
      volume: p?.device?.volume_percent ?? 100,
      jam_added: jam.added,
      lyrics: [],
      lyrics_note: "Spotify doesn't share lyrics with apps",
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
