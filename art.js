// Pictures for the app, shared by both services' scripts.
(() => {
  if (window.__btArt) return
  // Album art is decoded here and handed over as raw pixels, so the app needs
  // no image decoder or HTTPS client of its own.
  const art = { seen: new Set(), ready: [] }
  const wantArt = (url, size) => {
    const key = url && size + " " + url
    if (!key || art.seen.has(key)) return key || ""
    art.seen.add(key)
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.onload = () => {
      const c = document.createElement("canvas")
      c.width = c.height = size
      const g = c.getContext("2d")
      g.beginPath()
      g.roundRect(0, 0, size, size, size * 0.14)
      g.clip()
      g.drawImage(img, 0, 0, size, size)
      const bytes = g.getImageData(0, 0, size, size).data
      let text = ""
      for (let i = 0; i < bytes.length; i += 0x8000)
        text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
      // The playing cover goes to the front of the line.
      art.ready[size > 200 ? "unshift" : "push"]({ key, size, height: size, pixels: btoa(text) })
    }
    img.onerror = () => art.seen.delete(key)
    img.src = url
    return key
  }

  // Blood cannot blur behind a panel on Linux, so the blur is baked into the
  // window's background here: the cover smeared out, or soft blobs without one.
  const toPixels = (g, width, height) => {
    const bytes = g.getImageData(0, 0, width, height).data
    let text = ""
    for (let i = 0; i < bytes.length; i += 0x8000)
      text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    return btoa(text)
  }

  const wantBackdrop = (url) => {
    const key = "backdrop " + url
    if (art.seen.has(key)) return key
    art.seen.add(key)
    const width = 195, height = 335
    const c = document.createElement("canvas")
    c.width = width
    c.height = height
    const g = c.getContext("2d")
    const finish = () => {
      const shade = g.createLinearGradient(0, 0, 0, height)
      shade.addColorStop(0, "rgba(20,20,24,0.22)")
      shade.addColorStop(1, "rgba(20,20,24,0.5)")
      g.filter = "none"
      g.fillStyle = shade
      g.fillRect(0, 0, width, height)
      art.ready.unshift({ key, size: width, height, pixels: toPixels(g, width, height) })
    }
    if (!url) {
      g.fillStyle = "#201e28"
      g.fillRect(0, 0, width, height)
      g.filter = "blur(34px)"
      for (const [x, y, r, color] of [[30, 60, 80, "#6d5f94"], [180, 170, 75, "#7d5f74"], [40, 290, 90, "#52688c"]]) {
        g.fillStyle = color
        g.beginPath()
        g.arc(x, y, r, 0, 7)
        g.fill()
      }
      finish()
      return key
    }
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.onload = () => {
      g.filter = "blur(70px) saturate(0.9) brightness(0.85)"
      // Drawn past every edge so the blur has no pale border.
      g.drawImage(img, -260, -130, 715, 715)
      finish()
    }
    img.onerror = () => art.seen.delete(key)
    img.src = url
    return key
  }

  const artUrl = (template, size) =>
    template ? template.replace("{w}", size).replace("{h}", size).replace("{f}", "jpg").replace("{c}", "bb") : ""

  // Shuffle and Auto blend reorder the list the app shows. The order it had
  // before is kept, so turning them off puts it back.
  const order = { original: [], shown: null }
  const base = (list) => (list === order.shown ? order.original : list)
  const keep = (original, shown) => {
    order.original = original
    order.shown = shown
    return shown
  }
  const shuffled = (list, first) => {
    const rest = list.filter((_, i) => i !== first)
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[rest[i], rest[j]] = [rest[j], rest[i]]
    }
    return [list[first], ...rest]
  }

  window.__btOrder = { base, keep, shuffled }
  // A health check asks the service for things without playing, saving or
  // changing anything, and says which of them still work.
  const health = { results: [], running: false }
  const runChecks = async (checks) => {
    if (health.running) return
    health.running = true
    health.results = []
    for (const [name, check] of checks) {
      try {
        const detail = await Promise.race([
          check(),
          new Promise((_, no) => setTimeout(() => no(new Error("no answer")), 8000)),
        ])
        health.results.push({ name, ok: true, detail: String(detail ?? "") })
      } catch (e) {
        health.results.push({ name, ok: false, detail: String(e?.message || e).slice(0, 80) })
      }
    }
    health.running = false
  }
  // Fails a check whose answer came back without what the app reads from it.
  const need = (value, what) => {
    if (!value || (Array.isArray(value) && !value.length)) throw new Error("no " + what + " came back")
    return value
  }
  // Changes when the service ships a new web player.
  const fingerprint = (extra) => {
    const names = [...(document.scripts || [])].map((s) => String(s.src).split("/").pop()).filter(Boolean)
    let hash = 0
    for (const c of names.sort().join() + extra) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
    return hash.toString(16)
  }
  window.__btHealth = { health, runChecks, need, fingerprint }

  // Plays counted by BloodTune itself, for when the service can't say what was
  // played most. A play is 30 seconds of a song, or half of a shorter one. Kept
  // in the page's own storage, so signing out clears them.
  const plays = { list: null, id: "", heard: 0, counted: false, at: 0, position: 0 }
  const played = () => {
    if (!plays.list) {
      try { plays.list = JSON.parse(localStorage.getItem("bloodtune-plays")) } catch { /* starts afresh */ }
      if (!Array.isArray(plays.list)) plays.list = []
    }
    return plays.list
  }
  const hear = (song, playing, position) => {
    const now = Date.now()
    // Steps are half a second apart; a long gap was not listening.
    const step = playing && now - plays.at < 5000 ? (now - plays.at) / 1000 : 0
    plays.at = now
    // The same song again from the top is another play.
    if (song.id !== plays.id || (plays.counted && position < 3 && plays.position > 10))
      Object.assign(plays, { id: song.id, heard: 0, counted: false })
    else plays.heard += step
    plays.position = position
    if (plays.counted || !song.id || plays.heard < Math.min(30, (song.seconds || 60) / 2)) return
    plays.counted = true
    const list = played()
    const known = list.find((s) => s.id === song.id)
    if (known) Object.assign(known, song, { art: song.art || known.art, plays: known.plays + 1, last: now })
    else list.push({ ...song, plays: 1, last: now })
    list.sort((a, b) => b.plays - a.plays || b.last - a.last)
    // Room for new songs: the one unheard the longest among the least played goes.
    if (list.length > 500) list.pop()
    try { localStorage.setItem("bloodtune-plays", JSON.stringify(list)) } catch { /* only this session, then */ }
  }
  window.__btPlays = { hear, played }

  // The app dropped its textures, so everything is due again.
  const forgetArt = () => {
    art.seen.clear()
    art.ready.length = 0
  }

  window.__btArt = { forgetArt, art, wantArt, artUrl, wantBackdrop, toPixels }
})()
