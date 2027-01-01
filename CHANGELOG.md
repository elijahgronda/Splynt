# Changelog

Everything that's changed in each release, newest first. Desktop installers are
on the [releases page](https://github.com/elijahgronda/Splynt/releases), and
iPhone builds go out on [TestFlight](https://testflight.apple.com/join/UWvEDqQc).

## Terminal

### 0.1.0

First version of Splynt in the terminal!!

- Sidebar, cover art, a player bar and Now Playing, all in a terminal window.
  The mouse works everywhere.
- Search as you type, with your library first and recent searches.
- Gapless, crossfade, the ten-band equalizer, ReplayGain and Autoplay.
- A visualizer in the full screen player and the player bar.
- Downloads, a cache that fills ahead of the queue, and Offline Mode.
- A queue you can drag around, shuffle, clear and save as a playlist.
- Your queue syncs with the server, so the iPhone app picks up where you left
  off.

## Desktop

### 1.3.2, unreleased

Fixes:

- Moving playback to this computer keeps the song playing from the same spot.
  When the rest of the queue arrived before the song itself, the song never
  loaded, so the app sat paused and pressing play started it over from 0:00.
- Devices in the Connect panel stay in alphabetical order instead of jumping
  around whenever playback moves.
- "Play on all devices" sits below the device list, so it no longer pushes
  every device down when it appears.

### 1.3.1, 2026-12-07

The desktop app updates itself now, Splynt Connect reaches devices on another
network, and music stops starting on its own.

Fixes:

- Fixed music starting by itself. After the window had been hidden, macOS could
  resume a song that was paused, and taking playback back from another device
  could skip to the next song and play it. Splynt pauses any playback it didn't
  start now, and writes `playback_unrequested_blocked` to its log when it does.
- The green "Playing on" strip is the bottom edge of the player now, with its
  rounded corners, instead of a separate bar floating under it.
- Another device that connects to Splynt Connect gets nothing back until it
  shows it's signed in to the same account. Before, anything that connected was
  sent this computer's playback state.

New stuff:

- Splynt checks GitHub for a new version a few seconds after it opens and every
  six hours after that. When one is out, a banner offers to install it. Splynt
  closes, updates and opens again. Nothing downloads until Update now is clicked.
- Updating in the app works with the Windows installer and the Linux AppImage.
  The .deb and the Mac builds still update through a manual download.
- Every update is signed, and Splynt refuses an installer whose signature
  doesn't match.
- 1.3.1 itself has to be installed by hand. Updates after it arrive in the app.
- Splynt Connect works across a tailnet, a VPN or another VLAN. Once two devices
  have met on the same network, each saves the other's addresses and dials them
  every 30 seconds while it can't see the other nearby. The iPhone needs 3.1.1
  for this.
- Those connections never send the account fingerprint. Each side proves it's
  on the same account first, so a different device that answers at an old
  address gets nothing.
- Splynt Connect listens on port 47821 now instead of a random one, so a
  firewall rule can name it. If something else holds that port, it picks
  another.

### 1.3.0, 2026-12-04

A big one. Most of what was iPhone-only is on desktop now, and the CPU leak
from Discord is fixed.

Fixes:

- Fixed CPU use climbing the longer the app stayed open. Every connection from
  another Splynt device could keep a whole CPU core busy, and after a server
  address change the other devices reconnected every few seconds, so it kept
  piling up. Thanks for the report!
- A device signed in with a different server address gets retried once a
  minute now instead of every three seconds, and its connection gets closed
  instead of left open.
- When playback stalls, the song reloads at the same spot instead of sitting
  at 0:00, and "Playback was blocked" shows up a lot less.
- Dragging in the queue reaches the very first and last spots.
- Lyrics on a phone controlling the desktop stay in sync.
- Splynt Connect checks on other devices less often while nothing's playing,
  and the lyric index stops rewriting its file over and over.
- The equalizer has a note about Bluetooth. On a Mac with Bluetooth
  headphones it can make the speed and pitch wobble, and turning it off fixes
  that.

New stuff:

- Sleep timer, including "end of track". It's in the full player menu and the
  playing song's right-click menu, Alt+Shift+T works too, and a moon shows in
  the player bar while it's running.
- ReplayGain volume leveling, by track or by album.
- 1 to 5 star ratings and a dislike in the right-click menu.
- AudioMuse! Make a playlist from a prompt, or a journey between two songs.
- A server can have more than one address, like one for home and one for
  away, and Splynt switches to whichever one answers.
- Accent colors and a photo background with blur and brightness.
- Word-by-word lyrics for songs that have word timings.
- Empty search shows genres and decades to browse.
- Artist pages split into Albums, EPs and Singles, and Compilations.
- Songs with more than one artist link to each artist.
- Playlists: edit the description, make it public or private, upload a custom
  cover, get a warning before adding a song that's already in it, and get
  suggested songs at the bottom.
- Reshuffle in the queue. Songs added by hand stay where they are.
- A signal path sheet with the format, bitrate, bit depth, sample rate and
  whether it's transcoded, plus a stream quality switch.
- Stats has a 24-hour listening clock and pages for each artist and album.
- Start a library scan from Settings and watch it finish.
- Scrobbles that fail while offline get saved and sent once the server's back.
- Albums with more than one disc show where each disc starts.
- Shuffle belongs to each album and playlist, like on the iPhone.
- The queue and lyrics panel stays docked at every window size, and Home
  shelves have arrows and Show all.

Also in this one:


- Playback stops rewriting its recovery queue while idle and saves the playhead when paused.
- Library ordering stays cached during playback and updates when the library, sort, pins or recent items change.
- The Devices panel is one plain row per device now, with square cover art and the controls right next to the song.
- Settings is laid out like the iPhone app: Account and server first, then Listening, Downloads and offline, Look and feel, Library, and About and help. There's a search box and jump links at the top.
- Switch between saved servers right from Settings, with a checkmark on the one you're using. Each server has its own page where you can rename it, change its sign-in or remove it.
- Signing out keeps your server saved. Removing a server tells you how much storage it frees and deletes its downloads.
- The sign-in screen lists your saved servers first. Advanced has the self-signed certificate option and custom headers for a login gate, and an unencrypted http:// address gets a warning.
- Connection errors say what went wrong in plain words instead of a raw network error.
- When this computer is controlling another device, Add to queue and starting something only say they worked once that device confirms it, and say so when it doesn't.
- The queue of a phone you're controlling shows up even when it's playing a song this computer can't look up.
- No more logo in the top bar, and no empty gap above Your Library.
- Album and playlist pages don't show two play buttons while scrolling. The small one appears once the big one scrolls away.
- Albums, playlists and artists you've opened before show up instantly and refresh in the background.
- Save queue as playlist moved into the queue's ⋯ menu.
- Right-click menus match Spotify: no Play or Open, albums have Go to artist, artists have Go to artist radio.

### 1.2.0, 2026-10-06

The queue finally works like the iPhone app, plus a bunch of stuff that was
only on iOS before.

- The queue is draggable now. Up Next is one list like on the iPhone, so you
  can move songs you queued in between the album or playlist songs and the
  other way around.
- Shuffle reorders the queue for real. What the queue shows is what plays
  next, and songs you add with shuffle on play next instead of landing
  somewhere random.
- Clicking a song in the queue doesn't wipe the songs you queued anymore, and
  songs you already played don't pile up at the top.
- You can see Autoplay in the queue. On the last song it tells you what it's
  gonna continue with, and the new songs get added before the song ends, so
  there's no gap and crossfade works into them.
- When a song won't play, it tries once more and then gives you Retry,
  Continue or Start Radio, instead of skipping through your whole queue.
- Listening History and Stats! Stats pulls from Navidrome, so the numbers
  match your phone: top songs, artists, albums, minutes listened, when you
  listen, and streaks.
- Indexed lyric search! Search finds songs by a line of the lyrics. It indexes
  your server in the background, and Settings shows how far it's got.
- "You liked" on artist pages opens your liked songs by just that artist.
- Splynt Connect follows whatever device is playing, like Spotify Connect.
  Skip on the other device and the song, lyrics and queue all follow, and the
  player bar turns green while you're controlling it. This works between
  desktops for now, since the iPhone side isn't in TestFlight yet.
- Splynt's own green instead of Spotify's.
- Took the little status dot out of the top bar.
- Fixed album art going blank on pages where it had loaded before.
- When the equalizer is flat, audio skips it completely now.

### 1.1.0, 2026-10-01

The first desktop release from this repo, and the first one actually called
Splynt! The older ones were still named Splice, and they're on the old
[Splynt-Desktop](https://github.com/elijahgronda/Splynt-Desktop/releases) repo.

- New layout that works a lot more like Spotify desktop. There's a top bar with
  Home and search, a library sidebar you can collapse with filters and sorting,
  and album and playlist pages tinted from the cover art with a play header
  that sticks while you scroll.
- Selecting songs is in the right-click menu now, and the floating selection
  bar is gone.
- Lyrics slide in next to the artwork on the now playing screen.
- Fixed the track menu opening behind the player bar.
- Fixed an open side panel covering the full player's controls.
- Fixed a green tint over album headers.
- Fixed random albums showing up under "Appears on".

### 1.0.1, 2026-08-31

- Added a ten-band equalizer with twelve presets and a preamp. It uses the same
  bands and presets as the iPhone app, so Bass Boost sounds the same on both.
- Fixed Splynt Connect groups, playback transfer and position reporting. If a
  device falls out of sync, it catches up by adjusting its speed a little
  instead of jumping.

### 1.0.0, 2026-08-27

First public release, for Windows and Linux!

## iPhone (TestFlight)

### 1.3.0 (6), 2026-09-30

- New swipe actions on song rows.
- Pinned albums stay on Home and in Your Library now, even after you haven't
  played them in a while.
- The full player opens scrolled to the top, touching the progress bar doesn't
  start closing the player anymore, and seeking lands exactly where you let go.
- Fixed gapless playback getting stuck after seeking near the end of a song.
- Worked on the UPnP volume slider only working sometimes and the seek bar
  jumping back to 0:00. Thanks for the reports! Let me know if it still
  happens.
- Opening an album from an artist's discography keeps you in the discography.
- Daily Mixes recover if a refresh gets interrupted.
- Smoother scrolling on 120 Hz iPhones.
- Started on CarPlay! It still needs Apple's approval before it shows up in
  your car.

### 1.2.0 (6), 2026-09-26

- Play to UPnP speakers and receivers on your network. Right now that means
  ones with OpenHome support.
- Playlist suggestions, plus editing playlists, custom playlist covers and a
  faster way to fill a playlist with songs.
- Pin to Home and Pin to Library are two separate pins now.
- A listening stats widget.
- One server can have more than one address, say one for home and one for
  away, and Splynt switches between them. You can limit an address to certain
  Wi-Fi networks too.
- Shuffle belongs to the playlist or album you're playing instead of the whole
  app.
- The full player shows the audio format and the signal path.

### 1.1.0 (5), 2026-09-21

- Search leads with the best matches from everything.
- Search finds songs by their lyrics.
- Song Radio works offline.
- Splynt figures out what kind of server it's talking to.

### 1.0.2 (3), 2026-09-17

The first TestFlight build!
