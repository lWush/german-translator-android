// ==========================================
// CONFIGURATION & STATE
// ==========================================
const DEFAULT_CONFIG = {
  apiKey: "",
  model: "gemini-3.5-flash-lite"
};

const SEED_FAST_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3.6-flash"
];

const GeminiModelRegistry = {
  discovered: [...SEED_FAST_MODELS],
  rankedPool: [...SEED_FAST_MODELS],
  // 0 = thinkingLevel:"minimal", 2 = omit thinkingConfig (auto-downgraded on HTTP 400)
  thinkingModes: {
    "gemini-3.7-flash": 2,
    "gemini-3.8-flash": 2,
    "gemini-flash-latest": 2
  },
  discoveryStarted: false,

  getOrderedModels(preferred) {
    const out = [];
    if (preferred && preferred.trim()) out.push(preferred.trim());
    for (const m of this.rankedPool) {
      if (!out.includes(m)) out.push(m);
    }
    for (const m of SEED_FAST_MODELS) {
      if (!out.includes(m)) out.push(m);
    }
    return out;
  },

  getThinkingMode(model) {
    if (!model) return 0;
    const low = model.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(this.thinkingModes, low)) {
      return this.thinkingModes[low];
    }
    if (low.startsWith('gemma')) return 2;
    return 0;
  },

  tryDowngradeThinking(model, errMsg) {
    if (!model || !errMsg) return false;
    const lowErr = String(errMsg).toLowerCase();
    if (!lowErr.includes('thinking')) return false;
    const lowM = model.toLowerCase();
    if ((this.thinkingModes[lowM] ?? 0) < 2) {
      this.thinkingModes[lowM] = 2;
      return true;
    }
    return false;
  },

  buildPayload(model, systemInstruction, userText, opts = {}) {
    const isGemma = (model || '').toLowerCase().startsWith('gemma');
    const tMode = this.getThinkingMode(model);
    const genCfg = {
      temperature: opts.temperature !== undefined ? opts.temperature : 0.15
    };
    if (opts.maxOutputTokens) genCfg.maxOutputTokens = opts.maxOutputTokens;
    if (opts.jsonMime && !isGemma) genCfg.responseMimeType = "application/json";
    if (tMode === 0) {
      genCfg.thinkingConfig = { thinkingLevel: "minimal" };
    }

    const payload = { generationConfig: genCfg };

    if (opts.contentsOverride) {
      if (systemInstruction && !isGemma) {
        payload.systemInstruction = { parts: [{ text: systemInstruction }] };
      }
      payload.contents = opts.contentsOverride;
      return payload;
    }

    if (systemInstruction && !isGemma) {
      payload.systemInstruction = { parts: [{ text: systemInstruction }] };
      payload.contents = [{ role: "user", parts: [{ text: userText }] }];
    } else {
      const merged = systemInstruction ? `${systemInstruction}

${userText}` : userText;
      payload.contents = [{ role: "user", parts: [{ text: merged }] }];
    }
    return payload;
  },

  updateModelDatalist() {
    const dl = document.getElementById('modelDatalist');
    if (!dl) return;
    dl.innerHTML = '';
    const unique = new Set(this.discovered);
    if (appConfig.model) unique.add(appConfig.model);
    unique.forEach(m => {
      const opt = document.createElement('option');
      opt.value = m;
      dl.appendChild(opt);
    });
  },

  async discoverFastModels(apiKey) {
    if (!apiKey) return [...this.discovered];
    try {
      let raw = '';
      if (window.AndroidBridge && window.AndroidBridge.fetchModelsList) {
        raw = await new Promise((resolve, reject) => {
          const cbId = 'models_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
          pendingCallbacks[cbId] = (ok, txt) => ok ? resolve(txt) : reject(new Error(txt));
          window.AndroidBridge.fetchModelsList(apiKey, cbId);
        });
      } else {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}&pageSize=100`);
        if (res.ok) raw = await res.text();
      }

      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && Array.isArray(obj.models)) {
          const found = [...SEED_FAST_MODELS];
          const extras = [];
          for (const m of obj.models) {
            const name = (m.name || '').replace('models/', '').trim();
            const low = name.toLowerCase();
            const methods = m.supportedGenerationMethods || [];
            if (!methods.includes('generateContent')) continue;
            if (!(low.includes('flash') || low.includes('lite'))) continue;
            if (low.includes('tts') || low.includes('image') || low.includes('audio') || low.includes('omni') || low.includes('live')) continue;
            if (low.includes('2.0') || low.includes('2.5') || low.includes('1.5') || low.includes('3.1-flash-lite')) continue;
            if (!found.includes(name) && !extras.includes(name)) extras.push(name);
          }
          extras.sort((a, b) => {
            const al = a.toLowerCase().includes('lite');
            const bl = b.toLowerCase().includes('lite');
            if (al !== bl) return al ? -1 : 1;
            return b.localeCompare(a);
          });
          this.discovered = [...found, ...extras];
          this.updateModelDatalist();
        }
      }
    } catch (e) {}
    return [...this.discovered];
  },

  refreshBackground(apiKey) {
    if (this.discoveryStarted || !apiKey) return;
    this.discoveryStarted = true;
    this.discoverFastModels(apiKey).catch(() => {});
  }
};

let appConfig = { ...DEFAULT_CONFIG };
let currentResult = null;
let chatHistory = [];
const pendingCallbacks = {};

// ==========================================
// DOM ELEMENTS
// ==========================================
const dom = {
  // Top bar
  topBarTitle: document.getElementById('topBarTitle'),
  btnMenu: document.getElementById('btnMenu'),
  btnOpenSettings: document.getElementById('btnOpenSettings'),
  btnCloseSettings: document.getElementById('btnCloseSettings'),
  settingsModal: document.getElementById('settingsModal'),
  headerModelBadge: document.getElementById('headerModelBadge'),

  // Tabs
  tabTranslator: document.getElementById('tabTranslator'),
  tabChat: document.getElementById('tabChat'),
  tabProofing: document.getElementById('tabProofing'),
  navTranslator: document.getElementById('navTranslator'),
  navChat: document.getElementById('navChat'),
  navProofing: document.getElementById('navProofing'),

  // Translator
  frmTranslate: document.getElementById('frmTranslate'),
  translateEmptyState: document.getElementById('translateEmptyState'),
  txtTranslateInput: document.getElementById('txtTranslateInput'),
  btnClearInput: document.getElementById('btnClearInput'),
  btnTranslate: document.getElementById('btnTranslate'),
  btnOpenHistory: document.getElementById('btnOpenHistory'),
  translateLoader: document.getElementById('translateLoader'),
  loaderStatusText: document.getElementById('loaderStatusText'),
  resultCard: document.getElementById('resultCard'),
  resDirection: document.getElementById('resDirection'),
  resHistoryStatus: document.getElementById('resHistoryStatus'),
  btnCopyTranslation: document.getElementById('btnCopyTranslation'),
  resPrimary: document.getElementById('resPrimary'),
  resGender: document.getElementById('resGender'),
  resPos: document.getElementById('resPos'),
  resPlural: document.getElementById('resPlural'),
  resVerbBox: document.getElementById('resVerbBox'),
  resVerbForms: document.getElementById('resVerbForms'),
  resGovBox: document.getElementById('resGovBox'),
  resGovernance: document.getElementById('resGovernance'),
  resSynonymsBox: document.getElementById('resSynonymsBox'),
  resSynonymsList: document.getElementById('resSynonymsList'),
  resTipBox: document.getElementById('resTipBox'),
  resGrammarTip: document.getElementById('resGrammarTip'),
  resExampleBox: document.getElementById('resExampleBox'),
  resExamplesList: document.getElementById('resExamplesList'),

  // Chat
  chatFeed: document.getElementById('chatFeed'),
  txtChatInput: document.getElementById('txtChatInput'),
  btnSendChat: document.getElementById('btnSendChat'),

  // Proofing
  proofingEmptyState: document.getElementById('proofingEmptyState'),
  txtProofingInput: document.getElementById('txtProofingInput'),
  btnClearProofing: document.getElementById('btnClearProofing'),
  proofingCharCount: document.getElementById('proofingCharCount'),
  btnProofread: document.getElementById('btnProofread'),
  proofingLoader: document.getElementById('proofingLoader'),
  proofingResults: document.getElementById('proofingResults'),
  proofCefr: document.getElementById('proofCefr'),
  proofIssueCount: document.getElementById('proofIssueCount'),
  btnCopyProofed: document.getElementById('btnCopyProofed'),
  proofCorrectedText: document.getElementById('proofCorrectedText'),
  proofMistakesList: document.getElementById('proofMistakesList'),
  proofTipsCard: document.getElementById('proofTipsCard'),
  proofTipsList: document.getElementById('proofTipsList'),

  // Dictionary Sheet
  btnOpenDictionary: document.getElementById('btnOpenDictionary'),
  dictionaryModal: document.getElementById('dictionaryModal'),
  dictionarySheet: document.getElementById('dictionarySheet'),
  btnCloseDictionary: document.getElementById('btnCloseDictionary'),
  txtDictSearch: document.getElementById('txtDictSearch'),
  btnClearDict: document.getElementById('btnClearDict'),
  dictResultsList: document.getElementById('dictResultsList'),

  // History Bottom Sheet
  historySheetBackdrop: document.getElementById('historySheetBackdrop'),
  historySheet: document.getElementById('historySheet'),
  historyCountBadge: document.getElementById('historyCountBadge'),
  historyList: document.getElementById('historyList'),
  btnExportCsv: document.getElementById('btnExportCsv'),
  btnExportJson: document.getElementById('btnExportJson'),
  btnClearHistory: document.getElementById('btnClearHistory'),
  btnCloseHistory: document.getElementById('btnCloseHistory'),

  // Settings
  cfgApiKey: document.getElementById('cfgApiKey'),
  cfgModel: document.getElementById('cfgModel'),
  btnProbeModel: document.getElementById('btnProbeModel'),
  probeResultText: document.getElementById('probeResultText'),
  btnModalExportCsv: document.getElementById('btnModalExportCsv'),
  btnModalExportJson: document.getElementById('btnModalExportJson'),
  btnSaveSettings: document.getElementById('btnSaveSettings'),

  // Toast
  copyToast: document.getElementById('copyToast'),
  toastMsg: document.getElementById('toastMsg')
};

// ==========================================
// TOAST & CLICKABLE TEXT SYSTEM
// ==========================================
let toastTimer = null;
function showCopyToast(msg = "Copied to clipboard") {
  if (!dom.copyToast) return;
  dom.toastMsg.textContent = msg;
  dom.copyToast.style.display = 'flex';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.copyToast.style.display = 'none';
  }, 1500);
}

function copyText(text, label = "Copied to clipboard") {
  if (!text) return;
  const clean = text.trim();
  if (!clean) return;
  if (window.AndroidBridge && window.AndroidBridge.copyToClipboard) {
    window.AndroidBridge.copyToClipboard(clean);
  } else {
    navigator.clipboard.writeText(clean);
  }
  showCopyToast(label);
}


// ==========================================
// TIER 0: NATIVE ZERO-RAM SQLITE DICTIONARY (342k+ Words, <0.5ms)
// ==========================================
function lookupOfflineWord(query) {
  if (!query || !query.trim()) return null;
  if (window.AndroidBridge && window.AndroidBridge.lookupDictionary) {
    try {
      const raw = window.AndroidBridge.lookupDictionary(query.trim());
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.translation) {
          parsed.fromOffline = true;
          return parsed;
        }
      }
    } catch (e) {}
  }
  return null;
}

function lookupGermanMeta(germanWord) {
  if (!germanWord || !germanWord.trim()) return null;
  if (window.AndroidBridge && window.AndroidBridge.lookupGermanMeta) {
    try {
      const raw = window.AndroidBridge.lookupGermanMeta(germanWord.trim());
      if (raw) return JSON.parse(raw);
    } catch (e) {}
  }
  return null;
}

function openDictionaryWindow(searchWord) {
  if (!dom.dictionaryModal) return;
  dom.dictionaryModal.style.display = 'flex';
  const cleanWord = (searchWord || '').trim();
  if (cleanWord) {
    dom.txtDictSearch.value = cleanWord;
    dom.btnClearDict.style.display = 'inline-block';
    renderDictionarySearch(cleanWord);
  } else {
    dom.txtDictSearch.focus();
  }
}

function closeDictionaryWindow() {
  if (dom.dictionaryModal) {
    dom.dictionaryModal.style.display = 'none';
  }
}

function renderDictionarySearch(query) {
  if (!dom.dictResultsList) return;
  if (!query || !query.trim()) {
    dom.dictResultsList.innerHTML = `
      <div class="empty-state" style="padding: 40px 20px; text-align: center; color: var(--text-muted);">
        <p>Type any word above or double-click text in other tabs<br>to inspect 342,000+ German & English dictionary entries!</p>
      </div>`;
    return;
  }

  let results = [];
  if (window.AndroidBridge && window.AndroidBridge.searchDictionary) {
    try {
      const raw = window.AndroidBridge.searchDictionary(query.trim());
      if (raw) results = JSON.parse(raw);
    } catch (e) {}
  }

  if (!results || results.length === 0) {
    dom.dictResultsList.innerHTML = `
      <div class="empty-state" style="padding: 40px 20px; text-align: center; color: var(--text-muted);">
        <p>No exact match for "<strong>${escapeHtml(query)}</strong>" in offline dictionary.</p>
        <button class="dict-action-btn" style="margin: 12px auto; display: block;" onclick="sendWordToTranslator('${escapeHtml(query).replace(/'/g, "\\'")}')">
          ✨ Translate with AI instead
        </button>
      </div>`;
    return;
  }

  let html = '';
  results.forEach(res => {
    let artClass = '';
    if (res.art === 'der') artClass = 'dict-art-der';
    else if (res.art === 'die') artClass = 'dict-art-die';
    else if (res.art === 'das') artClass = 'dict-art-das';

    const genderTag = res.gen ? `<span class="pill pill-gender" style="font-size:10px;padding:2px 6px;">${escapeHtml(res.gen).toUpperCase()}</span>` : '';
    const posTag = res.pos ? `<span class="pill pill-pos" style="font-size:10px;padding:2px 6px;">${escapeHtml(res.pos).toUpperCase()}</span>` : '';
    const plTag = res.pl ? `<span class="pill pill-plural" style="font-size:10px;padding:2px 6px;">PL: ${escapeHtml(res.pl)}</span>` : '';

    const escapedDe = escapeHtml(res.de).replace(/'/g, "\\'");
    html += `
      <div class="dict-card">
        <div class="dict-card-top">
          ${res.art ? `<span class="dict-art ${artClass}">${escapeHtml(res.art)}</span>` : ''}
          <span class="dict-word-de">${escapeHtml(res.de)}</span>
          ${genderTag}
          ${posTag}
          ${plTag}
        </div>
        <div class="dict-meaning-en">${escapeHtml(res.en)}</div>
        <button class="dict-action-btn" onclick="sendWordToTranslator('${escapedDe}')">
          ✨ Open in AI Translator
        </button>
      </div>`;
  });

  dom.dictResultsList.innerHTML = html;
}

// ==========================================
// TIER 1: INSTANT WARM NMT + SPECULATIVE PREFETCH CACHE (35 - 80ms)
// ==========================================
const SpeculativeNmtCache = new Map();
const pendingNmtCallbacks = {};

window.onFastNmtResult = function(cbId, jsonStr) {
  const cb = pendingNmtCallbacks[cbId];
  if (cb) {
    delete pendingNmtCallbacks[cbId];
    cb(jsonStr);
  }
};

function getSpeculativeNmt(query) {
  if (!query) return null;
  return SpeculativeNmtCache.get(query.trim().toLowerCase()) || null;
}

function setSpeculativeNmt(query, val) {
  if (!query || !val) return;
  const k = query.trim().toLowerCase();
  SpeculativeNmtCache.set(k, val);
  if (SpeculativeNmtCache.size > 60) {
    const first = SpeculativeNmtCache.keys().next().value;
    SpeculativeNmtCache.delete(first);
  }
}

async function callFastNmt(query, signal) {
  const clean = (query || '').trim();
  if (!clean) return null;

  const existing = getSpeculativeNmt(clean);
  if (existing) return existing;
  if (signal && signal.aborted) return null;

  // Native Android bridge (zero CORS, pooled keep-alive, instant SQLite gender enrichment!)
  if (window.AndroidBridge && window.AndroidBridge.callFastNmt) {
    return new Promise((resolve) => {
      const cbId = 'nmt_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
      const onAbort = () => {
        delete pendingNmtCallbacks[cbId];
        resolve(null);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      pendingNmtCallbacks[cbId] = (jsonStr) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (!jsonStr || (signal && signal.aborted)) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(jsonStr);
          if (parsed && parsed.translation) {
            setSpeculativeNmt(clean, parsed);
            resolve(parsed);
            return;
          }
        } catch (e) {}
        resolve(null);
      };
      window.AndroidBridge.callFastNmt(clean, cbId);
    });
  }

  // Browser preview fallback (test_mobile_preview.bat)
  try {
    const looksDe = /[äöüÄÖÜß]/.test(clean) || /\b(ich|ist|und|nicht|der|die|das|habe|bin|wir|mit|auf|für|wie|was|wo)\b/i.test(clean);
    let tl = looksDe ? 'en' : 'de';
    const fetchGtx = async (target) => {
      const u = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${target}&dt=t&q=${encodeURIComponent(clean)}`;
      const r = await fetch(u, { signal });
      if (!r.ok) return null;
      const arr = await r.json();
      const tr = (arr[0] || []).map(x => x && x[0] ? x[0] : '').join('').trim();
      return { tr, sl: arr[2] || '' };
    };
    let out = await fetchGtx(tl);
    if (!out || !out.tr) return null;
    if (tl === 'de' && out.sl === 'de') {
      const f = await fetchGtx('en');
      if (f && f.tr) { out = f; tl = 'en'; }
    }
    const res = {
      input: clean,
      detectedLanguage: tl === 'en' ? 'de' : 'en',
      translation: out.tr,
      article: '',
      gender: '',
      plural: '',
      partOfSpeech: clean.includes(' ') ? 'sentence' : '',
      model: 'fast-nmt',
      fromFastNmt: true
    };
    setSpeculativeNmt(clean, res);
    return res;
  } catch (e) {
    return null;
  }
}

window.sendWordToTranslator = function(word) {
  closeDictionaryWindow();
  switchTab('translator');
  dom.txtTranslateInput.value = word;
  performTranslation();
};


// ==========================================
// LOCAL CACHING (Peak Hour Optimization)
// ==========================================
const LocalCache = {
  prefix: 'gt_cache_v2_',
  memMap: new Map(),
  maxMem: 400,

  get(key) {
    if (!key) return null;
    const k = key.trim().toLowerCase();
    if (this.memMap.has(k)) return this.memMap.get(k);
    try {
      const stored = localStorage.getItem(this.prefix + k);
      if (stored) {
        const item = JSON.parse(stored);
        this.memMap.set(k, item);
        return item;
      }
    } catch (e) {}
    return null;
  },

  set(key, val) {
    if (!key || !val) return;
    const k = key.trim().toLowerCase();
    const toSave = { ...val, cachedAt: Date.now() };
    this.memMap.set(k, toSave);
    if (this.memMap.size > this.maxMem) {
      const first = this.memMap.keys().next().value;
      this.memMap.delete(first);
    }
    try {
      localStorage.setItem(this.prefix + k, JSON.stringify(toSave));
    } catch (e) {
      this.prune();
    }
  },

  prune() {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(this.prefix)) keys.push(k);
      }
      keys.slice(0, Math.ceil(keys.length * 0.25)).forEach(k => localStorage.removeItem(k));
    } catch (e) {}
  },

  warm() {
    try {
      const hist = getLocalHistory();
      if (Array.isArray(hist)) {
        hist.forEach(item => {
          if (item && item.input) {
            const k = item.input.trim().toLowerCase();
            if (!this.memMap.has(k)) {
              this.memMap.set(k, item);
            }
          }
        });
      }
    } catch (e) {}
  }
};

// ==========================================
// TIER 2: 650ms HEDGED STREAMING RACE (Zero Buffer Corruption + Auto-Downgrade)
// ==========================================
const activeStreamCallbacks = {};

async function invokeHedgedGeminiStream(payloadOrBuilder, callbacks = {}) {
  const raceModels = GeminiModelRegistry.getOrderedModels(appConfig.model || 'gemini-3.5-flash-lite');
  const extSignal = callbacks.signal || null;

  return new Promise((resolve, reject) => {
    let winnerFound = false;
    let streamOwner = -1;
    const abortFns = [];
    let activeAttempts = 0;
    const errors = [];

    const abortAll = () => {
      abortFns.forEach(fn => { try { fn(); } catch (e) {} });
    };

    if (extSignal) {
      if (extSignal.aborted) {
        reject(new Error('Aborted'));
        return;
      }
      extSignal.addEventListener('abort', () => {
        winnerFound = true;
        abortAll();
        reject(new Error('Aborted'));
      }, { once: true });
    }

    function startModelAttempt(model, attemptIndex, isRetry = false) {
      if (winnerFound || (extSignal && extSignal.aborted)) return;
      if (!isRetry) activeAttempts++;

      let hasStreamedChunk = false;
      let abortRequested = false;
      let attemptBuffer = "";

      if (callbacks.onStatus && streamOwner === -1) {
        callbacks.onStatus(`Querying ${model}...`, model, attemptIndex);
      }

      const hedgeDelay = attemptIndex === 0 ? 650 : 950;
      const hedgeTimer = setTimeout(() => {
        if (!winnerFound && !hasStreamedChunk && !abortRequested && streamOwner === -1) {
          const nextIndex = attemptIndex + 1;
          if (nextIndex < raceModels.length) {
            const hedgedModel = raceModels[nextIndex];
            if (callbacks.onHedgeTriggered) {
              callbacks.onHedgeTriggered(model, hedgedModel);
            }
            startModelAttempt(hedgedModel, nextIndex, false);
          }
        }
      }, hedgeDelay);

      const abortController = new AbortController();
      const abortThis = () => {
        abortRequested = true;
        clearTimeout(hedgeTimer);
        try { abortController.abort(); } catch (e) {}
      };
      abortFns.push(abortThis);

      const payload = (typeof payloadOrBuilder === 'function')
        ? payloadOrBuilder(model)
        : payloadOrBuilder;

      streamGeminiModel(model, appConfig.apiKey, payload, {
        signal: abortController.signal,
        onChunk: (chunkText) => {
          if (winnerFound || abortRequested) return;
          hasStreamedChunk = true;
          clearTimeout(hedgeTimer);
          attemptBuffer += chunkText;

          // Lock progressive UI callbacks to the FIRST model that emits tokens!
          if (streamOwner === -1) {
            streamOwner = attemptIndex;
          }
          if (streamOwner === attemptIndex && callbacks.onChunk) {
            callbacks.onChunk(chunkText, model, attemptBuffer);
          }
        },
        onComplete: (fullText) => {
          clearTimeout(hedgeTimer);
          if (winnerFound || abortRequested) return;
          const finalTxt = (fullText || attemptBuffer || '').trim();
          if (!finalTxt) {
            handleAttemptError(new Error('Empty response'));
            return;
          }
          winnerFound = true;
          abortAll();
          resolve({ modelWon: model, text: finalTxt, wasHedged: attemptIndex > 0 });
        },
        onError: (err) => {
          clearTimeout(hedgeTimer);
          if (winnerFound || abortRequested) return;
          const errStr = err && err.message ? err.message : String(err);

          // Future-proof: if a new model rejects thinkingConfig with HTTP 400, auto-downgrade and retry once!
          if (!isRetry && errStr.includes('400') && GeminiModelRegistry.tryDowngradeThinking(model, errStr)) {
            startModelAttempt(model, attemptIndex, true);
            return;
          }
          handleAttemptError(err);
        }
      });

      function handleAttemptError(err) {
        errors.push({ model, error: err });
        activeAttempts--;
        if (!winnerFound && activeAttempts <= 0) {
          const nextIndex = attemptIndex + 1;
          if (nextIndex < raceModels.length) {
            startModelAttempt(raceModels[nextIndex], nextIndex, false);
          } else {
            reject(new Error("All hedged models failed: " + errors.map(e => e.model + ': ' + (e.error && e.error.message ? e.error.message : e.error)).join('; ')));
          }
        }
      }
    }

    startModelAttempt(raceModels[0], 0, false);
  });
}

// ==========================================
// SSE STREAMING ENGINE (Native Keep-Alive Bridge + Fetch Fallback)
// ==========================================
async function streamGeminiModel(model, apiKey, payload, handlers) {
  const streamId = "stream_" + Date.now() + "_" + Math.floor(Math.random() * 100000);
  let accumulated = "";

  if (window.AndroidBridge && window.AndroidBridge.callGeminiStream) {
    activeStreamCallbacks[streamId] = {
      onChunk: (jsonChunk) => {
        try {
          const parsed = JSON.parse(jsonChunk);
          if (parsed && parsed.candidates && parsed.candidates[0] && parsed.candidates[0].content) {
            const part = parsed.candidates[0].content.parts[0];
            if (part && part.text) {
              accumulated += part.text;
              handlers.onChunk(part.text);
            }
          }
        } catch (e) {}
      },
      onEnd: () => {
        delete activeStreamCallbacks[streamId];
        handlers.onComplete(accumulated);
      },
      onError: (errMsg) => {
        delete activeStreamCallbacks[streamId];
        handlers.onError(new Error(errMsg));
      }
    };
    if (handlers.signal) {
      handlers.signal.addEventListener('abort', () => {
        delete activeStreamCallbacks[streamId];
        if (window.AndroidBridge && window.AndroidBridge.abortGeminiStream) {
          try { window.AndroidBridge.abortGeminiStream(streamId); } catch (e) {}
        }
      });
    }

    window.AndroidBridge.callGeminiStream(model, apiKey, JSON.stringify(payload), streamId);
    return;
  }

  // Web / fetch ReadableStream fallback:
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: handlers.signal
    });

    if (!response.ok) {
      let bodyErr = '';
      try { bodyErr = await response.text(); } catch (e) {}
      throw new Error(`HTTP ${response.status}: ${bodyErr || response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('data:')) {
          const jsonStr = trimmed.slice(5).trim();
          if (!jsonStr || jsonStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(jsonStr);
            if (parsed && parsed.candidates && parsed.candidates[0] && parsed.candidates[0].content) {
              const part = parsed.candidates[0].content.parts[0];
              if (part && part.text) {
                accumulated += part.text;
                handlers.onChunk(part.text);
              }
            }
          } catch (err) {}
        }
      }
    }

    handlers.onComplete(accumulated);
  } catch (err) {
    if (handlers.signal && handlers.signal.aborted) return;
    handlers.onError(err);
  }
}

window.onGeminiStreamRawChunk = function(streamId, jsonChunk) {
  if (activeStreamCallbacks[streamId]) activeStreamCallbacks[streamId].onChunk(jsonChunk);
};

window.onGeminiStreamEnd = function(streamId) {
  if (activeStreamCallbacks[streamId]) activeStreamCallbacks[streamId].onEnd();
};

window.onGeminiStreamError = function(streamId, errMsg) {
  if (activeStreamCallbacks[streamId]) activeStreamCallbacks[streamId].onError(errMsg);
};

// ==========================================
// INITIALIZATION & AUTO-KEYBOARD
// ==========================================
window.focusTranslateInput = function() {
  if (dom.txtTranslateInput) {
    dom.txtTranslateInput.focus();
  }
};

function init() {
  loadConfig();

  if (window.AndroidBridge && window.AndroidBridge.getDefaultApiKey) {
    const bridgeKey = window.AndroidBridge.getDefaultApiKey();
    if (bridgeKey && !appConfig.apiKey) {
      appConfig.apiKey = bridgeKey;
      saveConfig();
    }
  }

  setupEventListeners();
  updateHeaderBadge();
  LocalCache.warm();
  GeminiModelRegistry.updateModelDatalist();

  // Pre-warm native mobile TLS sockets & discover newer Gemini models in background
  if (window.AndroidBridge && window.AndroidBridge.prewarmConnections) {
    window.AndroidBridge.prewarmConnections(appConfig.apiKey, appConfig.model);
  }
  GeminiModelRegistry.refreshBackground(appConfig.apiKey);

  // Always start on Translator Tab
  switchTab('translator');

  // Make default chat bubbles clickable to copy
  document.querySelectorAll('.chat-bubble').forEach(b => {
    b.title = "Click to copy";
    b.addEventListener('click', () => copyText(b.innerText || b.textContent, "Copied message"));
  });

  // Initial open without auto-forcing keyboard in translator
}

function loadConfig() {
  try {
    const saved = localStorage.getItem('german_translator_cfg');
    if (saved) {
      appConfig = { ...DEFAULT_CONFIG, ...JSON.parse(saved) };
    }
  } catch (e) {
    appConfig = { ...DEFAULT_CONFIG };
  }

  // Auto-migrate degraded/deprecated models to fastest active Flash-Lite
  const mLow = (appConfig.model || '').trim().toLowerCase();
  if (!mLow || mLow === 'gemini-3.1-flash-lite' || mLow === 'gemini-2.5-flash-lite' || mLow === 'gemini-2.0-flash-lite' || mLow.startsWith('gemma-4-')) {
    appConfig.model = 'gemini-3.5-flash-lite';
    saveConfig();
  }
}

function saveConfig() {
  try {
    localStorage.setItem('german_translator_cfg', JSON.stringify(appConfig));
  } catch (e) {}
}

function updateHeaderBadge() {
  const shortModel = appConfig.model.replace('gemini-', '').replace('-lite', '');
  dom.headerModelBadge.textContent = shortModel;
}

// ==========================================
// TABS & NAVIGATION
// ==========================================
function switchTab(tabName) {
  dom.tabTranslator.classList.remove('active-tab');
  dom.tabChat.classList.remove('active-tab');
  dom.tabProofing.classList.remove('active-tab');

  dom.navTranslator.classList.remove('active');
  dom.navChat.classList.remove('active');
  dom.navProofing.classList.remove('active');

  const wrapTrans = dom.navTranslator.querySelector('.nav-icon-wrapper');
  const wrapChat = dom.navChat.querySelector('.nav-icon-wrapper');
  const wrapProof = dom.navProofing.querySelector('.nav-icon-wrapper');
  if (wrapTrans) wrapTrans.classList.remove('pill-active');
  if (wrapChat) wrapChat.classList.remove('pill-active');
  if (wrapProof) wrapProof.classList.remove('pill-active');

  if (tabName === 'translator') {
    dom.tabTranslator.classList.add('active-tab');
    dom.navTranslator.classList.add('active');
    if (wrapTrans) wrapTrans.classList.add('pill-active');
    dom.topBarTitle.textContent = 'Translator';
  } else if (tabName === 'chat') {
    dom.tabChat.classList.add('active-tab');
    dom.navChat.classList.add('active');
    if (wrapChat) wrapChat.classList.add('pill-active');
    dom.topBarTitle.textContent = 'Chat';
    dom.chatFeed.scrollTop = dom.chatFeed.scrollHeight;
  } else if (tabName === 'proofing') {
    dom.tabProofing.classList.add('active-tab');
    dom.navProofing.classList.add('active');
    if (wrapProof) wrapProof.classList.add('pill-active');
    dom.topBarTitle.textContent = 'Proofing';
    setTimeout(() => {
      if (dom.txtProofingInput) dom.txtProofingInput.focus();
      if (window.AndroidBridge && window.AndroidBridge.requestKeyboard) {
        window.AndroidBridge.requestKeyboard();
      }
    }, 150);
  }
}

window.handleAndroidBack = function() {
  if (dom.dictionaryModal && dom.dictionaryModal.style.display !== 'none') {
    closeDictionaryWindow();
    return true;
  }
  if (dom.historySheetBackdrop.style.display !== 'none') {
    closeHistorySheet();
    return true;
  }
  if (dom.settingsModal.style.display !== 'none') {
    closeSettings();
    return true;
  }
  if (!dom.tabTranslator.classList.contains('active-tab')) {
    switchTab('translator');
    return true;
  }
  if (dom.resultCard.style.display !== 'none') {
    dom.resultCard.style.display = 'none';
    dom.translateEmptyState.style.display = 'flex';
    return true;
  }
  if (dom.tabProofing.classList.contains('active-tab') && dom.proofingResults.style.display !== 'none') {
    dom.proofingResults.style.display = 'none';
    if (dom.proofingEmptyState) dom.proofingEmptyState.style.display = 'flex';
    return true;
  }
  return false;
};

// ==========================================
// EVENT LISTENERS & CLICKABLE TEXT
// ==========================================
function updateProofingStats() {
  const val = dom.txtProofingInput.value;
  const chars = val.length;
  const words = val.trim() ? val.trim().split(/\s+/).length : 0;
  const lines = val ? val.split(/\r\n|\r|\n/).length : 0;
  dom.proofingCharCount.textContent = `${words} words • ${lines} lines • ${chars} chars`;
  if (dom.btnClearProofing) {
    dom.btnClearProofing.style.display = val.trim().length > 0 ? 'inline-block' : 'none';
  }
}

function setupEventListeners() {
  // Dictionary Window Listeners
  if (dom.btnOpenDictionary) {
    dom.btnOpenDictionary.addEventListener('click', () => openDictionaryWindow(''));
  }
  if (dom.btnCloseDictionary) {
    dom.btnCloseDictionary.addEventListener('click', closeDictionaryWindow);
  }
  if (dom.txtDictSearch) {
    dom.txtDictSearch.addEventListener('input', (e) => {
      const val = e.target.value;
      if (dom.btnClearDict) dom.btnClearDict.style.display = val.length > 0 ? 'inline-block' : 'none';
      renderDictionarySearch(val);
    });
  }
  if (dom.btnClearDict) {
    dom.btnClearDict.addEventListener('click', () => {
      dom.txtDictSearch.value = '';
      dom.btnClearDict.style.display = 'none';
      renderDictionarySearch('');
      dom.txtDictSearch.focus();
    });
  }

  // DOUBLE CLICK LISTENER ACROSS ALL SECTIONS
  // Double-clicking any word leads directly to its dictionary entry!
  document.addEventListener('dblclick', (e) => {
    if (e.target.closest('input, textarea, button, select, .dict-action-btn, .pill')) return;
    let word = '';
    const selection = window.getSelection ? window.getSelection().toString().trim() : '';
    if (selection) {
      word = selection;
    } else if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (range && range.startContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
        const text = range.startContainer.textContent;
        const offset = range.startOffset;
        const left = text.slice(0, offset).search(/[a-zA-ZäöüÄÖÜß]+$/);
        const right = text.slice(offset).search(/[^a-zA-ZäöüÄÖÜß]/);
        const start = left !== -1 ? left : offset;
        const end = right !== -1 ? offset + right : text.length;
        word = text.slice(start, end).trim();
      }
    }
    if (!word && e.target.textContent && e.target.textContent.split(/\s+/).length <= 3) {
      word = e.target.textContent.trim();
    }
    const clean = word.replace(/^[.,!?;:"'()\[\]\s]+|[.,!?;:"'()\[\]\s]+$/g, '');
    if (clean && clean.length >= 2 && clean.length <= 50) {
      console.log(`[Double Click Lookup] Word: "${clean}"`);
      openDictionaryWindow(clean);
    }
  });
  // Navigation
  dom.navTranslator.addEventListener('click', () => switchTab('translator'));
  dom.navChat.addEventListener('click', () => switchTab('chat'));
  dom.navProofing.addEventListener('click', () => switchTab('proofing'));

  // Header menu buttons
  dom.btnMenu.addEventListener('click', openSettings);
  dom.btnOpenSettings.addEventListener('click', openSettings);
  dom.btnCloseSettings.addEventListener('click', closeSettings);

  // Translator Input + 250ms Speculative Typing-Pause Prefetch (0 Gemini tokens while typing!)
  let prefetchTimer = null;
  let prefetchAbort = null;
  let lastSubmitAt = 0;

  function triggerTranslateDeduped() {
    const now = Date.now();
    if (now - lastSubmitAt < 180) return;
    lastSubmitAt = now;
    performTranslation();
  }

  dom.txtTranslateInput.addEventListener('input', () => {
    const val = dom.txtTranslateInput.value.trim();
    dom.btnClearInput.style.display = val ? 'block' : 'none';

    if (prefetchTimer) clearTimeout(prefetchTimer);
    if (prefetchAbort) { try { prefetchAbort.abort(); } catch (e) {} prefetchAbort = null; }

    if (val.length >= 2 && !LocalCache.get(val) && !lookupOfflineWord(val) && !getSpeculativeNmt(val)) {
      prefetchTimer = setTimeout(() => {
        prefetchAbort = new AbortController();
        callFastNmt(val, prefetchAbort.signal).catch(() => {});
      }, 250);
    }
  });

  dom.btnClearInput.addEventListener('click', () => {
    if (prefetchTimer) clearTimeout(prefetchTimer);
    cancelActiveTranslation();
    dom.txtTranslateInput.value = '';
    dom.btnClearInput.style.display = 'none';
    window.focusTranslateInput();
  });

  // Single deduplicated submit (fixes the double-Enter keydown+keyup bug!)
  if (dom.frmTranslate) {
    dom.frmTranslate.addEventListener('submit', (e) => {
      e.preventDefault();
      triggerTranslateDeduped();
    });
  }

  dom.txtTranslateInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.keyCode === 13) {
      e.preventDefault();
      triggerTranslateDeduped();
    }
  });

  dom.btnTranslate.addEventListener('click', (e) => {
    e.preventDefault();
    triggerTranslateDeduped();
  });
  dom.btnCopyTranslation.addEventListener('click', copyTranslation);

  // Clickable text in Translation Result
  dom.resPrimary.addEventListener('click', () => copyText(dom.resPrimary.textContent, `Copied "${dom.resPrimary.textContent}"`));
  dom.resGender.addEventListener('click', () => copyText(dom.resGender.textContent, `Copied gender: ${dom.resGender.textContent}`));
  dom.resPos.addEventListener('click', () => copyText(dom.resPos.textContent, `Copied: ${dom.resPos.textContent}`));
  dom.resPlural.addEventListener('click', () => copyText(dom.resPlural.textContent, `Copied plural`));
  dom.resVerbBox.addEventListener('click', () => copyText(dom.resVerbForms.textContent, `Copied verb conjugations`));
  dom.resGovBox.addEventListener('click', () => copyText(dom.resGovernance.textContent, `Copied case/governance rule`));
  dom.resTipBox.addEventListener('click', () => copyText(dom.resGrammarTip.textContent, `Copied grammar tip`));

  // Local History Sheet triggers
  dom.btnOpenHistory.addEventListener('click', openHistorySheet);
  dom.btnCloseHistory.addEventListener('click', closeHistorySheet);
  dom.historySheetBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.historySheetBackdrop) closeHistorySheet();
  });

  dom.btnExportCsv.addEventListener('click', exportHistoryCsv);
  dom.btnExportJson.addEventListener('click', exportHistoryJson);
  dom.btnClearHistory.addEventListener('click', clearHistory);
  dom.btnModalExportCsv.addEventListener('click', exportHistoryCsv);
  dom.btnModalExportJson.addEventListener('click', exportHistoryJson);

  // Chat Input: ENTER = LINEBREAK (DO NOT SEND!)
  dom.txtChatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      // Natural newline inserted, do not send
    }
  });

  dom.btnSendChat.addEventListener('click', sendChatMessage);

  // Proofing Pane
  dom.txtProofingInput.addEventListener('input', updateProofingStats);

  dom.btnClearProofing.addEventListener('click', () => {
    dom.txtProofingInput.value = '';
    updateProofingStats();
    dom.proofingResults.style.display = 'none';
    if (dom.proofingEmptyState) dom.proofingEmptyState.style.display = 'flex';
    dom.txtProofingInput.focus();
  });

  dom.btnProofread.addEventListener('click', performProofreading);
  dom.btnCopyProofed.addEventListener('click', () => {
    const text = dom.proofCorrectedText.textContent;
    if (text) copyText(text, 'Copied corrected German text');
  });
  dom.proofCorrectedText.addEventListener('click', () => {
    const text = dom.proofCorrectedText.textContent;
    if (text) copyText(text, 'Copied corrected German text');
  });

  // Settings
  dom.btnProbeModel.addEventListener('click', probeModels);
  dom.btnSaveSettings.addEventListener('click', () => {
    appConfig.apiKey = dom.cfgApiKey.value.trim();
    appConfig.model = (dom.cfgModel.value || '').trim() || 'gemini-3.5-flash-lite';
    saveConfig();
    updateHeaderBadge();
    if (window.AndroidBridge && window.AndroidBridge.prewarmConnections) {
      window.AndroidBridge.prewarmConnections(appConfig.apiKey, appConfig.model);
    }
    closeSettings();
    if (window.AndroidBridge && window.AndroidBridge.showToast) {
      window.AndroidBridge.showToast('Settings saved!');
    }
  });
}

// ==========================================
// 3-TIER PARALLEL TRANSLATION ENGINE (0.3ms SQLite -> 40ms NMT -> 650ms Hedged Gemini)
// ==========================================
let activeTranslateSeq = 0;
let activeTranslateAbort = null;

function cancelActiveTranslation() {
  activeTranslateSeq++;
  if (activeTranslateAbort) {
    try { activeTranslateAbort.abort(); } catch (e) {}
    activeTranslateAbort = null;
  }
}

const COMPACT_TRANSLATE_SYS_INSTRUCTION = `Cold, non-conversational bilingual DE<->EN translator & German grammar coach. NEVER reply conversationally; translate literally/naturally.
RULES:
1. SENTENCES/CLAUSES: Translate the ENTIRE sentence completely (never reduce to 1 word). Set partOfSpeech="sentence", article="", gender="", plural="", verbForms="", governance="". Put 2-3 natural alternative phrasings in synonymsWithNuance, explain structure/idiom/case in grammarTip, give 2 distinct related examples.
2. SINGLE WORDS/TERMS: Put direct translation WITHOUT article in translation. For ANY German noun (BOTH EN->DE and DE->EN!): ALWAYS set gender ("masculine"/"feminine"/"neuter"), plural ("die ..."), and for EN->DE set article ("der"/"die"/"das"; for DE->EN set article=""). For nouns, grammarTip MUST state gender, nominative article, genitive singular (e.g. 'des Hundes', 'der Katze'), and plural like: "As a [gender] noun in German, '[Word]' takes the article '[der/die/das]' in the nominative case and [adds '-es'/adds '-s'/takes no ending] in the genitive singular ('[des/der ...]') and '[...]' in the plural ('[die ...]')."
3. EXAMPLES: Give 2 distinct German examples + English translations (1 Everyday / Conversational, 1 Formal / Distinct Structure).
Return STRICT RAW JSON ONLY in this EXACT key order:
{"detectedLanguage":"en|de","translation":"","article":"","gender":"","plural":"","partOfSpeech":"sentence|noun|verb|adjective|idiom|phrase","verbForms":"","governance":"","grammarTip":"","synonymsWithNuance":[{"word":"","nuance":""}],"examples":[{"context":"Everyday / Conversational","german":"","english":""},{"context":"Formal / Distinct","german":"","english":""}]}`;

function extractJsonStringField(buf, key) {
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const m = buf.match(re);
  if (!m) return null;
  try { return JSON.parse('"' + m[1] + '"'); } catch (e) { return m[1]; }
}

function enforceSingleWordGender(res, seedPreview) {
  if (!res) return res;
  const words = (res.input || '').trim().split(/\s+/).filter(Boolean);
  const isSentence = (res.partOfSpeech || '').toLowerCase() === 'sentence' || words.length > 2;
  if (isSentence) return res;

  if (!res.gender) {
    if (res.article) {
      const a = res.article.trim().toLowerCase();
      if (a === 'der') res.gender = 'masculine';
      else if (a === 'die') res.gender = 'feminine';
      else if (a === 'das') res.gender = 'neuter';
    } else if (seedPreview && seedPreview.gender) {
      res.gender = seedPreview.gender;
      if (!res.plural && seedPreview.plural) res.plural = seedPreview.plural;
    } else {
      const candidate = (res.detectedLanguage === 'de') ? res.input : res.translation;
      const meta = lookupGermanMeta(candidate);
      if (meta && meta.gender) {
        res.gender = meta.gender;
        if (!res.plural && meta.plural) res.plural = meta.plural;
        if (!res.partOfSpeech && meta.partOfSpeech) res.partOfSpeech = meta.partOfSpeech;
      }
    }
  }

  if (res.detectedLanguage === 'de') {
    res.article = ''; // Never prepend German article to English word; Gender pill still shows!
  } else if (!res.article && res.gender) {
    const g = res.gender.toLowerCase();
    if (g.includes('masc') || g.includes('mask')) res.article = 'der';
    else if (g.includes('fem')) res.article = 'die';
    else if (g.includes('neut')) res.article = 'das';
  }
  return res;
}

async function performTranslation() {
  const query = dom.txtTranslateInput.value.trim();
  if (!query) return;

  cancelActiveTranslation();
  const reqSeq = activeTranslateSeq;
  activeTranslateAbort = new AbortController();
  const signal = activeTranslateAbort.signal;

  // Dismiss keyboard so translation card is immediately visible
  if (dom.txtTranslateInput) dom.txtTranslateInput.blur();

  // TIER 0a: Full LocalCache hit (0ms!)
  const cached = LocalCache.get(query);
  if (cached && cached.translation && (cached.grammarTip || (cached.examples && cached.examples.length))) {
    dom.translateEmptyState.style.display = 'none';
    dom.translateLoader.style.display = 'none';
    currentResult = cached;
    renderResultCard(cached, { fromCache: true });
    appendLocalHistory(cached);
    return;
  }

  // TIER 0b: Instant SQLite (<0.5ms) OR 250ms Speculative NMT Prefetch hit (0ms!)
  let instantPreview = lookupOfflineWord(query) || getSpeculativeNmt(query);
  let hasPreview = !!instantPreview;
  let geminiStreamStarted = false;

  if (hasPreview) {
    enforceSingleWordGender(instantPreview, null);
    dom.translateEmptyState.style.display = 'none';
    dom.translateLoader.style.display = 'none';
    currentResult = instantPreview;
    renderResultCard(instantPreview, { statusLabel: '⚡ Instant · enriching...' });
  }

  if (!appConfig.apiKey) {
    if (!hasPreview) {
      openSettings();
      alert('Please enter your Gemini API Key in Settings first.');
    }
    return;
  }

  if (!hasPreview) {
    dom.translateEmptyState.style.display = 'none';
    dom.resultCard.style.display = 'none';
    dom.translateLoader.style.display = 'flex';
    dom.loaderStatusText.textContent = `⚡ Translating...`;
  }

  // TIER 1: Parallel Warm NMT Fast-Track (35 - 80ms) if no Tier 0 preview was already ready
  if (!hasPreview) {
    callFastNmt(query, signal).then((nmtRes) => {
      if (!nmtRes || signal.aborted || reqSeq !== activeTranslateSeq || geminiStreamStarted) return;
      instantPreview = nmtRes;
      hasPreview = true;
      dom.translateLoader.style.display = 'none';
      dom.translateEmptyState.style.display = 'none';
      currentResult = nmtRes;
      renderResultCard(nmtRes, { statusLabel: '⚡ Instant · enriching...' });
    }).catch(() => {});
  }

  // TIER 2: Parallel 650ms Hedged Streaming Gemini (315 - 680ms, progressive field-by-field!)
  let translationData = null;
  let modelUsed = appConfig.model || 'gemini-3.5-flash-lite';
  let lastMilestone = 0;

  try {
    const raceRes = await invokeHedgedGeminiStream(
      (model) => GeminiModelRegistry.buildPayload(model, COMPACT_TRANSLATE_SYS_INSTRUCTION, query, {
        temperature: 0.15,
        jsonMime: true,
        maxOutputTokens: 580
      }),
      {
        signal,
        onStatus: (status) => {
          if (!hasPreview && dom.loaderStatusText) dom.loaderStatusText.textContent = status;
        },
        onHedgeTriggered: (slowModel, backupModel) => {
          if (!hasPreview && dom.loaderStatusText) {
            dom.loaderStatusText.textContent = `⚡ Hedging: ${backupModel}...`;
          }
        },
        onChunk: (_chunk, model, ownerBuf) => {
          if (signal.aborted || reqSeq !== activeTranslateSeq) return;
          const pTrans = extractJsonStringField(ownerBuf, 'translation');
          if (!pTrans) return;

          const pLang = extractJsonStringField(ownerBuf, 'detectedLanguage') || (instantPreview ? instantPreview.detectedLanguage : 'en');
          const pArt = extractJsonStringField(ownerBuf, 'article');
          const pGen = extractJsonStringField(ownerBuf, 'gender');
          const pPl = extractJsonStringField(ownerBuf, 'plural');
          const pPos = extractJsonStringField(ownerBuf, 'partOfSpeech');
          const pVerbs = extractJsonStringField(ownerBuf, 'verbForms');
          const pGov = extractJsonStringField(ownerBuf, 'governance');
          const pTip = extractJsonStringField(ownerBuf, 'grammarTip');

          let milestone = 1;
          if (pPos !== null || pGen !== null) milestone = 2;
          if (pTip) milestone = 3;

          if (milestone > lastMilestone) {
            lastMilestone = milestone;
            geminiStreamStarted = true;
            dom.translateLoader.style.display = 'none';
            dom.translateEmptyState.style.display = 'none';

            const partial = enforceSingleWordGender({
              input: query,
              detectedLanguage: pLang,
              translation: pTrans,
              article: pArt !== null ? pArt : (instantPreview ? instantPreview.article : ''),
              gender: pGen || (instantPreview ? instantPreview.gender : ''),
              plural: pPl || (instantPreview ? instantPreview.plural : ''),
              partOfSpeech: pPos || (instantPreview ? instantPreview.partOfSpeech : ''),
              verbForms: pVerbs || '',
              governance: pGov || '',
              grammarTip: pTip || ''
            }, instantPreview);

            currentResult = partial;
            renderResultCard(partial, { statusLabel: '⚡ Streaming...' });
          }
        }
      }
    );

    if (signal.aborted || reqSeq !== activeTranslateSeq) return;

    if (raceRes && raceRes.modelWon) modelUsed = raceRes.modelWon;
    const rawToParse = raceRes ? raceRes.text : "";

    if (rawToParse) {
      let cleaned = rawToParse.trim();
      if (cleaned.startsWith('```json')) cleaned = cleaned.slice(7);
      if (cleaned.startsWith('```')) cleaned = cleaned.slice(3);
      if (cleaned.endsWith('```')) cleaned = cleaned.slice(0, -3);
      translationData = JSON.parse(cleaned.trim());
    }
  } catch (err) {
    if (signal.aborted || reqSeq !== activeTranslateSeq) return;
    console.error("Translation stream failed:", err);
  } finally {
    if (reqSeq === activeTranslateSeq) {
      dom.translateLoader.style.display = 'none';
    }
  }

  if (signal.aborted || reqSeq !== activeTranslateSeq) return;

  if (!translationData || !translationData.translation) {
    if (!hasPreview) {
      dom.translateEmptyState.style.display = 'flex';
      alert('Translation failed. Please check network connection or API key in Settings.');
    } else if (dom.resHistoryStatus) {
      dom.resHistoryStatus.textContent = '⚡ Offline / Instant';
    }
    return;
  }

  translationData.input = query;
  translationData.model = modelUsed;
  translationData.timestamp = new Date().toISOString();
  translationData.id = Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
  enforceSingleWordGender(translationData, instantPreview);
  currentResult = translationData;

  LocalCache.set(query, translationData);
  renderResultCard(translationData);
  appendLocalHistory(translationData);
}

function renderResultCard(data, opts = {}) {
  dom.resultCard.style.display = 'flex';
  const isCached = opts.fromCache || data.fromCache;
  if (dom.resHistoryStatus) {
    if (opts.statusLabel) {
      dom.resHistoryStatus.textContent = opts.statusLabel;
    } else {
      dom.resHistoryStatus.textContent = isCached ? '⚡ Cached locally' : '✓ Saved locally';
    }
  }

  const isDe = (data.detectedLanguage === 'de');
  dom.resDirection.textContent = isDe ? 'DE → EN' : 'EN → DE';

  // Clean translation & article (never prepend German article to English DE->EN word; Gender badge still displays!)
  let cleanTrans = (data.translation || '').trim();
  let art = isDe ? '' : (data.article || '').trim();

  if (art) {
    const artPattern = new RegExp(`^${art}\\s+`, 'i');
    cleanTrans = cleanTrans.replace(artPattern, '').trim();
    cleanTrans = cleanTrans.replace(/^(der|die|das|ein|eine|einen|einem|einer|eines)\s+/i, '').trim();
  }

  if (!isDe && data.gender && cleanTrans.length > 0) {
    cleanTrans = cleanTrans.charAt(0).toUpperCase() + cleanTrans.slice(1);
  }

  const finalPrimary = (art ? art + ' ' : '') + cleanTrans;
  if (art) {
    let artColor = '#A78BFA';
    const g = (data.gender || '').toLowerCase();
    if (g.includes('masc') || g.includes('mask') || art.toLowerCase() === 'der') artColor = '#60A5FA';
    else if (g.includes('fem') || art.toLowerCase() === 'die') artColor = '#F87171';
    else if (g.includes('neut') || art.toLowerCase() === 'das') artColor = '#4ADE80';
    dom.resPrimary.innerHTML = `<span style="color:${artColor};">${escapeHtml(art)}</span> ${escapeHtml(cleanTrans)}`;
  } else {
    dom.resPrimary.textContent = cleanTrans;
  }

  if (finalPrimary.length > 45) {
    dom.resPrimary.style.fontSize = '18.5px';
  } else if (finalPrimary.length > 25) {
    dom.resPrimary.style.fontSize = '21px';
  } else {
    dom.resPrimary.style.fontSize = '25px';
  }

  // Vibrant Gender Pill (shown for BOTH EN->DE and DE->EN single nouns!)
  if (data.gender) {
    dom.resGender.style.display = 'inline-block';
    const g = data.gender.toLowerCase();
    if (g.includes('masc') || g.includes('mask')) {
      dom.resGender.style.backgroundColor = 'var(--gender-der)';
      dom.resGender.textContent = 'DER • MASCULINE';
    } else if (g.includes('fem')) {
      dom.resGender.style.backgroundColor = 'var(--gender-die)';
      dom.resGender.textContent = 'DIE • FEMININE';
    } else if (g.includes('neut')) {
      dom.resGender.style.backgroundColor = 'var(--gender-das)';
      dom.resGender.textContent = 'DAS • NEUTER';
    } else {
      dom.resGender.style.backgroundColor = 'var(--gender-pl)';
      dom.resGender.textContent = data.gender.toUpperCase();
    }
  } else {
    dom.resGender.style.display = 'none';
  }

  // Part of speech (hide if full sentence)
  if (data.partOfSpeech && data.partOfSpeech.toLowerCase() !== 'sentence') {
    dom.resPos.style.display = 'inline-block';
    dom.resPos.textContent = data.partOfSpeech;
  } else {
    dom.resPos.style.display = 'none';
  }

  // Plural
  if (data.plural) {
    dom.resPlural.style.display = 'inline-block';
    dom.resPlural.textContent = `Pl: ${data.plural}`;
  } else {
    dom.resPlural.style.display = 'none';
  }

  const pillsRow = dom.resGender.parentElement;
  if (pillsRow) {
    const hasAnyPill = (dom.resGender.style.display !== 'none') ||
                       (dom.resPos.style.display !== 'none') ||
                       (dom.resPlural.style.display !== 'none');
    pillsRow.style.display = hasAnyPill ? 'flex' : 'none';
  }

  if (data.verbForms) {
    dom.resVerbBox.style.display = 'block';
    dom.resVerbForms.textContent = data.verbForms;
  } else {
    dom.resVerbBox.style.display = 'none';
  }

  if (data.governance) {
    dom.resGovBox.style.display = 'block';
    dom.resGovernance.textContent = data.governance;
  } else {
    dom.resGovBox.style.display = 'none';
  }

  if (data.synonymsWithNuance && Array.isArray(data.synonymsWithNuance) && data.synonymsWithNuance.length > 0) {
    dom.resSynonymsBox.style.display = 'flex';
    let synHtml = '';
    data.synonymsWithNuance.forEach(item => {
      const escapedWord = escapeHtml(item.word).replace(/'/g, "\\'");
      synHtml += `
        <div class="synonym-item" onclick="copyText('${escapedWord}', 'Copied synonym: ${escapedWord}')" title="Click to copy">
          <span class="synonym-word">${escapeHtml(item.word)}</span>
          <span class="synonym-nuance">${escapeHtml(item.nuance)}</span>
        </div>`;
    });
    dom.resSynonymsList.innerHTML = synHtml;
  } else if (data.alternatives) {
    dom.resSynonymsBox.style.display = 'flex';
    const escapedAlt = escapeHtml(data.alternatives).replace(/'/g, "\\'");
    dom.resSynonymsList.innerHTML = `<div class="synonym-item" onclick="copyText('${escapedAlt}', 'Copied alternative')" title="Click to copy"><span class="synonym-nuance">${escapeHtml(data.alternatives)}</span></div>`;
  } else {
    dom.resSynonymsBox.style.display = 'none';
  }

  if (data.grammarTip) {
    dom.resTipBox.style.display = 'flex';
    dom.resGrammarTip.textContent = data.grammarTip;
  } else {
    dom.resTipBox.style.display = 'none';
  }

  let exampleItems = [];
  if (data.examples && Array.isArray(data.examples) && data.examples.length > 0) {
    exampleItems = data.examples;
  } else if (data.example) {
    exampleItems.push({
      context: "Everyday / Conversational",
      german: data.example,
      english: data.exampleTranslation || ""
    });
    if (data.example2) {
      exampleItems.push({
        context: "Formal / Alternative Structure",
        german: data.example2,
        english: data.example2Translation || ""
      });
    }
  }

  if (exampleItems.length > 0 && dom.resExamplesList) {
    dom.resExampleBox.style.display = 'flex';
    let exHtml = '';
    exampleItems.forEach((ex, idx) => {
      const ctx = ex.context || (idx === 0 ? "Everyday / Conversational" : "Formal / Distinct Usage");
      const de = ex.german || ex.de || ex.example || "";
      const en = ex.english || ex.en || ex.translation || ex.exampleTranslation || "";
      const escapedDe = escapeHtml(de).replace(/'/g, "\\'");
      if (de) {
        exHtml += `
          <div class="example-item" onclick="copyText('${escapedDe}', 'Copied example')" title="Click to copy">
            <div class="example-item-header">
              <span class="example-context-badge">${escapeHtml(ctx)}</span>
            </div>
            <div class="example-de">
              <span class="lang-flag">🇩🇪</span>
              <span>${escapeHtml(de)}</span>
            </div>
            ${en ? `
            <div class="example-en">
              <span class="lang-flag">🇬🇧</span>
              <span>${escapeHtml(en)}</span>
            </div>` : ''}
          </div>`;
      }
    });
    dom.resExamplesList.innerHTML = exHtml;
  } else {
    dom.resExampleBox.style.display = 'none';
  }

  if (!opts.statusLabel) {
    dom.resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function copyTranslation() {
  if (!currentResult) return;
  const text = dom.resPrimary.textContent;
  copyText(text, `Copied "${text}"`);
}

// ==========================================
// PANE 3: TEXT PROOFING (New Functionality)
// ==========================================
async function performProofreading() {
  const text = dom.txtProofingInput.value.trim();
  if (!text) {
    alert("Please enter or paste some German text first.");
    return;
  }

  // 1. Check LocalCache for instant proofing results (<5ms)
  const cached = LocalCache.get('proof_' + text);
  if (cached) {
    console.log(`[Cache Hit] Instant proofing for "${text.slice(0, 30)}..."`);
    if (dom.proofingEmptyState) dom.proofingEmptyState.style.display = 'none';
    dom.proofingLoader.style.display = 'none';
    renderProofingResults(cached);
    return;
  }

  if (!appConfig.apiKey) {
    openSettings();
    alert("Please enter your Gemini API Key in Settings first.");
    return;
  }

  if (dom.proofingEmptyState) dom.proofingEmptyState.style.display = 'none';
  dom.proofingLoader.style.display = 'flex';
  dom.proofingResults.style.display = 'none';

  const systemPrompt = `You are a master German language editor, native linguist, and proofreader.
Analyze the user's German text for:
1. Grammar errors (cases, declensions, adjective endings, gender).
2. Word order violations (V2 rule in main clauses, verb-at-end in subordinate clauses, te-ka-mo-lo).
3. Awkward or literal translations from English/other languages.
4. Correct spelling and punctuation.

Return STRICT RAW JSON ONLY without markdown fences with these exact keys:
{
  "correctedText": (the full polished German text),
  "cefrLevel": ("A1" | "A2" | "B1" | "B2" | "C1"),
  "corrections": [
    {
      "original": "the exact mistaken word/snippet",
      "corrected": "the corrected German snippet",
      "rule": "Name of grammatical rule (e.g. Dative Preposition, V2 Word Order, Adjective Declension)",
      "explanation": "Clear explanation of why this was incorrect and how to remember the rule."
    }
  ],
  "fluencyTips": [
    "Tip on how to make this text sound more native, elegant, or idiomatic."
  ]
}`;

  let streamChars = 0;
  let extractedCorrected = null;

  try {
    const raceRes = await invokeHedgedGeminiStream(
      (model) => GeminiModelRegistry.buildPayload(model, systemPrompt, `German text to proofread:\n"""\n${text}\n"""`, {
        temperature: 0.2,
        jsonMime: true,
        maxOutputTokens: 650
      }),
      {
      onStatus: (status) => {
        const loaderText = dom.proofingLoader ? dom.proofingLoader.querySelector('p') : null;
        if (loaderText) loaderText.textContent = status;
      },
      onHedgeTriggered: (slowModel, backupModel) => {
        const loaderText = dom.proofingLoader ? dom.proofingLoader.querySelector('p') : null;
        if (loaderText) loaderText.textContent = `⚡ Hedge race: ${slowModel} + ${backupModel}...`;
      },
      onChunk: (chunk, model, ownerBuf) => {
        streamChars = ownerBuf.length;

        if (!extractedCorrected) {
          const match = ownerBuf.match(/"correctedText"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/);
          if (match && match[1]) {
            try {
              extractedCorrected = JSON.parse('"' + match[1] + '"');
            } catch (e) {
              extractedCorrected = match[1];
            }
          }
        }

        const loaderText = dom.proofingLoader ? dom.proofingLoader.querySelector('p') : null;
        if (loaderText) {
          if (extractedCorrected) {
            loaderText.innerHTML = `⚡ <span style="color:#FFF;font-weight:700;">Corrected text received!</span><br><span style="font-size:11px;color:var(--accent-teal);">Analyzing grammar breakdown & rules (${streamChars} chars)...</span>`;
          } else {
            loaderText.textContent = `⚡ Streaming analysis from ${model} (${streamChars} chars)...`;
          }
        }
      }
    });

    let raw = raceRes.text.trim();
    if (raw.startsWith('```json')) raw = raw.slice(7);
    if (raw.startsWith('```')) raw = raw.slice(3);
    if (raw.endsWith('```')) raw = raw.slice(0, -3);
    const proofData = JSON.parse(raw.trim());
    LocalCache.set('proof_' + text, proofData);
    renderProofingResults(proofData);
  } catch (err) {
    alert("Error proofreading: " + (err.message || err));
  } finally {
    dom.proofingLoader.style.display = 'none';
    if (!dom.proofingResults.style.display || dom.proofingResults.style.display === 'none') {
      if (dom.proofingEmptyState) dom.proofingEmptyState.style.display = 'flex';
    }
  }
}

function renderProofingResults(data) {
  if (dom.proofingEmptyState) dom.proofingEmptyState.style.display = 'none';
  dom.proofingResults.style.display = 'flex';

  dom.proofCefr.textContent = data.cefrLevel || 'B1';
  const issueCount = (data.corrections && data.corrections.length) || 0;
  dom.proofIssueCount.textContent = issueCount;
  dom.proofCorrectedText.textContent = data.correctedText || '';

  // Mistakes List
  if (issueCount > 0) {
    let mistakesHtml = '';
    data.corrections.forEach(c => {
      const escapedCor = escapeHtml(c.corrected || '').replace(/'/g, "\\'");
      mistakesHtml += `
        <div class="mistake-item" onclick="copyText('${escapedCor}', 'Copied: ${escapedCor}')" title="Click to copy">
          <div class="mistake-comparison">
            <span class="wrong-snippet">${escapeHtml(c.original)}</span>
            <span style="color:#6E8E95;margin-right:6px;">➔</span>
            <span class="corrected-snippet">${escapeHtml(c.corrected)}</span>
          </div>
          <div class="mistake-rule">${escapeHtml(c.rule || 'Grammar Rule')}</div>
          <div class="mistake-explanation">${escapeHtml(c.explanation || '')}</div>
        </div>`;
    });
    dom.proofMistakesList.innerHTML = mistakesHtml;
  } else {
    dom.proofMistakesList.innerHTML = `<div class="mistake-item" style="color:#34D399;font-weight:600;">✓ Outstanding! No grammatical errors found in this text.</div>`;
  }

  // Fluency Tips
  if (data.fluencyTips && data.fluencyTips.length > 0) {
    dom.proofTipsCard.style.display = 'flex';
    let tipsHtml = '';
    data.fluencyTips.forEach(tip => {
      const escapedTip = escapeHtml(tip).replace(/'/g, "\\'");
      tipsHtml += `<li onclick="copyText('${escapedTip}', 'Copied tip')" title="Click to copy" style="cursor:pointer;">${escapeHtml(tip)}</li>`;
    });
    dom.proofTipsList.innerHTML = tipsHtml;
  } else {
    dom.proofTipsCard.style.display = 'none';
  }

  dom.proofingResults.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ==========================================
// LOCAL HISTORY BOTTOM SHEET
// ==========================================
function getLocalHistory() {
  try {
    return JSON.parse(localStorage.getItem('german_local_history') || '[]');
  } catch (e) {
    return [];
  }
}

function saveLocalHistory(list) {
  try {
    localStorage.setItem('german_local_history', JSON.stringify(list));
    renderHistorySheetList();
  } catch (e) {}
}

function appendLocalHistory(item) {
  const list = getLocalHistory();
  const filtered = list.filter(x => x.id !== item.id);
  filtered.unshift(item);
  saveLocalHistory(filtered);
}

function openHistorySheet() {
  renderHistorySheetList();
  dom.historySheetBackdrop.style.display = 'flex';
}

function closeHistorySheet() {
  dom.historySheetBackdrop.style.display = 'none';
}

function renderHistorySheetList() {
  const list = getLocalHistory();
  dom.historyCountBadge.textContent = list.length;

  if (list.length === 0) {
    dom.historyList.innerHTML = `
      <div class="empty-state" style="padding:40px 20px;text-align:center;color:var(--text-muted);">
        <p>No saved translations yet.<br>Every word or sentence you translate is saved here.</p>
      </div>`;
    return;
  }

  let html = '';
  list.forEach(item => {
    const art = item.article ? `${item.article} ` : '';
    const dateStr = item.timestamp ? new Date(item.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    let genderPill = '';
    if (item.gender) {
      genderPill = `<span class="pill pill-gender" style="font-size:9px;padding:2px 6px;">${item.gender.toUpperCase()}</span>`;
    }

    html += `
      <div class="history-item" data-id="${item.id}">
        <div class="history-item-top">
          <span class="history-item-input">${escapeHtml(item.input)}</span>
          <div class="history-item-badges">
            ${genderPill}
            <span class="history-time">${dateStr}</span>
          </div>
        </div>
        <div class="history-item-trans">${art}<strong>${escapeHtml(item.translation || '')}</strong></div>
      </div>`;
  });

  dom.historyList.innerHTML = html;

  dom.historyList.querySelectorAll('.history-item').forEach(el => {
    el.addEventListener('click', () => {
      const id = el.getAttribute('data-id');
      const item = getLocalHistory().find(x => x.id === id);
      if (item) {
        currentResult = item;
        renderResultCard(item);
        closeHistorySheet();
        dom.translateEmptyState.style.display = 'none';
        switchTab('translator');
      }
    });
  });
}

function exportHistoryCsv() {
  const list = getLocalHistory();
  if (list.length === 0) {
    alert("History is empty. Nothing to export.");
    return;
  }

  const headers = ["Timestamp", "Input", "DetectedLang", "Translation", "Article", "Gender", "Plural", "PartOfSpeech", "VerbForms", "Governance", "GrammarTip", "Example", "ExampleTranslation", "Model"];
  let csv = headers.join(",") + "\r\n";

  list.forEach(row => {
    const line = [
      escapeCsv(row.timestamp),
      escapeCsv(row.input),
      escapeCsv(row.detectedLanguage),
      escapeCsv(row.translation),
      escapeCsv(row.article),
      escapeCsv(row.gender),
      escapeCsv(row.plural),
      escapeCsv(row.partOfSpeech),
      escapeCsv(row.verbForms),
      escapeCsv(row.governance),
      escapeCsv(row.grammarTip),
      escapeCsv(row.example),
      escapeCsv(row.exampleTranslation),
      escapeCsv(row.model)
    ].join(",");
    csv += line + "\r\n";
  });

  if (window.AndroidBridge && window.AndroidBridge.shareText) {
    window.AndroidBridge.shareText(csv, "German_Translations.csv");
  } else {
    downloadFile(csv, "German_Translations.csv", "text/csv");
  }
}

function exportHistoryJson() {
  const list = getLocalHistory();
  if (list.length === 0) {
    alert("History is empty. Nothing to export.");
    return;
  }

  const jsonStr = JSON.stringify(list, null, 2);
  if (window.AndroidBridge && window.AndroidBridge.shareText) {
    window.AndroidBridge.shareText(jsonStr, "German_Translations.json");
  } else {
    downloadFile(jsonStr, "German_Translations.json", "application/json");
  }
}

function clearHistory() {
  if (confirm("Clear translation history?")) {
    saveLocalHistory([]);
    if (window.AndroidBridge && window.AndroidBridge.showToast) {
      window.AndroidBridge.showToast('History cleared.');
    }
  }
}

function escapeCsv(val) {
  if (val === undefined || val === null) return '""';
  const s = String(val).replace(/"/g, '""');
  return `"${s}"`;
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function downloadFile(content, fileName, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// ==========================================
// AI CHAT
// ==========================================
async function sendChatMessage() {
  const text = dom.txtChatInput.value.trim();
  if (!text) return;

  if (!appConfig.apiKey) {
    openSettings();
    alert('Please enter your Gemini API Key in Settings first.');
    return;
  }

  dom.txtChatInput.value = '';
  appendChatBubble('user', text);

  const loadingBubble = appendChatBubble('ai', 'Thinking...');

  const systemPrompt = `You are an expert, encouraging German grammar tutor and coach.
Answer the user's German question concisely, with clear formatting, bolding key structures, and providing natural German examples with English translations.`;

  chatHistory.push({ role: "user", parts: [{ text }] });

  let liveAiText = '';
  try {
    const raceRes = await invokeHedgedGeminiStream(
      (model) => GeminiModelRegistry.buildPayload(model, systemPrompt, "", {
        temperature: 0.4,
        maxOutputTokens: 800,
        contentsOverride: [...chatHistory]
      }),
      {
        onChunk: (_chunk, _model, ownerBuf) => {
          liveAiText = ownerBuf;
          loadingBubble.innerHTML = formatMarkdown(liveAiText);
          dom.chatFeed.scrollTop = dom.chatFeed.scrollHeight;
        }
      }
    );

    const finalAnswer = liveAiText || raceRes.text;
    loadingBubble.innerHTML = formatMarkdown(finalAnswer);
    chatHistory.push({ role: "model", parts: [{ text: finalAnswer }] });
  } catch (err) {
    loadingBubble.textContent = "Error communicating with AI: " + (err.message || err);
  }

  dom.chatFeed.scrollTop = dom.chatFeed.scrollHeight;
}

function appendChatBubble(sender, text) {
  const bubble = document.createElement('div');
  bubble.className = `chat-bubble ${sender}`;
  bubble.textContent = text;
  bubble.title = "Click to copy";
  bubble.addEventListener('click', () => {
    const raw = bubble.innerText || bubble.textContent;
    if (raw && !raw.includes("Thinking...")) {
      copyText(raw, "Copied message");
    }
  });
  dom.chatFeed.appendChild(bubble);
  dom.chatFeed.scrollTop = dom.chatFeed.scrollHeight;
  return bubble;
}

function formatMarkdown(str) {
  return str
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code style="background:#1C2B2F;padding:2px 5px;border-radius:4px;color:#A5D6E0;">$1</code>')
    .replace(/\n/g, '<br>');
}

// ==========================================
// SETTINGS
// ==========================================
function openSettings() {
  dom.cfgApiKey.value = appConfig.apiKey;
  dom.cfgModel.value = appConfig.model;
  dom.settingsModal.style.display = 'flex';
}

function closeSettings() {
  dom.settingsModal.style.display = 'none';
}

async function probeModels() {
  const key = dom.cfgApiKey.value.trim();
  if (!key) {
    alert("Please enter API Key first.");
    return;
  }

  dom.btnProbeModel.disabled = true;
  dom.probeResultText.textContent = "Discovering & benchmarking live Gemini models...";

  try {
    const discovered = await GeminiModelRegistry.discoverFastModels(key);
    const candidates = discovered.slice(0, 8);

    const benchPromises = candidates.map(async (m) => {
      for (let retry = 0; retry < 2; retry++) {
        const t0 = performance.now();
        try {
          const pingPayload = GeminiModelRegistry.buildPayload(m, null, "Reply OK", {
            temperature: 0,
            maxOutputTokens: 4
          });
          const res = await Promise.race([
            invokeGeminiNative(m, key, pingPayload),
            new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout')), 4500))
          ]);
          if (res && res.includes("candidates")) {
            return { model: m, ms: Math.round(performance.now() - t0) };
          }
          return null;
        } catch (e) {
          const errStr = e && e.message ? e.message : String(e);
          if (retry === 0 && errStr.includes('400') && GeminiModelRegistry.tryDowngradeThinking(m, errStr)) {
            continue;
          }
          return null;
        }
      }
      return null;
    });

    const settled = (await Promise.all(benchPromises)).filter(Boolean);
    settled.sort((a, b) => a.ms - b.ms);

    if (settled.length > 0) {
      GeminiModelRegistry.rankedPool = [...settled.map(x => x.model), ...SEED_FAST_MODELS.filter(s => !settled.some(x => x.model === s))];
      GeminiModelRegistry.updateModelDatalist();
      const best = settled[0];
      dom.cfgModel.value = best.model;
      dom.probeResultText.textContent = `✓ Fastest: ${best.model} (${best.ms}ms) · ${settled.length} active models`;
    } else {
      dom.probeResultText.textContent = "Benchmark failed — using gemini-3.5-flash-lite.";
    }
  } catch (e) {
    dom.probeResultText.textContent = "Benchmark error — using gemini-3.5-flash-lite.";
  } finally {
    dom.btnProbeModel.disabled = false;
  }
}

// ==========================================
// NATIVE BRIDGE HELPER
// ==========================================
function invokeGeminiNative(model, apiKey, payloadObj) {
  return new Promise((resolve, reject) => {
    const jsonStr = JSON.stringify(payloadObj);
    if (window.AndroidBridge && window.AndroidBridge.callGemini) {
      const cbId = "gemini_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
      pendingCallbacks[cbId] = (success, responseText) => {
        if (success) resolve(responseText);
        else reject(new Error(responseText));
      };
      window.AndroidBridge.callGemini(model, apiKey, jsonStr, cbId);
    } else {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: jsonStr
      })
        .then(r => r.text())
        .then(resolve)
        .catch(reject);
    }
  });
}

window.onGeminiResult = function(cbId, success, responseText) {
  if (pendingCallbacks[cbId]) {
    pendingCallbacks[cbId](success, responseText);
    delete pendingCallbacks[cbId];
  }
};

window.addEventListener('DOMContentLoaded', init);
