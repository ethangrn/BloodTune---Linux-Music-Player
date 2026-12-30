// Runs inside music.apple.com. The Blood app calls __bloodtune(command, argument)
// on a timer; it must return at once, so slow work is started and left running.
(() => {
  if (window.__bloodtune) return
  const state = { results: [], playlists: [], favorites: [], favoritesLabel: "", charts: [], chartsLabel: "", chartsNote: "", found: [], listing: [], shown: null, artists: [], albums: [], artist: null, copy: "", error: "", busy: false, loaded: false }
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

  const { nearby } = window.__btWords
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

  const { makePages, section, monster } = window.__btPages
  const pages = makePages()

  // One thing Apple recommends, as a card. What it can't show or play is left out.
  const cardOf = (i) => {
    const a = i?.attributes
    const type = String(i?.type || "").replace(/^library-/, "")
    if (!a?.name || !/^(albums|playlists|stations|artists|songs)$/.test(type)) return null
    const age = (Date.now() - Date.parse(a.releaseDate)) / 86400000
    const words = a.plainEditorialNotes || a.editorialNotes || a.description || {}
    const like = /^(.+) & similar/i.exec(a.name)
    // Stations from an artist or a song have plain numbers, and keep their picture;
    // so does live radio. The rest get a monster.
    const made = type === "stations" && !like && !a.isLive ? monster(a.name) : null
    const face = made && (made.mood || !/^ra\.\d+$/.test(i.id)) ? made : null
    const label = i.meta?.reason?.stringForDisplay ||
      (type === "stations" ? (like ? "Featuring " + like[1] : "Made for You")
        : type === "playlists" ? (a.playlistType === "personal-mix" ? "Made for You" : "Our Playlist for You")
          : age >= 0 && age < 60 ? "New Release" : "Picked for You")
    return {
      key: i.type + ":" + i.id, name: a.name, label,
      by: { stations: "Radio Station", artists: "Artist", playlists: a.curatorName || "Playlist" }[type] || a.artistName || "",
      note: type === "albums" || type === "songs" ? a.artistName : a.artistNames ? a.artistNames + ", and more" : String(words.short || words.standard || "").replace(/<[^>]*>/g, ""),
      art: face?.art || artUrl(a.artwork?.url, 480), tint: face?.tint || a.artwork?.bgColor, explicit: a.contentRating === "explicit",
      song: type === "songs" ? songs([i])[0] : null,
    }
  }
  const cardsOf = (list) => (list || []).map(cardOf).filter(Boolean)
  const kindOf = (title, cards, shelf = "") => {
    if (cards.every((c) => c.key.startsWith("artists:"))) return "round"
    return /^(top picks|playlists made for you|made for you|replay)/i.test(title) || /hero|notes/i.test(shelf) ? "big" : "small"
  }
  // Apple's recommendations come as named rows, and sometimes as groups of them.
  const rowsFrom = (list) => (list || []).flatMap((group) => {
    const a = group.attributes || {}
    const title = a.title?.stringForDisplay || ""
    const inner = group.relationships?.recommendations?.data
    if (inner?.length) return rowsFrom(inner.map((r) => ({ ...r, attributes: { ...r.attributes, title: r.attributes?.title || a.title } })))
    const cards = cardsOf(group.relationships?.contents?.data)
    if (!cards.length) return []
    const made = section(title, kindOf(title, cards, a.display?.kind), cards)
    const about = group.relationships?.["primary-content"]?.data?.[0]
    if (made.over) made.icon = artUrl(about?.attributes?.artwork?.url, 144)
    return [made]
  })

  // Home is Apple's own Home, in Apple's order. Its other parts are found
  // separately, so one that Apple won't give leaves the rest.
  const findHome = async (m) => {
    const catalog = "/v1/catalog/" + m.storefrontId
    const get = async (path, params) => (await m.api.music(path, params)).data
    let failed = null
    const part = async (work) => { try { return await work() } catch (e) { failed = e } }
    const ask = (params) => part(async () => rowsFrom((await get("/v1/me/recommendations", params)).data))

    // Asked for the way Apple's web player does, which gives more rows; and if
    // that is refused, the way its documentation says.
    let rows = await ask({
      name: "listen-now", platform: "web", with: "library", "omit[resource]": "autos", extend: "plainEditorialNotes",
      "extend[playlists]": "artistNames", "include[personal-recommendation]": "primary-content",
      types: "albums,artists,library-albums,library-playlists,playlists,stations",
      timezone: new Date().toString().match(/GMT([+-]\d\d)(\d\d)/)?.slice(1).join(":") || "+00:00",
    }) || []
    if (rows.length < 3) {
      const plain = await ask() || []
      if (plain.length > rows.length) rows = plain
    }
    if (rows.length) pages.set("home", [...rows])

    const has = (title) => rows.some((r) => title.test(r.title))
    if (!has(/recently played/i)) {
      const recent = cardsOf((await part(() => get("/v1/me/recent/played", { limit: 10 })))?.data)
      if (recent.length) rows.splice(/^top picks/i.test(rows[0]?.title) ? 1 : 0, 0, section("Recently Played", "small", recent))
    }
    if (!has(/mood/i)) {
      const moods = await Promise.all(["Chill", "Feel Good", "Energy", "Heartbreak", "Feeling Blue", "Relax"].map((mood) => part(async () => {
        const found = (await get(catalog + "/search", { term: mood + " station", types: "stations", limit: 5 })).results?.stations?.data || []
        return cardOf(found.find((s) => s.attributes?.name.toLowerCase().replace(/ station$/, "") === mood.toLowerCase()))
      })))
      const at = rows.findIndex((r) => /^new releases/i.test(r.title))
      if (moods.some(Boolean)) rows.splice(at < 0 ? rows.length : at, 0, section("Find Your Mood", "small", moods.filter(Boolean)))
    }
    const { songs: topSongs, artists: topArtists } = await loadReplay(m)
    if (!has(/favou?rite artists/i) && topArtists.length)
      rows.push(section("Favorite Artists", "round", topArtists.map((a) => ({ key: "artists:" + a.id, name: a.name, by: "Artist", art: a.art }))))
    if (!has(/^replay/i) && topSongs.length)
      rows.push(section("Replay: Your Top Music", "small", topSongs.map(songCard)))
    if (rows.length) pages.set("home", [...rows])
    await alike(m, part, topSongs, topArtists, rows)
    pages.set("home", rows)
    if (failed && !rows.length) throw failed
  }
  const songCard = (s) => ({ key: "songs:" + s.id, name: s.title, by: s.artist, art: s.art.replace(/144x144/, "480x480"), song: s })

  // Artists like the ones you play most, and their best songs.
  const alike = async (m, part, topSongs, topArtists, rows) => {
    const catalog = "/v1/catalog/" + m.storefrontId
    const get = async (path, params) => (await m.api.music(path, params)).data.data || []
    const once = (list) => {
      const seen = new Set()
      return list.filter((i) => i?.id && !seen.has(i.id) && seen.add(i.id))
    }
    // Who you listen to: Replay's artists, or those of the songs played lately.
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
    if (suggested.length) rows.push(section("Artists You Might Like", "round", suggested.map((a) => ({ key: "artists:" + a.id, name: a.name, by: "Artist", art: a.art }))))

    // Two of each one's best, first picks first.
    const mine = new Set(heard.map((s) => (s.title + "|" + s.artist).toLowerCase()))
    const best = await Promise.all(suggested.map((a) => part(async () =>
      songs(await get(catalog + "/artists/" + a.id + "/view/top-songs", { limit: 5 }))
        .filter((s) => !mine.has((s.title + "|" + s.artist).toLowerCase())))))
    const fresh = once([0, 1].flatMap((n) => best.map((list) => list?.[n]))).slice(0, 20)
    if (fresh.length) rows.push(section("Songs You Might Like", "small", fresh.map(songCard)))
  }

  // What is new for everyone, after what is new for you.
  const findCharts = async (m) => {
    const got = (await m.api.music("/v1/catalog/" + m.storefrontId + "/charts", { types: "albums,playlists,songs", limit: 20 })).data.results || {}
    const row = (chart) => section(chart.name, "small", cardsOf(chart.data))
    pages.set("new", [
      ...pages.home.filter((r) => /new release|new music/i.test(r.title)),
      ...[...(got.playlists || []), ...(got.songs || []), ...(got.albums || [])].map(row),
    ])
  }

  const findRadio = async (m) => {
    const path = "/v1/catalog/" + m.storefrontId + "/stations"
    const get = async (params) => {
      try { return cardsOf((await m.api.music(path, params)).data.data) } catch (e) { return [] }
    }
    const mine = await get({ "filter[identity]": "personal" })
    const live = await get({ "filter[featured]": "apple-music-live-radio" })
    const rows = pages.home.filter((r) => r.cards.every((c) => c.key.startsWith("stations:")))
    if (!rows.some((r) => r.cards.some((c) => c.key === mine[0]?.key))) rows.unshift(section("Stations for You", "small", mine))
    pages.set("radio", [...rows, section("Live Radio", "big", live.map((c) => ({ ...c, label: "Live" })))])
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
      ["Home", async () => {
        need(rowsFrom((await get("/v1/me/recommendations")).data), "rows")
        need((await get(catalog + "/artists/" + artist + "/view/similar-artists", { limit: 5 })).data, "similar artists")
      }],
      ["Radio", async () => {
        need((await get(catalog + "/stations", { "filter[identity]": "personal" })).data, "station")
      }],
      ["New", async () => {
        need((await get(catalog + "/charts", { types: "albums", limit: 5 })).results?.albums?.[0]?.data, "charts")
      }],
      ["Lyrics", async () => {
        const got = await get(catalog + "/songs/" + song + "/lyrics")
        need(got.data?.[0]?.attributes?.ttml, "lyrics")
      }],
    ])
  }

  // A page is found once, and again when an hour old.
  const filled = {}
  const fill = (name, find) => {
    // Said again, for an app that was opened after the page was.
    if (Date.now() - (filled[name] || 0) < 3600000) return void pages.rev++
    filled[name] = Date.now()
    run(async (m) => {
      try {
        // The others take rows from Home.
        if (name !== "home" && !pages.home.length) await findHome(m).catch(() => {})
        await find(m)
      } catch (e) {
        // Tried again before long.
        filled[name] = Date.now() - 3580000
        throw e
      }
    })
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
    home: () => fill("home", findHome),
    fresh: () => fill("new", findCharts),
    radio: () => fill("radio", findRadio),
    station: (id) => run(async (m) => {
      // The station picks its own songs, so the list is not in charge any more.
      state.results = []
      queue.fresh(-1)
      await m.setQueue({ station: id })
      await m.play()
    }),
    pick: (key) => run(async (m) => {
      const [type, id] = key.split(":")
      const card = pages.find(key)
      show(id, card ? [{ id, name: card.name, art: card.art }] : [])
      const path = type.startsWith("library-") ? "/v1/me/library/" + type.slice(8) : "/v1/catalog/" + m.storefrontId + "/" + type
      const res = await m.api.music(path + "/" + id + "/tracks", { limit: 100 })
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
    service: "apple", state, queue, pages, commands, find: findSong,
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
      charts_label: state.chartsLabel,
      charts_note: state.chartsNote,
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
      autoplay: !!m?.autoplayEnabled,
      volume: Math.round((blend.on ? blend.volume : m?.volume ?? 1) * 100),
      motion: !!motion.video,
      blend: blend.on,
      jam_added: jam.added,
      shuffle,
      repeat: m?.repeatMode || 0,
      saved: saved.has(id),
      lyrics: nearby(lyrics.lines, m?.currentPlaybackTime || 0),
      lyrics_note: id ? lyrics.note : "Play a song to see its lyrics",
      // A few at a time, to keep each reply small.
      images: art.ready.splice(0, 12),
    }, wantArt, wantBackdrop, row))
  }
})()
