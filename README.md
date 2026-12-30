# BloodTune: Linux music player

<img src="assets/bloodtune.png" alt="BloodTune icon" width="160">

A small native Linux window for Apple Music or Spotify, written mostly in
[Blood](https://github.com/anomalyco/blood). It drives the service's own web
player in a Chrome that stays out of sight.

It is an unofficial hobby project, not affiliated with Apple or Spotify, and an
update on their side can break it.

## Features

- Home, New and Radio: rows of big and small cards to swipe through, filled with your own picks, mixes, stations, recently played, new releases, and artists and songs you might like
- Hand-drawn style monster covers for mood stations and stations with no artist
- A see-through glass bar with the player and the tabs, which folds into one line as you scroll down
- Player, queue, search with suggestions, playlists, artist pages
- Your top songs on the Search tab: from Apple Music Replay or Spotify, or else counted by BloodTune as you listen
- Queue editing: drag songs up and down, take them out, and add any song to the top or the end
- Drag the window by any empty part of it; it turns to glass under the pointer
- Time-synced lyrics, and moving covers with Apple Music
- Auto blend: the next song's preview fades in over the end of this one. With Spotify, one song fades out and the next fades in
- Autoplay: similar songs carry on when the queue ends
- Five-band equalizer with 16 profiles, through PipeWire
- Jams between BloodTune apps, from anywhere: switch it on, share the 6-character code, and everyone controls one queue while the music plays in step on each computer, from each person's own subscription
- Friends without the app can add songs from a phone's browser on the same Wi-Fi
- Sound output picker: speakers, headphones, Bluetooth, HDMI
- Health check: when Apple or Spotify ship a new web player, the app tries its features and says if one broke
- Updates from this repository: the app says when a new one came out and installs it when you ask

## Install

You need Arch, Fedora or Ubuntu/Debian, Google Chrome, and an Apple Music
subscription or Spotify Premium.

```bash
git clone https://github.com/ethangrn/BloodTune---Linux-Music-Player.git
```

```bash
bash BloodTune---Linux-Music-Player/setup.sh
```

```bash
~/.local/bin/bloodtune
```

`setup.sh` installs system packages (it asks for your password), Blood and
wgpu-native, then builds the app. Keep the folder where it is, or run the script
again after moving it.

## Spotify

Create an app at <https://developer.spotify.com/dashboard>, add the redirect
address `http://127.0.0.1:8788/callback`, and paste its client ID into
BloodTune's sign-in screen.

Spotify keeps its own Home, stations and lyrics from other apps. BloodTune builds
Home from what you play and your playlists, makes its own stations from your
favorite artists, genres and moods, and gets lyrics from [LRCLIB](https://lrclib.net), a
free public library, which is sent the name, artist, album and length of the song.
Moving covers are not available with Spotify. If Recently Played is missing,
sign out and in again.

## Status

Apple Music playback, library and lyrics have been used on Arch. Much of the
rest has only been tested against stand-ins, and Spotify has not been tried
against the real service.

## Good to know

- Audio is what the web players stream. There is no lossless.
- Jam apps find each other through [PeerJS](https://peerjs.com)'s free public server and
  a Google STUN server, then talk directly and encrypted. Friends in a jam can see
  each other's IP address. Two very strict networks may not connect.
- Anyone with your jam code can join while the jam is on. The code changes each time
  the app opens. Only song names, times and button presses are shared, never audio.
- The phone link is plain HTTP on port 8787. Anyone with it on your network can add
  songs until you switch the jam off.
- Your sign-in stays in `~/.local/share/bloodtune` on your computer.
