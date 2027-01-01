const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildSpotifyAuthorizationUrl,
  buildSpotifyContentPlaybackRequest,
  getSpotifyPlaybackError,
  hasAdbReverse,
  getProcessEndSafety,
  isSpotifyAction,
  isValidSpotifyContentUri,
  isValidSpotifyPlaylistUri,
  isValidSpotifyTrackUri,
  mapSpotifyPlaylistItems,
  parseAuthorizedDevices,
  selectSpotifyComputerDevice,
  validateTrayShutdownRequest,
  validateActionRequest,
} = require("./companion");

const windowsDirectory = "C:\\Windows";

function makeProcess(overrides = {}) {
  return {
    id: 40000,
    name: "LinkDeckTestApp",
    path: "C:\\Program Files\\LinkDeckTestApp\\test.exe",
    startTimeTicks: "639014400000000000",
    isCurrentSession: true,
    ...overrides,
  };
}

test("allows a listed user process outside the Windows directory", () => {
  assert.deepEqual(getProcessEndSafety(makeProcess(), windowsDirectory), {
    canEnd: true,
    reason: "",
  });
});

test("protects processes running from the Windows directory", () => {
  assert.equal(
    getProcessEndSafety(
      makeProcess({ path: "C:\\Windows\\System32\\example.exe" }),
      windowsDirectory,
    ).canEnd,
    false,
  );
});

test("does not mistake similarly named directories for Windows itself", () => {
  assert.equal(
    getProcessEndSafety(makeProcess({ path: "C:\\Windows.old\\example.exe" }), windowsDirectory)
      .canEnd,
    true,
  );
});

test("protects system process names regardless of case", () => {
  for (const name of ["System", "LSASS", "svchost", "explorer", "node"]) {
    assert.equal(getProcessEndSafety(makeProcess({ name }), windowsDirectory).canEnd, false);
  }
});

test("protects processes outside the interactive user session", () => {
  assert.equal(
    getProcessEndSafety(makeProcess({ isCurrentSession: false }), windowsDirectory).canEnd,
    false,
  );
});

test("protects processes whose identity cannot be verified", () => {
  assert.equal(
    getProcessEndSafety(makeProcess({ startTimeTicks: "" }), windowsDirectory).canEnd,
    false,
  );
  assert.equal(getProcessEndSafety(makeProcess({ path: "" }), windowsDirectory).canEnd, false);
});

test("allows only the supported Spotify playback actions", () => {
  for (const action of [
    "play",
    "pause",
    "toggle",
    "next",
    "previous",
    "shuffle",
    "smart-shuffle",
    "repeat",
  ]) {
    assert.equal(isSpotifyAction(action), true);
  }
});

test("rejects unexpected Spotify commands", () => {
  for (const action of ["stop-process", "launch", "playlist", "", null]) {
    assert.equal(isSpotifyAction(action), false);
  }
});

test("builds a Spotify PKCE authorization URL with the configured redirect", () => {
  const clientId = "a".repeat(32);
  const authorizationUrl = new URL(
    buildSpotifyAuthorizationUrl(
      clientId,
      "test-state",
      "a".repeat(43),
    ),
  );
  assert.equal(authorizationUrl.origin, "https://accounts.spotify.com");
  assert.equal(authorizationUrl.searchParams.get("client_id"), clientId);
  assert.equal(
    authorizationUrl.searchParams.get("redirect_uri"),
    "http://127.0.0.1:8765/spotify/callback",
  );
  assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorizationUrl.searchParams.get("state"), "test-state");
  const scopes = authorizationUrl.searchParams.get("scope").split(" ");
  assert.ok(scopes.includes("user-library-read"));
  assert.equal(scopes.includes("user-read-playback-state"), true);
  assert.ok(scopes.includes("user-modify-playback-state"));
});

test("explains Spotify track-playback authorization and device failures", () => {
  assert.match(
    getSpotifyPlaybackError({ code: "spotify_auth_required" }),
    /Reconnect Spotify/,
  );
  assert.match(getSpotifyPlaybackError({ status: 403 }), /Premium may be required/);
  assert.match(getSpotifyPlaybackError({ status: 404 }), /active playback device/);
  assert.match(
    getSpotifyPlaybackError({ status: 404, code: "spotify_pc_device_not_found" }),
    /available as a playback device/,
  );
});

test("plays a selected Spotify playlist as a context and a track by URI", () => {
  const playlistUri = "spotify:playlist:0123456789abcdefghijkL";
  const trackUri = "spotify:track:0123456789abcdefghijkL";
  assert.deepEqual(buildSpotifyContentPlaybackRequest(playlistUri), {
    context_uri: playlistUri,
  });
  assert.deepEqual(buildSpotifyContentPlaybackRequest(trackUri), {
    uris: [trackUri],
  });
  assert.equal(buildSpotifyContentPlaybackRequest("spotify:album:0123456789abcdefghijkL"), null);
});

test("starts a playlist track at its URI and keeps the playlist context", () => {
  const playlistUri = "spotify:playlist:0123456789abcdefghijkL";
  const trackUri = "spotify:track:0123456789abcdefghijkL";
  assert.deepEqual(buildSpotifyContentPlaybackRequest(trackUri, playlistUri), {
    context_uri: playlistUri,
    offset: { uri: trackUri },
  });
});

test("targets an available Spotify computer device, not a phone", () => {
  const devices = [
    { id: "phone", name: "Phone", type: "Smartphone", is_active: true },
    { id: "other-pc", name: "Other PC", type: "Computer", is_active: false },
    { id: "this-pc", name: "Kero-laptop96", type: "Computer", is_active: false },
  ];
  assert.equal(selectSpotifyComputerDevice(devices, "Kero-laptop96").id, "this-pc");
  assert.equal(
    selectSpotifyComputerDevice(
      [{ id: "restricted", name: "PC", type: "Computer", is_restricted: true }],
      "PC",
    ),
    null,
  );
  assert.equal(selectSpotifyComputerDevice([devices[0]], "Kero-laptop96"), null);
});

test("treats only online authorized ADB devices as connected", () => {
  assert.deepEqual(
    parseAuthorizedDevices(
      [
        "List of devices attached",
        "R95R505VA3Z device product:a tablet",
        "offline-phone offline",
        "unapproved unauthorized",
        "",
      ].join("\n"),
    ),
    ["R95R505VA3Z"],
  );
});

test("detects the exact USB reverse port mapping", () => {
  assert.equal(hasAdbReverse("UsbFfs tcp:8765 tcp:8765"), true);
  assert.equal(hasAdbReverse("UsbFfs tcp:8765 tcp:9000"), false);
  assert.equal(hasAdbReverse("UsbFfs tcp:9000 tcp:9000"), false);
});

test("accepts only Spotify playlist URIs", () => {
  assert.equal(isValidSpotifyPlaylistUri("spotify:playlist:0123456789abcdefghijkL"), true);
  assert.equal(isValidSpotifyPlaylistUri("spotify:track:0123456789abcdefghijkL"), false);
  assert.equal(isValidSpotifyPlaylistUri("https://example.com/playlist"), false);
  assert.equal(isValidSpotifyTrackUri("spotify:track:0123456789abcdefghijkL"), true);
  assert.equal(isValidSpotifyTrackUri("spotify:playlist:0123456789abcdefghijkL"), false);
  assert.equal(isValidSpotifyContentUri("spotify:track:0123456789abcdefghijkL"), true);
  assert.equal(isValidSpotifyContentUri("spotify:album:0123456789abcdefghijkL"), false);
});

test("maps Spotify playlist items while skipping removed and non-track entries", () => {
  assert.deepEqual(
    mapSpotifyPlaylistItems([
      {
        item: {
          type: "track",
          name: "Test song",
          artists: [{ name: "Artist One" }, { name: "Artist Two" }],
          duration_ms: 123000,
          uri: "spotify:track:0123456789abcdefghijkL",
        },
      },
      {
        track: {
          type: "track",
          name: "Saved song",
          artists: [{ name: "Saved artist" }],
          duration_ms: 87000,
          uri: "spotify:track:0123456789abcdefghijkL",
        },
      },
      { track: { type: "episode", name: "Podcast" } },
      { item: null },
      null,
    ]),
    [
      {
        name: "Test song",
        artist: "Artist One, Artist Two",
        primaryArtist: "Artist One",
        durationMs: 123000,
        uri: "spotify:track:0123456789abcdefghijkL",
      },
      {
        name: "Saved song",
        artist: "Saved artist",
        primaryArtist: "Saved artist",
        durationMs: 87000,
        uri: "spotify:track:0123456789abcdefghijkL",
      },
    ],
  );
});

test("requires JSON and rejects actions initiated by another website", () => {
  assert.deepEqual(
    validateActionRequest({ headers: { "content-type": "text/plain" } }),
    { status: 415, error: "JSON requests are required." },
  );
  assert.deepEqual(
    validateActionRequest({
      headers: { "content-type": "application/json", origin: "https://example.com" },
    }),
    { status: 403, error: "Requests from other websites are not allowed." },
  );
  assert.equal(
    validateActionRequest({
      headers: { "content-type": "application/json", origin: "null" },
    }),
    null,
  );
});

test("requires the tray token to shut down the companion", () => {
  const previousToken = process.env.LINKDECK_SHUTDOWN_TOKEN;
  const token = "a".repeat(64);
  process.env.LINKDECK_SHUTDOWN_TOKEN = token;
  try {
    assert.equal(
      validateTrayShutdownRequest({
        headers: { "x-linkdeck-shutdown-token": token },
      }),
      true,
    );
    assert.equal(
      validateTrayShutdownRequest({
        headers: { "x-linkdeck-shutdown-token": "b".repeat(64) },
      }),
      false,
    );
    assert.equal(validateTrayShutdownRequest({ headers: {} }), false);
  } finally {
    if (previousToken === undefined) {
      delete process.env.LINKDECK_SHUTDOWN_TOKEN;
    } else {
      process.env.LINKDECK_SHUTDOWN_TOKEN = previousToken;
    }
  }
});
