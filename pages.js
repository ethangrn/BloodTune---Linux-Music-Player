// The pages made of rows of cards: Home, New and Radio. Both services' scripts
// fill them with sections; this keeps them, and draws the cards' pictures.
(() => {
  if (window.__btPages) return
  const { art, toPixels } = window.__btArt

  const clip = (text, n) => String(text || "").replace(/\s+/g, " ").trim().slice(0, n)
  // A card: `key` is "type:id", `by` the line under its name, `label` the one over
  // it and `note` a few words more, both on big cards only. `kind` says how its
  // section looks: "big", "small", or "round" for people.
  const makePages = () => {
    const pages = { home: [], new: [], radio: [], rev: 0, sent: -1, busy: 0 }
    pages.set = (name, sections) => {
      const titles = new Set()
      pages[name] = sections.filter((s) => {
        const seen = new Set()
        s.cards = s.cards.filter((c) => c.name && c.key && !seen.has(c.key) && seen.add(c.key)).slice(0, 20)
        // The same row twice, or a row of nothing, is no use to anyone.
        const title = (s.over + s.title).toLowerCase()
        return s.cards.length && s.title && !titles.has(title) && titles.add(title)
      }).slice(0, 30)
      pages.rev++
    }
    pages.find = (key) => [pages.home, pages.new, pages.radio].flat().flatMap((s) => s.cards).find((c) => c.key === key)
    // Every song in the row a song card is in, so the rest can follow it.
    pages.songs = (key) => {
      const row = [pages.home, pages.new, pages.radio].flat().find((s) => s.cards.some((c) => c.key === key && c.song))
      const list = (row?.cards || []).filter((c) => c.song)
      return { list: list.map((c) => c.song), at: list.findIndex((c) => c.key === key) }
    }
    // The whole of it only when it has changed, for it is long.
    pages.news = () => {
      if (pages.sent === pages.rev) return { page_rev: pages.rev }
      pages.sent = pages.rev
      const tidy = (s) => ({
        over: clip(s.over, 40), title: clip(s.title, 80), icon: s.icon || "", kind: s.kind,
        cards: s.cards.map((c) => ({
          key: c.key, name: clip(c.name, 80), by: clip(c.by, 60), label: clip(c.label, 60), note: clip(c.note, 140),
          art: c.art || "", tint: /^[0-9a-f]{6}$/i.test(c.tint || "") ? c.tint : "3a3a40", explicit: !!c.explicit,
        })),
      })
      return { page_rev: pages.rev, home: pages.home.map(tidy), fresh: pages.new.map(tidy), radio: pages.radio.map(tidy) }
    }
    return pages
  }

  // "More Like Low Tide" is shown as two lines.
  const section = (title, kind, cards) => {
    const parts = /^(more like|more from|because you (?:like|love|listened to)|if you like)\s+(.+)$/i.exec(title || "")
    return { over: parts ? parts[1] : "", title: parts ? parts[2] : title || "", kind, cards }
  }

  // ---- pictures, asked for by name as their cards come into view:
  // "tall", "tile", "round" or "haze", then the tint, then the address.
  const rounded = (g, w, h, r) => {
    g.beginPath()
    g.roundRect(0, 0, w, h, r)
    g.clip()
  }
  const cover = (g, img, x, y, w, h) => {
    const scale = Math.max(w / img.width, h / img.height)
    const cw = w / scale, ch = h / scale
    g.drawImage(img, (img.width - cw) / 2, (img.height - ch) / 2, cw, ch, x, y, w, h)
  }
  const paints = {
    // The cover fills the top, and melts into its own colours under the words.
    tall: [366, 489, (g, img, tint, w, h) => {
      rounded(g, w, h, 18)
      g.fillStyle = tint
      g.fillRect(0, 0, w, h)
      g.filter = "blur(30px)"
      g.save()
      g.translate(0, h * 2)
      g.scale(1, -1)
      cover(g, img, -40, h - 30, w + 80, w + 80)
      g.restore()
      g.filter = "none"
      const top = document.createElement("canvas")
      top.width = w
      top.height = h
      const t = top.getContext("2d")
      cover(t, img, 0, 0, w, w)
      const melt = t.createLinearGradient(0, w * 0.72, 0, w)
      melt.addColorStop(0, "rgba(0,0,0,1)")
      melt.addColorStop(1, "rgba(0,0,0,0)")
      t.globalCompositeOperation = "destination-in"
      t.fillStyle = melt
      t.fillRect(0, 0, w, h)
      g.drawImage(top, 0, 0)
      const shade = g.createLinearGradient(0, h * 0.5, 0, h)
      shade.addColorStop(0, "rgba(0,0,0,0)")
      shade.addColorStop(1, "rgba(0,0,0,0.5)")
      g.fillStyle = shade
      g.fillRect(0, 0, w, h)
    }],
    tile: [256, 256, (g, img, tint, w, h) => {
      rounded(g, w, h, 12)
      g.fillStyle = tint
      g.fillRect(0, 0, w, h)
      cover(g, img, 0, 0, w, h)
    }],
    round: [256, 256, (g, img, tint, w, h) => {
      rounded(g, w, h, 12)
      g.fillStyle = tint
      g.fillRect(0, 0, w, h)
      const light = g.createLinearGradient(0, 0, 0, h)
      light.addColorStop(0, "rgba(0,0,0,0.35)")
      light.addColorStop(1, "rgba(255,255,255,0.14)")
      g.fillStyle = light
      g.fillRect(0, 0, w, h)
      g.beginPath()
      g.arc(w / 2, h / 2, w * 0.37, 0, 7)
      g.clip()
      cover(g, img, w * 0.13, h * 0.13, w * 0.74, h * 0.74)
    }],
    // What the glass bar shows of a card behind it: a blur, spilling a quarter of
    // the card's size past each edge.
    haze: [48, 48, (g, img, tint, w, h) => {
      g.filter = "blur(5px)"
      g.fillStyle = tint
      g.fillRect(8, 8, 32, 32)
      g.drawImage(img, 8, 8, 32, 32)
    }],
  }
  const want = (keys) => {
    for (const key of keys) {
      const [kind, tint, ...rest] = key.split(" ")
      const url = rest.join(" ")
      if (!paints[kind] || art.seen.has(key)) continue
      art.seen.add(key)
      const [width, height, paint] = paints[kind]
      const img = new Image()
      img.crossOrigin = "anonymous"
      img.onload = () => {
        const c = document.createElement("canvas")
        c.width = width
        c.height = height
        const g = c.getContext("2d")
        paint(g, img, "#" + tint, width, height)
        art.ready.push({ key, size: width, height, pixels: toPixels(g, width, height) })
      }
      // One that won't load stays a plain tile, rather than being asked for for ever.
      img.src = url
    }
  }
  window.__bloodtuneArt = (keys) => {
    want(JSON.parse(keys))
    // A megabyte or so at a time, so that the window never waits long.
    let room = 1500000, n = 0
    while (n < art.ready.length && room > 0) room -= art.ready[n++].pixels.length
    return JSON.stringify({ images: art.ready.splice(0, n) })
  }

  window.__btPages = { makePages, section }
})()
