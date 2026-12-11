# German Translator (Android)

A fast, lightweight Android **German ↔ English translator**, **German text proofreader**, and **AI grammar tutor** built with a native Android WebView + Java bridge, a `342k+`-entry offline SQLite dictionary, instant NMT previews, and hedged streaming Google Gemini.

## Key Features

- **3-Tier Ultra-Fast Speed Pipeline**:
  - **Tier 0 (< 0.5 ms)**: Native Android SQLite offline dictionary (`342k+` entries) + in-memory cache — instant word translations, articles, genders, and plurals even offline.
  - **Tier 1 (~35–80 ms)**: Native keep-alive NMT sentence preview + automatic offline single-word German gender/article enrichment while Gemini streams in.
  - **Tier 2 (~315–750 ms)**: 650 ms hedged SSE streaming via native `HttpURLConnection` (`gemini-3.5-flash-lite` → `gemini-flash-lite-latest` → `gemini-3.6-flash`) with progressive card-by-card rendering, socket pre-warming on launch/resume, and non-blocking stream cancellation.
- **250 ms Speculative Typing-Pause Prefetch**: Silently prefetches free local SQLite / NMT previews when you pause typing — zero Gemini tokens spent until you tap Translate.
- **Rich German Learning Cards**:
  - Color-coded gender pills: 🔵 **`MASCULINE (der)`**, 🔴 **`FEMININE (die)`**, 🟢 **`NEUTER (das)`**, 🟣 **`PLURAL`**.
  - Synonyms & usage nuances, verb conjugations, preposition/case governance, grammar tips (including nominative, **genitive singular**, and plural), and two distinct everyday/formal bilingual examples.
  - Full-sentence translation mode (translates entire sentences naturally without collapsing to a single keyword).
- **German Proofing Tab**:
  - Top-anchored large text box so you can compare your original German writing directly against corrections.
  - Corrects grammar, cases, word order, spelling, and naturalness with clear explanations and native rewrites.
- **AI Grammar Chat Tab**:
  - Multi-turn German tutor chat with streaming responses and conversation history.
- **Future-Proof Model Settings**:
  - Live `/v1beta/models` discovery, automatic `thinkingConfig` compatibility fallback, editable model selector, and one-tap parallel **`Auto-Benchmark`** in Settings.

## Install (APK)

1. Download **`GermanTranslator.apk`** from **[GitHub Releases](../../releases)** (the `342k+`-word offline dictionary is already bundled inside the APK).
2. Install the APK on your Android phone (Android 5.0+ / API 21+).
3. Open **Settings** (⋮ menu) and paste your free Google Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).

## Build From Source (Windows PowerShell)

No Gradle or Android Studio required — builds directly using JDK 17 + Android SDK build-tools `34.0.0`:

1. Download `offline_dictionary.db` from **[GitHub Releases](../../releases)** and place it in `assets/offline_dictionary.db`.
2. Point either `$env:ANDROID_TOOLCHAIN` (folder containing `jdk*` and `sdk\`) or `$env:JAVA_HOME` + `$env:ANDROID_HOME`, then run:

```powershell
powershell -ExecutionPolicy Bypass -File .\build_apk.ps1
```

This compiles resources (`aapt2`), Java sources (`javac`), DEX bytecode (`d8`), aligns (`zipalign`), and signs `GermanTranslator.apk`.

## Desktop Browser Preview

Run `test_mobile_preview.bat` on Windows to open a phone-sized (`412×880`) Edge preview of `assets/index.html`.
