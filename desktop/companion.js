const http = require("node:http");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const fs = require("node:fs");

const port = 8765;
const host = "127.0.0.1";
const protectedProcessNames = new Set([
  "cmd",
  "conhost",
  "csrss",
  "dwm",
  "explorer",
  "fontdrvhost",
  "lsass",
  "node",
  "powershell",
  "pwsh",
  "registry",
  "services",
  "smss",
  "system",
  "svchost",
  "wininit",
  "winlogon",
]);
const spotifyActions = new Set([
  "next",
  "pause",
  "play",
  "previous",
  "repeat",
  "shuffle",
  "smart-shuffle",
  "toggle",
]);
const spotifyRedirectUri = `http://${host}:${port}/spotify/callback`;
const spotifyScopes = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-library-read",
  "user-read-playback-state",
  "user-modify-playback-state",
];
const companionProcessIds = new Set([process.pid, process.ppid]);
const spotifyTokenFile = path.join(
  process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
  "LinkDeck",
  "spotify-refresh-token.txt",
);
const spotifyPlaylistCache = { expiresAt: 0, pages: new Map() };
const spotifyTrackCache = { expiresAt: 0, pages: new Map() };
let adbPath;
let pendingSpotifyAuthorization;
let spotifyRefreshToken;
let spotifyAccessToken;
let spotifyAccessTokenExpiresAt = 0;
let spotifyTokenRefresh;
let reversedDeviceSerial;

function getSpotifyClientId() {
  let clientId = process.env.SPOTIFY_CLIENT_ID;
  if (!clientId) {
    try {
      clientId = fs.readFileSync(path.join(__dirname, "spotify-client-id.txt"), "utf8").trim();
    } catch (error) {
      if (error.code === "ENOENT") {
        const missingClientId = new Error("Configure a Spotify Developer Client ID.");
        missingClientId.code = "spotify_client_id_missing";
        throw missingClientId;
      }
      throw error;
    }
  }

  if (!/^[\da-f]{32}$/i.test(clientId)) {
    const invalidClientId = new Error("The Spotify Developer Client ID is invalid.");
    invalidClientId.code = "spotify_client_id_invalid";
    throw invalidClientId;
  }
  return clientId;
}

function buildSpotifyAuthorizationUrl(clientId, state, verifier) {
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const authorizationUrl = new URL("https://accounts.spotify.com/authorize");
  authorizationUrl.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: spotifyRedirectUri,
    scope: spotifyScopes.join(" "),
    state,
    code_challenge_method: "S256",
    code_challenge: challenge,
  }).toString();
  return authorizationUrl.toString();
}

function isValidSpotifyPlaylistUri(uri) {
  return typeof uri === "string" && /^spotify:playlist:[\da-z]{22}$/i.test(uri);
}

function isValidSpotifyTrackUri(uri) {
  return typeof uri === "string" && /^spotify:track:[\da-z]{22}$/i.test(uri);
}

function isValidSpotifyContentUri(uri) {
  return isValidSpotifyPlaylistUri(uri) || isValidSpotifyTrackUri(uri);
}

function buildSpotifyContentPlaybackRequest(uri, contextUri) {
  if (isValidSpotifyTrackUri(uri)) {
    if (isValidSpotifyPlaylistUri(contextUri)) {
      return {
        context_uri: contextUri,
        offset: { uri },
      };
    }
    return { uris: [uri] };
  }
  if (isValidSpotifyPlaylistUri(uri)) {
    return { context_uri: uri };
  }
  return null;
}

function selectSpotifyComputerDevice(devices, computerName = os.hostname()) {
  const computers = (Array.isArray(devices) ? devices : []).filter(
    (device) =>
      device &&
      device.type === "Computer" &&
      device.is_restricted !== true &&
      typeof device.id === "string" &&
      device.id.length > 0,
  );
  const normalizedComputerName = computerName.toLocaleLowerCase();
  return (
    computers.find(
      (device) =>
        typeof device.name === "string" &&
        device.name.toLocaleLowerCase() === normalizedComputerName,
    ) ||
    computers.find((device) => device.is_active === true) ||
    (computers.length === 1 ? computers[0] : null)
  );
}

function mapSpotifyPlaylistItems(items) {
  if (!Array.isArray(items)) {
    return [];
  }
  return items
    .map((entry) => entry && (entry.item || entry.track))
    .filter((track) => track && track.type === "track" && typeof track.name === "string")
    .map((track) => {
      const artists = (track.artists || []).map((artist) => artist.name).filter(Boolean);
      return {
        name: track.name,
        artist: artists.join(", "),
        primaryArtist: artists[0] || "",
        durationMs: Number(track.duration_ms) || 0,
        uri: isValidSpotifyTrackUri(track.uri) ? track.uri : null,
      };
    });
}

function getProcessEndSafety(processInfo, windowsDirectory = process.env.SystemRoot) {
  if (companionProcessIds.has(Number(processInfo.id))) {
    return { canEnd: false, reason: "LinkDeck companion process" };
  }
  if (protectedProcessNames.has(String(processInfo.name).toLowerCase())) {
    return { canEnd: false, reason: "Protected Windows process" };
  }
  if (!processInfo.isCurrentSession) {
    return { canEnd: false, reason: "Not running in your Windows session" };
  }
  if (!processInfo.path || !processInfo.startTimeTicks) {
    return { canEnd: false, reason: "Windows or protected process" };
  }

  if (windowsDirectory) {
    const root = path.win32.resolve(windowsDirectory);
    const executablePath = path.win32.resolve(processInfo.path);
    const relativePath = path.win32.relative(root, executablePath);
    if (
      relativePath === "" ||
      (!relativePath.startsWith("..\\") &&
        relativePath !== ".." &&
        !path.win32.isAbsolute(relativePath))
    ) {
      return { canEnd: false, reason: "Windows system executable" };
    }
  }

  return { canEnd: true, reason: "" };
}

function findAdb() {
  const candidates = [
    process.env.ANDROID_PLATFORM_TOOLS &&
      path.join(process.env.ANDROID_PLATFORM_TOOLS, "adb.exe"),
    process.env.ANDROID_SDK_ROOT &&
      path.join(process.env.ANDROID_SDK_ROOT, "platform-tools", "adb.exe"),
    process.env.ANDROID_HOME &&
      path.join(process.env.ANDROID_HOME, "platform-tools", "adb.exe"),
    process.env.LOCALAPPDATA &&
      path.join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", "adb.exe"),
  ].filter(Boolean);

  const adbOnPath = process.env.PATH.split(path.delimiter)
    .map((directory) => path.join(directory, "adb.exe"))
    .find((candidate) => fs.existsSync(candidate));

  const match = [...candidates, adbOnPath].find(
    (candidate) => candidate && fs.existsSync(candidate),
  );
  if (!match) {
    throw new Error(
      "ADB was not found. Install Android SDK Platform Tools or set ANDROID_PLATFORM_TOOLS.",
    );
  }
  return match;
}

function authorizedDevices(adbPath) {
  const output = execFileSync(adbPath, ["devices"], {
    encoding: "utf8",
    timeout: 3000,
  });
  return parseAuthorizedDevices(output);
}

function parseAuthorizedDevices(output) {
  return output
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields.length > 1 && fields[1] === "device")
    .map((fields) => fields[0]);
}

function ensureAdbReverse(deviceSerial) {
  const activeForwards = execFileSync(
    adbPath,
    ["-s", deviceSerial, "reverse", "--list"],
    { encoding: "utf8", timeout: 3000 },
  );
  if (reversedDeviceSerial === deviceSerial && hasAdbReverse(activeForwards)) {
    return;
  }
  execFileSync(
    adbPath,
    ["-s", deviceSerial, "reverse", `tcp:${port}`, `tcp:${port}`],
    { stdio: "ignore", timeout: 3000 },
  );
  reversedDeviceSerial = deviceSerial;
}

function hasAdbReverse(output) {
  return output.split(/\r?\n/).some((line) => {
    const fields = line.trim().split(/\s+/);
    return fields[1] === `tcp:${port}` && fields[2] === `tcp:${port}`;
  });
}

function jsonResponse(response, status, value) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function listProcesses(response) {
  const command = [
    "$currentSession = (Get-Process -Id $PID -ErrorAction Stop).SessionId",
    "$processes = Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 40",
    "$result = foreach ($process in $processes) {",
    "  $processPath = ''; $startTimeTicks = ''; $session = -1",
    "  try { $processPath = $process.Path } catch { }",
    "  try { $startTimeTicks = $process.StartTime.ToUniversalTime().Ticks.ToString() } catch { }",
    "  try { $session = $process.SessionId } catch { }",
    "  [pscustomobject]@{",
    "    id = $process.Id; name = $process.ProcessName",
    "    memoryMB = [math]::Round($process.WorkingSet64 / 1MB, 0)",
    "    path = $processPath; startTimeTicks = $startTimeTicks",
    "    isCurrentSession = ($session -eq $currentSession)",
    "  }",
    "}",
    "$result | ConvertTo-Json -Compress",
  ].join("\r\n");

  execFile(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 },
    (error, stdout) => {
      if (error) {
        console.error(`Could not read Windows processes: ${error.message}`);
        jsonResponse(response, 500, { error: "Could not read processes on this PC." });
        return;
      }

      try {
        const parsed = JSON.parse(stdout.trim());
        const processes = (Array.isArray(parsed) ? parsed : [parsed]).map((process) => {
          const processInfo = {
            id: Number(process.id),
            name: String(process.name),
            memoryMB: Number(process.memoryMB),
            path: String(process.path || ""),
            startTimeTicks: String(process.startTimeTicks || ""),
            isCurrentSession: process.isCurrentSession === true,
          };
          return {
            ...processInfo,
            ...getProcessEndSafety(processInfo),
          };
        });
        jsonResponse(response, 200, { processes });
      } catch (parseError) {
        console.error(`Could not parse Windows process list: ${parseError.message}`);
        jsonResponse(response, 500, { error: "Could not read processes on this PC." });
      }
    },
  );
}

function getSpotifyScript() {
  return [
    "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'",
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime -ErrorAction Stop",
    "$managerType = [Type]::GetType('Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime', $true)",
    "$managerOperation = $managerType::RequestAsync()",
    "$asTaskMethod = [System.WindowsRuntimeSystemExtensions].GetMethods([Reflection.BindingFlags]'Public,Static') | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 } | Select-Object -First 1",
    "if (-not $asTaskMethod) { throw 'Windows media transport support is not available.' }",
    "$managerTask = $asTaskMethod.MakeGenericMethod($managerType).Invoke($null, @($managerOperation))",
    "$manager = $managerTask.GetAwaiter().GetResult()",
    "$spotifySessions = @($manager.GetSessions() | Where-Object { $_.SourceAppUserModelId -match 'spotify' })",
    "$session = $spotifySessions | Where-Object { $_.GetPlaybackInfo().PlaybackStatus.ToString() -eq 'Playing' } | Select-Object -First 1",
    "if (-not $session) { $session = $spotifySessions | Select-Object -First 1 }",
  ];
}

function validateActionRequest(request) {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    return { status: 415, error: "JSON requests are required." };
  }
  if (request.headers.origin && request.headers.origin !== "null") {
    return { status: 403, error: "Requests from other websites are not allowed." };
  }
  return null;
}

function validateTrayShutdownRequest(request) {
  const expectedToken = process.env.LINKDECK_SHUTDOWN_TOKEN;
  const providedToken = request.headers["x-linkdeck-shutdown-token"];
  if (typeof expectedToken !== "string" || typeof providedToken !== "string") {
    return false;
  }
  const expected = Buffer.from(expectedToken);
  const provided = Buffer.from(providedToken);
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

function getSpotifyPlaybackError(error) {
  if (error.code === "spotify_auth_required") {
    return "Reconnect Spotify in LinkDeck to authorize playback.";
  }
  if (error.status === 403) {
    return "Reconnect Spotify in LinkDeck to grant playback permission. Spotify Premium may be required.";
  }
  if (error.status === 404) {
    if (error.code === "spotify_pc_device_not_found") {
      return "Open Spotify on the PC and make sure it is available as a playback device.";
    }
    return "Spotify has no active playback device. Open Spotify on the PC and try again.";
  }
  return "Spotify couldn't start playback. Check the PC internet connection and try again.";
}

function getStoredSpotifyRefreshToken() {
  if (spotifyRefreshToken !== undefined) {
    return spotifyRefreshToken;
  }
  if (!fs.existsSync(spotifyTokenFile)) {
    spotifyRefreshToken = null;
    return spotifyRefreshToken;
  }

  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$encrypted = Get-Content -LiteralPath $env:LINKDECK_TOKEN_FILE -Raw",
    "$secure = ConvertTo-SecureString -String $encrypted",
    "$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)",
    "try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }",
    "finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }",
  ].join("\r\n");
  spotifyRefreshToken = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      env: { ...process.env, LINKDECK_TOKEN_FILE: spotifyTokenFile },
      windowsHide: true,
      encoding: "utf8",
      timeout: 10000,
    },
  ).trim();
  if (!spotifyRefreshToken) {
    throw new Error("The stored Spotify authorization could not be read.");
  }
  return spotifyRefreshToken;
}

function storeSpotifyRefreshToken(refreshToken) {
  fs.mkdirSync(path.dirname(spotifyTokenFile), { recursive: true });
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$secure = ConvertTo-SecureString -String $env:LINKDECK_REFRESH_TOKEN -AsPlainText -Force",
    "$encrypted = ConvertFrom-SecureString -SecureString $secure",
    "[IO.File]::WriteAllText($env:LINKDECK_TOKEN_FILE, $encrypted)",
  ].join("; ");
  execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      env: {
        ...process.env,
        LINKDECK_REFRESH_TOKEN: refreshToken,
        LINKDECK_TOKEN_FILE: spotifyTokenFile,
      },
      windowsHide: true,
      timeout: 10000,
    },
  );
  spotifyRefreshToken = refreshToken;
}

function clearSpotifyAuthorization() {
  spotifyRefreshToken = null;
  spotifyAccessToken = null;
  spotifyAccessTokenExpiresAt = 0;
  spotifyPlaylistCache.pages.clear();
  spotifyPlaylistCache.expiresAt = 0;
  spotifyTrackCache.pages.clear();
  spotifyTrackCache.expiresAt = 0;
  if (fs.existsSync(spotifyTokenFile)) {
    fs.unlinkSync(spotifyTokenFile);
  }
}

async function exchangeSpotifyAuthorizationCode(code, verifier) {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: getSpotifyClientId(),
      grant_type: "authorization_code",
      code,
      redirect_uri: spotifyRedirectUri,
      code_verifier: verifier,
    }),
  });
  const result = await response.json();
  if (!response.ok || typeof result.access_token !== "string") {
    throw new Error("Spotify rejected the authorization. Check the Client ID and redirect URI.");
  }
  return result;
}

async function refreshSpotifyAccessToken() {
  const refreshToken = getStoredSpotifyRefreshToken();
  if (!refreshToken) {
    const notConnected = new Error("Connect your Spotify account first.");
    notConnected.code = "spotify_auth_required";
    throw notConnected;
  }

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: getSpotifyClientId(),
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });
  const result = await response.json();
  if (!response.ok || typeof result.access_token !== "string") {
    if (response.status === 400 || response.status === 401) {
      clearSpotifyAuthorization();
      const reconnect = new Error("Spotify authorization expired. Connect your account again.");
      reconnect.code = "spotify_auth_required";
      throw reconnect;
    }
    throw new Error("Spotify could not refresh its authorization.");
  }

  if (typeof result.refresh_token === "string" && result.refresh_token !== refreshToken) {
    storeSpotifyRefreshToken(result.refresh_token);
  }
  spotifyAccessToken = result.access_token;
  spotifyAccessTokenExpiresAt = Date.now() + Number(result.expires_in || 3600) * 1000;
  return spotifyAccessToken;
}

async function getSpotifyAccessToken() {
  if (spotifyAccessToken && Date.now() < spotifyAccessTokenExpiresAt - 60000) {
    return spotifyAccessToken;
  }
  if (!spotifyTokenRefresh) {
    spotifyTokenRefresh = refreshSpotifyAccessToken().finally(() => {
      spotifyTokenRefresh = null;
    });
  }
  return spotifyTokenRefresh;
}

async function spotifyApiRequest(method, resource, body) {
  const send = async (token) => fetch(`https://api.spotify.com/v1${resource}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const sendWithRetry = async (token) => {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await send(token);
        if (![502, 503, 504].includes(response.status) || attempt === 2) {
          return response;
        }
      } catch (error) {
        lastError = error;
        if (attempt === 2) {
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
    throw lastError;
  };

  let token = await getSpotifyAccessToken();
  let response = await sendWithRetry(token);
  if (response.status === 401) {
    spotifyAccessToken = null;
    spotifyAccessTokenExpiresAt = 0;
    token = await getSpotifyAccessToken();
    response = await sendWithRetry(token);
  }
  if (response.status === 204) {
    return null;
  }

  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error?.message || "Spotify rejected the request.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function startSpotifyAuthorization(response) {
  try {
    const state = crypto.randomBytes(32).toString("base64url");
    const verifier = crypto.randomBytes(32).toString("base64url");
    const clientId = getSpotifyClientId();
    pendingSpotifyAuthorization = { state, verifier, createdAt: Date.now() };
    jsonResponse(response, 200, {
      authorizationUrl: buildSpotifyAuthorizationUrl(clientId, state, verifier),
    });
  } catch (error) {
    console.error(`Could not start Spotify sign-in: ${error.message}`);
    jsonResponse(response, 503, {
      error: "Spotify sign-in is not configured on this PC.",
    });
  }
}

function callbackPage(response, status, message) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(
    `<!doctype html><meta name="viewport" content="width=device-width"><title>LinkDeck</title><p>${message}</p>`,
  );
}

async function handleSpotifyCallback(request, response) {
  const callback = new URL(request.url, `http://${host}:${port}`);
  const pending = pendingSpotifyAuthorization;
  if (
    !pending ||
    Date.now() - pending.createdAt > 10 * 60 * 1000 ||
    callback.searchParams.get("state") !== pending.state
  ) {
    callbackPage(response, 400, "Spotify sign-in expired. Return to LinkDeck and try again.");
    return;
  }
  pendingSpotifyAuthorization = undefined;

  if (callback.searchParams.has("error")) {
    callbackPage(response, 200, "Spotify sign-in was cancelled. Return to LinkDeck.");
    return;
  }
  const code = callback.searchParams.get("code");
  if (!code) {
    callbackPage(response, 400, "Spotify did not return an authorization code.");
    return;
  }

  try {
    const tokens = await exchangeSpotifyAuthorizationCode(code, pending.verifier);
    if (typeof tokens.refresh_token !== "string") {
      throw new Error("Spotify did not provide a refresh token.");
    }
    storeSpotifyRefreshToken(tokens.refresh_token);
    spotifyAccessToken = tokens.access_token;
    spotifyAccessTokenExpiresAt = Date.now() + Number(tokens.expires_in || 3600) * 1000;
    spotifyPlaylistCache.pages.clear();
    spotifyPlaylistCache.expiresAt = 0;
    spotifyTrackCache.pages.clear();
    spotifyTrackCache.expiresAt = 0;
    callbackPage(response, 200, "Spotify is connected. Return to LinkDeck to see your playlists.");
  } catch (error) {
    console.error(`Spotify sign-in could not be completed: ${error.message}`);
    callbackPage(response, 502, "Spotify sign-in could not be completed. Return to LinkDeck and try again.");
  }
}

async function listSpotifyPlaylists(request, response) {
  const requestUrl = new URL(request.url, `http://${host}:${port}`);
  const offset = Number(requestUrl.searchParams.get("offset") || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    jsonResponse(response, 400, { connected: false, error: "Invalid playlist page." });
    return;
  }

  if (requestUrl.searchParams.get("refresh") === "true") {
    spotifyPlaylistCache.pages.clear();
    spotifyPlaylistCache.expiresAt = 0;
  }
  if (Date.now() > spotifyPlaylistCache.expiresAt) {
    spotifyPlaylistCache.pages.clear();
  }
  const cacheKey = String(offset);
  const cached = spotifyPlaylistCache.pages.get(cacheKey);
  if (cached && Date.now() <= spotifyPlaylistCache.expiresAt) {
    jsonResponse(response, 200, cached);
    return;
  }

  try {
    const playlists = await spotifyApiRequest("GET", `/me/playlists?limit=50&offset=${offset}`);
    const result = {
      connected: true,
      playlists: (playlists.items || [])
        .filter((playlist) => isValidSpotifyPlaylistUri(playlist.uri))
        .map((playlist) => ({
          id: playlist.id,
          uri: playlist.uri,
          name: playlist.name,
          owner: playlist.owner?.display_name || "Spotify",
          trackCount: playlist.tracks?.total || playlist.items?.total || 0,
        })),
      nextOffset: playlists.next ? offset + playlists.items.length : null,
      total: playlists.total,
    };
    spotifyPlaylistCache.pages.set(cacheKey, result);
    spotifyPlaylistCache.expiresAt = Date.now() + 30000;
    jsonResponse(response, 200, result);
  } catch (error) {
    if (error.code === "spotify_auth_required") {
      jsonResponse(response, 200, {
        connected: false,
        error: "Connect your Spotify account to load playlists.",
      });
      return;
    }
    console.error(`Could not load Spotify playlists: ${error.message}`);
    jsonResponse(response, 503, {
      connected: false,
      error: "Could not load playlists from Spotify. Check the PC internet connection and retry.",
    });
  }
}

async function listSpotifyPlaylistTracks(playlistId, request, response) {
  const requestUrl = new URL(request.url, `http://${host}:${port}`);
  const offset = Number(requestUrl.searchParams.get("offset") || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    jsonResponse(response, 400, { connected: false, error: "Invalid song-list page." });
    return;
  }

  if (Date.now() > spotifyTrackCache.expiresAt) {
    spotifyTrackCache.pages.clear();
  }
  const cacheKey = `${playlistId}:${offset}`;
  const cached = spotifyTrackCache.pages.get(cacheKey);
  if (cached && Date.now() <= spotifyTrackCache.expiresAt) {
    jsonResponse(response, 200, cached);
    return;
  }

  try {
    const page = await spotifyApiRequest(
      "GET",
      `/playlists/${playlistId}/items?limit=50&offset=${offset}&additional_types=track`,
    );
    const items = Array.isArray(page.items) ? page.items : [];
    const result = {
      connected: true,
      playlistId,
      offset,
      tracks: mapSpotifyPlaylistItems(items),
      nextOffset: page.next ? offset + items.length : null,
      total: page.total,
    };
    spotifyTrackCache.pages.set(cacheKey, result);
    spotifyTrackCache.expiresAt = Date.now() + 30000;
    jsonResponse(response, 200, result);
  } catch (error) {
    if (error.code === "spotify_auth_required") {
      jsonResponse(response, 200, {
        connected: false,
        playlistId,
        offset,
        error: "Connect your Spotify account to view playlist songs.",
      });
      return;
    }
    console.error(`Could not load Spotify playlist songs: ${error.message}`);
    jsonResponse(response, 503, {
      connected: false,
      playlistId,
      offset,
      error: "Could not load songs from Spotify. Try refreshing the playlist.",
    });
  }
}

async function listSpotifyLikedTracks(request, response) {
  const requestUrl = new URL(request.url, `http://${host}:${port}`);
  const offset = Number(requestUrl.searchParams.get("offset") || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    jsonResponse(response, 400, {
      connected: false,
      playlistId: "liked-songs",
      error: "Invalid saved-songs page.",
    });
    return;
  }

  if (Date.now() > spotifyTrackCache.expiresAt) {
    spotifyTrackCache.pages.clear();
  }
  const cacheKey = `liked-songs:${offset}`;
  const cached = spotifyTrackCache.pages.get(cacheKey);
  if (cached && Date.now() <= spotifyTrackCache.expiresAt) {
    jsonResponse(response, 200, cached);
    return;
  }

  try {
    const page = await spotifyApiRequest("GET", `/me/tracks?limit=50&offset=${offset}`);
    const items = Array.isArray(page.items) ? page.items : [];
    const result = {
      connected: true,
      playlistId: "liked-songs",
      offset,
      tracks: mapSpotifyPlaylistItems(items),
      nextOffset: page.next ? offset + items.length : null,
      total: page.total,
    };
    spotifyTrackCache.pages.set(cacheKey, result);
    spotifyTrackCache.expiresAt = Date.now() + 30000;
    jsonResponse(response, 200, result);
  } catch (error) {
    if (error.code === "spotify_auth_required") {
      jsonResponse(response, 200, {
        connected: false,
        playlistId: "liked-songs",
        offset,
        error: "Connect your Spotify account to view Liked Songs.",
      });
      return;
    }
    if (error.status === 403) {
      jsonResponse(response, 200, {
        connected: false,
        playlistId: "liked-songs",
        offset,
        error: "Reconnect Spotify to authorize access to your Liked Songs.",
      });
      return;
    }
    console.error(`Could not load Spotify Liked Songs: ${error.message}`);
    jsonResponse(response, 503, {
      connected: false,
      playlistId: "liked-songs",
      offset,
      error: "Could not load Liked Songs from Spotify. Try again.",
    });
  }
}

function openSpotifyContent(request, response) {
  let rawBody = "";
  let invalidBody = false;
  request.on("data", (chunk) => {
    if (invalidBody) {
      return;
    }
    if (Buffer.byteLength(rawBody) + chunk.length > 1024) {
      invalidBody = true;
      rawBody = "";
      return;
    }
    rawBody += chunk;
  });
  request.on("end", () => {
    if (invalidBody) {
      jsonResponse(response, 413, { success: false, error: "Spotify item request is too large." });
      return;
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch (error) {
      jsonResponse(response, 400, { success: false, error: "Invalid Spotify item request." });
      return;
    }
    const uri = body?.uri;
    const contextUri = body?.contextUri;
    if (!isValidSpotifyContentUri(uri)) {
      jsonResponse(response, 400, { success: false, error: "Choose a Spotify playlist or song." });
      return;
    }

    if (contextUri !== undefined && contextUri !== null && !isValidSpotifyPlaylistUri(contextUri)) {
      jsonResponse(response, 400, { success: false, error: "Choose a valid Spotify playlist." });
      return;
    }
    const kind = isValidSpotifyTrackUri(uri) ? "track" : "playlist";
    const playbackRequest = buildSpotifyContentPlaybackRequest(uri, contextUri);
    if (!playbackRequest) {
      jsonResponse(response, 400, { success: false, error: "Choose a Spotify playlist or song." });
      return;
    }

    getSpotifyComputerDeviceId()
      .then((deviceId) =>
        spotifyApiRequest(
          "PUT",
          `/me/player/play?device_id=${encodeURIComponent(deviceId)}`,
          playbackRequest,
        ),
      )
      .then(() => jsonResponse(response, 200, { success: true, kind }))
      .catch((error) => {
        console.error(`Could not start Spotify ${kind}: ${error.message}`);
        const permissionMissing =
          typeof error.message === "string" &&
          error.message.toLocaleLowerCase().includes("permissions missing");
        if (permissionMissing) {
          clearSpotifyAuthorization();
          error.code = "spotify_auth_required";
        }
        const status =
          error.code === "spotify_auth_required"
            ? 401
            : error.status === 403 || error.status === 404
              ? error.status
              : 503;
        jsonResponse(response, status, {
          success: false,
          authRequired: error.code === "spotify_auth_required",
          error: getSpotifyPlaybackError(error),
        });
      });
  });
}

async function getSpotifyComputerDeviceId() {
  const result = await spotifyApiRequest("GET", "/me/player/devices");
  const device = selectSpotifyComputerDevice(result.devices);
  if (!device) {
    const error = new Error("Spotify does not list an available computer playback device.");
    error.status = 404;
    error.code = "spotify_pc_device_not_found";
    throw error;
  }
  return device.id;
}

function getSpotifyStatus(response) {
  const command = [
    ...getSpotifyScript(),
    "if (-not $session) { [pscustomobject]@{available=$false;isPlaying=$false;title='';artist=''} | ConvertTo-Json -Compress; exit 0 }",
    "$mediaType = [Type]::GetType('Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime', $true)",
    "$mediaOperation = $session.TryGetMediaPropertiesAsync()",
    "$mediaTask = $asTaskMethod.MakeGenericMethod($mediaType).Invoke($null, @($mediaOperation))",
    "$media = $mediaTask.GetAwaiter().GetResult()",
    "$playbackInfo = $session.GetPlaybackInfo()",
    "$controls = $playbackInfo.Controls",
    "$isPlaying = $playbackInfo.PlaybackStatus.ToString() -eq 'Playing'",
    "$playPause = [bool]($controls.IsPlayEnabled -or $controls.IsPauseEnabled)",
    "$canNext = [bool]$controls.IsNextEnabled; $canPrevious = [bool]$controls.IsPreviousEnabled",
    "$canShuffle = [bool]$controls.IsShuffleEnabled; $canRepeat = [bool]$controls.IsRepeatEnabled",
    "[pscustomobject]@{available=$true;isPlaying=$isPlaying;canPlayPause=$playPause;canNext=$canNext;canPrevious=$canPrevious;canShuffle=$canShuffle;canRepeat=$canRepeat;shuffleEnabled=[bool]$playbackInfo.IsShuffleActive;repeatMode=$playbackInfo.AutoRepeatMode.ToString();title=[string]$media.Title;artist=[string]$media.Artist} | ConvertTo-Json -Compress",
  ].join("\r\n");

  execFile(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        console.error(`Could not read the Spotify media session: ${stderr.trim() || error.message}`);
        jsonResponse(response, 503, {
          available: false,
          isPlaying: false,
          error: "Could not read Spotify on this PC. Try refreshing.",
        });
        return;
      }

      try {
        const status = JSON.parse(stdout.trim());
        jsonResponse(response, 200, status);
      } catch (parseError) {
        console.error(`Could not parse Spotify media session: ${parseError.message}`);
        jsonResponse(response, 500, {
          available: false,
          isPlaying: false,
          error: "Could not read Spotify on this PC. Try refreshing.",
        });
      }
    },
  );
}

function controlSpotify(request, response) {
  let rawBody = "";
  let invalidBody = false;
  request.on("data", (chunk) => {
    if (invalidBody) {
      return;
    }

    if (Buffer.byteLength(rawBody) + chunk.length > 1024) {
      invalidBody = true;
      rawBody = "";
      return;
    }

    rawBody += chunk;
  });
  request.on("end", () => {
    if (invalidBody) {
      jsonResponse(response, 413, { error: "Spotify request is too large." });
      return;
    }

    let action;
    try {
      action = JSON.parse(rawBody)?.action;
    } catch (error) {
      jsonResponse(response, 400, { error: "Invalid Spotify request." });
      return;
    }

    if (typeof action !== "string" || !spotifyActions.has(action)) {
      jsonResponse(response, 400, { error: "Choose an available Spotify playback action." });
      return;
    }

    const command = [
      ...getSpotifyScript(),
      "if (-not $session) { throw 'Spotify is not open or does not have a media session.' }",
      "$playbackInfo = $session.GetPlaybackInfo()",
      "$playing = $playbackInfo.PlaybackStatus.ToString() -eq 'Playing'",
      "$actionResult = @{}",
      "switch ($env:LINKDECK_SPOTIFY_ACTION) {",
      "  'play' { $operation = $session.TryPlayAsync() }",
      "  'pause' { $operation = $session.TryPauseAsync() }",
      "  'toggle' { if ($playing) { $operation = $session.TryPauseAsync() } else { $operation = $session.TryPlayAsync() } }",
      "  'next' { $operation = $session.TrySkipNextAsync() }",
      "  'previous' { $operation = $session.TrySkipPreviousAsync() }",
      "  'shuffle' { $shuffle = -not [bool]$playbackInfo.IsShuffleActive; $operation = $session.TryChangeShuffleActiveAsync($shuffle); $actionResult.shuffleEnabled = $shuffle; $actionResult.shuffleMode = if ($shuffle) { 'Shuffle' } else { 'None' } }",
      "  'smart-shuffle' { $operation = $session.TryChangeShuffleActiveAsync($true); $actionResult.shuffleEnabled = $true; $actionResult.shuffleMode = 'Smart' }",
      "  'repeat' { $repeatMode = $playbackInfo.AutoRepeatMode.ToString(); if ($repeatMode -eq 'None') { $nextRepeatMode = 'List' } elseif ($repeatMode -eq 'List') { $nextRepeatMode = 'Track' } else { $nextRepeatMode = 'None' }; $repeatValue = [Enum]::Parse($playbackInfo.AutoRepeatMode.GetType(), $nextRepeatMode); $operation = $session.TryChangeAutoRepeatModeAsync($repeatValue); $actionResult.repeatMode = $nextRepeatMode }",
      "}",
      "$operationTask = $asTaskMethod.MakeGenericMethod([bool]).Invoke($null, @($operation))",
      "$succeeded = $operationTask.GetAwaiter().GetResult()",
      "if (-not $succeeded) { throw 'Spotify did not accept the playback action.' }",
      "if ($env:LINKDECK_SPOTIFY_ACTION -eq 'play') { $actionResult.isPlaying = $true } elseif ($env:LINKDECK_SPOTIFY_ACTION -eq 'pause') { $actionResult.isPlaying = $false } elseif ($env:LINKDECK_SPOTIFY_ACTION -eq 'toggle') { $actionResult.isPlaying = -not $playing }",
      "$actionResult.success = $true; $actionResult.action = $env:LINKDECK_SPOTIFY_ACTION",
      "[pscustomobject]$actionResult | ConvertTo-Json -Compress",
    ].join("\r\n");

    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {
        env: { ...process.env, LINKDECK_SPOTIFY_ACTION: action },
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          console.error(`Could not control Spotify: ${stderr.trim() || error.message}`);
          jsonResponse(response, 409, {
            success: false,
            error: "Spotify couldn't complete that action. Refresh and try again.",
          });
          return;
        }

        try {
          jsonResponse(response, 200, JSON.parse(stdout.trim()));
        } catch (parseError) {
          console.error(`Could not verify the Spotify action: ${parseError.message}`);
          jsonResponse(response, 500, {
            success: false,
            error: "Could not confirm the Spotify action. Refresh the player status.",
          });
        }
      },
    );
  });
}

function endProcess(request, response) {
  let rawBody = "";
  let invalidBody = false;
  request.on("data", (chunk) => {
    if (invalidBody) {
      return;
    }

    if (Buffer.byteLength(rawBody) + chunk.length > 4096) {
      invalidBody = true;
      rawBody = "";
      return;
    }

    rawBody += chunk;
  });
  request.on("end", () => {
    if (invalidBody) {
      jsonResponse(response, 413, { error: "Process request is too large." });
      return;
    }

    let target;
    try {
      target = JSON.parse(rawBody);
    } catch (error) {
      jsonResponse(response, 400, { error: "Invalid process request." });
      return;
    }

    if (
      !target ||
      target.confirm !== true ||
      !Number.isSafeInteger(target.id) ||
      target.id <= 0 ||
      typeof target.name !== "string" ||
      !/^[\w. -]{1,120}$/.test(target.name) ||
      typeof target.path !== "string" ||
      !path.win32.isAbsolute(target.path) ||
      typeof target.startTimeTicks !== "string" ||
      !/^\d{1,20}$/.test(target.startTimeTicks)
    ) {
      jsonResponse(response, 400, {
        error: "Choose an endable process from the current PC process list.",
      });
      return;
    }

    const environment = {
      ...process.env,
      LINKDECK_PROCESS_ID: String(target.id),
      LINKDECK_PROCESS_NAME: target.name,
      LINKDECK_PROCESS_PATH: path.win32.resolve(target.path),
      LINKDECK_PROCESS_START_TIME: target.startTimeTicks,
      LINKDECK_COMPANION_PROCESS_IDS: [...companionProcessIds].join(","),
    };
    const command = [
      "$ErrorActionPreference = 'Stop'",
      "$targetId = [int]$env:LINKDECK_PROCESS_ID",
      "$targetName = $env:LINKDECK_PROCESS_NAME",
      "$targetPath = [System.IO.Path]::GetFullPath($env:LINKDECK_PROCESS_PATH)",
      "$targetStart = $env:LINKDECK_PROCESS_START_TIME",
      "$companionIds = $env:LINKDECK_COMPANION_PROCESS_IDS -split ',' | ForEach-Object { [int]$_ }",
      "$blockedNames = @('cmd','conhost','csrss','dwm','explorer','fontdrvhost','lsass','node','powershell','pwsh','registry','services','smss','system','svchost','wininit','winlogon')",
      "$target = Get-Process -Id $targetId -ErrorAction Stop",
      "$processPath = [System.IO.Path]::GetFullPath($target.Path)",
      "$startTime = $target.StartTime.ToUniversalTime().Ticks.ToString()",
      "$session = $target.SessionId",
      "$currentSession = (Get-Process -Id $PID -ErrorAction Stop).SessionId",
      "$root = [System.IO.Path]::GetFullPath($env:SystemRoot).TrimEnd('\\') + '\\'",
      "if ($target.ProcessName -cne $targetName -or $processPath -ine $targetPath -or $startTime -cne $targetStart) { throw 'The process changed. Refresh the list and try again.' }",
      "if ($companionIds -contains $targetId) { throw 'The LinkDeck companion cannot be ended here.' }",
      "if ($blockedNames -contains $target.ProcessName.ToLowerInvariant() -or $session -ne $currentSession -or $processPath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Windows or system processes are protected.' }",
      "Stop-Process -Id $targetId -Force -ErrorAction Stop",
      "Start-Sleep -Milliseconds 150",
      "if (Get-Process -Id $targetId -ErrorAction SilentlyContinue) { throw 'The process is still running.' }",
      "[pscustomobject]@{success=$true; id=$targetId; name=$targetName} | ConvertTo-Json -Compress",
    ].join("\r\n");

    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { env: environment, windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const details = stderr.trim() || error.message;
          console.error(`Could not end the requested process ${target.id}: ${details}`);
          jsonResponse(response, 409, {
            error: "Could not end that process. Refresh the list and try again.",
          });
          return;
        }

        try {
          jsonResponse(response, 200, JSON.parse(stdout.trim()));
        } catch (parseError) {
          console.error(`Could not verify process termination: ${parseError.message}`);
          jsonResponse(response, 500, { error: "Could not verify the process was ended." });
        }
      },
    );
  });
}

let closing = false;
const server = http.createServer((request, response) => {
  const requestUrl = new URL(request.url, `http://${host}:${port}`);
  const playlistTracksMatch = requestUrl.pathname.match(
    /^\/api\/spotify\/playlists\/([A-Za-z0-9]{22})\/tracks$/,
  );
  const likedTracksMatch = requestUrl.pathname === "/api/spotify/liked-tracks";
  if (requestUrl.pathname === "/api/shutdown") {
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    if (!validateTrayShutdownRequest(request)) {
      jsonResponse(response, 403, { success: false, error: "Tray authorization is required." });
      return;
    }
    jsonResponse(response, 200, { success: true });
    setTimeout(stop, 50);
    return;
  }

  if (requestUrl.pathname === "/api/status") {
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET" }).end();
      return;
    }

    let devices;
    try {
      devices = authorizedDevices(adbPath || findAdb());
      if (devices.length === 1) {
        ensureAdbReverse(devices[0]);
      } else {
        reversedDeviceSerial = undefined;
      }
    } catch (error) {
      reversedDeviceSerial = undefined;
      console.error(`Could not read USB devices: ${error.message}`);
      jsonResponse(response, 503, { connected: false, computer: null });
      return;
    }

    jsonResponse(response, 200, {
      connected: devices.length === 1,
      computer: devices.length === 1 ? os.hostname() : null,
    });
    return;
  }

  if (requestUrl.pathname === "/api/processes" && request.method === "GET") {
    listProcesses(response);
    return;
  }

  if (requestUrl.pathname === "/api/spotify" && request.method === "GET") {
    getSpotifyStatus(response);
    return;
  }

  if (requestUrl.pathname === "/api/spotify/auth" && request.method === "GET") {
    startSpotifyAuthorization(response);
    return;
  }

  if (requestUrl.pathname === "/spotify/callback" && request.method === "GET") {
    handleSpotifyCallback(request, response);
    return;
  }

  if (requestUrl.pathname === "/api/spotify/playlists" && request.method === "GET") {
    listSpotifyPlaylists(request, response);
    return;
  }

  if (playlistTracksMatch && request.method === "GET") {
    listSpotifyPlaylistTracks(playlistTracksMatch[1], request, response);
    return;
  }

  if (likedTracksMatch && request.method === "GET") {
    listSpotifyLikedTracks(request, response);
    return;
  }

  if (requestUrl.pathname === "/api/spotify/open" && request.method === "POST") {
    const requestError = validateActionRequest(request);
    if (requestError) {
      jsonResponse(response, requestError.status, { error: requestError.error });
      return;
    }
    openSpotifyContent(request, response);
    return;
  }

  if (requestUrl.pathname === "/api/spotify/control" && request.method === "POST") {
    const requestError = validateActionRequest(request);
    if (requestError) {
      jsonResponse(response, requestError.status, { error: requestError.error });
      return;
    }

    controlSpotify(request, response);
    return;
  }

  if (requestUrl.pathname === "/api/processes/end" && request.method === "POST") {
    const requestError = validateActionRequest(request);
    if (requestError) {
      jsonResponse(response, requestError.status, { error: requestError.error });
      return;
    }

    endProcess(request, response);
    return;
  }

  if (
    requestUrl.pathname === "/api/processes" ||
    requestUrl.pathname === "/api/processes/end" ||
    requestUrl.pathname === "/api/shutdown" ||
    requestUrl.pathname === "/api/spotify" ||
    requestUrl.pathname === "/api/spotify/auth" ||
    requestUrl.pathname === "/api/spotify/playlists" ||
    likedTracksMatch ||
    playlistTracksMatch ||
    requestUrl.pathname === "/api/spotify/open" ||
    requestUrl.pathname === "/api/spotify/control" ||
    requestUrl.pathname === "/spotify/callback"
  ) {
    response.writeHead(405, {
      Allow:
        requestUrl.pathname.endsWith("/end") ||
        requestUrl.pathname.endsWith("/control") ||
        requestUrl.pathname.endsWith("/open") ||
        requestUrl.pathname === "/api/shutdown"
          ? "POST"
          : "GET",
    }).end();
    return;
  }

  jsonResponse(response, 404, { error: "Not found." });
});

function stop() {
  if (closing) {
    return;
  }
  closing = true;
  server.close(() => {
    try {
      execFileSync(adbPath || findAdb(), ["reverse", "--remove", `tcp:${port}`], {
        stdio: "ignore",
      });
    } catch (error) {
      console.error(`Could not remove USB port forward: ${error.message}`);
    }
    process.exit(0);
  });
}

module.exports = {
  getProcessEndSafety,
  isSpotifyAction: (action) => spotifyActions.has(action),
  buildSpotifyAuthorizationUrl,
  buildSpotifyContentPlaybackRequest,
  selectSpotifyComputerDevice,
  hasAdbReverse,
  getSpotifyPlaybackError,
  parseAuthorizedDevices,
  isValidSpotifyContentUri,
  isValidSpotifyPlaylistUri,
  isValidSpotifyTrackUri,
  mapSpotifyPlaylistItems,
  validateTrayShutdownRequest,
  validateActionRequest,
  protectedProcessNames,
};

if (require.main === module) {
  adbPath = findAdb();
  try {
    const devices = authorizedDevices(adbPath);
    if (devices.length !== 1) {
      throw new Error(
        `Connect and authorize one Android phone over USB (found ${devices.length}).`,
      );
    }
    ensureAdbReverse(devices[0]);
  } catch (error) {
    console.error(`LinkDeck companion could not connect: ${error.message}`);
    process.exit(1);
  }

  server.on("error", (error) => {
    console.error(`LinkDeck companion could not start: ${error.message}`);
    try {
      execFileSync(adbPath, ["reverse", "--remove", `tcp:${port}`], {
        stdio: "ignore",
      });
    } catch (cleanupError) {
      console.error(`Could not remove USB port forward: ${cleanupError.message}`);
    }
    process.exit(1);
  });

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  server.listen(port, host, () => {
    console.log(`LinkDeck is connected to ${os.hostname()} over USB.`);
    console.log(`PC status is available on ${host}:${port}.`);
    console.log("Leave this window open while you use the phone app.");
  });
}
