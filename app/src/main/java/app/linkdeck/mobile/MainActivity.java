package app.linkdeck.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.util.Log;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;


import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public final class MainActivity extends Activity {
    private static final String TAG = "LinkDeck";
    private static final String COMPANION_URL = "http://127.0.0.1:8765";

    private WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService spotifyActionExecutor = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService monitorExecutor =
            Executors.newSingleThreadScheduledExecutor();
    private volatile boolean activityResumed;
    private volatile boolean destroyed;
    private volatile boolean webPageLoaded;
    private volatile String lastConnectionState;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.setStatusBarColor(Color.rgb(16, 19, 17));
        window.setNavigationBarColor(Color.rgb(20, 24, 21));

        webView = new WebView(this);
        webView.addJavascriptInterface(new CompanionBridge(), "LinkDeckNative");
        webView.setBackgroundColor(Color.rgb(16, 19, 17));
        webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                webPageLoaded = true;
                if (activityResumed) {
                    dispatchJavascript("window.linkDeckAppResumed", "{}");
                }
            }
        });
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        if (Build.VERSION.SDK_INT >= 35) {
            webView.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets systemBars =
                        insets.getInsets(WindowInsets.Type.systemBars());
                view.setPadding(
                        systemBars.left,
                        systemBars.top,
                        systemBars.right,
                        systemBars.bottom
                );
                return WindowInsets.CONSUMED;
            });
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);

        setContentView(webView);
        webView.loadUrl("file:///android_asset/index.html");
        monitorExecutor.scheduleWithFixedDelay(
                this::checkConnection,
                0,
                500,
                TimeUnit.MILLISECONDS
        );
    }

    @Override
    protected void onResume() {
        super.onResume();
        activityResumed = true;
        monitorExecutor.execute(this::checkConnection);
        if (webPageLoaded) {
            dispatchJavascript("window.linkDeckAppResumed", "{}");
        }
    }

    @Override
    protected void onPause() {
        activityResumed = false;
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }

        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        monitorExecutor.shutdownNow();
        networkExecutor.shutdownNow();
        spotifyActionExecutor.shutdownNow();

        if (webView != null) {
            webView.destroy();
            webView = null;
        }

        super.onDestroy();
    }

    private void checkConnection() {
        if (destroyed || !activityResumed) {
            return;
        }

        try {
            JSONObject state = new JSONObject(getResponse("/api/status", 900, 5000));
            String encodedState = state.toString();
            if (!encodedState.equals(lastConnectionState)) {
                lastConnectionState = encodedState;
                Log.i(TAG, "Desktop companion status: " + state.optBoolean("connected"));
                dispatchJavascript("window.linkDeckConnectionChanged", encodedState);
            }
        } catch (IOException | JSONException exception) {
            JSONObject state = new JSONObject();
            try {
                state.put("connected", false);
                state.put("computer", JSONObject.NULL);
            } catch (JSONException impossible) {
                throw new IllegalStateException(impossible);
            }

            String encodedState = state.toString();
            if (!encodedState.equals(lastConnectionState)) {
                lastConnectionState = encodedState;
                Log.w(TAG, "Could not reach the PC companion over USB.", exception);
                dispatchJavascript("window.linkDeckConnectionChanged", encodedState);
            }
        }
    }

    private String getResponse(String path) throws IOException {
        return getResponse(path, 1200, 10000);
    }

    private String getResponse(String path, int connectTimeout, int readTimeout)
            throws IOException {
        HttpURLConnection connection =
                (HttpURLConnection) new URL(COMPANION_URL + path).openConnection();
        connection.setRequestMethod("GET");
        connection.setConnectTimeout(connectTimeout);
        connection.setReadTimeout(readTimeout);
        try {
            int status = connection.getResponseCode();
            InputStream responseStream = status >= 200 && status < 300
                    ? connection.getInputStream()
                    : connection.getErrorStream();
            if (responseStream == null) {
                throw new IOException("Desktop companion returned HTTP " + status);
            }

            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(responseStream, StandardCharsets.UTF_8))) {
                StringBuilder body = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) {
                    body.append(line);
                }

                if (status < 200 || status >= 300) {
                    throw new IOException("Desktop companion returned HTTP " + status);
                }
                return body.toString();
            }
        } finally {
            connection.disconnect();
        }
    }

    private String postJson(String path, JSONObject requestBody) throws IOException {
        HttpURLConnection connection =
                (HttpURLConnection) new URL(COMPANION_URL + path).openConnection();
        connection.setRequestMethod("POST");
        connection.setConnectTimeout(1200);
        connection.setReadTimeout(15000);
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        try {
            byte[] requestBytes = requestBody.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(requestBytes);
            }

            int status = connection.getResponseCode();
            InputStream responseStream = status >= 200 && status < 300
                    ? connection.getInputStream()
                    : connection.getErrorStream();
            if (responseStream == null) {
                throw new IOException("Desktop companion returned HTTP " + status);
            }

            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(responseStream, StandardCharsets.UTF_8))) {
                StringBuilder body = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) {
                    body.append(line);
                }

                if (body.length() == 0) {
                    throw new IOException("Desktop companion returned an empty response.");
                }
                return body.toString();
            }
        } finally {
            connection.disconnect();
        }
    }

    private void dispatchJavascript(String function, String json) {
        mainHandler.post(() -> {
            if (!destroyed && webView != null) {
                webView.evaluateJavascript(
                        function + "(" + JSONObject.quote(json) + ")",
                        null
                );
            }
        });
    }

    private final class CompanionBridge {
        @JavascriptInterface
        public void checkConnection() {
            if (!destroyed) {
                monitorExecutor.execute(() -> {
                    lastConnectionState = null;
                    MainActivity.this.checkConnection();
                });
            }
        }

        @JavascriptInterface
        public void refreshProcesses() {
            if (destroyed) {
                return;
            }

            networkExecutor.execute(() -> {
                String processes;
                try {
                    processes = getResponse("/api/processes");
                } catch (IOException exception) {
                    Log.w(TAG, "Could not load processes from the PC companion.", exception);
                    processes = "{\"error\":\"Could not load processes. Tap Refresh to try again.\"}";
                }
                dispatchJavascript("window.linkDeckProcessesChanged", processes);
            });
        }

        @JavascriptInterface
        public void refreshSpotifySession() {
            if (destroyed) {
                return;
            }

            networkExecutor.execute(() -> {
                String status;
                try {
                    status = getResponse("/api/spotify");
                } catch (IOException exception) {
                    Log.w(TAG, "Could not read the Spotify session from the PC.", exception);
                    JSONObject failure = new JSONObject();
                    try {
                        failure.put("available", false);
                        failure.put(
                                "error",
                                "Could not reach the PC. Check the USB connection and retry."
                        );
                    } catch (JSONException impossible) {
                        throw new IllegalStateException(impossible);
                    }
                    status = failure.toString();
                }
                dispatchJavascript("window.linkDeckSpotifyChanged", status);
            });
        }

        @JavascriptInterface
        public void refreshSpotifyPlaylists(int offset, boolean forceRefresh) {
            if (destroyed) {
                return;
            }
            if (offset < 0 || offset > 100000) {
                dispatchJavascript(
                        "window.linkDeckSpotifyPlaylistsChanged",
                        "{\"connected\":false,\"error\":\"Invalid playlist page.\"}"
                );
                return;
            }

            networkExecutor.execute(() -> {
                String playlists;
                try {
                    playlists = getResponse(
                            "/api/spotify/playlists?offset="
                                    + offset
                                    + "&refresh="
                                    + (forceRefresh ? "true" : "false")
                    );
                } catch (IOException exception) {
                    Log.w(TAG, "Could not load Spotify playlists from the PC.", exception);
                    playlists =
                            "{\"connected\":false,\"error\":\"Could not reach the PC. Check the USB connection and retry.\"}";
                }
                dispatchJavascript("window.linkDeckSpotifyPlaylistsChanged", playlists);
            });
        }

        @JavascriptInterface
        public void refreshSpotifyPlaylistTracks(String playlistId, int offset) {
            if (destroyed) {
                return;
            }
            if (playlistId == null
                    || !playlistId.matches("^[A-Za-z0-9]{22}$")
                    || offset < 0
                    || offset > 100000) {
                dispatchJavascript(
                        "window.linkDeckSpotifyPlaylistTracksChanged",
                        "{\"connected\":false,\"error\":\"Invalid playlist request.\"}"
                );
                return;
            }

            networkExecutor.execute(() -> {
                String tracks;
                try {
                    tracks = getResponse(
                            "/api/spotify/playlists/" + playlistId + "/tracks?offset=" + offset
                    );
                } catch (IOException exception) {
                    Log.w(TAG, "Could not load playlist songs from the PC.", exception);
                    JSONObject failure = new JSONObject();
                    try {
                        failure.put("connected", false);
                        failure.put("playlistId", playlistId);
                        failure.put("offset", offset);
                        failure.put(
                                "error",
                                "Could not reach the PC. Check the USB connection and retry."
                        );
                    } catch (JSONException impossible) {
                        throw new IllegalStateException(impossible);
                    }
                    tracks = failure.toString();
                }
                dispatchJavascript("window.linkDeckSpotifyPlaylistTracksChanged", tracks);
            });
        }

        @JavascriptInterface
        public void refreshSpotifyLikedSongs(int offset) {
            if (destroyed) {
                return;
            }
            if (offset < 0 || offset > 100000) {
                dispatchJavascript(
                        "window.linkDeckSpotifyPlaylistTracksChanged",
                        "{\"connected\":false,\"playlistId\":\"liked-songs\",\"offset\":0,\"error\":\"Invalid saved-songs page.\"}"
                );
                return;
            }

            networkExecutor.execute(() -> {
                String tracks;
                try {
                    tracks = getResponse("/api/spotify/liked-tracks?offset=" + offset);
                } catch (IOException exception) {
                    Log.w(TAG, "Could not load Spotify Liked Songs from the PC.", exception);
                    JSONObject failure = new JSONObject();
                    try {
                        failure.put("connected", false);
                        failure.put("playlistId", "liked-songs");
                        failure.put("offset", offset);
                        failure.put(
                                "error",
                                "Could not reach the PC. Check the USB connection and retry."
                        );
                    } catch (JSONException impossible) {
                        throw new IllegalStateException(impossible);
                    }
                    tracks = failure.toString();
                }
                dispatchJavascript("window.linkDeckSpotifyPlaylistTracksChanged", tracks);
            });
        }

        @JavascriptInterface
        public void connectSpotify() {
            if (destroyed) {
                return;
            }

            networkExecutor.execute(() -> {
                try {
                    JSONObject response = new JSONObject(getResponse("/api/spotify/auth"));
                    Uri authorizationUri = Uri.parse(response.getString("authorizationUrl"));
                    if (!"https".equals(authorizationUri.getScheme())
                            || !"accounts.spotify.com".equals(authorizationUri.getHost())
                            || !"/authorize".equals(authorizationUri.getPath())) {
                        throw new IOException("The PC returned an invalid Spotify authorization URL.");
                    }

                    mainHandler.post(() -> {
                        if (destroyed) {
                            return;
                        }
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, authorizationUri));
                            dispatchJavascript(
                                    "window.linkDeckSpotifyAuthResult",
                                    "{\"success\":true}"
                            );
                        } catch (ActivityNotFoundException exception) {
                            Log.w(TAG, "No browser is available for Spotify sign-in.", exception);
                            dispatchJavascript(
                                    "window.linkDeckSpotifyAuthResult",
                                    "{\"success\":false,\"error\":\"No browser is available for Spotify sign-in.\"}"
                            );
                        }
                    });
                } catch (IOException | JSONException exception) {
                    Log.w(TAG, "Could not open Spotify sign-in.", exception);
                    dispatchJavascript(
                            "window.linkDeckSpotifyAuthResult",
                            "{\"success\":false,\"error\":\"Could not open Spotify sign-in. Check the PC companion and Client ID.\"}"
                    );
                }
            });
        }

        @JavascriptInterface
        public void openSpotifyUri(String spotifyUri, String contextUri) {
            if (destroyed) {
                return;
            }
            if (spotifyUri == null
                    || !spotifyUri.matches("^spotify:(playlist|track):[A-Za-z0-9]{22}$")) {
                dispatchJavascript(
                        "window.linkDeckSpotifyOpenResult",
                        "{\"success\":false,\"error\":\"Choose a Spotify playlist or song.\"}"
                );
                return;
            }

            spotifyActionExecutor.execute(() -> {
                JSONObject requestBody = new JSONObject();
                String result;
                try {
                    requestBody.put("uri", spotifyUri);
                    if (contextUri != null) {
                        requestBody.put("contextUri", contextUri);
                    }
                    result = postJson("/api/spotify/open", requestBody);
                } catch (IOException | JSONException exception) {
                    Log.w(TAG, "Could not open Spotify content on the PC.", exception);
                    result =
                            "{\"success\":false,\"error\":\"Could not reach the PC over USB. Check the connection and retry.\"}";
                }
                dispatchJavascript("window.linkDeckSpotifyOpenResult", result);
            });
        }

        @JavascriptInterface
        public void controlSpotify(String action) {
            if (destroyed) {
                return;
            }

            if (!"play".equals(action)
                    && !"pause".equals(action)
                    && !"toggle".equals(action)
                    && !"next".equals(action)
                    && !"previous".equals(action)
                    && !"shuffle".equals(action)
                    && !"smart-shuffle".equals(action)
                    && !"repeat".equals(action)) {
                dispatchJavascript(
                        "window.linkDeckSpotifyActionResult",
                        "{\"success\":false,\"error\":\"That Spotify action isn't supported.\"}"
                );
                return;
            }

            spotifyActionExecutor.execute(() -> {
                JSONObject requestBody = new JSONObject();
                String result;
                try {
                    requestBody.put("action", action);
                    result = postJson("/api/spotify/control", requestBody);
                } catch (IOException | JSONException exception) {
                    Log.w(TAG, "Could not control the Spotify session on the PC.", exception);
                    result =
                            "{\"success\":false,\"error\":\"Could not reach the PC over USB. Check the connection and retry.\"}";
                }
                dispatchJavascript("window.linkDeckSpotifyActionResult", result);
            });
        }

        @JavascriptInterface
        public void endProcess(
                int requestId,
                int processId,
                String processName,
                String executablePath,
                String startTimeTicks
        ) {
            if (destroyed) {
                return;
            }

            mainHandler.post(() -> {
                if (destroyed) {
                    return;
                }

                AlertDialog dialog = new AlertDialog.Builder(MainActivity.this)
                        .setTitle("End " + processName + "?")
                        .setMessage(
                                "The app may lose unsaved work. Protected Windows "
                                        + "and LinkDeck system processes can't be ended here."
                        )
                        .setNegativeButton("Cancel", (confirmation, which) -> confirmation.dismiss())
                        .setPositiveButton("End task", (confirmation, which) -> {
                            networkExecutor.execute(() ->
                                    endProcessConfirmed(
                                            requestId,
                                            processId,
                                            processName,
                                            executablePath,
                                            startTimeTicks
                                    )
                            );
                        })
                        .create();
                dialog.setOnShowListener(ignored -> {
                    dialog.getButton(AlertDialog.BUTTON_NEGATIVE)
                            .setTextColor(Color.rgb(174, 190, 174));
                    dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                            .setTextColor(Color.rgb(240, 170, 160));
                });
                dialog.show();
            });
        }
    }

    private void endProcessConfirmed(
            int requestId,
            int processId,
            String processName,
            String executablePath,
            String startTimeTicks
    ) {
        JSONObject requestBody = new JSONObject();
        String result;
        try {
            requestBody.put("id", processId);
            requestBody.put("name", processName);
            requestBody.put("path", executablePath);
            requestBody.put("startTimeTicks", startTimeTicks);
            requestBody.put("confirm", true);
            result = postJson("/api/processes/end", requestBody);
        } catch (IOException | JSONException exception) {
            Log.w(TAG, "Could not end the selected PC process.", exception);
            JSONObject failure = new JSONObject();
            try {
                failure.put("success", false);
                failure.put("error", "Could not end that process. Check the PC connection and retry.");
            } catch (JSONException impossible) {
                throw new IllegalStateException(impossible);
            }
            result = failure.toString();
        }

        try {
            JSONObject response = new JSONObject(result);
            response.put("requestId", requestId);
            dispatchJavascript("window.linkDeckEndTaskResult", response.toString());
        } catch (JSONException exception) {
            Log.w(TAG, "Could not read the PC process termination result.", exception);
            JSONObject failure = new JSONObject();
            try {
                failure.put("success", false);
                failure.put("requestId", requestId);
                failure.put("error", "Could not confirm the process was ended. Refresh the list.");
            } catch (JSONException impossible) {
                throw new IllegalStateException(impossible);
            }
            dispatchJavascript("window.linkDeckEndTaskResult", failure.toString());
        }
    }
}
