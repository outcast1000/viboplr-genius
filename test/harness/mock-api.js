// Minimal mock of the host ViboplrPluginAPI surface used by the Genius plugin.
// Captures registered handlers so tests can assert wiring and invoke them.
function makeMockApi(overrides) {
  overrides = overrides || {};
  const infoHandlers = {};
  const fetchCalls = [];
  const toolHandlers = {};

  const api = {
    infoHandlers,
    toolHandlers,
    fetchCalls,
    assistant: {
      onTool: function (name, handler) {
        toolHandlers[name] = handler;
        return function () { delete toolHandlers[name]; };
      },
    },
    log: function () {},
    network: {
      fetch: function (url, init) {
        fetchCalls.push({ url: url, init: init });
        if (overrides.fetch) return overrides.fetch(url, init);
        // Default: a benign empty 200 JSON/text response.
        return Promise.resolve({
          status: 200,
          json: function () { return Promise.resolve({ response: { sections: [] } }); },
          text: function () { return Promise.resolve(""); },
        });
      },
    },
    informationTypes: {
      onFetch: function (id, handler) {
        infoHandlers[id] = handler;
        return function () { delete infoHandlers[id]; };
      },
    },
  };
  return api;
}

module.exports = { makeMockApi };
