const navigationLinks = document.querySelectorAll(".primary-nav .nav-item");
const processPanel = document.getElementById("processes");
const processMessage = document.getElementById("process-message");
const processTableBody = document.getElementById("process-table-body");
const processFilter = document.getElementById("process-filter");
const spotifyPanel = document.getElementById("spotify");
const spotifyMessage = document.getElementById("spotify-message");
const spotifyActionButtons = document.querySelectorAll("[data-spotify-action]");
const spotifyLibraryMessage = document.getElementById("spotify-library-message");
const spotifyLibraryView = document.getElementById("spotify-library-view");
const spotifyPlaylistList = document.getElementById("spotify-playlist-list");
const spotifyLoadMoreButton = document.getElementById("spotify-load-more");
const spotifyConnectButton = document.getElementById("connect-spotify");
const spotifyPlaylistDetail = document.getElementById("spotify-playlist-detail");
const spotifyPlaylistDetailTitle = document.getElementById("spotify-playlist-detail-title");
const spotifyPlaylistDetailMeta = document.getElementById("spotify-playlist-detail-meta");
const spotifyPlaylistDetailMessage = document.getElementById("spotify-playlist-detail-message");
const spotifyPlaylistDetailTracks = document.getElementById("spotify-playlist-detail-tracks");
const spotifyPlaylistDetailMore = document.getElementById("spotify-playlist-detail-more");
let endTaskRequestId = 0;
let spotifyRefreshPending = false;
let spotifyActionPending = false;
let spotifyPollTimer = 0;
let shuffleAnimationTimer = 0;
let spotifyCapabilities = {};
let spotifyPlaylistRequestPending = false;
let spotifyPlaylistActionPending = false;
let spotifyPlaylistNextOffset = null;
let spotifyPlaylistRequestOffset = 0;
const spotifyPlaylistTrackRequests = new Set();
const spotifyPlaylistTrackNextOffsets = new Map();
let spotifyCurrentPlaylist = null;
let spotifyPendingActionState = null;
let spotifyPendingOpenDescription = "";

function updateNavigationAndPanels() {
  const activeHash = window.location.hash || "#overview";

  navigationLinks.forEach((link) => {
    const active = link.getAttribute("href") === activeHash;
    link.classList.toggle("active", active);

    if (active) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  });

  if (processPanel) {
    processPanel.hidden = activeHash !== "#processes";
  }
  if (spotifyPanel) {
    spotifyPanel.hidden = activeHash !== "#spotify";
  }

  if (activeHash === "#processes") {
    refreshProcesses();
    scrollToPanel(processPanel);
  } else if (activeHash === "#spotify") {
    refreshSpotifySession();
    refreshSpotifyPlaylists(0);
    scrollToPanel(spotifyPanel);
  }

  updateSpotifyPolling();
}

function scrollToPanel(panel) {
  window.requestAnimationFrame(() => {
    panel.scrollIntoView({
      block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  });
}

function refreshProcesses() {
  if (processMessage) {
    processMessage.textContent = "Loading processes from your PC…";
  }
  if (processTableBody) {
    while (processTableBody.firstChild) {
      processTableBody.removeChild(processTableBody.firstChild);
    }
  }
  if (window.LinkDeckNative && typeof window.LinkDeckNative.refreshProcesses === "function") {
    window.LinkDeckNative.refreshProcesses();
  } else if (processMessage) {
    processMessage.textContent = "Install the ScreenDock desktop companion to see processes.";
  }
}

function filterProcesses() {
  const query = processFilter.value.trim().toLocaleLowerCase();
  let visibleCount = 0;
  Array.from(processTableBody.rows).forEach((row) => {
    const matches = !query || row.dataset.search.includes(query);
    row.hidden = !matches;
    if (matches) {
      visibleCount += 1;
    }
  });
  const totalCount = processTableBody.rows.length;
  processMessage.textContent = query
    ? visibleCount
      ? `Showing ${visibleCount} of ${totalCount} processes`
      : "No processes match that search."
    : `Showing ${totalCount} processes`;
  processMessage.hidden = false;
}

function refreshSpotifySession(showLoading = true) {
  if (spotifyRefreshPending) {
    return;
  }

  if (window.LinkDeckNative && typeof window.LinkDeckNative.refreshSpotifySession === "function") {
    spotifyRefreshPending = true;
    if (showLoading) {
      document.getElementById("spotify-track-title").textContent = "Checking Spotify…";
      document.getElementById("spotify-track-artist").textContent =
        "Looking for the Spotify player on your PC.";
    }
    window.LinkDeckNative.refreshSpotifySession();
  } else {
    document.getElementById("spotify-track-title").textContent = "PC not connected";
    document.getElementById("spotify-track-artist").textContent =
      "Connect your PC and start the ScreenDock companion.";
    spotifyMessage.textContent = "Spotify controls are available over the USB connection.";
    setSpotifyControlsEnabled(false);
  }
}

function updateSpotifyPolling() {
  if (spotifyPollTimer) {
    window.clearInterval(spotifyPollTimer);
    spotifyPollTimer = 0;
  }

  if (window.location.hash === "#spotify") {
    spotifyPollTimer = window.setInterval(() => {
      if (!document.hidden) {
        refreshSpotifySession(false);
      }
    }, 3000);
  }
}

function refreshSpotifyPlaylists(offset = 0, forceRefresh = false) {
  if (
    spotifyPlaylistRequestPending ||
    !window.LinkDeckNative ||
    typeof window.LinkDeckNative.refreshSpotifyPlaylists !== "function"
  ) {
    if (!window.LinkDeckNative && spotifyLibraryMessage) {
      spotifyLibraryMessage.textContent = "Connect the PC companion to load playlists.";
    }
    return;
  }

  spotifyPlaylistRequestPending = true;
  spotifyPlaylistRequestOffset = offset;
  if (offset === 0) {
    spotifyLibraryMessage.textContent = "Loading playlists…";
  }
  window.LinkDeckNative.refreshSpotifyPlaylists(offset, forceRefresh);
}

function createPlaylistIcon(pathData) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(namespace, "path");
  path.setAttribute("d", pathData);
  svg.append(path);
  return svg;
}

function renderSpotifyPlaylist(playlist) {
  const card = document.createElement("article");
  const row = document.createElement("div");
  const selectButton = document.createElement("button");
  const art = document.createElement("span");
  const copy = document.createElement("span");
  const name = document.createElement("span");
  const details = document.createElement("span");
  const playButton = document.createElement("button");
  const playIcon = document.createElement("span");

  card.className = "spotify-playlist-card";
  row.className = "spotify-playlist-row";
  if (playlist.isLikedSongs) {
    row.classList.add("liked");
  }
  selectButton.className = "spotify-playlist-select";
  selectButton.type = "button";
  selectButton.setAttribute("aria-label", `Open ${playlist.name}`);
  art.className = playlist.isLikedSongs
    ? "spotify-playlist-art liked"
    : "spotify-playlist-art";
  art.textContent = playlist.isLikedSongs ? "♥" : "♫";
  copy.className = "spotify-playlist-copy";
  name.className = "spotify-playlist-name";
  name.textContent = playlist.name || "Untitled playlist";
  details.className = "spotify-playlist-details";
  details.textContent = playlist.isLikedSongs
    ? "Your saved songs"
    : `${playlist.owner || "Spotify"} · ${playlist.trackCount || 0} tracks`;
  copy.append(name, details);
  selectButton.append(art, copy, createPlaylistIcon("m9 18 6-6-6-6"));
  selectButton.addEventListener("click", () => {
    openSpotifyPlaylist(playlist);
  });

  playButton.className = "spotify-playlist-play-button";
  playButton.type = "button";
  playButton.setAttribute("aria-label", `Play playlist ${playlist.name} on your PC`);
  playButton.title = `Play ${playlist.name} on your PC`;
  playButton.hidden = playlist.isLikedSongs === true;
  playIcon.className = "spotify-playlist-play";
  playIcon.append(createPlaylistIcon("m8 5 11 7-11 7V5Z"));
  playButton.append(playIcon);
  playButton.addEventListener("click", () => {
    if (
      spotifyPlaylistActionPending ||
      !window.LinkDeckNative ||
      typeof window.LinkDeckNative.openSpotifyUri !== "function"
    ) {
      return;
    }
    startSpotifyPlaylist(playlist);
  });

  row.append(selectButton, playButton);
  card.append(row);
  return card;
}

function startSpotifyPlaylist(playlist) {
  if (
    spotifyPlaylistActionPending ||
    !window.LinkDeckNative ||
    typeof window.LinkDeckNative.openSpotifyUri !== "function"
  ) {
    return;
  }
  spotifyPlaylistActionPending = true;
  spotifyPendingOpenDescription = `Starting ${playlist.name} on your PC…`;
  spotifyLibraryMessage.textContent = spotifyPendingOpenDescription;
  window.LinkDeckNative.openSpotifyUri(playlist.uri, null);
}

function openSpotifyPlaylist(playlist) {
  spotifyCurrentPlaylist = playlist;
  spotifyLibraryView.hidden = true;
  spotifyPlaylistDetail.hidden = false;
  spotifyPlaylistDetailTitle.textContent = playlist.name || "Playlist";
  spotifyPlaylistDetailMeta.textContent = playlist.isLikedSongs
    ? "Your saved songs"
    : `${playlist.owner || "Spotify"} · ${playlist.trackCount || 0} tracks`;
  spotifyPlaylistDetailMessage.textContent = "Loading songs…";
  spotifyPlaylistDetailMore.hidden = true;
  while (spotifyPlaylistDetailTracks.firstChild) {
    spotifyPlaylistDetailTracks.removeChild(spotifyPlaylistDetailTracks.firstChild);
  }
  spotifyPlaylistTrackNextOffsets.delete(playlist.id);
  refreshSpotifyPlaylistTracks(playlist, 0);
  scrollToPanel(spotifyPlaylistDetail);
}

function refreshSpotifyPlaylistTracks(playlist, offset) {
  const playlistId = playlist.id;
  const requestKey = `${playlistId}:${offset}`;
  if (spotifyPlaylistTrackRequests.has(requestKey)) {
    return;
  }
  const method = playlist.isLikedSongs
    ? "refreshSpotifyLikedSongs"
    : "refreshSpotifyPlaylistTracks";
  if (!window.LinkDeckNative || typeof window.LinkDeckNative[method] !== "function") {
    spotifyPlaylistDetailMessage.textContent = "Connect the PC companion to load playlist songs.";
    return;
  }

  spotifyPlaylistTrackRequests.add(requestKey);
  if (offset === 0) {
    spotifyPlaylistDetailMessage.textContent = "Loading songs…";
  }
  if (playlist.isLikedSongs) {
    window.LinkDeckNative.refreshSpotifyLikedSongs(offset);
  } else {
    window.LinkDeckNative.refreshSpotifyPlaylistTracks(playlistId, offset);
  }
}

function renderSpotifyTrack(track) {
  const row = document.createElement("button");
  const copy = document.createElement("span");
  const name = document.createElement("span");
  const artist = document.createElement("span");
  const playIcon = createPlaylistIcon("m8 5 11 7-11 7V5Z");
  const duration = document.createElement("span");
  const durationSeconds = Math.floor((track.durationMs || 0) / 1000);

  row.className = "spotify-song-row";
  row.type = "button";
  row.disabled =
    typeof track.uri !== "string" ||
    !window.LinkDeckNative ||
    typeof window.LinkDeckNative.openSpotifyUri !== "function";
  row.setAttribute(
    "aria-label",
    row.disabled ? `${track.name || "Track"} cannot be opened on this PC` : `Play ${track.name || "track"}`,
  );
  copy.className = "spotify-song-copy";
  name.className = "spotify-song-name";
  name.textContent = track.name || "Untitled track";
  artist.className = "spotify-song-artist";
  artist.textContent = track.artist || "Unknown artist";
  playIcon.classList.add("spotify-song-play-icon");
  duration.className = "spotify-song-duration";
  duration.textContent = `${Math.floor(durationSeconds / 60)}:${String(durationSeconds % 60).padStart(2, "0")}`;
  copy.append(name, artist);
  row.append(copy, playIcon, duration);
  row.addEventListener("click", () => {
    if (row.disabled || spotifyPlaylistActionPending) {
      return;
    }
    spotifyPlaylistActionPending = true;
    spotifyPendingOpenDescription = `Playing ${track.name || "song"} on your PC…`;
    spotifyPlaylistDetailMessage.textContent = spotifyPendingOpenDescription;
    const contextUri =
      spotifyCurrentPlaylist && !spotifyCurrentPlaylist.isLikedSongs
        ? spotifyCurrentPlaylist.uri
        : null;
    if (contextUri) {
      window.LinkDeckNative.openSpotifyUri(track.uri, contextUri);
    } else {
      window.LinkDeckNative.openSpotifyUri(track.uri, null);
    }
  });
  return row;
}

function clearSpotifyPlaylists() {
  while (spotifyPlaylistList.firstChild) {
    spotifyPlaylistList.removeChild(spotifyPlaylistList.firstChild);
  }
}

function setSpotifyControlsEnabled(enabled) {
  const supportedActions = {
    previous: spotifyCapabilities.canPrevious,
    next: spotifyCapabilities.canNext,
    toggle: spotifyCapabilities.canPlayPause,
    shuffle: spotifyCapabilities.canShuffle,
    repeat: spotifyCapabilities.canRepeat,
  };
  spotifyActionButtons.forEach((button) => {
    const action = button.getAttribute("data-spotify-action");
    button.disabled = !enabled || supportedActions[action] !== true;
  });
}

function updateRepeatControl(mode) {
  const button = document.querySelector('[data-spotify-action="repeat"]');
  const icons = {
    none: button.querySelector(".repeat-off-icon"),
    list: button.querySelector(".repeat-all-icon"),
    track: button.querySelector(".repeat-one-icon"),
  };
  const normalizedMode = typeof mode === "string" ? mode.toLowerCase() : "none";
  const repeatMode = Object.prototype.hasOwnProperty.call(icons, normalizedMode)
    ? normalizedMode
    : "none";
  const isEnabled = repeatMode !== "none";
  const label = repeatMode === "track"
    ? "Repeat one"
    : repeatMode === "list"
      ? "Repeat all"
      : "Repeat off";
  spotifyCapabilities.repeatMode =
    repeatMode === "track" ? "Track" : repeatMode === "list" ? "List" : "None";
  button.classList.toggle("active", isEnabled);
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
  button.setAttribute("aria-pressed", String(isEnabled));
  Object.entries(icons).forEach(([iconMode, icon]) => {
    const hidden = iconMode !== repeatMode;
    icon.toggleAttribute("hidden", hidden);
    icon.classList.toggle("icon-hidden", hidden);
  });
}

function updateShuffleControl(mode) {
  const button = document.querySelector('[data-spotify-action="shuffle"]');
  const normalizedMode =
    typeof mode === "string"
      ? mode.toLowerCase()
      : mode === true
        ? "shuffle"
        : "none";
  const state =
    normalizedMode === "smart" || normalizedMode === "smart-shuffle"
      ? "smart"
      : normalizedMode === "shuffle" || normalizedMode === "on"
        ? "shuffle"
        : "none";
  const changed = button.dataset.state !== state;
  const offIcon = button.querySelector(".shuffle-off-icon");
  const onIcon = button.querySelector(".shuffle-on-icon");
  const smartIcon = button.querySelector(".smart-shuffle-icon");
  const isEnabled = state !== "none";
  spotifyCapabilities.shuffleEnabled = isEnabled;
  spotifyCapabilities.shuffleMode = state;
  offIcon.toggleAttribute("hidden", isEnabled);
  offIcon.classList.toggle("icon-hidden", isEnabled);
  onIcon.toggleAttribute("hidden", state !== "shuffle");
  onIcon.classList.toggle("icon-hidden", state !== "shuffle");
  smartIcon.toggleAttribute("hidden", state !== "smart");
  smartIcon.classList.toggle("icon-hidden", state !== "smart");
  button.dataset.state = state;
  button.classList.toggle("active", isEnabled);
  button.setAttribute("aria-pressed", String(isEnabled));
  const label =
    state === "smart"
      ? "Smart shuffle"
      : state === "shuffle"
        ? "Shuffle"
        : "Don't shuffle";
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
  if (changed) {
    button.classList.remove("shuffle-animated");
    void button.offsetWidth;
    button.classList.add("shuffle-animated");
    if (shuffleAnimationTimer) {
      window.clearTimeout(shuffleAnimationTimer);
    }
    shuffleAnimationTimer = window.setTimeout(() => {
      button.classList.remove("shuffle-animated");
      shuffleAnimationTimer = 0;
    }, 450);
  }
}

function animateControlButton(button) {
  button.classList.remove("control-tap");
  void button.offsetWidth;
  button.classList.add("control-tap");
  window.setTimeout(() => button.classList.remove("control-tap"), 200);
}

function updatePlaybackIcon(isPlaying) {
  const playing = isPlaying === true;
  const button = document.getElementById("spotify-toggle");
  const playIcon = button.querySelector(".play-icon");
  const pauseIcon = button.querySelector(".pause-icon");
  playIcon.toggleAttribute("hidden", playing);
  playIcon.classList.toggle("icon-hidden", playing);
  pauseIcon.toggleAttribute("hidden", !playing);
  pauseIcon.classList.toggle("icon-hidden", !playing);
  button.setAttribute("aria-label", playing ? "Pause" : "Play");
  button.setAttribute("title", playing ? "Pause" : "Play");
  spotifyCapabilities.isPlaying = playing;
}

window.linkDeckConnectionChanged = function (serializedState) {
  let state;
  try {
    state = JSON.parse(serializedState);
  } catch (error) {
    state = { connected: false };
  }

  const connected = state.connected === true;
  const computer = typeof state.computer === "string" ? state.computer : "your PC";
  const label = connected ? `PC connected · ${computer}` : "PC disconnected";
  const dotClass = connected ? "status-dot connected" : "status-dot";

  document.getElementById("welcome-subtitle").textContent = connected
    ? "Your PC is connected over USB."
    : "Connect your phone to get started.";
  document.getElementById("connection-label").textContent = label;
  document.getElementById("sidebar-status-label").textContent = connected
    ? `Connected to ${computer}`
    : "Waiting for your PC";
  document.getElementById("connect-status-label").textContent = connected
    ? `Connected to ${computer} over USB`
    : "Waiting for the desktop companion";
  document.getElementById("connect-note-text").textContent = connected
    ? "Your phone and PC are connected over USB."
    : "Start the desktop companion on your PC, then connect over USB.";

  document.getElementById("connection-dot").className = dotClass;
  document.getElementById("sidebar-status-dot").className = dotClass;
  document.querySelector(".status-ring").className = connected
    ? "status-ring connected"
    : "status-ring";
  document.querySelector('[href="#processes"] .tool-state').textContent = connected
    ? "Available over USB"
    : "Needs connection";
  document.querySelector('[href="#spotify"] .tool-state').textContent = connected
    ? "Open Spotify on PC"
    : "Needs connection";
  if (connected && window.location.hash === "#processes") {
    refreshProcesses();
  } else if (connected && window.location.hash === "#spotify") {
    refreshSpotifySession();
    refreshSpotifyPlaylists(0);
  } else if (!connected) {
    while (processTableBody.firstChild) {
      processTableBody.removeChild(processTableBody.firstChild);
    }
    processMessage.textContent = "PC disconnected. Reconnect USB to view processes.";
    processMessage.hidden = false;
    spotifyRefreshPending = false;
    spotifyPlaylistRequestPending = false;
    spotifyPlaylistTrackRequests.clear();
    spotifyPlaylistActionPending = false;
    spotifyActionPending = false;
    spotifyPendingActionState = null;
    spotifyPendingOpenDescription = "";
    spotifyCapabilities = {};
    setSpotifyControlsEnabled(false);
    spotifyLibraryMessage.textContent = "PC disconnected. Reconnect USB to use Spotify.";
    if (window.location.hash === "#spotify") {
      document.getElementById("spotify-track-title").textContent = "PC disconnected";
      document.getElementById("spotify-track-artist").textContent =
        "Reconnect USB to control Spotify.";
      spotifyMessage.textContent = "Spotify controls are unavailable until the PC reconnects.";
    }
  }
};

window.linkDeckAppResumed = function () {
  if (window.location.hash === "#spotify") {
    refreshSpotifySession(false);
    refreshSpotifyPlaylists(0);
  }
};

window.linkDeckProcessesChanged = function (serializedResponse) {
  let response;
  try {
    response = JSON.parse(serializedResponse);
  } catch (error) {
    response = { error: "Could not read the process list." };
  }

  if (!Array.isArray(response.processes)) {
    processMessage.textContent = response.error || "PC companion is not connected.";
    processMessage.hidden = false;
    return;
  }

  while (processTableBody.firstChild) {
    processTableBody.removeChild(processTableBody.firstChild);
  }
  response.processes.forEach((process) => {
    const row = document.createElement("tr");
    const nameCell = document.createElement("td");
    const idCell = document.createElement("td");
    const memoryCell = document.createElement("td");
    const actionCell = document.createElement("td");
    const endButton = document.createElement("button");
    nameCell.textContent = process.name || "Unknown";
    idCell.textContent = String(process.id);
    row.dataset.search = `${process.name || ""} ${process.id}`.toLocaleLowerCase();
    memoryCell.textContent = `${process.memoryMB} MB`;
    endButton.className = "end-process-button";
    endButton.type = "button";
    endButton.textContent = "End task";
    endButton.disabled =
      process.canEnd !== true ||
      !window.LinkDeckNative ||
      typeof window.LinkDeckNative.endProcess !== "function";
    if (process.canEnd !== true) {
      endButton.title = `Protected: ${process.reason || "not a user application"}`;
    } else if (endButton.disabled) {
      endButton.title = "Install the ScreenDock desktop companion to end tasks.";
    }
    endButton.addEventListener("click", () => {
      endTaskRequestId += 1;
      processMessage.textContent = `Confirm ending ${process.name} on your PC…`;
      window.LinkDeckNative.endProcess(
        endTaskRequestId,
        process.id,
        process.name,
        process.path,
        process.startTimeTicks,
      );
    });
    actionCell.append(endButton);
    row.append(nameCell, idCell, memoryCell, actionCell);
    processTableBody.append(row);
  });

  filterProcesses();
};

window.linkDeckEndTaskResult = function (serializedResponse) {
  let response;
  try {
    response = JSON.parse(serializedResponse);
  } catch (error) {
    response = { error: "Could not read the end-task result." };
  }

  if (!response.success) {
    processMessage.textContent = response.error || "Could not end the selected process.";
    return;
  }

  processMessage.textContent = `${response.name} ended. Refreshing the process list…`;
  refreshProcesses();
};

window.linkDeckSpotifyChanged = function (serializedResponse) {
  spotifyRefreshPending = false;
  let response;
  try {
    response = JSON.parse(serializedResponse);
  } catch (error) {
    response = { error: "Could not read the Spotify player status." };
  }

  if (!response.available) {
    spotifyCapabilities = {};
    document.getElementById("spotify-track-title").textContent = response.error
      ? "Spotify couldn't refresh"
      : "Spotify isn't open";
    document.getElementById("spotify-track-artist").textContent = response.error
      ? "Check the USB connection and try again."
      : "Open Spotify on your PC.";
    spotifyMessage.textContent = response.error || "Start Spotify on the PC to enable playback controls.";
    setSpotifyControlsEnabled(false);
    return;
  }

  const previousShuffleMode = spotifyCapabilities.shuffleMode;
  spotifyCapabilities = response;
  const title = response.title || "Spotify is ready";
  const artist = response.artist || "Ready to play on your PC";
  document.getElementById("spotify-track-title").textContent = title;
  document.getElementById("spotify-track-artist").textContent = artist;
  updatePlaybackIcon(response.isPlaying);
  updateShuffleControl(
    previousShuffleMode === "smart" && response.shuffleEnabled === true
      ? "smart"
      : response.shuffleEnabled,
  );
  updateRepeatControl(response.repeatMode);
  const canPlayPause = response.canPlayPause === true;
  spotifyMessage.textContent = canPlayPause
    ? response.isPlaying
      ? "Playing on your PC"
      : "Spotify is paused"
    : "Spotify hasn't enabled playback controls for this session.";
  setSpotifyControlsEnabled(true);
};

window.linkDeckSpotifyActionResult = function (serializedResponse) {
  spotifyActionPending = false;
  let response;
  try {
    response = JSON.parse(serializedResponse);
  } catch (error) {
    response = { error: "Could not read the Spotify control result." };
  }

  if (!response.success) {
    if (spotifyPendingActionState) {
      if (spotifyPendingActionState.action === "toggle") {
        updatePlaybackIcon(spotifyPendingActionState.isPlaying);
      } else if (spotifyPendingActionState.action === "shuffle") {
        updateShuffleControl(spotifyPendingActionState.shuffleMode);
      } else if (spotifyPendingActionState.action === "repeat") {
        updateRepeatControl(spotifyPendingActionState.repeatMode);
      }
    }
    spotifyPendingActionState = null;
    spotifyMessage.textContent = response.error || "Spotify could not be controlled.";
    setSpotifyControlsEnabled(spotifyCapabilities.available === true);
    return;
  }

  if (typeof response.shuffleMode === "string") {
    updateShuffleControl(response.shuffleMode);
  } else if (typeof response.shuffleEnabled === "boolean") {
    updateShuffleControl(response.shuffleEnabled);
  }
  if (typeof response.repeatMode === "string") {
    updateRepeatControl(response.repeatMode);
  }
  if (typeof response.isPlaying === "boolean") {
    updatePlaybackIcon(response.isPlaying);
  }
  const actionMessages = {
    play: "Playing on your PC.",
    pause: "Paused on your PC.",
    toggle: spotifyCapabilities.isPlaying ? "Playing on your PC." : "Paused on your PC.",
    next: "Skipped to the next track.",
    previous: "Returned to the previous track.",
    shuffle: response.shuffleMode === "Smart"
      ? "Smart shuffle is on."
      : response.shuffleEnabled
        ? "Shuffle is on."
        : "Shuffle is off.",
    "smart-shuffle": "Smart shuffle is on.",
    repeat: response.repeatMode === "Track"
      ? "Repeat one is on."
      : response.repeatMode === "List"
        ? "Repeat all is on."
        : "Repeat is off.",
  };
  spotifyMessage.textContent = actionMessages[response.action] || "Control sent over USB.";
  spotifyPendingActionState = null;
  setSpotifyControlsEnabled(spotifyCapabilities.available === true);
};

window.linkDeckSpotifyAuthResult = function (serializedResponse) {
  let response;
  try {
    response = JSON.parse(serializedResponse);
  } catch (error) {
    response = { success: false, error: "Could not open Spotify sign-in." };
  }
  spotifyLibraryMessage.textContent = response.success
    ? "Sign in with Spotify in your browser, then return here."
    : response.error || "Could not open Spotify sign-in.";
};

window.linkDeckSpotifyPlaylistsChanged = function (serializedResponse) {
  spotifyPlaylistRequestPending = false;
  let response;
  try {
    response = JSON.parse(serializedResponse);
  } catch (error) {
    response = { connected: false, error: "Could not read the Spotify playlist list." };
  }

  if (!response.connected) {
    spotifyPlaylistNextOffset = null;
    clearSpotifyPlaylists();
    spotifyLoadMoreButton.hidden = true;
    spotifyConnectButton.textContent = "Connect Spotify";
    spotifyLibraryMessage.textContent =
      response.error || "Connect Spotify to browse your playlists.";
    return;
  }

  spotifyConnectButton.textContent = "Reconnect";
  if (spotifyPlaylistRequestOffset === 0) {
    clearSpotifyPlaylists();
    spotifyPlaylistList.append(
      renderSpotifyPlaylist({
        id: "liked-songs",
        name: "Liked Songs",
        owner: "Your library",
        isLikedSongs: true,
      }),
    );
  }
  (Array.isArray(response.playlists) ? response.playlists : []).forEach((playlist) => {
    if (
      typeof playlist.id === "string" &&
      /^[A-Za-z0-9]{22}$/.test(playlist.id) &&
      typeof playlist.uri === "string" &&
      typeof playlist.name === "string"
    ) {
      spotifyPlaylistList.append(renderSpotifyPlaylist(playlist));
    }
  });
  spotifyPlaylistNextOffset =
    Number.isSafeInteger(response.nextOffset) ? response.nextOffset : null;
  spotifyLoadMoreButton.hidden = spotifyPlaylistNextOffset === null;
  spotifyLibraryMessage.textContent =
    `Loaded ${Math.max(0, spotifyPlaylistList.children.length - 1)} playlists and Liked Songs.`;
};

window.linkDeckSpotifyPlaylistTracksChanged = function (serializedResponse) {
  let response;
  try {
    response = JSON.parse(serializedResponse);
  } catch (error) {
    response = { connected: false, error: "Could not read the playlist songs." };
  }
  const isLikedSongs = response.playlistId === "liked-songs";
  if (
    typeof response.playlistId !== "string" ||
    (!isLikedSongs && !/^[A-Za-z0-9]{22}$/.test(response.playlistId))
  ) {
    return;
  }

  const offset = Number.isSafeInteger(response.offset) ? response.offset : 0;
  spotifyPlaylistTrackRequests.delete(`${response.playlistId}:${offset}`);
  if (!spotifyCurrentPlaylist || spotifyCurrentPlaylist.id !== response.playlistId) {
    return;
  }

  if (!response.connected) {
    spotifyPlaylistDetailMessage.textContent =
      response.error || "Could not load playlist songs.";
    spotifyPlaylistDetailMore.hidden = true;
    return;
  }
  if (offset === 0) {
    while (spotifyPlaylistDetailTracks.firstChild) {
      spotifyPlaylistDetailTracks.removeChild(spotifyPlaylistDetailTracks.firstChild);
    }
  }
  (Array.isArray(response.tracks) ? response.tracks : []).forEach((track) => {
    spotifyPlaylistDetailTracks.append(renderSpotifyTrack(track));
  });
  const nextOffset = Number.isSafeInteger(response.nextOffset) ? response.nextOffset : null;
  if (nextOffset === null) {
    spotifyPlaylistTrackNextOffsets.delete(response.playlistId);
  } else {
    spotifyPlaylistTrackNextOffsets.set(response.playlistId, nextOffset);
  }
  spotifyPlaylistDetailMore.hidden = nextOffset === null;
  if (response.total === 0) {
    spotifyPlaylistDetailMessage.textContent = isLikedSongs
      ? "No songs saved to Liked Songs."
      : "This playlist has no songs.";
  } else {
    spotifyPlaylistDetailMessage.textContent =
      `Showing ${spotifyPlaylistDetailTracks.children.length} of ${response.total} songs.`;
  }
};

window.linkDeckSpotifyOpenResult = function (serializedResponse) {
  spotifyPlaylistActionPending = false;
  let response;
  try {
    response = JSON.parse(serializedResponse);
  } catch (error) {
    response = { success: false, error: "Could not read the Spotify launch result." };
  }

  const message = response.success
    ? spotifyPendingOpenDescription.replace(/…$/, ".")
    : response.error || "Spotify couldn't open that item.";
  spotifyLibraryMessage.textContent = message;
  spotifyPlaylistDetailMessage.textContent = message;
  spotifyPendingOpenDescription = "";
  if (
    response.authRequired === true &&
    window.LinkDeckNative &&
    typeof window.LinkDeckNative.connectSpotify === "function"
  ) {
    spotifyLibraryMessage.textContent =
      "Spotify needs playback permission. Opening sign-in…";
    window.LinkDeckNative.connectSpotify();
  }
  if (response.success && window.location.hash === "#spotify") {
    window.setTimeout(() => refreshSpotifySession(false), 200);
  }
};

document.getElementById("refresh-processes").addEventListener("click", refreshProcesses);
processFilter.addEventListener("input", filterProcesses);
document.getElementById("refresh-spotify").addEventListener("click", refreshSpotifySession);
document.getElementById("refresh-playlists").addEventListener("click", () => {
  refreshSpotifyPlaylists(0, true);
});
document.getElementById("spotify-playlists-back").addEventListener("click", () => {
  spotifyPlaylistDetail.hidden = true;
  spotifyLibraryView.hidden = false;
  spotifyCurrentPlaylist = null;
});
spotifyPlaylistDetailMore.addEventListener("click", () => {
  if (!spotifyCurrentPlaylist) {
    return;
  }
  const nextOffset = spotifyPlaylistTrackNextOffsets.get(spotifyCurrentPlaylist.id);
  if (nextOffset !== undefined) {
    refreshSpotifyPlaylistTracks(spotifyCurrentPlaylist, nextOffset);
  }
});
spotifyConnectButton.addEventListener("click", () => {
  if (!window.LinkDeckNative || typeof window.LinkDeckNative.connectSpotify !== "function") {
    spotifyLibraryMessage.textContent = "Connect the PC companion to sign in to Spotify.";
    return;
  }
  spotifyLibraryMessage.textContent = "Opening Spotify sign-in…";
  window.LinkDeckNative.connectSpotify();
});
spotifyLoadMoreButton.addEventListener("click", () => {
  if (spotifyPlaylistNextOffset !== null) {
    refreshSpotifyPlaylists(spotifyPlaylistNextOffset);
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && window.location.hash === "#spotify") {
    refreshSpotifySession(false);
    refreshSpotifyPlaylists(0);
  }
});
spotifyActionButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const action = button.getAttribute("data-spotify-action");
    if (spotifyActionPending) {
      return;
    }
    if (!window.LinkDeckNative || typeof window.LinkDeckNative.controlSpotify !== "function") {
      spotifyMessage.textContent = "Connect the ScreenDock desktop companion to control Spotify.";
      return;
    }

    animateControlButton(button);
    spotifyPendingActionState = {
      action,
      isPlaying: spotifyCapabilities.isPlaying === true,
      shuffleMode: spotifyCapabilities.shuffleMode || "none",
      repeatMode: spotifyCapabilities.repeatMode || "None",
    };
    if (action === "toggle") {
      updatePlaybackIcon(!spotifyPendingActionState.isPlaying);
    } else if (action === "shuffle") {
      const currentMode = spotifyPendingActionState.shuffleMode;
      const nextMode =
        currentMode === "none"
          ? "shuffle"
          : currentMode === "shuffle"
            ? "smart"
            : "none";
      updateShuffleControl(nextMode);
      spotifyPendingActionState.controlAction =
        nextMode === "smart" ? "smart-shuffle" : "shuffle";
    } else if (action === "repeat") {
      const currentMode = String(spotifyPendingActionState.repeatMode).toLowerCase();
      const nextMode = currentMode === "none"
        ? "List"
        : currentMode === "list"
          ? "Track"
          : "None";
      updateRepeatControl(nextMode);
    }
    spotifyMessage.textContent = "Sending command over USB…";
    spotifyActionPending = true;
    window.LinkDeckNative.controlSpotify(
      spotifyPendingActionState.controlAction || action,
    );
  });
});
window.addEventListener("hashchange", updateNavigationAndPanels);
updateNavigationAndPanels();

if (window.LinkDeckNative && typeof window.LinkDeckNative.checkConnection === "function") {
  window.LinkDeckNative.checkConnection();
}
