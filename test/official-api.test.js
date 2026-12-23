// The official API (api.genius.com) with Vibo's shared token, the fall back to
// genius.com, and picking the right song.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadPlugin } = require("./harness/sandbox.js");
const { makeMockApi } = require("./harness/mock-api.js");

const TRACK = { kind: "track", name: "Creep", artistName: "Radiohead" };
const BLOCKED = { status: 403, headers: { "cf-mitigated": "challenge" } };

function song(id, title, artist) {
  return { type: "song", result: {
    id: id, title: title, artist_names: artist, url: "https://genius.com/song-" + id,
    primary_artist: { id: id * 100, name: artist },
  } };
}

// `routes`: [pattern, {status, body}] — the first match answers.
function start(routes, token) {
  const api = makeMockApi({ fetch: (url) => {
    const route = routes.find(([pattern]) => pattern.test(url));
    const answer = route ? route[1] : { status: 404 };
    return Promise.resolve({
      status: answer.status || 200,
      headers: answer.headers || {},
      json: () => Promise.resolve({ response: answer.body || {} }),
      text: () => Promise.resolve(answer.text || ""),
    });
  } });
  api.env = { get: () => (token instanceof Error ? Promise.reject(token) : Promise.resolve(token)) };
  loadPlugin().activate(api);
  api.urls = () => api.fetchCalls.map((c) => c.url);
  return api;
}

const API_SEARCH = [/api\.genius\.com\/search/, { body: { hits: [
  song(1, "Karma Police", "Radiohead"), song(2, "Creep (Cover)", "Someone"), song(3, "Creep", "Radiohead"),
] } }];
const API_SONG = [/api\.genius\.com\/songs\/3/, { body: { song: { url: "u", description: { plain: "About Creep" } } } }];
const SITE_BLOCKED = [/\/\/genius\.com/, BLOCKED];

test("with a token everything but lyrics and albums works while genius.com is blocked", async () => {
  const api = start([API_SEARCH, API_SONG,
    [/api\.genius\.com\/referents/, { body: { referents: [
      { fragment: "I'm a creep", annotations: [{ body: { plain: "He is." } }] },
    ] } }],
    [/api\.genius\.com\/artists\/300/, { body: { artist: { url: "a", description: { plain: "A band", html: "<p>A band</p>" } } } }],
    SITE_BLOCKED], "tok");
  const bio = await api.infoHandlers.song_bio(TRACK);
  assert.equal(bio.value.summary, "About Creep");
  const meaning = await api.infoHandlers.song_meaning(TRACK);
  assert.deepEqual(meaning.value.annotations, [{ fragment: "I'm a creep", explanation: "He is." }]);
  assert.equal(meaning.value.lyrics, undefined);
  const lyrics = await api.infoHandlers.lyrics(TRACK);
  assert.match(lyrics.message, /Cloudflare/);
  assert.equal(api.urls().filter((u) => /search/.test(u)).length, 1, "one search for all three");
  const artist = await api.infoHandlers.artist_bio({ kind: "artist", name: "Someone" });
  assert.equal(artist.status, "error", "artist 200 isn't served by the API and the site is blocked");
});

test("an artist is found through one of their songs", async () => {
  const api = start([[/api\.genius\.com\/search/, { body: { hits: [
    song(1, "White Rabbit", "Jefferson Airplane"), song(2, "La femme d'argent", "Air"),
  ] } }], [/api\.genius\.com\/artists\/200/, { body: { artist: { url: "a", description: { plain: "French duo" } } } }]], "tok");
  const res = await api.infoHandlers.artist_bio({ kind: "artist", name: "Air" });
  assert.equal(res.value.summary, "French duo");
});

test("the token goes only to api.genius.com, in a header", async () => {
  const api = start([API_SEARCH, SITE_BLOCKED], "tok");
  await api.infoHandlers.song_meaning(TRACK);
  for (const call of api.fetchCalls) {
    assert.ok(!call.url.includes("tok"));
    const sent = !!(call.init && call.init.headers && call.init.headers.Authorization);
    assert.equal(sent, call.url.startsWith("https://api.genius.com/"), call.url);
  }
});

const SITE = [
  [/\/\/genius\.com\/api\/search/, { body: { sections: [{ hits: [song(3, "Creep", "Radiohead")] }] } }],
  [/\/\/genius\.com\/api\/songs\/3/, { body: { song: { description_preview: "From the site" } } }],
];

test("no token, or a Vibo that doesn't know the variable, uses genius.com only", async () => {
  for (const token of [null, new Error("Environment variable not allowed")]) {
    const api = start(SITE, token);
    const res = await api.infoHandlers.song_bio(TRACK);
    assert.equal(res.value.summary, "From the site");
    assert.ok(api.urls().every((u) => !u.includes("api.genius.com")));
  }
});

test("a revoked token or a spent daily limit falls back and isn't asked again", async () => {
  for (const status of [401, 429]) {
    const api = start([[/api\.genius\.com/, { status }], ...SITE], "tok");
    const res = await api.infoHandlers.song_bio(TRACK);
    assert.equal(res.value.summary, "From the site");
    assert.equal(api.urls().filter((u) => u.includes("api.genius.com")).length, 1, String(status));
  }
});

test("a title with an edition suffix is searched again without it", async () => {
  const api = start([
    [/search\?q=Hey%20Jude%20The/, { body: { hits: [song(3, "Hey Jude", "The Beatles")] } }],
    [/api\.genius\.com\/search/, { body: { hits: [] } }],
    [/api\.genius\.com\/songs\/3/, { body: { song: { description: { plain: "For Julian" } } } }],
  ], "tok");
  const res = await api.infoHandlers.song_bio({ kind: "track", name: "Hey Jude - Remastered 2015", artistName: "The Beatles" });
  assert.equal(res.value.summary, "For Julian");
});

async function pick(hits, name, artistName) {
  const api = start([[/api\.genius\.com\/search/, { body: { hits } }],
    [/api\.genius\.com\/songs/, { body: { song: { description: { plain: "x" } } } }]], "tok");
  await api.infoHandlers.song_bio({ kind: "track", name, artistName });
  const url = api.urls().find((u) => /\/songs\//.test(u));
  return url ? Number(/songs\/(\d+)/.exec(url)[1]) : null;
}

test("the title decides which of the artist's songs is used", async () => {
  assert.equal(await pick([song(1, "Creep (Acoustic)", "Radiohead"), song(2, "Creep", "Radiohead")], "Creep", "Radiohead"), 2);
  assert.equal(await pick([song(1, "Karma Police", "Radiohead")], "Creep", "Radiohead"), null);
  assert.equal(await pick([song(1, "Hey Jude", "The Beatles")], "Hey Jude - Remastered 2015", "Beatles"), 1);
  assert.equal(await pick([song(1, "Jóga", "Björk")], "Joga", "Bjork"), 1);
  assert.equal(await pick([song(1, "Don’t Stop", "Fleetwood Mac")], "Dont Stop", "Fleetwood Mac"), 1);
  assert.equal(await pick([song(1, "Shine On (Part 2)", "X")], "Shine On (Part 1)", "X"), null);
  assert.equal(await pick([song(1, "夜に駆ける", "YOASOBI")], "夜に駆ける", "YOASOBI"), 1);
});
