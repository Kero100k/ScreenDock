# LinkDeck

LinkDeck is an Android 9+ companion app prototype with a lightweight phone UI.
The dashboard is packaged locally in the APK. The PC companion needs internet
access for Spotify sign-in, playlist browsing, and starting a song selected from
the phone.

## Build the Android APK

Use JDK 17 and Android SDK Platform 35 with Build Tools 35.0.0:

```powershell
.\gradlew.bat assembleDebug
```

The installable debug APK is written to
`app\build\outputs\apk\debug\app-debug.apk`.

## Run the USB companion

Connect one Android phone, enable USB debugging, and authorize this PC on the
phone. Start the companion with:

```powershell
.\desktop\start-companion.bat
```

Keep its window open while using the app. The dashboard updates when the
companion connects. The Processes tab lists running Windows processes and
provides a confirmed End task button for eligible user apps. Before stopping a
process, the companion re-checks its identity; Windows processes, other user
sessions, and LinkDeck itself are protected. The companion listens on the PC
loopback interface and uses Android Debug Bridge port forwarding over the
authorized USB connection; it does not expose a server on your network.

## Build the Windows tray app

Run this on Windows with Node.js and Android SDK Platform Tools available:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\build-windows.ps1
```

The script creates `desktop\LinkDeck-PC.zip` and
`desktop\dist\LinkDeck.exe`. Extract the complete ZIP folder and run
`LinkDeck.exe`; it starts the companion quietly and appears in the taskbar
notification area. Right-click the tray icon to check USB status, restart the
companion, open its log, or exit. The ZIP includes Node.js and ADB, so the
target PC does not need those tools installed. The tray checks USB status
continuously and restores the ADB reverse connection after a reconnect.

The Spotify tab reads the active Spotify media session exposed by Windows.
While the tab is open, it refreshes the current track and playback state
automatically. Icon controls provide play/pause, previous, next, shuffle, and
repeat when the session supports them. Playback controls are sent to the PC
over the USB companion and use the Windows media session; they do not call the
Spotify playback API. Shuffle and repeat show their current modes. Tapping a
song starts that exact track through Spotify's Web API; this requires playback
permission and may require Spotify Premium.

To browse playlists, configure `desktop\spotify-client-id.txt` with the public
Client ID from a Spotify Developer app and register
`http://127.0.0.1:8765/spotify/callback` as its redirect URI. Use Connect
Spotify in the app to authorize with Spotify's PKCE flow; LinkDeck never needs
the account password or a Client Secret. The refresh token is encrypted for the
current Windows user. Spotify's Web API reads playlists and saved songs and
starts a track or playlist when you tap its play button; all playback controls
remain local over USB. Reconnect Spotify after updating to grant playback
permission. Tap a playlist row to browse its songs, and use the back button to
return to the library. Use a playlist's play icon to start the playlist on the
PC. Reconnect Spotify to allow LinkDeck to discover and target the PC playback
device. Liked Songs is available alongside your playlists. The Processes tab
has a filter for finding an app by name or process ID before ending it.

Discord and second-screen controls are planned but not implemented yet.
