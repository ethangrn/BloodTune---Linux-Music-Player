// Runs inside music.apple.com. The Blood app calls __bloodtune(command, argument)
// on a timer; it must return at once, so slow work is started and left running.
(() => {
  if (window.__bloodtune) return
  const state = { results: [], playlists: [], favorites: [], favoritesLabel: "", picks: [], charts: [], chartsLabel: "", chartsNote: "", stations: [], likeArtists: [], likeSongs: [], discovered: 0, found: [], listing: [], shown: null, artists: [], albums: [], artist: null, copy: "", error: "", busy: false, loaded: false }
  const saved = new Set()

  // Time-synced lyrics for the current song, fetched once per song.
  const lyrics = { id: "", lines: [], note: "" }
  const seconds = (stamp) => String(stamp || "0").replace("s", "").split(":")
    .reduce((total, part) => total * 60 + Number(part), 0)
  const fetchLyrics = async (m, id) => {
    Object.assign(lyrics, { id, lines: [], note: "Loading lyrics" })
    try {
      const res = await m.api.music("/v1/catalog/" + m.storefrontId + "/songs/" + id + "/lyrics")
      const doc = new DOMParser().parseFromString(res.data.data[0].attributes.ttml, "text/xml")
      const lines = [...doc.getElementsByTagName("p")]
        .map((p) => ({ at: seconds(p.getAttribute("begin")), text: p.textContent.trim() }))
      if (lyrics.id === id) Object.assign(lyrics, { lines, note: lines.length ? "" : "No lyrics for this song" })
    } catch (e) {
      if (lyrics.id === id) lyrics.note = "No lyrics for this song"
    }
  }

  // The window has no text wrapping, so long lines are broken into rows here.
  const ruler = document.createElement("canvas").getContext?.("2d")
  const rowsOf = (text) => {
    if (ruler) ruler.font = "700 19px 'Noto Sans', sans-serif"
    const wide = (words) => (ruler?.measureText(words).width ?? words.length * 10.5)
    const rows = []
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const longer = rows.length ? rows[rows.length - 1] + " " + word : word
      if (rows.length && wide(longer) <= 300) rows[rows.length - 1] = longer
      else rows.push(word)
    }
    return rows
  }

  // The lines around the one being sung. Each keeps its number, so the window
  // can slide them into their new places.
  const nearby = (time) => {
    let now = -1
    while (now + 1 < lyrics.lines.length && lyrics.lines[now + 1].at <= time) now++
    const from = Math.max(0, now - 2)
    return lyrics.lines.slice(from, from + 9).map((line, i) => ({
      n: from + i, now: from + i === now, rows: rowsOf(line.text || "..."),
    }))
  }
  const mk = () => window.MusicKit?.getInstance?.()

  const { art, wantArt, artUrl, wantBackdrop, toPixels } = window.__btArt

  // The player's own record of a library song can lack art and a link, so both
  // are looked up in the catalog, once per song.
  const info = { id: "", art: "", url: "" }
  const catalogId = (item) => String(item?.attributes?.playParams?.catalogId || item?.id || "")
  const lookUp = async (m, id) => {
    Object.assign(info, { id, art: "", url: "" })
    if (!/^\d+$/.test(id)) return
    try {
      const res = await m.api.music("/v1/catalog/" + m.storefrontId + "/songs/" + id)
      const found = res.data.data[0].attributes
      if (info.id === id) Object.assign(info, { art: found.artwork?.url || "", url: found.url || "" })
    } catch (e) {
      // The list's own art is used instead.
    }
  }
  const linkFor = (m, item) => {
    const id = catalogId(item)
    return info.url || item?.attributes?.url ||
      (/^\d+$/.test(id) ? "https://music.apple.com/" + m.storefrontId + "/song/" + id : "")
  }
  const coverFor = (item) => {
    if (!item) return ""
    const own = artUrl(info.art || item.attributes?.artwork?.url || item.artwork?.url, 480)
    const listed = [...state.results, ...state.found, ...state.listing].find((s) => s.id === String(item.id) || s.catalog === catalogId(item) ||
      (s.title === item.title && s.artist === item.artistName))
    return own || listed?.art || ""
  }

  const run = async (work) => {
    state.busy = true
    state.error = ""
    try { await work(mk()) } catch (e) { state.error = String(e?.message || e) }
    state.busy = false
    // A message that has been up a while has been read.
    const said = state.error
    if (said) setTimeout(() => { if (state.error === said) state.error = "" }, 6000)
  }

  const songs = (list) => (list || []).map((s) => ({
    id: String(s.id),
    title: s.attributes?.name || "",
    artist: s.attributes?.artistName || "",
    art: artUrl(s.attributes?.artwork?.url, 144),
    by: s.attributes?.artistName || "",
    seconds: Math.round((s.attributes?.durationInMillis || 0) / 1000),
    // A library song keeps its catalog id here, which lyrics and links need.
    catalog: String(s.attributes?.playParams?.catalogId || s.id),
    url: s.attributes?.url || "",
    preview: s.attributes?.previews?.[0]?.url || "",
    genre: s.attributes?.genreNames?.[0] || "",
    year: Number(String(s.attributes?.releaseDate || "").slice(0, 4)) || 0,
  }))

  const named = (list) => (list || []).map((a) => ({
    id: String(a.id), name: a.attributes?.name || "", art: artUrl(a.attributes?.artwork?.url, 192),
  }))

  // An artist's page: who they are, their albums, and their songs, most played
  // first, up to 200.
  const showArtist = async (m, id) => {
    const path = "/v1/catalog/" + m.storefrontId + "/artists/" + id
    state.artist = null
    state.albums = []
    state.listing = []
    state.shown = null
    const who = await m.api.music(path)
    state.artist = named(who.data.data)[0]
    const albums = await m.api.music(path + "/albums", { limit: 24 })
    state.albums = named(albums.data.data)
    const tracks = []
    for (let offset = 0; offset < 200; offset += 20) {
      let res
      try {
        res = await m.api.music(path + "/view/top-songs", { limit: 20, offset })
      } catch (e) {
        if (offset) break
        throw e
      }
      tracks.push(...res.data.data)
      state.listing = songs(tracks)
      if (!res.data.next) break
    }
  }

  const { hear, played } = window.__btPlays

  // Apple Music Replay: this year's most played songs and artists. Each entry only
  // points at its song or artist, so those are fetched by id. Asked for once.
  let replay = null
  const loadReplay = async (m) => {
    if (replay) return replay
    const got = { songs: [], artists: [], year: "" }
    let summary
    try {
      const res = await m.api.music("/v1/me/music-summaries", { "filter[year]": "latest", views: "top-artists,top-songs" })
      summary = res.data.data?.[0]
    } catch (e) {
      // Too little listening this year, or no Replay here. Tried again next time.
      return got
    }
    const ids = (view, kind) => (summary?.views?.[view]?.data || [])
      .map((entry) => String(entry.relationships?.[kind]?.data?.[0]?.id || "")).filter(Boolean).slice(0, 25)
    const fetchAll = async (kind, wanted) => {
      if (!wanted.length) return []
      const res = await m.api.music("/v1/catalog/" + m.storefrontId + "/" + kind, { ids: wanted.join(",") })
      return wanted.map((id) => res.data.data.find((x) => String(x.id) === id)).filter(Boolean)
    }
    got.year = String(summary?.attributes?.year || "")
    try {
      got.songs = songs(await fetchAll("songs", ids("top-songs", "song")))
      got.artists = named(await fetchAll("artists", ids("top-artists", "artist")))
    } catch (e) {
      return got
    }
    replay = got
    return got
  }

  // The Discover page. Its parts are found separately, so one that Apple won't
  // give leaves the rest.
  const findNew = async (m) => {
    const catalog = "/v1/catalog/" + m.storefrontId
    const get = async (path, params) => (await m.api.music(path, params)).data.data || []
    let failed = null
    const part = async (work) => { try { return await work() } catch (e) { failed = e } }
    const tile = (i) => ({ id: i.type + ":" + i.id, name: i.attributes?.name || "", art: artUrl(i.attributes?.artwork?.url, 192) })
    const once = (list) => {
      const seen = new Set()
      return list.filter((i) => i?.id && !seen.has(i.id) && seen.add(i.id))
    }

    await Promise.all([
      part(async () => {
        const mine = await get(catalog + "/stations", { "filter[identity]": "personal" })
        state.stations = once([...named(mine), ...state.stations]).slice(0, 6)
      }),
      part(async () => {
        const items = once((await get("/v1/me/recommendations")).flatMap((group) => group.relationships?.contents?.data || []))
        state.picks = items.filter((i) => /^(albums|playlists)$/.test(i.type)).slice(0, 9).map(tile)
        state.stations = once([...state.stations, ...named(items.filter((i) => i.type === "stations"))]).slice(0, 6)
      }),
    ])

    // Who you listen to: Replay's artists, or those of the songs played lately.
    const { songs: topSongs, artists: topArtists } = await loadReplay(m)
    const recent = await part(async () => songs(await get("/v1/me/recent/played/tracks", { limit: 30 }))) || []
    const heard = [...topSongs, ...played(), ...recent]
    let seeds = topArtists.slice(0, 6)
    if (!seeds.length) {
      const by = [...new Map(heard.map((s) => [s.artist, s.catalog || s.id])).values()].filter((id) => /^\d+$/.test(id)).slice(0, 6)
      if (by.length) await part(async () => {
        const found = await get(catalog + "/songs", { ids: by.join(","), include: "artists" })
        seeds = once(found.map((s) => s.relationships?.artists?.data?.[0]).filter(Boolean).map((a) => ({ id: String(a.id), name: a.attributes?.name || "" })))
      })
    }

    // Artists like them that you don't already play; the more of yours one is
    // like, the higher it goes.
    const known = new Set([...topArtists, ...seeds].map((a) => a.name.toLowerCase()).concat(heard.map((s) => s.artist.toLowerCase())))
    const votes = new Map()
    await Promise.all(seeds.map((seed) => part(async () => {
      const like = named(await get(catalog + "/artists/" + seed.id + "/view/similar-artists", { limit: 10 }))
      like.forEach((a, i) => {
        if (known.has(a.name.toLowerCase())) return
        const vote = votes.get(a.id) || { ...a, score: 0 }
        vote.score += 1 + (10 - i) / 20
        votes.set(a.id, vote)
      })
    })))
    const suggested = [...votes.values()].sort((a, b) => b.score - a.score).slice(0, 12)
    state.likeArtists = suggested.slice(0, 9)

    // Two of each one's best, first picks first.
    const mine = new Set(heard.map((s) => (s.title + "|" + s.artist).toLowerCase()))
    const best = await Promise.all(suggested.map((a) => part(async () =>
      songs(await get(catalog + "/artists/" + a.id + "/view/top-songs", { limit: 5 }))
        .filter((s) => !mine.has((s.title + "|" + s.artist).toLowerCase())))))
    state.likeSongs = once([0, 1].flatMap((n) => best.map((list) => list?.[n]))).slice(0, 20)

    const nothing = !state.stations.length && !state.picks.length && !state.likeArtists.length
    if (failed && nothing) throw failed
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
  const check = (m) => {
    const catalog = "/v1/catalog/" + m.storefrontId
    const get = async (path, params) => (await m.api.music(path, params)).data
    let song, album, artist
    return runChecks([
      ["Signed in", () => need(m.isAuthorized, "sign-in") && ""],
      ["Search", async () => {
        const found = await get(catalog + "/search", { term: "love", types: "songs,artists", limit: 5 })
        song = need(found.results.songs?.data, "songs")[0].id
        artist = need(found.results.artists?.data, "artists")[0].id
      }],
      ["Library", async () => need((await get("/v1/me/library/songs", { limit: 5 })).data, "songs") && ""],
      ["Playlists", async () => need((await get("/v1/me/library/playlists", { limit: 5 })).data, "playlists") && ""],
      ["Artist pages", async () => {
        need((await get(catalog + "/artists/" + artist + "/view/top-songs", { limit: 5 })).data, "songs")
        album = need((await get(catalog + "/artists/" + artist + "/albums", { limit: 5 })).data, "albums")[0].id
      }],
      ["Albums", async () => need((await get(catalog + "/albums/" + album + "/tracks", { limit: 5 })).data, "tracks") && ""],
      ["Discover", async () => {
        need((await get("/v1/me/recommendations")).data, "picks")
        need((await get(catalog + "/artists/" + artist + "/view/similar-artists", { limit: 5 })).data, "similar artists")
      }],
      ["Your station", async () => {
        need((await get(catalog + "/stations", { "filter[identity]": "personal" })).data, "station")
      }],
      ["Lyrics", async () => {
        const got = await get(catalog + "/songs/" + song + "/lyrics")
        need(got.data?.[0]?.attributes?.ttml, "lyrics")
      }],
    ])
  }

  const commands = {
    check: () => check(mk()),
    search: (term) => run(async (m) => {
      const mine = ++searches
      const path = "/v1/catalog/" + m.storefrontId + "/search"
      const res = await m.api.music(path, { term, types: "songs,artists", limit: 25 })
      if (mine !== searches) return
      state.found = songs(res.data.results.songs?.data)
      state.artists = named((res.data.results.artists?.data || []).slice(0, 3))
    }),
    artist: (id) => run((m) => showArtist(m, id)),
    // From the player, where only the name is known.
    artistNamed: (name) => run(async (m) => {
      const path = "/v1/catalog/" + m.storefrontId + "/search"
      const res = await m.api.music(path, { term: name, types: "artists", limit: 1 })
      const found = res.data.results.artists?.data?.[0]
      if (!found) throw new Error("No artist page for " + name)
      await showArtist(m, found.id)
    }),
    // Your most played songs. Shown as they are found, and looked up again each
    // time, because BloodTune's own count moves on.
    top: () => run(async (m) => {
      const replay = await loadReplay(m)
      if (replay.songs.length) {
        state.charts = replay.songs
        state.chartsLabel = "Your top songs"
        state.chartsNote = ("From Apple Music Replay " + replay.year).trim()
        return
      }
      const mine = played()
      if (mine.length >= 3) {
        state.charts = mine.slice(0, 25)
        state.chartsLabel = "Your top songs"
        state.chartsNote = "Counted by BloodTune as you listen"
        return
      }
      const recent = await m.api.music("/v1/me/recent/played/tracks", { limit: 20 })
      state.charts = songs(recent.data.data)
      state.chartsLabel = "Recently played"
      state.chartsNote = "Your top songs show up as you listen"
    }),
    discover: () => {
      if (Date.now() - state.discovered < 3600000) return
      state.discovered = Date.now()
      run(async (m) => {
        try { await findNew(m) } catch (e) {
          state.discovered = 0
          throw e
        }
      })
    },
    station: (id) => run(async (m) => {
      // The station picks its own songs, so the list is not in charge any more.
      state.results = []
      queue.fresh(-1)
      await m.setQueue({ station: id })
      await m.play()
    }),
    pick: (key) => run(async (m) => {
      const [type, id] = key.split(":")
      show(key, state.picks)
      const res = await m.api.music("/v1/catalog/" + m.storefrontId + "/" + type + "/" + id + "/tracks", { limit: 100 })
      state.listing = songs(res.data.data)
    }),
    album: (id) => run(async (m) => {
      show(id, state.albums)
      const res = await m.api.music("/v1/catalog/" + m.storefrontId + "/albums/" + id + "/tracks", { limit: 100 })
      state.listing = songs(res.data.data)
    }),
    library: () => run(async (m) => {
      const res = await m.api.music("/v1/me/library/songs", { limit: 100 })
      state.results = songs(res.data.data)
    }),
    play: (index) => run(async (m) => {
      let start = Number(index)
      if (blend.on || shuffle) {
        const list = state.results
        state.results = keep(base(list), arrange(list, start))
        start = 0
      }
      await jump(m, start)
    }),
    shuffle: () => run(async (m) => {
      shuffle = !shuffle
      if (shuffle && blend.on) {
        blend.on = false
        m.volume = blend.volume
      }
      // Ordered here, so the list shows it; the player's own shuffle stays off.
      m.shuffleMode = 0
      await reorder(m)
    }),
    blend: () => run(async (m) => {
      blend.on = !blend.on
      if (blend.on) {
        shuffle = false
        blend.volume = m.volume ?? 1
      } else m.volume = blend.volume
      state.error = blend.on ? "Auto blend on: songs fade into each other" : "Auto blend off"
      await reorder(m)
    }),
    autoplay: () => run((m) => { m.autoplayEnabled = !m.autoplayEnabled }),
    repeat: () => run((m) => { m.repeatMode = (m.repeatMode + 1) % 3 }),
    save: () => run(async (m) => {
      const item = m.nowPlayingItem
      if (!item) return
      const id = String(item.attributes?.playParams?.catalogId || item.id)
      await m.api.music("/v1/me/library", { "ids[songs]": id }, { fetchOptions: { method: "POST" } })
      saved.add(id)
    }),
    share: () => run((m) => {
      const url = m.nowPlayingItem && linkFor(m, m.nowPlayingItem)
      if (!url) throw new Error("No link for this song")
      state.copy = url
    }),
    playlists: () => run(async (m) => {
      const res = await m.api.music("/v1/me/library/playlists", { limit: 100 })
      state.playlists = (res.data.data || []).map((p) => ({
        id: p.id, name: p.attributes?.name || "", art: artUrl(p.attributes?.artwork?.url, 144),
      }))
      // Apple has no "your top songs" for apps, so this is the Favorite Songs
      // playlist, or what was played lately for someone without one.
      const favorite = state.playlists.find((p) => /^favou?rite songs$/i.test(p.name))
      try {
        const path = favorite ? "/v1/me/library/playlists/" + favorite.id + "/tracks" : "/v1/me/recent/played/tracks"
        const got = await m.api.music(path, { limit: favorite ? 25 : 20 })
        state.favorites = songs(got.data.data)
        state.favoritesLabel = favorite ? "Favorite songs" : "Recently played"
      } catch (e) {
        // The playlists are still worth showing without them.
        state.favorites = []
      }
    }),
    open: (id) => run(async (m) => {
      show(id, state.playlists)
      const tracks = []
      for (let offset = 0; offset < 500; offset += 100) {
        let res
        try {
          res = await m.api.music("/v1/me/library/playlists/" + id + "/tracks", { limit: 100, offset })
        } catch (e) {
          if (offset) break
          throw e
        }
        tracks.push(...res.data.data)
        if (!res.data.next) break
      }
      state.listing = songs(tracks)
    }),
    volume: (percent) => run((m) => { m.volume = blend.volume = Number(percent) / 100 }),
    seek: (second) => run((m) => m.seekToTime(Number(second))),
    autoplay: () => run((m) => { m.autoplayEnabled = !m.autoplayEnabled }),
    toggle: () => run((m) => (m.isPlaying ? m.pause() : m.play())),
    next: () => run(skip),
    previous: () => run((m) => {
      if (!queue.changed) return m.skipToPreviousItem()
      return queue.at() > 0 ? jump(m, queue.at() - 1) : m.seekToTime(0)
    }),
  }

  // Guests of a jam have their own search results, and may only add from them.
  const jam = { results: [], busy: false, added: 0 }
  const jamCommands = {
    search: async (m, term) => {
      jam.busy = true
      try {
        const path = "/v1/catalog/" + m.storefrontId + "/search"
        const res = await m.api.music(path, { term, types: "songs", limit: 12 })
        jam.results = songs(res.data.results.songs?.data)
      } finally { jam.busy = false }
    },
    add: async (m, id) => {
      const song = jam.results.find((s) => s.id === id)
      if (!song) return
      if (!state.results.some((s) => s.id === id)) state.results.push(song)
      jam.added++
      if (m.nowPlayingItem) await m.playLater({ song: id })
      else {
        await m.setQueue({ songs: [id] })
        await m.play()
      }
    },
  }

  // Album Motion: some albums have a looping video for a cover. Apple's public
  // API leaves it out; the web player's own request can ask for it. The video
  // plays here, unseen, and its frames are handed to the app.
  const motion = { id: "", video: null }
  const findMotion = async (m, id) => {
    motion.id = id
    motion.video?.pause()
    motion.video = null
    try {
      const base = "/v1/catalog/" + m.storefrontId
      const song = await m.api.music(base + "/songs/" + id, { include: "albums" })
      const albumId = song.data.data[0].relationships.albums.data[0].id
      const album = await m.api.music(base + "/albums/" + albumId, { extend: "editorialVideo" })
      const videos = album.data.data[0].attributes.editorialVideo || {}
      const url = (videos.motionDetailSquare || videos.motionSquareVideo1x1)?.video
      if (!url || motion.id !== id) return
      const video = document.createElement("video")
      Object.assign(video, { crossOrigin: "anonymous", muted: true, loop: true, src: url })
      await video.play()
      if (motion.id === id) motion.video = video
    } catch (e) {
      // No moving cover for this one, so the still art stays.
    }
  }

  const frame = document.createElement("canvas")
  window.__bloodtuneMotion = (size) => {
    const video = motion.video
    if (!video || video.readyState < 2) return ""
    frame.width = frame.height = size
    const g = frame.getContext("2d", { willReadFrequently: true })
    g.beginPath()
    g.roundRect(0, 0, size, size, size * 0.14)
    g.clip()
    g.drawImage(video, 0, 0, size, size)
    return toPixels(g, size, size)
  }

  // Auto blend: each song fades into the next, and what follows the song you
  // pick is ordered by likeness. It works from Apple's tags, not by listening.
  const blend = { on: false, volume: 1, moving: false }
  let shuffle = false
  const { base, keep, shuffled, makeQueue, queueCommands } = window.__btOrder
  const queue = makeQueue(state, () => mk()?.nowPlayingItem, (s) => {
    const item = mk().nowPlayingItem
    return s.id === String(item.id) || s.catalog === catalogId(item) || (s.title === item.title && s.artist === item.artistName)
  })
  const jump = async (m, index) => {
    queue.fresh(index)
    await m.setQueue({ songs: state.results.map((s) => s.id), startWith: index })
    await m.play()
  }
  const skip = (m) => {
    if (!queue.changed) return m.skipToNextItem()
    if (queue.next()) return jump(m, queue.at() + 1)
    return finish(m)
  }
  // The end of an edited queue: from the top again on repeat, or else stop, ready
  // to play the last song again.
  const finish = async (m) => {
    if (!state.results.length) return m.stop()
    if (m.repeatMode === 2) return jump(m, 0)
    const at = Math.max(0, queue.at())
    await m.stop()
    queue.fresh(at)
    await m.setQueue({ songs: state.results.map((s) => s.id), startWith: at })
  }

  // After an edit the player still holds the old queue. Setting a new one would
  // restart the song, so instead the right song is put next in line each time.
  const lead = { told: "", busy: false, refused: false }
  setInterval(async () => {
    const m = mk()
    const item = m?.nowPlayingItem
    if (!queue.changed || !item) {
      lead.told = ""
      return
    }
    if (lead.busy) return
    lead.busy = true
    try {
      const next = queue.next() || (m.repeatMode === 2 ? state.results[0] : null)
      const step = catalogId(item) + ">" + (next?.id || "")
      if (next && lead.told !== step) {
        lead.told = step
        lead.refused = false
        try { await m.playNext({ song: next.id }) } catch (e) { lead.refused = true }
      }
      const left = m.currentPlaybackDuration - m.currentPlaybackTime
      if (m.isPlaying && m.currentPlaybackDuration && left <= 0.6 && m.repeatMode !== 1 && (!next || lead.refused)) await skip(m)
    } catch (e) {
      state.error = String(e?.message || e)
    }
    lead.busy = false
  }, 200)
  // The overlap: the player only holds one song, so the next one's free preview
  // clip fades in over the end of this one, then gives way to the full song.
  const over = { sound: null, level: 0 }
  const quiet = () => {
    over.sound?.pause()
    over.sound = null
    over.level = 0
  }

  setInterval(() => {
    const m = mk()
    if (!blend.on || !m?.isPlaying || !m.currentPlaybackDuration) {
      quiet()
      return
    }
    const at = m.currentPlaybackTime
    const left = m.currentPlaybackDuration - at
    const ending = left <= 7 && at > 20 && m.repeatMode !== 1
    if (ending && !over.sound && !blend.moving) {
      const next = queue.next()
      if (next?.preview && typeof Audio === "function") {
        over.sound = new Audio(next.preview)
        over.sound.volume = 0
        over.sound.play()?.catch(() => quiet())
      }
    }
    const out = Math.min(1, Math.max(0, (left - 1.5) / 8))
    const level = Math.max(0.03, Math.min(out, (at + 0.3) / 5))
    // Squared, because loudness is heard that way.
    m.volume = blend.volume * level * level
    if (over.sound) {
      // Up while this song ends; down once the full next song is under way.
      over.level = blend.moving || at < 5 ? over.level - 0.07 : over.level + 0.04
      over.level = Math.max(0, Math.min(1, over.level))
      over.sound.volume = blend.volume * over.level
      if (over.level === 0 && at < 20) quiet()
    }
    // Move on before the song's quiet tail, straight into the next one.
    if (left <= 1.8 && at > 20 && !blend.moving && m.repeatMode !== 1) {
      blend.moving = true
      Promise.resolve(skip(m)).catch(() => {}).then(() => setTimeout(() => { blend.moving = false }, 3000))
    }
  }, 200)

  const likeness = (a, b) =>
    (a.genre === b.genre ? 3 : 0) +
    (a.year && b.year ? 2 - Math.min(2, Math.abs(a.year - b.year) / 5) : 0) -
    (a.artist === b.artist ? 2 : 0)

  const blended = (list, first) => {
    const order = [list[first]]
    const rest = list.filter((_, i) => i !== first)
    while (rest.length) {
      const last = order[order.length - 1]
      let best = 0
      for (let i = 1; i < rest.length; i++)
        if (likeness(last, rest[i]) > likeness(last, rest[best])) best = i
      order.push(rest.splice(best, 1)[0])
    }
    return order
  }

  const arrange = (list, first) =>
    blend.on ? blended(list, first) : shuffle ? shuffled(list, first) : list

  // Puts the list in its new order now, and carries the current song on from
  // where it was.
  const reorder = async (m) => {
    const list = base(state.results)
    if (!list.length) return
    const item = m.nowPlayingItem
    const playing = String(item?.attributes?.playParams?.catalogId || item?.id || "")
    const current = (s) => !!item && (s.id === String(item.id) || s.catalog === playing)
    const at = list.findIndex(current)
    state.results = keep(list, arrange(list, Math.max(0, at)))
    if (at < 0) return
    const position = m.currentPlaybackTime
    const was = m.isPlaying
    await jump(m, state.results.findIndex(current))
    if (position) await m.seekToTime(position)
    if (!was) await m.pause()
  }

  window.__bloodtuneJam = (command, argument) => {
    const m = mk()
    if (m && jamCommands[command]) jamCommands[command](m, argument).catch((e) => { state.error = String(e?.message || e) })
    const item = m?.nowPlayingItem
    return JSON.stringify({
      busy: jam.busy,
      now: item ? item.title + " - " + item.artistName : "",
      results: jam.results.map((s) => ({ id: s.id, title: s.title, artist: s.artist })),
    })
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

  const card = (a) => ({ id: a.id, name: a.name, art: wantArt(a.art, 192) })

  // The player may only tell the time to the second. The sound itself knows it
  // better, or else the moment the second changed does.
  const second = { value: 0, since: 0 }
  const exactly = (m) => {
    const rough = m.currentPlaybackTime || 0
    if (rough !== second.value) Object.assign(second, { value: rough, since: Date.now() })
    const sound = [...(document.querySelectorAll?.("audio, video") || [])].find((e) => !e.paused && !e.muted && Math.abs(e.currentTime - rough) < 1.5)
    if (sound) return sound.currentTime
    return m.isPlaying && Number.isInteger(rough) ? rough + Math.min(1, (Date.now() - second.since) / 1000) : rough
  }
  const { makeJam, makeFollower, sameSong } = window.__btJam
  const findSong = async (wanted) => {
    const m = mk()
    const catalog = "/v1/catalog/" + m.storefrontId
    if (wanted.service === "apple" && /^\d+$/.test(wanted.catalog)) {
      try {
        const res = await m.api.music(catalog + "/songs/" + wanted.catalog)
        const song = songs(res.data.data)[0]
        if (song) return song
      } catch (e) {
        // Another country's catalog, perhaps, so look for it by name.
      }
    }
    const res = await m.api.music(catalog + "/search", { term: wanted.title + " " + wanted.artist, types: "songs", limit: 10 })
    return sameSong(songs(res.data.results.songs?.data), wanted)
  }
  // Our own queue and settings, put away while playing along with a jam.
  let away = null
  const follower = makeFollower({
    at: () => exactly(mk()),
    playing: () => !!mk().isPlaying,
    loaded: () => !!away?.song && catalogId(mk().nowPlayingItem) === away.song,
    load: async (now) => {
      const m = mk()
      if (!away) {
        away = { at: queue.at(), repeat: m.repeatMode, autoplay: m.autoplayEnabled, blend: blend.on, song: "" }
        if (blend.on) {
          blend.on = false
          m.volume = blend.volume
        }
      }
      away.song = ""
      const song = await findSong(now)
      if (!away) return
      if (!song) {
        await m.pause()
        throw new Error("Couldn't find " + now.title + " here")
      }
      queue.fresh(-1)
      m.repeatMode = 0
      m.autoplayEnabled = false
      await m.setQueue({ songs: [song.catalog] })
      if (!away) return
      if (now.playing) await m.play()
      away.song = catalogId(m.nowPlayingItem) || song.catalog
    },
    play: () => mk().play(),
    pause: () => mk().pause(),
    seek: (second) => mk().seekToTime(second),
    failed: (why) => { state.error = why },
  })
  const party = makeJam({
    service: "apple", state, queue, commands, find: findSong,
    now: () => {
      const m = mk()
      const item = m?.nowPlayingItem
      return {
        id: catalogId(item), catalog: catalogId(item), title: item?.title || "", artist: item?.artistName || "", art: coverFor(item),
        playing: !!m?.isPlaying, position: m ? exactly(m) : 0, duration: m?.currentPlaybackDuration || 0, shuffle, repeat: m?.repeatMode || 0,
      }
    },
    follow: follower.follow,
    unfollow: async () => {
      follower.forget()
      const was = away
      away = null
      const m = mk()
      if (!was || !m) return
      try {
        await m.stop()
        m.repeatMode = was.repeat
        m.autoplayEnabled = was.autoplay
        blend.on = was.blend
        const at = Math.max(0, was.at)
        queue.fresh(at)
        if (state.results.length) await m.setQueue({ songs: state.results.map((s) => s.id), startWith: at })
      } catch (e) {
        state.error = String(e?.message || e)
      }
    },
  })

  window.__bloodtune = (command, argument) => {
    const m = mk()
    // The best the web player offers is 256 kbps AAC; make sure it is asked for.
    const best = window.MusicKit?.PlaybackBitrate?.HIGH
    if (m && best && m.bitrate !== best) m.bitrate = best
    if (m && !party.route(command, argument) && commands[command]) commands[command](argument)
    const item = m?.nowPlayingItem
    if (item && catalogId(item) !== info.id) lookUp(m, catalogId(item))
    const cover = coverFor(item)
    if (item) hear({
      id: catalogId(item), title: item.title || "", artist: item.artistName || "",
      art: artUrl(info.art || item.attributes?.artwork?.url, 144), seconds: Math.round(m.currentPlaybackDuration || 0),
    }, !!m.isPlaying, m.currentPlaybackTime || 0)
    const results = state.results.map((s, i) => ({
      id: s.id, title: s.title, artist: s.artist, art: i < 150 ? wantArt(s.art, 96) : "", seconds: s.seconds,
    }))
    const id = item ? String(item.attributes?.playParams?.catalogId || item.id || "") : ""
    if (id && id !== lyrics.id) fetchLyrics(m, id)
    if (id && id !== motion.id) findMotion(m, id)
    // Show the library as soon as the sign-in is there.
    if (m?.isAuthorized && !state.loaded && !state.busy) {
      state.loaded = true
      if (!state.results.length) commands.library()
    }
    return JSON.stringify(party.dress({
      ready: !!m,
      signed_in: !!m?.isAuthorized,
      playing: !!m?.isPlaying,
      busy: state.busy,
      error: state.error,
      title: item?.title || "",
      artist: item?.artistName || "",
      cover: wantArt(cover, 480),
      backdrop: wantBackdrop(cover),
      position: Math.floor(m?.currentPlaybackTime || 0),
      duration: Math.floor(m?.currentPlaybackDuration || 0),
      results,
      queue_from: queue.at() + 1,
      fingerprint: m ? fingerprint(window.MusicKit?.version || "") : "",
      checks: health.results,
      checking: health.running,
      found: state.found.map(row),
      listing: state.listing.map(row),
      picks_label: "Made for you",
      charts_label: state.chartsLabel,
      charts_note: state.chartsNote,
      stations: state.stations.map(card),
      like_artists: state.likeArtists.map(card),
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
      autoplay: !!m?.autoplayEnabled,
      volume: Math.round((blend.on ? blend.volume : m?.volume ?? 1) * 100),
      motion: !!motion.video,
      blend: blend.on,
      jam_added: jam.added,
      shuffle,
      repeat: m?.repeatMode || 0,
      saved: saved.has(id),
      lyrics: nearby(m?.currentPlaybackTime || 0),
      lyrics_note: id ? lyrics.note : "Play a song to see its lyrics",
      // A few at a time, to keep each reply small.
      images: art.ready.splice(0, 12),
    }, wantArt, wantBackdrop, row))
  }
})()
