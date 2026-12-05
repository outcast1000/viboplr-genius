// Lyrics scraping and search de-duplication, against the page shapes Genius
// actually serves.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadPlugin } = require("./harness/sandbox.js");
const { makeMockApi } = require("./harness/mock-api.js");

function response(body, text) {
  return Promise.resolve({
    status: 200,
    headers: {},
    json: function () { return Promise.resolve(body || {}); },
    text: function () { return Promise.resolve(text || ""); },
  });
}

const SONG_URL = "https://genius.com/Joy-division-love-will-tear-us-apart-lyrics";
const SEARCH = { response: { sections: [{ hits: [{ type: "song", result: {
  id: 1, url: SONG_URL, title: "Love Will Tear Us Apart", artist_names: "Joy Division",
} }] }] } };

function pageFetch(html) {
  return function (url) {
    if (/api\/search/.test(url)) return response(SEARCH);
    return response({}, html);
  };
}

const TRACK = { kind: "track", name: "Love Will Tear Us Apart", artistName: "Joy Division" };

// The lyrics header as Genius renders it: nested divs inside the excluded block.
const HEADER =
  '<div data-exclude-from-selection="true" class="LyricsHeader__Container-sc-1">' +
    '<div class="LyricsHeader__Title"><h2>Love Will Tear Us Apart Lyrics</h2></div>' +
    '<div class="SongBioPreview__Wrapper"><div class="SongBioPreview__Text">' +
      'The lyrics ostensibly reflect the problems in Ian Curtis&#x27;s marriage…' +
    '</div><span>Read More</span></div>' +
  '</div>';

test("the nested lyrics header is removed whole, not up to its first </div>", async () => {
  const html = '<html><body><div data-lyrics-container="true" class="Lyrics__Container">' +
    HEADER + '[Verse 1]<br>When routine bites hard<br>And ambitions are low</div>' +
    '<div data-lyrics-container="true">[Chorus]<br>Then love, love will tear us apart again</div>' +
    '<footer></footer></body></html>';
  const plugin = loadPlugin();
  const api = makeMockApi({ fetch: pageFetch(html) });
  plugin.activate(api);
  const res = await api.infoHandlers.lyrics(TRACK);
  assert.equal(res.status, "ok");
  assert.equal(res.value.text,
    "[Verse 1]\nWhen routine bites hard\nAnd ambitions are low\n\n" +
    "[Chorus]\nThen love, love will tear us apart again");
});

test("a header with only the title line is removed too", async () => {
  const html = '<div data-lyrics-container="true">' +
    '<div class="LyricsHeader__Container-sc-2"><div><h2>Transmission Lyrics</h2></div></div>' +
    '[Intro]<br>Radio, live transmission</div><footer></footer>';
  const plugin = loadPlugin();
  const api = makeMockApi({ fetch: pageFetch(html) });
  plugin.activate(api);
  const res = await api.infoHandlers.lyrics(TRACK);
  assert.equal(res.value.text, "[Intro]\nRadio, live transmission");
});

test("search_genius lists a song once even when Genius returns it in two sections", async () => {
  const hit = { type: "song", result: { id: 7, url: "https://genius.com/Joy-division-transmission-lyrics",
    title: "Transmission", artist_names: "Joy Division" } };
  const other = { type: "song", result: { id: 8, url: "https://genius.com/x", title: "X", artist_names: "Y" } };
  const plugin = loadPlugin();
  const api = makeMockApi({ fetch: () => response({ response: { sections: [
    { type: "top_hit", hits: [hit] }, { type: "song", hits: [hit, other] },
  ] } }) });
  plugin.activate(api);
  const res = await api.toolHandlers.search_genius({ query: "Joy Division Transmission" });
  assert.deepEqual(res.matches.map((m) => m.title), ["Transmission", "X"]);
});
