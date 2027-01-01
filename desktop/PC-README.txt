ScreenDock for Windows

1. Extract the complete ScreenDock PC package to a folder.
2. Connect one Android device by USB and approve its USB debugging prompt.
3. Run LinkDeck.exe.

ScreenDock runs quietly in the Windows notification area. Right-click its tray
icon to check USB status, restart the companion, open the log, or exit.
Windows may place the tray icon in the hidden-icons menu.
The tray monitors the USB connection and restores ADB reverse forwarding after
the phone reconnects.

Keep the extracted files together. The EXE uses the bundled Node and ADB
runtimes to run the local USB companion; no Node.js or Android SDK install is
needed. Spotify playlist access and playback require a Spotify Developer
Client ID configured in the included spotify-client-id.txt file. Reconnect
Spotify in the app to authorize playback and PC-device discovery.
