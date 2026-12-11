package com.grammatik.translator;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    private WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, HttpURLConnection> activeStreams = new ConcurrentHashMap<>();
    private final Object dbLock = new Object();
    private SQLiteDatabase dictDb = null;

    private volatile long lastPrewarmMs = 0L;
    private volatile String activeApiKey = DEFAULT_API_KEY;
    private volatile String activeModel = "gemini-3.5-flash-lite";

    private static final String DEFAULT_API_KEY = "";

    private static final Set<String> GERMAN_HINTS = new HashSet<>(Arrays.asList(
            "ich", "du", "er", "sie", "es", "wir", "ihr", "ist", "bin", "sind", "war", "waren",
            "habe", "hast", "hat", "haben", "habt", "nicht", "kein", "keine", "keinen",
            "und", "oder", "aber", "doch", "weil", "dass", "wenn", "obwohl", "denn",
            "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "einer",
            "mit", "auf", "f\u00fcr", "von", "zu", "zum", "zur", "bei", "aus", "nach", "seit", "wegen",
            "\u00fcber", "unter", "durch", "gegen", "ohne", "zwischen", "neben", "hinter", "vor",
            "wie", "was", "wo", "wann", "warum", "wer", "welcher", "welche", "welches",
            "kann", "kannst", "k\u00f6nnen", "muss", "m\u00fcssen", "will", "wollen", "soll", "sollen",
            "wird", "werden", "wurde", "w\u00fcrde", "heute", "gestern", "morgen", "jetzt", "schon",
            "noch", "auch", "sehr", "immer", "hier", "dort", "bitte", "danke", "hallo", "guten",
            "mich", "dich", "sich", "uns", "euch", "mir", "dir", "ihm", "ihnen", "mein", "dein", "sein"
    ));

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        // Start with soft keyboard hidden
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        // Initialize native SQLite dictionary & pre-warm TLS sockets in background (0ms UI block!)
        executor.execute(this::initOfflineDictionaryDb);
        prewarmConnectionsAsync(activeApiKey, activeModel);

        webView = findViewById(R.id.webview);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
            }
        });

        webView.addJavascriptInterface(new WebAppInterface(), "AndroidBridge");

        // Load starting page
        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Every time user returns to app, warm up mobile TLS sockets before they finish typing!
        prewarmConnectionsAsync(activeApiKey, activeModel);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        for (HttpURLConnection c : activeStreams.values()) {
            try { c.disconnect(); } catch (Exception ignored) {}
        }
        activeStreams.clear();
        synchronized (dbLock) {
            if (dictDb != null) {
                try { dictDb.close(); } catch (Exception ignored) {}
                dictDb = null;
            }
        }
        executor.shutdownNow();
    }

    private void initOfflineDictionaryDb() {
        synchronized (dbLock) {
            if (dictDb != null && dictDb.isOpen()) return;
            try {
                File dbFile = getDatabasePath("offline_dictionary.db");
                File parent = dbFile.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();

                boolean needsCopy = !dbFile.exists() || dbFile.length() < 1000000;
                if (needsCopy) {
                    File tmpFile = new File(parent, "offline_dictionary.db.tmp");
                    try (InputStream is = getAssets().open("offline_dictionary.db");
                         OutputStream os = new FileOutputStream(tmpFile)) {
                        byte[] buf = new byte[65536];
                        int len;
                        while ((len = is.read(buf)) > 0) {
                            os.write(buf, 0, len);
                        }
                        os.flush();
                    }
                    if (dbFile.exists()) dbFile.delete();
                    tmpFile.renameTo(dbFile);
                }

                if (dbFile.exists()) {
                    dictDb = SQLiteDatabase.openDatabase(
                            dbFile.getAbsolutePath(),
                            null,
                            SQLiteDatabase.OPEN_READONLY | SQLiteDatabase.NO_LOCALIZED_COLLATORS
                    );
                }
            } catch (Exception ignored) {}
        }
    }

    private void prewarmConnectionsAsync(final String apiKey, final String model) {
        long now = System.currentTimeMillis();
        if (now - lastPrewarmMs < 25000L) return;
        lastPrewarmMs = now;

        // 1. Warm Google NMT socket (0-byte 204 keep-alive)
        executor.execute(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL("https://translate.googleapis.com/generate_204").openConnection();
                c.setRequestMethod("GET");
                c.setRequestProperty("Connection", "keep-alive");
                c.setConnectTimeout(3000);
                c.setReadTimeout(3000);
                c.getResponseCode();
            } catch (Exception ignored) {
            } finally {
                if (c != null) try { c.disconnect(); } catch (Exception ignored) {}
            }
        });

        // 2. Warm Gemini API TLS socket
        if (apiKey != null && !apiKey.trim().isEmpty()) {
            final String m = (model == null || model.trim().isEmpty()) ? "gemini-3.5-flash-lite" : model.trim();
            executor.execute(() -> {
                HttpURLConnection c = null;
                try {
                    String u = "https://generativelanguage.googleapis.com/v1beta/models/" + m + "?key=" + apiKey.trim();
                    c = (HttpURLConnection) new URL(u).openConnection();
                    c.setRequestMethod("GET");
                    c.setRequestProperty("Connection", "keep-alive");
                    c.setConnectTimeout(3500);
                    c.setReadTimeout(3500);
                    InputStream is = (c.getResponseCode() < 400) ? c.getInputStream() : c.getErrorStream();
                    if (is != null) {
                        byte[] buf = new byte[1024];
                        while (is.read(buf) != -1) {}
                        is.close();
                    }
                } catch (Exception ignored) {
                } finally {
                    if (c != null) try { c.disconnect(); } catch (Exception ignored) {}
                }
            });
        }
    }

    private static String articleFromGender(String gender) {
        if (gender == null || gender.isEmpty()) return "";
        String g = gender.toLowerCase();
        if (g.contains("masc") || g.contains("mask")) return "der";
        if (g.contains("fem")) return "die";
        if (g.contains("neut")) return "das";
        return "";
    }

    private static String stripOuterPunct(String s) {
        if (s == null) return "";
        return s.trim().replaceAll("^[.,!?;:\"'()\\[\\]\\s]+|[.,!?;:\"'()\\[\\]\\s]+$", "");
    }

    private JSONObject rawDictQuery(String exactKey) {
        synchronized (dbLock) {
            if (dictDb == null || !dictDb.isOpen()) return null;
            Cursor cur = null;
            try {
                cur = dictDb.rawQuery(
                        "SELECT lang, trans, art, gender, plural, pos FROM words WHERE query = ? LIMIT 1;",
                        new String[]{exactKey}
                );
                if (cur != null && cur.moveToFirst()) {
                    String lang = cur.isNull(0) ? "" : cur.getString(0);
                    String trans = cur.isNull(1) ? "" : cur.getString(1);
                    String art = cur.isNull(2) ? "" : cur.getString(2);
                    String gender = cur.isNull(3) ? "" : cur.getString(3);
                    String plural = cur.isNull(4) ? "" : cur.getString(4);
                    String pos = cur.isNull(5) ? "" : cur.getString(5);

                    if ("en".equals(lang) && art.isEmpty() && !gender.isEmpty()) {
                        art = articleFromGender(gender);
                    }
                    if ("de".equals(lang)) {
                        art = "";
                    }

                    JSONObject obj = new JSONObject();
                    obj.put("detectedLanguage", lang);
                    obj.put("translation", trans);
                    obj.put("article", art);
                    obj.put("gender", gender);
                    obj.put("plural", plural);
                    obj.put("partOfSpeech", pos);
                    obj.put("model", "offline-dictionary");
                    return obj;
                }
            } catch (Exception ignored) {
            } finally {
                if (cur != null) cur.close();
            }
            return null;
        }
    }

    private JSONObject lookupGermanMetaInternal(String germanWord) {
        String cleaned = stripOuterPunct(germanWord).toLowerCase();
        String[] prefixes = {"der ", "die ", "das ", "ein ", "eine ", "einen ", "einem ", "einer ", "den ", "dem ", "des "};
        for (String p : prefixes) {
            if (cleaned.startsWith(p)) {
                cleaned = cleaned.substring(p.length()).trim();
                break;
            }
        }
        if (cleaned.isEmpty() || cleaned.contains(" ")) return null;

        JSONObject row = rawDictQuery(cleaned);
        if (row != null && "de".equals(row.optString("detectedLanguage")) && !row.optString("gender").isEmpty()) {
            try {
                row.put("article", articleFromGender(row.optString("gender")));
                return row;
            } catch (Exception ignored) {}
        }
        return null;
    }

    private boolean looksGerman(String text) {
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '\u00e4' || c == '\u00f6' || c == '\u00fc' || c == '\u00df' || c == '\u00c4' || c == '\u00d6' || c == '\u00dc') {
                return true;
            }
        }
        String[] tokens = text.split("[\\s,\\.!?;:\"'()\\[\\]]+");
        int validTokens = 0;
        int deHits = 0;
        String firstToken = null;
        for (String t : tokens) {
            if (t == null || t.isEmpty()) continue;
            if (firstToken == null) firstToken = t;
            validTokens++;
            if (GERMAN_HINTS.contains(t.toLowerCase())) deHits++;
        }
        if (validTokens == 1 && firstToken != null) {
            if (lookupGermanMetaInternal(firstToken) != null) return true;
            return deHits >= 1;
        }
        return deHits >= 2 || (validTokens <= 3 && deHits >= 1);
    }

    private String[] queryGtx(String text, String tl) {
        HttpURLConnection conn = null;
        try {
            String urlStr = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl="
                    + tl + "&dt=t&q=" + URLEncoder.encode(text, "UTF-8");
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", "Mozilla/5.0");
            conn.setRequestProperty("Connection", "keep-alive");
            conn.setConnectTimeout(2000);
            conn.setReadTimeout(2000);

            int code = conn.getResponseCode();
            if (code != 200) return null;

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }

            JSONArray outer = new JSONArray(sb.toString());
            String detectedSl = outer.length() > 2 && !outer.isNull(2) ? outer.optString(2, "") : "";
            JSONArray segs = outer.optJSONArray(0);
            if (segs == null) return null;

            StringBuilder out = new StringBuilder();
            for (int i = 0; i < segs.length(); i++) {
                JSONArray pair = segs.optJSONArray(i);
                if (pair != null && pair.length() > 0 && !pair.isNull(0)) {
                    out.append(pair.optString(0, ""));
                }
            }
            String result = out.toString().trim();
            if (result.isEmpty()) return null;
            return new String[]{result, detectedSl};
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
    }

    public void showSoftKeyboard() {
        if (webView != null) {
            webView.requestFocus();
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                imm.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
            }
        }
    }

    @Override
    public void onBackPressed() {
        webView.evaluateJavascript("window.handleAndroidBack ? window.handleAndroidBack() : false;", value -> {
            if ("false".equals(value) || value == null) {
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    super.onBackPressed();
                }
            }
        });
    }

    public class WebAppInterface {

        @JavascriptInterface
        public String getDefaultApiKey() {
            return DEFAULT_API_KEY;
        }

        @JavascriptInterface
        public void prewarmConnections(final String apiKey, final String model) {
            if (apiKey != null && !apiKey.trim().isEmpty()) activeApiKey = apiKey.trim();
            if (model != null && !model.trim().isEmpty()) activeModel = model.trim();
            prewarmConnectionsAsync(activeApiKey, activeModel);
        }

        @JavascriptInterface
        public void requestKeyboard() {
            mainHandler.post(() -> showSoftKeyboard());
        }

        @JavascriptInterface
        public void copyToClipboard(String text) {
            mainHandler.post(() -> {
                ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                ClipData clip = ClipData.newPlainText("German Translation", text);
                clipboard.setPrimaryClip(clip);
                Toast.makeText(MainActivity.this, "Copied to clipboard!", Toast.LENGTH_SHORT).show();
            });
        }

        @JavascriptInterface
        public void shareText(final String text, final String title) {
            mainHandler.post(() -> {
                try {
                    Intent sendIntent = new Intent();
                    sendIntent.setAction(Intent.ACTION_SEND);
                    sendIntent.putExtra(Intent.EXTRA_TEXT, text);
                    sendIntent.putExtra(Intent.EXTRA_TITLE, title);
                    sendIntent.setType("text/plain");
                    Intent shareIntent = Intent.createChooser(sendIntent, title != null ? title : "Export German History");
                    shareIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(shareIntent);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Could not open share dialog: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void showToast(String msg) {
            mainHandler.post(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }

        // TIER 0: Instant (<0.5ms) Zero-RAM Native SQLite Dictionary Lookup
        @JavascriptInterface
        public String lookupDictionary(String query) {
            if (query == null || query.trim().isEmpty()) return "";
            String cleaned = stripOuterPunct(query);
            if (cleaned.isEmpty()) return "";

            String key = cleaned.toLowerCase();
            String stripped = key;
            String[] prefixes = {"der ", "die ", "das ", "ein ", "eine ", "einen ", "einem ", "einer ", "the ", "a ", "an ", "to "};
            for (String p : prefixes) {
                if (stripped.startsWith(p)) {
                    stripped = stripped.substring(p.length()).trim();
                    break;
                }
            }
            if (stripped.contains(" ")) return "";

            JSONObject res = rawDictQuery(key);
            if (res == null && !stripped.equals(key)) {
                res = rawDictQuery(stripped);
            }

            // Quality guard: skip noisy English idiom collisions (e.g. "dog" -> "jdm. auf den Fersen sein")
            if (res != null && "en".equals(res.optString("detectedLanguage"))) {
                String t = res.optString("translation", "").trim();
                if (t.contains("jdm.") || t.contains("etw.") || t.contains("jdn.") || t.split("\\s+").length > 2) {
                    return "";
                }
            }

            if (res != null) {
                try {
                    res.put("input", query.trim());
                    return res.toString();
                } catch (Exception ignored) {}
            }
            return "";
        }

        // Fast 0.2ms reverse German noun gender/article/plural lookup
        @JavascriptInterface
        public String lookupGermanMeta(String germanWord) {
            JSONObject meta = lookupGermanMetaInternal(germanWord);
            return meta != null ? meta.toString() : "";
        }

        // Fast SQLite prefix search for the dedicated Dictionary Sheet
        @JavascriptInterface
        public String searchDictionary(String query) {
            JSONArray out = new JSONArray();
            if (query == null || query.trim().isEmpty()) return "[]";
            String q = stripOuterPunct(query).toLowerCase();
            if (q.isEmpty()) return "[]";

            synchronized (dbLock) {
                if (dictDb == null || !dictDb.isOpen()) return "[]";
                Set<String> seen = new HashSet<>();
                Cursor cur = null;
                try {
                    String stripped = q.replaceFirst("^(der|die|das|ein|eine|einen|the|a|an|to)\\s+", "");
                    cur = dictDb.rawQuery(
                            "SELECT query, lang, trans, art, gender, plural, pos FROM words "
                                    + "WHERE query = ? OR query = ? OR query LIKE ? "
                                    + "ORDER BY CASE WHEN query = ? THEN 0 WHEN query = ? THEN 1 ELSE 2 END, length(query) ASC "
                                    + "LIMIT 30;",
                            new String[]{q, stripped, stripped + "%", q, stripped}
                    );
                    while (cur != null && cur.moveToNext() && out.length() < 25) {
                        String qCol = cur.isNull(0) ? "" : cur.getString(0);
                        String lang = cur.isNull(1) ? "" : cur.getString(1);
                        String trans = cur.isNull(2) ? "" : cur.getString(2);
                        String art = cur.isNull(3) ? "" : cur.getString(3);
                        String gender = cur.isNull(4) ? "" : cur.getString(4);
                        String plural = cur.isNull(5) ? "" : cur.getString(5);
                        String pos = cur.isNull(6) ? "" : cur.getString(6);

                        boolean fromDe = "de".equals(lang);
                        String deWord = fromDe ? qCol : trans;
                        String enWord = fromDe ? trans : qCol;
                        if (art.isEmpty() && !gender.isEmpty()) art = articleFromGender(gender);

                        String dedupeKey = (deWord + "|" + enWord).toLowerCase();
                        if (seen.contains(dedupeKey)) continue;
                        seen.add(dedupeKey);

                        JSONObject item = new JSONObject();
                        item.put("de", deWord);
                        item.put("en", enWord);
                        item.put("art", art);
                        item.put("gen", gender);
                        item.put("pl", plural);
                        item.put("pos", pos);
                        item.put("fromGerman", fromDe);
                        out.put(item);
                    }
                } catch (Exception ignored) {
                } finally {
                    if (cur != null) cur.close();
                }
            }
            return out.toString();
        }

        // TIER 1: Instant Warm NMT (35 - 80ms) + Automatic Single-Word Gender Enrichment
        @JavascriptInterface
        public void callFastNmt(final String query, final String callbackId) {
            executor.execute(() -> {
                String resultJson = "";
                try {
                    if (query != null && !query.trim().isEmpty()) {
                        String cleanInput = query.trim();
                        boolean guessDe = looksGerman(cleanInput);
                        String targetLang = guessDe ? "en" : "de";

                        String[] pair = queryGtx(cleanInput, targetLang);
                        if (pair != null) {
                            String translated = pair[0];
                            String detectedSl = pair[1];

                            if ("de".equals(targetLang) && "de".equalsIgnoreCase(detectedSl)) {
                                String[] flipped = queryGtx(cleanInput, "en");
                                if (flipped != null) {
                                    translated = flipped[0];
                                    targetLang = "en";
                                }
                            } else if ("en".equals(targetLang) && "en".equalsIgnoreCase(detectedSl)) {
                                String[] flipped = queryGtx(cleanInput, "de");
                                if (flipped != null) {
                                    translated = flipped[0];
                                    targetLang = "de";
                                }
                            }

                            String detLang = "en".equals(targetLang) ? "de" : "en";
                            String art = "";
                            String gender = "";
                            String plural = "";
                            String pos = "";

                            String strippedIn = stripOuterPunct(cleanInput);
                            String[] words = strippedIn.split("\\s+");
                            boolean isSingleTerm = words.length == 1 || (words.length == 2 &&
                                    words[0].toLowerCase().matches("^(the|a|an|to|der|die|das|ein|eine)$"));

                            if (isSingleTerm) {
                                if ("en".equals(detLang)) {
                                    JSONObject meta = lookupGermanMetaInternal(translated);
                                    if (meta != null) {
                                        art = meta.optString("article", "");
                                        gender = meta.optString("gender", "");
                                        plural = meta.optString("plural", "");
                                        pos = meta.optString("partOfSpeech", "");
                                    }
                                } else {
                                    JSONObject meta = lookupGermanMetaInternal(strippedIn);
                                    if (meta != null) {
                                        art = "";
                                        gender = meta.optString("gender", "");
                                        plural = meta.optString("plural", "");
                                        pos = meta.optString("partOfSpeech", "");
                                    }
                                }
                            } else {
                                pos = "sentence";
                            }

                            JSONObject obj = new JSONObject();
                            obj.put("input", cleanInput);
                            obj.put("detectedLanguage", detLang);
                            obj.put("translation", translated);
                            obj.put("article", art);
                            obj.put("gender", gender);
                            obj.put("plural", plural);
                            obj.put("partOfSpeech", pos);
                            obj.put("model", "fast-nmt");
                            obj.put("fromFastNmt", true);
                            resultJson = obj.toString();
                        }
                    }
                } catch (Exception ignored) {}

                final String finalJson = resultJson;
                mainHandler.post(() -> {
                    String js = "window.onFastNmtResult && window.onFastNmtResult(" + JSONObject.quote(callbackId) + ", " + JSONObject.quote(finalJson) + ");";
                    webView.evaluateJavascript(js, null);
                });
            });
        }

        // Dynamic Model Discovery GET /v1beta/models
        @JavascriptInterface
        public void fetchModelsList(final String apiKey, final String callbackId) {
            executor.execute(() -> {
                String respBody = "";
                boolean ok = false;
                HttpURLConnection conn = null;
                try {
                    String urlStr = "https://generativelanguage.googleapis.com/v1beta/models?key=" + apiKey + "&pageSize=100";
                    conn = (HttpURLConnection) new URL(urlStr).openConnection();
                    conn.setRequestMethod("GET");
                    conn.setRequestProperty("Connection", "keep-alive");
                    conn.setConnectTimeout(5000);
                    conn.setReadTimeout(5000);
                    int code = conn.getResponseCode();
                    InputStream is = (code < 400) ? conn.getInputStream() : conn.getErrorStream();
                    if (is != null) {
                        StringBuilder sb = new StringBuilder();
                        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                            String line;
                            while ((line = br.readLine()) != null) sb.append(line);
                        }
                        respBody = sb.toString();
                    }
                    ok = (code == 200);
                } catch (Exception e) {
                    respBody = e.getMessage() != null ? e.getMessage() : "Network error";
                } finally {
                    if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
                }

                final boolean fOk = ok;
                final String fResp = respBody;
                mainHandler.post(() -> {
                    String js = "window.onGeminiResult && window.onGeminiResult(" + JSONObject.quote(callbackId) + ", " + fOk + ", " + JSONObject.quote(fResp) + ");";
                    webView.evaluateJavascript(js, null);
                });
            });
        }

        // TIER 2: Native Pooled Keep-Alive SSE Streaming Gemini Call
        @JavascriptInterface
        public void callGeminiStream(final String model, final String apiKey, final String payloadJson, final String streamId) {
            executor.execute(() -> {
                HttpURLConnection conn = null;
                try {
                    String urlStr = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":streamGenerateContent?alt=sse&key=" + apiKey;
                    conn = (HttpURLConnection) new URL(urlStr).openConnection();
                    activeStreams.put(streamId, conn);

                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                    conn.setRequestProperty("Accept", "text/event-stream");
                    conn.setRequestProperty("Connection", "keep-alive");
                    conn.setConnectTimeout(10000);
                    conn.setReadTimeout(12000);
                    conn.setDoOutput(true);

                    byte[] postBytes = payloadJson.getBytes(StandardCharsets.UTF_8);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(postBytes);
                    }

                    int code = conn.getResponseCode();
                    if (code != 200) {
                        String errBody = "";
                        InputStream es = conn.getErrorStream();
                        if (es != null) {
                            StringBuilder sb = new StringBuilder();
                            try (BufferedReader br = new BufferedReader(new InputStreamReader(es, StandardCharsets.UTF_8))) {
                                String line;
                                while ((line = br.readLine()) != null) sb.append(line);
                            }
                            errBody = sb.toString();
                        }
                        final String errMsg = "HTTP " + code + ": " + errBody;
                        mainHandler.post(() -> {
                            String js = "window.onGeminiStreamError && window.onGeminiStreamError(" + JSONObject.quote(streamId) + ", " + JSONObject.quote(errMsg) + ");";
                            webView.evaluateJavascript(js, null);
                        });
                        return;
                    }

                    try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) {
                            if (!activeStreams.containsKey(streamId)) return;
                            String trimmed = line.trim();
                            if (trimmed.startsWith("data:")) {
                                final String jsonChunk = trimmed.substring(5).trim();
                                if (jsonChunk.isEmpty() || "[DONE]".equals(jsonChunk)) continue;
                                mainHandler.post(() -> {
                                    String js = "window.onGeminiStreamRawChunk && window.onGeminiStreamRawChunk(" + JSONObject.quote(streamId) + ", " + JSONObject.quote(jsonChunk) + ");";
                                    webView.evaluateJavascript(js, null);
                                });
                            }
                        }
                    }

                    if (activeStreams.containsKey(streamId)) {
                        mainHandler.post(() -> {
                            String js = "window.onGeminiStreamEnd && window.onGeminiStreamEnd(" + JSONObject.quote(streamId) + ");";
                            webView.evaluateJavascript(js, null);
                        });
                    }
                } catch (Exception e) {
                    if (activeStreams.containsKey(streamId)) {
                        final String errMsg = e.getMessage() != null ? e.getMessage() : "Stream error";
                        mainHandler.post(() -> {
                            String js = "window.onGeminiStreamError && window.onGeminiStreamError(" + JSONObject.quote(streamId) + ", " + JSONObject.quote(errMsg) + ");";
                            webView.evaluateJavascript(js, null);
                        });
                    }
                } finally {
                    activeStreams.remove(streamId);
                    if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void abortGeminiStream(final String streamId) {
            HttpURLConnection conn = activeStreams.remove(streamId);
            if (conn != null) {
                executor.execute(() -> {
                    try { conn.disconnect(); } catch (Exception ignored) {}
                });
            }
        }

        @JavascriptInterface
        public void callGemini(final String model, final String apiKey, final String payloadJson, final String callbackId) {
            executor.execute(() -> {
                String responseText = "";
                boolean success = false;
                HttpURLConnection conn = null;
                try {
                    String urlStr = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + apiKey;
                    URL url = new URL(urlStr);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                    conn.setRequestProperty("Connection", "keep-alive");
                    conn.setConnectTimeout(10000);
                    conn.setReadTimeout(10000);
                    conn.setDoOutput(true);

                    byte[] postBytes = payloadJson.getBytes(StandardCharsets.UTF_8);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(postBytes);
                    }

                    int code = conn.getResponseCode();
                    InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
                    if (is != null) {
                        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                            StringBuilder sb = new StringBuilder();
                            String line;
                            while ((line = br.readLine()) != null) sb.append(line);
                            responseText = sb.toString();
                        }
                    }
                    success = (code == 200);
                    if (!success && !responseText.startsWith("HTTP ")) {
                        responseText = "HTTP " + code + ": " + responseText;
                    }
                } catch (Exception e) {
                    responseText = "{\"error\": " + JSONObject.quote(e.getMessage() != null ? e.getMessage() : "Network error") + "}";
                    success = false;
                } finally {
                    if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
                }

                final boolean finalSuccess = success;
                final String finalResp = responseText;
                mainHandler.post(() -> {
                    String js = "window.onGeminiResult && window.onGeminiResult(" + JSONObject.quote(callbackId) + ", " + finalSuccess + ", " + JSONObject.quote(finalResp) + ");";
                    webView.evaluateJavascript(js, null);
                });
            });
        }
    }
}
