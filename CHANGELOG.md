# Changelog

## v1.2.0
- **Works on networks where Genius blocks apps.** Song bios, annotations, artist descriptions and the assistant's Genius search now come from Genius's official API, using a token built into Vibo; there is nothing to set up. Needs a Vibo release that carries the token: older versions keep using genius.com as before. Lyrics and album reviews aren't available that way and still come from genius.com.
- **The right song.** A lookup used to take the first result by the artist, whatever its title. The title must now match (accents, punctuation and tags such as "Remastered 2015" are ignored), and a title with such a tag is searched again without it.
- Artist names match on whole words, so "Air" no longer matches "Jefferson Airplane".
- Fewer requests: a track's bio, meaning and lyrics share one search.

## v1.1.5
- **Lyrics no longer start with the page header.** Lyrics came back with "<Title> Lyrics" glued to the first line and, for songs with a description, a preview of it plus "… Read More" (e.g. `Love Will Tear Us Apart LyricsThe lyrics ostensibly reflect…… Read More [Verse 1]`). The header is now removed whole, nested parts included. Song Meaning used the same scraper and is fixed too.
- `search_genius` no longer lists the same song twice when Genius returns it as both the top result and a song hit.


## v1.1.4
- **Failures now say why.** A failed lookup used to reach Viboplr as a bare error, so the app could only say "Genius couldn't answer". It now names the cause: a network Genius blocks with its Cloudflare bot check ("Genius is blocking requests from this network…"), rate limiting, a Genius server error, or the network error itself. Failures are also written to the plugin log.
- A lyrics page Genius refuses is now reported as an error instead of "no lyrics found". A page that doesn't exist (404) is still "not found".

## v1.1.3
- Each AI tool now says what it is about (its category), so Viboplr's in-app assistant can offer it alongside the app's own tools of the same kind instead of sending every tool at once. Viboplr versions that don't know the field ignore it.
- The AI notes now name the app's tools (get_entity_info, get_lyrics) instead of HTTP routes an in-app assistant can't call.

## v1.1.2
- Each permission now says why the plugin needs it, shown under it when Viboplr asks. No functional changes.

## v1.1.1
- Releases are now signed with the Viboplr plugin-signing key, so Viboplr allows the permissions this plugin asks for without prompting. No functional changes.

## v1.1.0
- **Runs in the plugin worker runtime.** It now gets only what it asks for
  — `network:genius.com` — and can't reach anything else in the app. Viboplr asks
  you to allow these once when you update. Requires Viboplr 1.0.85.
- **AI assistants can search Genius.** One tool on the host's new assistant
  surface (`api.assistant`, Viboplr's AI control API): `search_genius` —
  free-text search where a lyric fragment works ("the song that goes…"),
  returning candidate songs (title/artist/url) to retry an exact info fetch
  with. The info types themselves (song_bio, song_meaning, artist_bio,
  album_wiki, lyrics) are already reachable through the host's info verbs;
  the tool's instructions route a model there.
- Guarded on `api.assistant` existing — on hosts older than the surface this
  release changes nothing.

## v1.0.1
- Declares `updateUrl` in its manifest, so "Check for updates" can see this
  plugin at all. The app skips any installed plugin whose manifest omits the
  field — before comparing versions — so v1.0.0 installs were never checked and
  would have missed every future release. Nothing else changed.
- Copies already installed stay silent until reinstalled once from the gallery:
  the check reads the manifest on disk, so the fix can't announce itself.

## v1.0.0
- Initial standalone release. Extracted from the Viboplr app's bundled plugins
  into its own repository with independent CI + release flow. Behaviour is
  unchanged from the bundled `genius` plugin: song bio, song meaning
  (annotations), artist about, album review, and plain lyrics.
