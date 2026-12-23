// Genius Plugin for Viboplr
// Provides song explanations, artist descriptions, and album descriptions

function activate(api) {
  var BASE_SEARCH = "https://genius.com/api/search/multi?q=";

  // Why a Genius request failed, in words the user can act on. The host shows
  // this under the provider ("Genius couldn't answer: …"), so it must name the
  // cause, not just a status code.
  function describeHttpFailure(resp) {
    var status = resp.status;
    var headers = resp.headers || {};
    var server = String(headers["server"] || "").toLowerCase();
    // Cloudflare answers a bot check with 403 + `cf-mitigated: challenge` — a
    // page a plain request can't pass. It means this network (its IP, often a
    // VPN or corporate proxy) is being challenged, not that the song is missing.
    if (headers["cf-mitigated"] || (status === 403 && server.indexOf("cloudflare") !== -1)) {
      return "Genius is blocking requests from this network (Cloudflare bot check, HTTP " + status + "). " +
        "It usually works from another network.";
    }
    if (status === 429) return "Genius is rate limiting requests (HTTP 429) — try again in a few minutes.";
    if (status === 401 || status === 403) return "Genius refused the request (HTTP " + status + ").";
    if (status >= 500) return "Genius is having trouble (HTTP " + status + ") — try again later.";
    return "Genius answered HTTP " + status + ".";
  }

  function httpError(resp) {
    var err = new Error(describeHttpFailure(resp));
    err.status = resp.status;
    return err;
  }

  // The message for an info-type `error` result.
  function errorResult(e) {
    var message = e && e.message ? String(e.message) : String(e || "");
    api.log("warn", "Genius lookup failed: " + message);
    return { status: "error", message: message || "Genius lookup failed." };
  }

  function geniusFetch(url) {
    return api.network.fetch(url).then(function (resp) {
      if (resp.status !== 200) throw httpError(resp);
      return resp.json().catch(function () {
        throw new Error("Genius sent an answer that couldn't be read.");
      });
    });
  }

  // --- Official API (api.genius.com) ---
  // Vibo's release builds carry one read-only access token, shared by every
  // install (10,000 calls a day in total). The official API isn't behind the
  // bot check that blocks genius.com on some networks, so it is asked first;
  // without a token, or when a call fails, the genius.com requests take over.
  // It has no lyrics and can't look an album up by name: those stay on genius.com.

  var API_BASE = "https://api.genius.com/";
  var API_PAUSE_MS = 10 * 60 * 1000;
  var apiPausedUntil = 0;
  var tokenPromise = null;

  function getToken() {
    if (!tokenPromise) {
      tokenPromise = api.env
        ? Promise.resolve().then(function () {
            return api.env.get("GENIUS_ACCESS_TOKEN");
          }).catch(function () {
            return null; // a Vibo version that doesn't know this variable
          })
        : Promise.resolve(null);
    }
    return tokenPromise;
  }

  // The `response` object, or null when the official API can't be used now.
  function apiGet(path) {
    return getToken().then(function (token) {
      if (!token || Date.now() < apiPausedUntil) return null;
      return api.network.fetch(API_BASE + path, {
        headers: { Authorization: "Bearer " + token },
      }).then(function (resp) {
        if (resp.status === 200) {
          return resp.json().then(function (data) { return (data && data.response) || null; });
        }
        // Token revoked: stop using it until the next start.
        if (resp.status === 401) tokenPromise = Promise.resolve(null);
        // Daily limit reached: leave it alone for a while.
        if (resp.status === 429) apiPausedUntil = Date.now() + API_PAUSE_MS;
        api.log("warn", "Genius API answered HTTP " + resp.status + "; using genius.com");
        return null;
      }).catch(function (e) {
        api.log("warn", "Genius API failed: " + (e && e.message ? e.message : e) + "; using genius.com");
        return null;
      });
    });
  }

  // Song hits for a free-text query, from the official API or genius.com.
  function searchSongHits(query) {
    var q = encodeURIComponent(query);
    return apiGet("search?q=" + q).then(function (response) {
      if (response) return songResults([response]);
      return geniusFetch(BASE_SEARCH + q).then(function (data) {
        return songResults((data && data.response && data.response.sections) || []);
      });
    });
  }

  function songResults(sections) {
    var out = [];
    sections.forEach(function (section) {
      (section.hits || []).forEach(function (hit) {
        if (hit.type === "song" && hit.result) out.push(hit.result);
      });
    });
    return out;
  }

  // The plain text of a description, or undefined ("?" is Genius for "none").
  function plainDescription(entity) {
    var desc = entity && entity.description;
    var plain = desc && desc.plain ? String(desc.plain).trim() : "";
    return plain && plain !== "?" ? plain : undefined;
  }

  // --- Name matching ---

  function foldName(s) {
    return String(s || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/['\u2018\u2019\u201B`]/g, "")
      .replace(/&/g, " and ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  }

  // The name without its bracketed parts and " - Remastered 2011" style suffix.
  function stripTags(s) {
    return String(s || "").replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/\s[-\u2013\u2014]\s.*$/, "")
      .replace(/\s+/g, " ").trim();
  }

  function baseName(s) {
    return foldName(stripTags(s));
  }

  // Whole words only, so "Air" isn't found in "Jefferson Airplane".
  function containsName(a, b) {
    return !!a && !!b && ((" " + a + " ").indexOf(" " + b + " ") !== -1 || (" " + b + " ").indexOf(" " + a + " ") !== -1);
  }

  function artistMatches(result, artist) {
    var wanted = foldName(artist);
    var credit = result.artist_names || (result.primary_artist && result.primary_artist.name);
    // Punctuation-only names ("!!!") fold to nothing: compare them as written.
    if (!wanted) return String(credit || "").toLowerCase().indexOf(artist.toLowerCase()) !== -1;
    return containsName(foldName(credit), wanted);
  }

  // 2 = same title, 1 = same but for a tag on ONE side ("Creep - Remastered"
  // and "Creep"; never "Song (Part 1)" and "Song (Part 2)"), 0 = another song.
  function titleScore(hitTitle, title) {
    var hit = foldName(hitTitle);
    var wanted = foldName(title);
    if (!hit || !wanted) {
      return String(hitTitle || "").trim().toLowerCase() === String(title).trim().toLowerCase() ? 2 : 0;
    }
    if (hit === wanted) return 2;
    return hit === baseName(title) || wanted === baseName(hitTitle) ? 1 : 0;
  }

  // --- Search helpers ---

  // A track page asks for the bio, the meaning and the lyrics at once: one
  // search answers all three. Failures aren't kept.
  var songSearches = {};
  var songSearchKeys = [];
  var MAX_SONG_SEARCHES = 50;

  function searchSong(artist, title) {
    var key = JSON.stringify([artist, title]);
    if (songSearches[key]) return songSearches[key];
    var search = findSong(artist, title);
    songSearches[key] = search;
    songSearchKeys.push(key);
    if (songSearchKeys.length > MAX_SONG_SEARCHES) delete songSearches[songSearchKeys.shift()];
    search.catch(function () {
      delete songSearches[key];
      songSearchKeys = songSearchKeys.filter(function (k) { return k !== key; });
    });
    return search;
  }

  function findSong(artist, title) {
    return searchForSong(artist, title, title).then(function (found) {
      // "Hey Jude - Remastered 2015" finds nothing on Genius; "Hey Jude" does.
      var plainTitle = stripTags(title);
      if (found || !plainTitle || plainTitle === title.trim()) return found;
      return searchForSong(artist, title, plainTitle);
    });
  }

  function searchForSong(artist, title, searchTitle) {
    return searchSongHits(searchTitle + " " + artist).then(function (results) {
      var best = null;
      var bestScore = 0;
      results.forEach(function (result) {
        if (!result.id || !result.url || !artistMatches(result, artist)) return;
        var score = titleScore(result.title, title);
        if (score > bestScore) {
          best = { id: result.id, url: result.url };
          bestScore = score;
        }
      });
      return best;
    });
  }

  // The song's description as plain text, or null.
  function getSongAbout(found) {
    return apiGet("songs/" + found.id + "?text_format=plain").then(function (response) {
      if (response && response.song) {
        var text = plainDescription(response.song);
        return text ? { text: text, url: response.song.url || found.url } : null;
      }
      return geniusFetch("https://genius.com/api/songs/" + found.id).then(function (songData) {
        var song = (songData && songData.response && songData.response.song) || {};
        var about = song.description_preview;
        if (!about || about === "?") return null;
        return { text: about, url: song.url || found.url };
      });
    });
  }

  // The official API searches songs only, so the artist is found through one
  // of theirs. Null when it has no answer; genius.com is asked then.
  function getArtistFromApi(name) {
    var wanted = foldName(name);
    if (!wanted) return Promise.resolve(null);
    return apiGet("search?q=" + encodeURIComponent(name)).then(function (response) {
      if (!response) return null;
      var id = null;
      songResults([response]).forEach(function (result) {
        var credited = [result.primary_artist].concat(result.primary_artists || [], result.featured_artists || []);
        credited.forEach(function (artist) {
          if (id || !artist || !artist.id) return;
          if (foldName(artist.name) === wanted || baseName(artist.name) === wanted) id = artist.id;
        });
      });
      if (!id) return null;
      return apiGet("artists/" + id + "?text_format=plain,html").then(function (artistResponse) {
        var artist = artistResponse && artistResponse.artist;
        if (!artist) return null;
        var plain = plainDescription(artist);
        // Found, with nothing written about them: genius.com has the same.
        if (!plain) return { status: "not_found" };
        return {
          status: "ok",
          value: {
            summary: plain,
            full: artist.description.html || undefined,
            _meta: { url: artist.url, providerName: "Genius" },
          },
        };
      });
    });
  }

  function searchArtist(name) {
    var query = encodeURIComponent(name);
    return geniusFetch(BASE_SEARCH + query).then(function (data) {
      var sections = (data && data.response && data.response.sections) || [];
      for (var s = 0; s < sections.length; s++) {
        var hits = sections[s].hits || [];
        for (var h = 0; h < hits.length; h++) {
          var hit = hits[h];
          if (hit.type !== "artist") continue;
          var result = hit.result;
          if (!result || !result.id) continue;
          var url = result.url || ("https://genius.com/artists/" + result.id);
          return { id: result.id, url: url };
        }
      }
      return null;
    });
  }

  function searchAlbum(artist, title) {
    var query = encodeURIComponent(title + " " + artist);
    return geniusFetch(BASE_SEARCH + query).then(function (data) {
      var sections = (data && data.response && data.response.sections) || [];
      for (var s = 0; s < sections.length; s++) {
        var hits = sections[s].hits || [];
        for (var h = 0; h < hits.length; h++) {
          var hit = hits[h];
          if (hit.type !== "album") continue;
          var result = hit.result;
          if (!result || !result.id) continue;
          var url = result.url || ("https://genius.com/albums/" + result.id);
          return { id: result.id, url: url };
        }
      }
      return null;
    });
  }

  // --- Text normalisation (API fragments use "\n " and smart quotes;
  //     scraped lyrics use "\n" and straight quotes) ---

  function normalizeForMatch(s) {
    return s
      .replace(/\n\s+/g, "\n")
      .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F]/g, '"');
  }

  // --- Data fetchers ---

  function getReferents(songId) {
    var query = "referents?song_id=" + songId + "&per_page=50&text_format=plain";
    return apiGet(query).then(function (response) {
      if (response) return response.referents || [];
      return geniusFetch("https://genius.com/api/" + query).then(function (data) {
        return (data && data.response && data.response.referents) || [];
      });
    });
  }

  function getSongExplanation(songId, songUrl) {
    var lyricsP = scrapeLyrics(songUrl).catch(function () { return null; });
    return Promise.all([getReferents(songId), lyricsP]).then(function (results) {
      var referents = results[0];
      var lyricsText = results[1];
      var annotations = [];
      for (var r = 0; r < referents.length; r++) {
        var ref = referents[r];
        var fragment = ref.fragment || "";
        if (!fragment || (fragment.charAt(0) === "[" && fragment.charAt(fragment.length - 1) === "]")) {
          continue;
        }
        fragment = normalizeForMatch(fragment);
        var anns = ref.annotations || [];
        for (var a = 0; a < anns.length; a++) {
          var body = anns[a].body;
          var plain = body && body.plain;
          if (plain) {
            annotations.push({ fragment: fragment, explanation: plain });
          }
        }
      }

      // Only keep annotations whose fragment actually appears in the lyrics
      if (lyricsText) {
        var lyricsNorm = normalizeForMatch(lyricsText).toLowerCase();
        annotations = annotations.filter(function (ann) {
          return lyricsNorm.indexOf(ann.fragment.toLowerCase()) !== -1;
        });
      }

      var result = {
        annotations: annotations,
        _meta: { url: songUrl, providerName: "Genius" },
      };
      if (lyricsText) result.lyrics = lyricsText;
      return result;
    });
  }

  function getArtistDescription(artistId, artistUrl) {
    return geniusFetch("https://genius.com/api/artists/" + artistId).then(function (data) {
      var artist = (data && data.response && data.response.artist) || {};
      var preview = artist.description_preview || undefined;
      if (preview === "?" || preview === "") preview = undefined;
      var desc = artist.description || {};
      var html = desc.html || undefined;
      if (html === "<p>?</p>" || html === "") html = undefined;
      var url = artist.url || artistUrl;

      if (!preview && !html) return null;

      return {
        summary: preview || "",
        full: html || undefined,
        _meta: { url: url, providerName: "Genius" },
      };
    });
  }

  function getAlbumDescription(albumId, albumUrl) {
    return geniusFetch("https://genius.com/api/albums/" + albumId).then(function (data) {
      var album = (data && data.response && data.response.album) || {};
      var preview = album.description_preview || undefined;
      if (preview === "?" || preview === "") preview = undefined;
      var desc = album.description || {};
      var html = desc.html || undefined;
      if (html === "<p>?</p>" || html === "") html = undefined;
      var url = album.url || albumUrl;

      if (!preview && !html) return null;

      return {
        summary: preview || "",
        full: html || undefined,
        _meta: { url: url, providerName: "Genius" },
      };
    });
  }

  // --- Lyrics scraping ---

  function decodeHtmlEntities(str) {
    return str
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&#x2019;/g, "\u2019");
  }

  // Remove every <div> that opens with a tag matching `openRe`, together with
  // everything inside it. The divs nest (Genius's lyrics header holds the
  // "<Title> Lyrics" line, the description preview and "Read More" in child
  // divs), so the closing tag is found by counting depth: a lazy match to the
  // first </div> left the rest of the header glued onto the lyrics.
  function removeDivs(html, openRe) {
    var out = "";
    var pos = 0;
    var tagRe = /<div\b[^>]*>|<\/div\s*>/gi;
    while (pos < html.length) {
      openRe.lastIndex = pos;
      var start = openRe.exec(html);
      if (!start) break;
      out += html.slice(pos, start.index);
      var depth = 1;
      tagRe.lastIndex = start.index + start[0].length;
      var tag;
      var end = html.length;
      while ((tag = tagRe.exec(html)) !== null) {
        depth += tag[0].charAt(1) === "/" ? -1 : 1;
        if (depth === 0) { end = tag.index + tag[0].length; break; }
      }
      pos = end;
    }
    return out + html.slice(pos);
  }

  var EXCLUDED_DIV = /<div\b[^>]*(?:data-exclude-from-selection="true"|class="[^"]*LyricsHeader)[^>]*>/gi;

  function scrapeLyrics(url) {
    return api.network.fetch(url).then(function (resp) {
      // A 404 is "no such page"; anything else is a failure worth reporting
      // (a blocked network used to read as "no lyrics").
      if (resp.status === 404) return null;
      if (resp.status !== 200) throw httpError(resp);
      return resp.text().then(function (html) {
        // Genius SSR renders lyrics in data-lyrics-container divs (one per verse)
        // Use lookahead to stop at next container, footer, or any non-lyrics section
        var pattern = /data-lyrics-container="true"[^>]*>([\s\S]*?)(?=<div[^>]*data-lyrics-container|<div[^>]*class="[^"]*(?:LyricsFooter|Lyrics__Footer|SongPageGrid|LyricsEditDesktop|RightSidebar)|<section|<footer|$)/g;
        var parts = [];
        var match;
        while ((match = pattern.exec(html)) !== null) {
          var block = match[1];
          // Remove elements excluded from selection (the lyrics header, contributors, translations, etc.)
          block = removeDivs(block, EXCLUDED_DIV);
          // Convert <br> to newlines
          block = block.replace(/<br\s*\/?>/gi, "\n");
          // Strip remaining HTML tags
          block = block.replace(/<[^>]+>/g, "");
          // Decode HTML entities
          block = decodeHtmlEntities(block);
          block = block.trim();
          if (!block) continue;
          parts.push(block);
        }
        if (parts.length === 0) return null;
        return parts.join("\n\n");
      });
    });
  }

  // --- Assistant tool (api.assistant) ---
  // Free-text Genius search — the info types above are exact entity matches;
  // this is for a model chasing "the song that goes ..." or an ambiguous
  // title. Guarded: older hosts have no api.assistant namespace.

  if (api.assistant) {
    api.assistant.onTool("search_genius", function (args) {
      var query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) return Promise.reject(new Error('"query" (string) is required'));
      var limit = Math.min(10, Math.max(1, parseInt(args.limit, 10) || 5));
      return searchSongHits(query).then(function (results) {
        var out = [];
        var seen = {};
        results.forEach(function (r) {
          // Genius lists a song under both "Top result" and "Songs".
          var key = r.url || r.id;
          if (out.length >= limit || (key != null && seen[key])) return;
          if (key != null) seen[key] = true;
          out.push({ title: r.title, artist: r.artist_names || null, url: r.url || null });
        });
        return { matches: out };
      });
    });
  }

  // --- onFetch handlers ---

  api.informationTypes.onFetch("song_bio", function (entity) {
    if (entity.kind !== "track") return Promise.resolve({ status: "not_found" });
    var artistName = entity.artistName || "";
    if (!artistName) return Promise.resolve({ status: "not_found" });
    return searchSong(artistName, entity.name).then(function (found) {
      if (!found) return { status: "not_found" };
      return getSongAbout(found).then(function (about) {
        if (!about) return { status: "not_found" };
        return { status: "ok", value: { summary: about.text, _meta: { url: about.url, providerName: "Genius" } } };
      });
    }).catch(errorResult);
  });

  api.informationTypes.onFetch("song_meaning", function (entity) {
    if (entity.kind !== "track") return Promise.resolve({ status: "not_found" });
    var artistName = entity.artistName || "";
    if (!artistName) return Promise.resolve({ status: "not_found" });
    return searchSong(artistName, entity.name).then(function (found) {
      if (!found) return { status: "not_found" };
      return getSongExplanation(found.id, found.url).then(function (result) {
        if (result.annotations.length === 0 && !result.lyrics) return { status: "not_found" };
        return { status: "ok", value: result };
      });
    }).catch(errorResult);
  });

  api.informationTypes.onFetch("artist_bio", function (entity) {
    if (entity.kind !== "artist") return Promise.resolve({ status: "not_found" });
    return getArtistFromApi(entity.name).then(function (answer) {
      if (answer) return answer;
      return searchArtist(entity.name).then(function (found) {
        if (!found) return { status: "not_found" };
        return getArtistDescription(found.id, found.url).then(function (result) {
          if (!result) return { status: "not_found" };
          return { status: "ok", value: result };
        });
      });
    }).catch(errorResult);
  });

  api.informationTypes.onFetch("album_wiki", function (entity) {
    if (entity.kind !== "album") return Promise.resolve({ status: "not_found" });
    var artistName = entity.artistName || "";
    if (!artistName) return Promise.resolve({ status: "not_found" });
    return searchAlbum(artistName, entity.name).then(function (found) {
      if (!found) return { status: "not_found" };
      return getAlbumDescription(found.id, found.url).then(function (result) {
        if (!result) return { status: "not_found" };
        return { status: "ok", value: result };
      });
    }).catch(errorResult);
  });

  api.informationTypes.onFetch("lyrics", function (entity) {
    if (entity.kind !== "track") return Promise.resolve({ status: "not_found" });
    var artistName = entity.artistName || "";
    if (!entity.name || !artistName) return Promise.resolve({ status: "not_found" });
    return searchSong(artistName, entity.name).then(function (found) {
      if (!found) return { status: "not_found" };
      return scrapeLyrics(found.url).then(function (text) {
        if (!text) return { status: "not_found" };
        return { status: "ok", value: { text: text, kind: "plain", _meta: { url: found.url, providerName: "Genius" } } };
      });
    }).catch(errorResult);
  });
}

return { activate: activate };
