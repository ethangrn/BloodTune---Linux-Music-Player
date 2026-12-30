// Jams between BloodTune apps, the same for both services. There is one queue,
// the host's. Everyone's window shows it, everyone's buttons work on it, and
// everyone's own player plays along; only song names and times are ever sent.
(() => {
  if (window.__btJam) return

  // `on` is what a service's script lends: its `state`, `queue`, `pages` and `commands`,
  // its name as `service`, `now()` for what is playing, `find(song)` for that
  // song in this service, and `follow(now, position)` and `unfollow()`.
  const makeJam = (on) => {
    const jam = { hosting: false, joined: false, trying: false, note: "", people: 0 }
    let link = { turn: 0, mode: "off", code: "", server: "" }
    let send = [], sentQueue = "", askedQueue = ""
    let host = null, held = 0

    const say = (text) => {
      on.state.error = text
      setTimeout(() => { if (on.state.error === text) on.state.error = "" }, 3000)
    }
    const turn = (mode, code = "", server = "") => {
      if (jam.joined) on.unfollow()
      Object.assign(jam, { hosting: mode === "host", joined: false, trying: mode === "guest", note: "", people: 0 })
      // Never the same number twice, even after the page has been reloaded.
      link = { turn: Date.now() + Math.random(), mode, code, server }
      host = null
      send = []
      sentQueue = ""
    }
    const clip = (v, n = 200) => String(v ?? "").slice(0, n)
    const number = (v, most) => Math.max(0, Math.min(most, Number(v) || 0))
    // What another app says about a song is only ever text to look one up by.
    const plain = (s) => ({
      id: clip(s?.id, 80), service: clip(s?.service, 10), catalog: clip(s?.catalog, 80), title: clip(s?.title), artist: clip(s?.artist),
      art: /^https:\/\//.test(s?.art || "") ? clip(s.art, 600) : "", seconds: Math.round(number(s?.seconds, 86400)),
    })
    const mine = (s) => plain({ ...s, service: on.service, catalog: s.catalog || s.id })

    const local = {
      // "code|server"
      jamStart: (text) => {
        turn("host", ...text.split("|"))
        jam.note = "Starting"
      },
      jamJoin: (text) => {
        const [typed, server] = text.split("|")
        const code = typed.toLowerCase().replace(/[^a-z0-9]/g, "")
        if (code.length !== 6) { jam.note = "A jam code has 6 letters and numbers"; return }
        if (jam.trying && link.code === code) return
        turn("guest", code, server)
        jam.note = "Joining"
      },
      jamStop: () => turn("off"),
    }

    // ---- what a guest's buttons do
    const ask = (message) => { send.push(message) }
    const position = () => {
      const { now, at } = host
      return Math.min(now.duration || Infinity, now.position + (now.playing ? (Date.now() - at) / 1000 : 0))
    }
    // The answer takes a moment; until then the window shows what was asked for.
    const pretend = (changes) => {
      held = Date.now() + 1200
      Object.assign(host.now, { position: position() }, changes)
      host.at = Date.now()
    }
    const add = (song, how) => {
      if (!song) return
      ask({ do: "add", how, song })
      say({ now: "Playing it for everyone", next: "Playing next in the jam", last: "Added to the end of the jam" }[how])
    }
    const from = (list) => (index) => add(on.state[list][index] && mine(on.state[list][index]), "now")
    const queued = (id, how) => {
      const own = [on.state.found, on.state.listing, on.state.favorites, on.state.charts].flat().find((s) => s.id === id)
      add(own ? mine(own) : host.queue.find((s) => s.id === id), how)
    }
    const which = (index) => ({ index: host.base + Number(index), id: host.queue[index]?.id || "" })
    const hostOnly = (text) => () => say(text)
    const remote = {
      toggle: () => {
        const playing = !host.now.playing
        ask({ do: "toggle", playing })
        pretend({ playing })
      },
      next: () => ask({ do: "next" }),
      previous: () => ask({ do: "previous" }),
      seek: (second) => {
        ask({ do: "seek", value: Number(second) })
        pretend({ position: Number(second) })
      },
      shuffle: () => ask({ do: "shuffle" }),
      repeat: () => ask({ do: "repeat" }),
      clear: () => {
        ask({ do: "clear" })
        host.queue = []
      },
      play: (index) => ask({ do: "play", ...which(index) }),
      remove: (index) => {
        ask({ do: "remove", ...which(index) })
        host.queue = host.queue.filter((_, i) => i !== Number(index))
      },
      move: (places) => {
        const [a, b] = places.split(",").map(Number)
        ask({ do: "move", ...which(a), to: host.base + b })
        const list = [...host.queue]
        list.splice(b, 0, ...list.splice(a, 1))
        host.queue = list
      },
      queueNext: (id) => queued(id, "next"),
      queueLast: (id) => queued(id, "last"),
      playFound: from("found"), playListed: from("listing"), playFavorite: from("favorites"), playChart: from("charts"),
      playCard: (key) => {
        const { list, at } = on.pages.songs(key)
        add(list[at] && mine(list[at]), "now")
      },
      station: hostOnly("Stations can't play in someone else's jam"),
      blend: hostOnly("Only the host can change that"),
      autoplay: hostOnly("Only the host can change that"),
    }

    // ---- what a host does for a guest: these things and nothing else
    const place = (m) => {
      const list = on.state.results
      // The queue may have moved on since they looked, so go by the song.
      return list[m.index]?.id === m.id ? Number(m.index) : list.findIndex((s, i) => i > on.queue.at() && s.id === m.id)
    }
    const serve = {
      toggle: (m) => { if (on.now().playing !== !!m.playing) on.commands.toggle() },
      next: () => on.commands.next(),
      previous: () => on.commands.previous(),
      shuffle: () => on.commands.shuffle(),
      repeat: () => on.commands.repeat(),
      clear: () => on.commands.clear(),
      seek: (m) => on.commands.seek(number(m.value, 86400)),
      play: (m) => {
        const at = place(m)
        if (at >= 0) on.commands.play(at)
      },
      remove: (m) => {
        const at = place(m)
        if (at >= 0) on.commands.remove(at)
      },
      move: (m) => {
        const at = place(m)
        const to = Math.max(on.queue.at() + 1, Math.min(on.state.results.length - 1, Math.floor(number(m.to, 1e6))))
        if (at >= 0) on.commands.move(at + "," + to)
      },
      add: async (m) => {
        const wanted = plain(m.song)
        const song = on.state.results.find((s) => s.id === wanted.id) || (await on.find(wanted))
        if (!song) return say("Couldn't find " + wanted.title)
        on.queue.add(song, m.how !== "last")
        if (m.how === "now") await on.commands.next()
        else say(song.title + " was added to the jam")
      },
    }

    // Takes a button press if the jam has a say in it.
    jam.route = (command, argument) => {
      if (Object.hasOwn(local, command)) {
        local[command](String(argument ?? ""))
        return true
      }
      if (!jam.joined || !Object.hasOwn(remote, command)) return false
      remote[command](argument)
      return true
    }

    // What the app carries over to link.js, and what came back.
    jam.give = () => {
      if (jam.hosting) {
        const at = on.queue.at() + 1
        const list = { base: at, songs: on.state.results.slice(at, at + 100).map(mine) }
        const text = JSON.stringify(list)
        send = [{ now: { ...on.now(), service: on.service } }]
        if (text !== sentQueue) send.push({ queue: list })
        askedQueue = text
      }
      return JSON.stringify({ ...link, send })
    }
    const receive = (message, late) => {
      if (jam.hosting) {
        if (Object.hasOwn(serve, message?.do)) Promise.resolve(serve[message.do](message)).catch(() => {})
        return
      }
      if (message?.end) {
        turn("off")
        jam.note = "The jam has ended"
        return
      }
      host ||= { now: plain(), queue: [], base: 0, at: Date.now() }
      if (message?.queue) {
        host.base = number(message.queue.base, 1e6)
        host.queue = (Array.isArray(message.queue.songs) ? message.queue.songs : []).slice(0, 100).map(plain)
      }
      if (message?.now && Date.now() > held) {
        const n = message.now
        host.now = {
          ...plain(n), playing: !!n.playing, position: number(n.position, 86400), duration: number(n.duration, 86400),
          shuffle: !!n.shuffle, repeat: Math.floor(number(n.repeat, 2)),
        }
        host.at = Date.now() - late
        host.told = true
      }
    }
    jam.take = (text) => {
      const back = JSON.parse(text)
      if (back.turn !== link.turn) return
      // Only now is it known to have arrived: link.html may have been loading. One
      // that has only just begun may have missed the queue.
      send = []
      sentQueue = back.fresh ? "" : askedQueue
      if (link.mode === "off") return
      if (back.status === "failed") {
        turn("off")
        jam.note = back.why
        return
      }
      const playing = link.turn
      for (const { at, message } of back.got) if (link.turn === playing) receive(message, back.now - at)
      if (link.turn !== playing) return
      if (jam.hosting) {
        jam.people = back.people
        jam.note = { ready: "", offline: "Can't reach the jam service. Trying again." }[back.status] ?? "Starting"
        return
      }
      if (back.status === "joined" && host?.told) Object.assign(jam, { joined: true, trying: false })
      jam.note = back.status === "again" ? "Reconnecting" : jam.joined ? "" : "Joining"
      if (jam.joined) on.follow(host.now, position())
    }

    // The window's picture of things, with the host's in place of ours in a jam.
    jam.dress = (snapshot, wantArt, wantBackdrop, row) => {
      const { hosting, joined, trying, note, people } = jam
      snapshot.jam = { hosting, joined, trying, note, people }
      if (!joined) return snapshot
      const { now } = host
      return Object.assign(snapshot, {
        title: now.title, artist: now.artist, playing: now.playing, position: Math.floor(position()), duration: Math.floor(now.duration),
        cover: wantArt(now.art, 480), backdrop: wantBackdrop(now.art), results: host.queue.map(row), queue_from: 0,
        shuffle: now.shuffle, repeat: now.repeat, blend: false, autoplay: false,
      })
    }
    window.__btJamGive = jam.give
    window.__btJamTake = (text) => {
      jam.take(text)
      return ""
    }
    return jam
  }

  // Keeps a player at the host's place in the song. `player` has `at()`, whether
  // it is `playing()`, and `load(now)`, `play()`, `pause()` and `seek(second)`.
  // A seek takes a moment to land, so what it was off by is made up for next time.
  const makeFollower = (player, near = 0.3) => {
    let song = "", busy = false, wait = 0, sought = 0, seeks = 0, lead = 0.2
    const step = async (now, position) => {
      const id = now.service + " " + now.id
      if (!now.title) {
        song = ""
        if (player.playing()) await player.pause()
        return
      }
      // At the very end, the host's next song is about to come.
      const ending = now.duration && now.duration - position < 1.5
      if (id !== song || (!player.loaded() && now.playing && !ending)) {
        song = id
        sought = seeks = 0
        await player.load(now)
        return
      }
      if (now.playing !== player.playing()) {
        if (!now.playing) return player.pause()
        if (ending) return
        await player.play()
        return
      }
      const off = position - player.at()
      // A player that won't land close enough is not made to jump about for ever.
      if (ending || Math.abs(off) < near * (1 + seeks / 2) || Date.now() - sought < 2500) return
      seeks = Date.now() - sought > 30000 ? 1 : seeks + 1
      if (sought && now.playing && Date.now() - sought < 8000 && Math.abs(off) < 4) lead = Math.max(0, Math.min(4, lead + off))
      sought = Date.now()
      await player.seek(position + (now.playing ? lead : 0))
    }
    return {
      follow: async (now, position) => {
        if (busy || Date.now() < wait) return
        busy = true
        try { await step(now, position) } catch (e) {
          player.failed(String(e?.message || e))
          // Not found, or not allowed: no use asking five times a second.
          wait = Date.now() + 4000
        }
        busy = false
      },
      forget: () => { song = "" },
    }
  }

  // The song in a list of search results that is the one asked for.
  const sameSong = (list, wanted) => {
    const bare = (t) => t.toLowerCase().replace(/\s*[([].*$/, "").replace(/[^\p{L}\p{N}]/gu, "")
    const title = list.filter((s) => bare(s.title) === bare(wanted.title))
    return title.find((s) => bare(s.artist).includes(bare(wanted.artist.split(/,|&/)[0])) || bare(wanted.artist).includes(bare(s.artist.split(/,|&/)[0])))
  }

  window.__btJam = { makeJam, makeFollower, sameSong }
})()
