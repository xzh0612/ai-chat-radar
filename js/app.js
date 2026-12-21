/**
 * AI 对话雷达 · 主交互（V1.0）
 * Tab 切换（Agent 目录扫描 + 网页粘贴）· Agent 目录递归读取 ·
 * 2.5s 深色雷达扫频过渡 · 浅色周刊报告渲染 ·
 * localStorage 持久化 · Markdown 周报导出 · autoload
 */
(function () {
  'use strict';

  var PLATFORMS = ['豆包', 'DeepSeek', 'Kimi', 'ChatGPT', 'Gemini', '其他'];
  var AGENT_PLATFORMS = ['TRAE', 'Claude Code', 'Claude', 'Codex', 'Cursor', 'Gemini', '本地 Agent'];
  var SCAN_STAGES = [
    '正在切片对话轮次…',
    '正在聚类话题与盲区…',
    '正在打捞未完成计划…',
    '正在冲印本周复盘周刊…'
  ];
  var VIEW_DARK = 'theme-dark';
  var VIEW_LIGHT = 'theme-report';

  var LS_CFG = 'radar.llmConfig.v1';
  var LS_REPORT = 'radar.lastReport.v1';
  var LS_TODOS = 'radar.todos.v1';

  var state = {
    segments: [],         // 当前投喂篮的 segments
    platform: '豆包',
    currentTab: 'web',    // 'agent' | 'web'
    agentExport: null,    // 目录扫描得到的 export 结构
    llmCfg: null,
    report: null,
    todos: null,
    scanTimer: null,
    stageIdx: 0,
    stageTimer: null,
    toastTimer: null
  };

  var els = {};

  function $(id) { return document.getElementById(id); }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function uid() {
    return 'seg-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function showToast(msg, type) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.className = 'toast show' + (type === 'ok' ? ' ok' : '');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      els.toast.className = 'toast' + (type === 'ok' ? ' ok' : '');
    }, 2800);
  }

  /* =========================
   * 视图切换
   * ========================= */

  function showView(name) {
    ['importView', 'scanningView', 'reportView'].forEach(function (id) {
      var el = $(id);
      if (el) el.hidden = true;
    });
    var v = $(name);
    if (v) v.hidden = false;
  }

  function setTheme(isLight) {
    document.body.classList.remove(VIEW_DARK, VIEW_LIGHT);
    document.body.classList.add(isLight ? VIEW_LIGHT : VIEW_DARK);
  }

  /* =========================
   * Tab 切换（Agent 目录 / 网页粘贴）
   * ========================= */

  function switchTab(tab) {
    state.currentTab = tab;
    var isAgent = tab === 'agent';
    var panelAgent = $('panelAgent');
    var panelWeb = $('panelWeb');
    var tabAgent = $('tabAgent');
    var tabWeb = $('tabWeb');
    if (panelAgent) panelAgent.hidden = !isAgent;
    if (panelWeb) panelWeb.hidden = isAgent;
    if (tabAgent) tabAgent.classList.toggle('active', isAgent);
    if (tabAgent) tabAgent.setAttribute('aria-selected', String(isAgent));
    if (tabWeb) tabWeb.classList.toggle('active', !isAgent);
    if (tabWeb) tabWeb.setAttribute('aria-selected', String(!isAgent));
    refreshTabScanBtn();
  }

  function refreshTabScanBtn() {
    var btn = state.currentTab === 'agent' ? $('scanBtnAgent') : $('scanBtn');
    if (btn) btn.disabled = !state.segments.length;
  }

  /* =========================
   * Agent 目录扫描（showDirectoryPicker + webkitdirectory 降级）
   * ========================= */

  function pickAgentDirectory() {
    // 优先 showDirectoryPicker（Chrome 86+ / Edge 86+）
    if (window.showDirectoryPicker) {
      window.showDirectoryPicker({ mode: 'read', startIn: 'documents' })
        .then(function (dirHandle) {
          scanDirectoryHandle(dirHandle, dirHandle.name);
        })
        .catch(function (err) {
          if (err && err.name === 'AbortError') return;
          showToast('选择目录时出错：' + (err && err.message ? err.message : String(err)));
        });
      return;
    }
    // 降级：webkitdirectory input
    var fallback = $('dirInputFallback');
    if (fallback) fallback.click();
    else showToast('当前浏览器不支持选择目录，请换 Chrome / Edge 试试');
  }

  // 通过 webkitdirectory FileList 扫目录
  function scanWebkitFiles(files) {
    var arr = Array.prototype.slice.call(files || []);
    if (!arr.length) return;
    buildExportFromFiles(arr);
  }

  async function scanDirectoryHandle(dirHandle, rootName) {
    var allFiles = [];
    var maxMB = 5 * 1024 * 1024;
    var cutoff = Date.now() - 7 * 86400 * 1000;

    async function walk(h, rel) {
      // 跳过 node_modules / .git / 隐藏目录
      var name = h.name || '';
      if (/^(node_modules|\.git|\.hg|\.svn|__pycache__|\.cache)/.test(name)) return;
      if (name.startsWith('.') && rel) return;  // 跳过子级隐藏目录
      if (rel === '') { /* root 自身可能以点开头，留着 */ }
      try {
        if (h.kind === 'file') {
          if (!/\.(jsonl|json|md|txt)$/i.test(name)) return;
          var file = await h.getFile();
          if (file.size > maxMB) return;
          var mtime = file.lastModified || 0;
          if (mtime < cutoff) return;
          allFiles.push({ path: (rel ? rel + '/' : '') + name, file: file });
        } else if (h.kind === 'directory') {
          var iter = h[Symbol.asyncIterator] ? h[Symbol.asyncIterator]() : h.entries();
          for await (var [, child] of iter) {
            await walk(child, (rel ? rel + '/' : '') + name);
          }
        }
      } catch (e) { /* 无权限或损坏，跳过 */ }
    }

    showToast('正在扫描目录…', 'ok');
    await walk(dirHandle, '');
    if (!allFiles.length) {
      showToast('目录下 7 天内没有可识别的 .jsonl / .json / .md / .txt 对话记录');
      return;
    }

    // 识别 Agent 来源（根目录或路径里的特征字符串）
    var platformMap = {};
    var segments = [];
    for (var i = 0; i < allFiles.length; i++) {
      var f = allFiles[i];
      var platform = detectAgentPlatform(f.path, rootName);
      platformMap[platform] = (platformMap[platform] || 0) + 1;
      var text = await f.file.text();
      segments.push({
        id: 'agent-' + i,
        platform: platform,
        date: guessDateFromPath(f.path),
        path: f.path,
        text: text
      });
    }
    state.agentExport = { segments: segments, platformMap: platformMap };
    loadAgentSegmentsIntoBasket(segments, platformMap);
  }

  function detectAgentPlatform(path, rootName) {
    var combined = (rootName || '') + ' ' + (path || '');
    for (var i = 0; i < AGENT_PLATFORMS.length; i++) {
      var n = AGENT_PLATFORMS[i];
      if (combined.toLowerCase().indexOf(n.toLowerCase()) >= 0) return n;
    }
    // 文件内关键词特征
    if (/trae/i.test(path)) return 'TRAE';
    if (/claude/i.test(path)) return 'Claude Code';
    if (/codex/i.test(path)) return 'Codex';
    if (/cursor/i.test(path)) return 'Cursor';
    if (/gemini/i.test(path)) return 'Gemini';
    return '本地 Agent';
  }

  function guessDateFromPath(path) {
    var m = String(path || '').match(/(\d{4})[-_](\d{1,2})[-_](\d{1,2})/);
    if (m) return m[1] + '-' + pad2(m[2]) + '-' + pad2(m[3]);
    return null;
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function buildExportFromFiles(fileList) {
    var maxMB = 5 * 1024 * 1024;
    var cutoff = Date.now() - 7 * 86400 * 1000;
    var promises = [];
    var platformMap = {};
    var segments = [];

    Array.prototype.forEach.call(fileList, function (file) {
      // 过滤目录（webkitdirectory 里会把目录也带进来，但 size 为 0）
      if (file.size === 0 && !file.name) return;
      if (!/\.(jsonl|json|md|txt)$/i.test(file.name)) return;
      if (file.size > maxMB) return;
      if (file.lastModified < cutoff) return;

      var platform = detectAgentPlatform(file.name, '');
      platformMap[platform] = (platformMap[platform] || 0) + 1;

      promises.push(new Promise(function (resolve) {
        var reader = new FileReader();
        reader.onload = function () {
          var text = String(reader.result || '');
          segments.push({
            id: 'agent-' + segments.length,
            platform: platform,
            date: guessDateFromPath(file.name),
            path: file.name,
            text: text
          });
          resolve();
        };
        reader.onerror = function () { resolve(); };
        reader.readAsText(file, 'utf-8');
      }));
    });

    Promise.all(promises).then(function () {
      if (!segments.length) {
        showToast('目录下 7 天内没有可识别的对话记录文件');
        return;
      }
      state.agentExport = { segments: segments, platformMap: platformMap };
      loadAgentSegmentsIntoBasket(segments, platformMap);
    });
  }

  function loadAgentSegmentsIntoBasket(segments, platformMap) {
    state.segments = segments.map(function (s) {
      return { id: s.id, platform: s.platform, date: s.date, path: s.path, text: s.text };
    });
    refreshBasket();
    renderAgentScanStatus(platformMap);
    showToast('已加载 ' + segments.length + ' 个 Agent 对话文件，可直接点「开始雷达扫描」', 'ok');
    refreshTabScanBtn();
  }

  function renderAgentScanStatus(platformMap) {
    var box = $('agentScanStatus');
    if (!box) return;
    if (!platformMap || !Object.keys(platformMap).length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    var total = 0;
    var parts = [];
    for (var key in platformMap) {
      parts.push('<b>' + escapeHtml(key) + '</b> ' + platformMap[key] + ' 个文件');
      total += platformMap[key];
    }
    var filesPreview = state.segments.slice(0, 12).map(function (s) {
      return '<li><code>' + escapeHtml((s.path || '').split('/').slice(-2).join('/')) + '</code> · ' + escapeHtml(s.platform) + '</li>';
    }).join('');

    box.innerHTML =
      '<div class="scan-summary">'
      + '<b>命中 ' + total + ' 个文件</b>'
      + parts.join(' · ')
      + '</div>'
      + (filesPreview ? '<div class="scan-files"><ul>' + filesPreview + '</ul></div>' : '');
  }

  /* =========================
   * 投喂篮（复用 V0.5 + 扩展）
   * ========================= */

  function renderPlatformChips() {
    els.platformChips.innerHTML = PLATFORMS.map(function (p) {
      return '<button type="button" class="platform-chip' + (p === state.platform ? ' active' : '')
        + '" data-platform="' + escapeHtml(p) + '" aria-pressed="' + (p === state.platform) + '">'
        + escapeHtml(p) + '</button>';
    }).join('');
  }

  function bindPlatformChips() {
    els.platformChips.addEventListener('click', function (e) {
      var btn = e.target.closest('.platform-chip');
      if (!btn) return;
      var p = btn.getAttribute('data-platform');
      if (PLATFORMS.indexOf(p) < 0) return;
      state.platform = p;
      renderPlatformChips();
    });
  }

  function addSegment(text, platform, extra) {
    var trimmed = String(text || '').trim();
    if (!trimmed) return false;
    var seg = {
      id: uid(),
      platform: PLATFORMS.indexOf(platform) >= 0 ? platform : (AGENT_PLATFORMS.indexOf(platform) >= 0 ? platform : '其他'),
      text: trimmed
    };
    if (extra && extra.date) seg.date = extra.date;
    state.segments.push(seg);
    return true;
  }

  function updateFeedStats() {
    var est = window.RadarParser.estimate(state.segments);
    els.feedStats.innerHTML = '已录入 <b>' + est.segments + '</b> 段 · 约 <b>' + est.rounds + '</b> 轮';
    els.basketEmpty.hidden = state.segments.length > 0;
  }

  function renderBasket() {
    var html = state.segments.map(function (seg) {
      var rounds = window.RadarParser.parseSegment(seg);
      var first = rounds[0] || {};
      var previewSource = first.user || first.ai || seg.text;
      var preview = previewSource.replace(/\s+/g, ' ').trim();
      if (preview.length > 72) preview = preview.slice(0, 72) + '…';

      var metaParts = [rounds.length + ' 轮'];
      if (first.date) metaParts.push(first.date + (first.weekday ? ' ' + first.weekday : ''));
      else if (first.weekday) metaParts.push(first.weekday);
      else metaParts.push('未标注日期');
      if (seg.path) metaParts.push('📄 ' + seg.path.split('/').slice(-1)[0]);

      return '<li class="segment-item" data-id="' + escapeHtml(seg.id) + '">'
        + '<span class="platform-badge">' + escapeHtml(seg.platform) + '</span>'
        + '<div class="segment-main">'
        + '<div class="segment-meta">' + escapeHtml(metaParts.join(' · ')) + '</div>'
        + '<div class="segment-preview">' + escapeHtml(preview) + '</div>'
        + '</div>'
        + '<button type="button" class="icon-btn delete-btn" data-id="' + escapeHtml(seg.id) + '" title="删除这一段" aria-label="删除这一段">×</button>'
        + '</li>';
    }).join('');
    els.segmentList.innerHTML = html;
    updateFeedStats();
  }

  function refreshBasket() { renderBasket(); }

  function syncAddButton() {
    els.addBtn.disabled = !els.chatInput.value.trim();
  }

  function handleAddFromInput() {
    var text = els.chatInput.value;
    if (!text.trim()) { showToast('先粘贴一段对话内容'); return; }
    addSegment(text, state.platform);
    els.chatInput.value = '';
    syncAddButton();
    refreshBasket();
    showToast('已加入本周记录（' + state.platform + '）', 'ok');
    els.chatInput.focus();
  }

  function handleDeleteSegment(id) {
    state.segments = state.segments.filter(function (s) { return s.id !== id; });
    refreshBasket();
    refreshTabScanBtn();
  }

  function handleClear() {
    state.segments = [];
    state.agentExport = null;
    renderAgentScanStatus(null);
    refreshBasket();
    refreshTabScanBtn();
    showToast('已清空投喂篮');
  }

  function handleLoadSample() {
    var sample = window.SAMPLE_WEEK;
    if (!sample || !Array.isArray(sample.segments)) { showToast('示例数据缺失'); return; }
    state.segments = sample.segments.map(function (s) {
      return { id: uid(), platform: s.platform, date: s.date, text: s.text };
    });
    state.agentExport = null;
    renderAgentScanStatus(null);
    refreshBasket();
    refreshTabScanBtn();
    var est = window.RadarParser.estimate(state.segments);
    showToast('已载入大学生一周示例：' + est.segments + ' 天 / ' + est.rounds + ' 轮对话', 'ok');
  }

  /* =========================
   * 文件拖拽
   * ========================= */

  function importFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var accepted = files.filter(function (f) {
      return /\.(txt|md|markdown|json|jsonl)$/i.test(f.name);
    });
    if (!accepted.length) {
      showToast('仅支持 .txt / .md / .json / .jsonl 文件');
      return;
    }
    var loaded = 0;
    var added = 0;
    accepted.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function () {
        loaded++;
        var raw = String(reader.result || '');
        if (raw.trim()) {
          var detected = window.RadarParser.detectPlatformFromText ? window.RadarParser.detectPlatformFromText(raw) : '其他';
          if (addSegment(raw, detected)) added++;
        }
        if (loaded === accepted.length) {
          refreshBasket();
          refreshTabScanBtn();
          showToast('已导入 ' + added + ' 段对话', 'ok');
        }
      };
      reader.readAsText(file, 'utf-8');
    });
  }

  function bindDropzone() {
    var dz = els.dropzone;
    ['dragenter', 'dragover'].forEach(function (evt) {
      dz.addEventListener(evt, function (e) {
        e.preventDefault(); e.stopPropagation(); dz.classList.add('dragover');
      });
    });
    ['dragleave', 'dragend'].forEach(function (evt) {
      dz.addEventListener(evt, function (e) {
        e.preventDefault(); e.stopPropagation(); dz.classList.remove('dragover');
      });
    });
    dz.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation(); dz.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files) importFiles(e.dataTransfer.files);
    });
    dz.addEventListener('click', function (e) {
      if (e.target === els.fileInput) return;
      els.fileInput.click();
    });
    dz.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); }
    });
    els.fileInput.addEventListener('change', function () {
      importFiles(els.fileInput.files);
      els.fileInput.value = '';
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  /* =========================
   * 扫描主流程：parse → analyze → 2.5s 过渡 → 切主题 → 渲染
   * ========================= */

  function handleScan() {
    if (!state.segments.length) {
      showToast('先投喂对话或载入示例数据');
      return;
    }
    runScan();
  }

  function runScan() {
    var cfg = state.llmCfg || RadarAnalyzer.loadLlmConfig();
    state.llmCfg = cfg;

    // 1) 先在后台开始分析（不阻塞动画）
    var analysisPromise = RadarAnalyzer.analyze({
      segments: state.segments,
      llmConfig: cfg && cfg.enabled ? cfg : null
    });

    // 2) 立即切换到扫描过渡层
    showView('scanningView');
    if (state.stageTimer) clearInterval(state.stageTimer);
    state.stageIdx = 0;
    updateScanStage();
    state.stageTimer = setInterval(function () {
      state.stageIdx = (state.stageIdx + 1) % SCAN_STAGES.length;
      updateScanStage();
    }, 700);

    // 3) 等分析完成 + 至少 2.5 秒动画
    var minDelay = new Promise(function (resolve) { setTimeout(resolve, 2500); });

    Promise.all([analysisPromise, minDelay]).then(function (results) {
      var res = results[0];
      if (state.stageTimer) clearInterval(state.stageTimer);

      state.report = res.report;

      // 持久化
      RadarAnalyzer.saveReport(res.report);

      // 待办：优先恢复 localStorage，否则用 report 生成
      var savedTodos = RadarAnalyzer.loadTodos();
      if (savedTodos && savedTodos.length && (res.report.nextWeekTodos || []).length) {
        // 把 savedTodos 的 checked 状态合并到 report.todos
        var savedMap = {};
        savedTodos.forEach(function (t) { savedMap[t.source || t.text] = t; });
        res.report.nextWeekTodos = res.report.nextWeekTodos.map(function (t) {
          var match = savedMap[t.source] || savedMap[t.text];
          if (match) t.done = !!match.done;
          return t;
        });
      } else {
        RadarAnalyzer.saveTodos(res.report.nextWeekTodos || []);
      }

      // 切到周刊页（浅色）
      setTheme(true);
      showView('reportView');
      renderReport(res.report, res.source);
    }).catch(function (err) {
      if (state.stageTimer) clearInterval(state.stageTimer);
      showView('importView');
      setTheme(false);
      showToast('扫描出错：' + (err && err.message ? err.message : String(err)));
      console.error('scan error', err);
    });
  }

  function updateScanStage() {
    var el = $('scanStage');
    var dots = document.querySelectorAll('.scan-stage-dots .dot');
    if (el) el.textContent = SCAN_STAGES[state.stageIdx];
    dots.forEach(function (d, i) {
      d.classList.toggle('active', i <= state.stageIdx);
    });
  }

  /* =========================
   * 渲染周刊报告
   * ========================= */

  function renderReport(report, source) {
    var meta = report.meta;

    // 引擎标识
    var badge = $('engineBadge');
    if (badge) {
      var mode = meta.mode || 'local';
      var label;
      if (mode === 'llm') label = '🤖 AI 深度扫描';
      else if (mode === 'local-fallback') label = '⚡ 极速本地解析（AI 失败已自动回退）';
      else label = '⚡ 极速本地规则引擎';
      badge.textContent = label;
      badge.classList.toggle('is-llm', mode === 'llm');
    }

    // 日期
    var dr = $('reportDateRange');
    if (dr) dr.textContent = meta.dateRange || '';

    // headline
    var hl = $('reportHeadline');
    if (hl) hl.textContent = report.headline || '';

    // metrics
    var peakItem = null;
    (report.dailyActivity || []).forEach(function (d) { if (d.day === meta.peakDay) peakItem = d; });
    var peakCount = peakItem ? peakItem.count : 0;
    var metrics = [
      { label: '总对话轮次', value: formatNumber(meta.totalRounds), unit: '轮', sub: '共 ' + state.segments.length + ' 段投喂' },
      { label: '总字数', value: formatNumber(meta.totalChars), unit: '字', sub: '含提问与回答' },
      { label: '活跃天数', value: String(meta.activeDays), unit: '天', sub: meta.dateRange },
      { label: '本周最高峰', value: meta.peakDay || '—', unit: '', sub: peakCount + ' 轮 · 聊得最凶', accent: true }
    ];
    var mg = $('reportMetrics');
    if (mg) {
      mg.innerHTML = metrics.map(function (m) {
        return '<div class="metric-card">'
          + '<div class="metric-label">' + escapeHtml(m.label) + '</div>'
          + '<div class="metric-value' + (m.accent ? ' is-accent' : '') + '">' + escapeHtml(m.value)
          + (m.unit ? '<span class="unit">' + escapeHtml(m.unit) + '</span>' : '') + '</div>'
          + '<div class="metric-sub">' + escapeHtml(m.sub) + '</div>'
          + '</div>';
      }).join('');
    }

    // SVG 双图
    RadarCharts.renderTopics($('topicsChart'), report.topics);
    RadarCharts.renderDaily($('dailyChart'), report.dailyActivity);

    // 成果
    renderAchievements(report.achievements || []);
    renderUnfinished(report.unfinished || []);
    renderBlindSpots(report.blindSpots || []);
    renderTodos(report.nextWeekTodos || []);

    // 如果是 AI 失败回退，给个 toast
    if (meta.mode === 'local-fallback' && report._llmError) {
      setTimeout(function () {
        showToast('AI 扫描失败：' + report._llmError.slice(0, 60) + '（已自动回退本地引擎）');
      }, 400);
    }
  }

  function renderAchievements(items) {
    var countEl = $('achCount');
    var listEl = $('achList');
    if (countEl) countEl.textContent = String(items.length);
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<li><div class="card-item-title">这周还没闭环的产出</div><div class="card-item-detail">继续聊、继续做，下一周再见分晓。</div></li>';
      return;
    }
    listEl.innerHTML = items.map(function (a) {
      return '<li>'
        + '<div class="card-item-title"><span class="card-badge">✓ 成果</span>' + escapeHtml(a.title || '') + '</div>'
        + (a.detail ? '<div class="card-item-detail">' + escapeHtml(a.detail) + '</div>' : '')
        + (a.evidence ? '<div class="card-item-foot"><span class="card-evidence">' + escapeHtml('📎 ' + a.evidence) + '</span></div>' : '')
        + '</li>';
    }).join('');
  }

  function renderUnfinished(items) {
    var countEl = $('unaCount');
    var listEl = $('unaList');
    if (countEl) countEl.textContent = String(items.length);
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<li><div class="card-item-title"><span class="card-badge">好信号</span>这周所有计划都闭环了 🎉</div></li>';
      return;
    }
    listEl.innerHTML = items.map(function (u, idx) {
      var btnId = 'resume-btn-una-' + idx;
      return '<li>'
        + '<div class="card-item-title"><span class="card-badge">⚠ 未闭环</span>' + escapeHtml(u.title || '') + '</div>'
        + (u.reason ? '<div class="card-item-detail">' + escapeHtml(u.reason) + '</div>' : '')
        + '<div class="card-item-foot">'
        + '<span class="card-evidence">' + escapeHtml('📎 ' + (u.evidence || '')) + '</span>'
        + '<button type="button" class="resume-btn" data-prompt="' + escapeHtml(u.resumePrompt || '') + '" data-idx="' + idx + '">复制续聊指令</button>'
        + '</div></li>';
    }).join('');
    listEl.querySelectorAll('.resume-btn').forEach(function (btn) {
      btn.addEventListener('click', handleResumeCopy);
    });
  }

  function renderBlindSpots(items) {
    var countEl = $('blindCount');
    var listEl = $('blindList');
    if (countEl) countEl.textContent = String(items.length);
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<li><div class="card-item-title"><span class="card-badge">✓</span>本周没有重复卡壳的知识盲区</div></li>';
      return;
    }
    listEl.innerHTML = items.map(function (b, idx) {
      return '<li>'
        + '<div class="card-item-title"><span class="card-badge">🔍 盲区</span>'
        + escapeHtml(b.topic || '')
        + '<span style="margin-left:auto;font-size:12px;font-weight:600;color:var(--dim)">× ' + (b.frequency || 0) + ' 次</span></div>'
        + (b.suggestion ? '<div class="card-item-detail">建议：' + escapeHtml(b.suggestion) + '</div>' : '')
        + '<div class="card-item-foot">'
        + '<span class="card-evidence">' + escapeHtml('📎 ' + (b.evidence || '')) + '</span>'
        + '<button type="button" class="resume-btn" data-prompt="' + escapeHtml(b.resumePrompt || '') + '" data-idx="' + idx + '">复制续聊指令</button>'
        + '</div></li>';
    }).join('');
    listEl.querySelectorAll('.resume-btn').forEach(function (btn) {
      btn.addEventListener('click', handleResumeCopy);
    });
  }

  function renderTodos(todos) {
    var listEl = $('todoList');
    if (!listEl) return;
    state.todos = todos.slice();
    listEl.innerHTML = state.todos.map(function (t, i) {
      return '<li data-idx="' + i + '" class="' + (t.done ? 'is-done' : '') + '">'
        + '<input type="checkbox" data-idx="' + i + '"' + (t.done ? ' checked' : '') + '>'
        + '<span class="todo-text">' + escapeHtml(t.text) + '</span>'
        + '<button type="button" class="icon-btn delete-btn todo-delete" data-idx="' + i + '" title="删除这条" aria-label="删除这条">×</button>'
        + '</li>';
    }).join('');

    listEl.querySelectorAll('input[type="checkbox"]').forEach(function (cb) {
      cb.addEventListener('change', handleTodoToggle);
    });
    listEl.querySelectorAll('.todo-delete').forEach(function (cb) {
      cb.addEventListener('click', handleTodoDelete);
    });
    listEl.querySelectorAll('li').forEach(function (li) {
      li.addEventListener('click', function (e) {
        if (e.target.tagName === 'INPUT' || e.target.classList.contains('todo-delete')) return;
        var cb = li.querySelector('input[type="checkbox"]');
        if (cb) cb.click();
      });
    });
  }

  /* =========================
   * 续聊 prompt 复制
   * ========================= */

  function handleResumeCopy(e) {
    var btn = e.currentTarget;
    var prompt = btn.getAttribute('data-prompt') || '';
    if (!prompt) { showToast('这条没有可复制的 prompt'); return; }
    copyToClipboard(prompt, function (ok) {
      if (ok) {
        btn.textContent = '已复制 ✓';
        btn.classList.add('is-done');
        showToast('续聊指令已复制，直接粘贴给 AI 就能接着干', 'ok');
        setTimeout(function () {
          btn.textContent = '复制续聊指令';
          btn.classList.remove('is-done');
        }, 1800);
      } else {
        showToast('复制失败，请手动选中文本 Ctrl/Cmd+C');
      }
    });
  }

  function copyToClipboard(text, cb) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { cb(true); }).catch(function () { cb(false); });
      return;
    }
    // 降级：textarea + execCommand
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.left = '-9999px';
    document.body.appendChild(ta);
    try { ta.select(); cb(document.execCommand('copy')); } catch (e) { cb(false); }
    document.body.removeChild(ta);
  }

  /* =========================
   * 待办管理
   * ========================= */

  function handleTodoToggle(e) {
    if (!state.todos) return;
    var idx = Number(e.target.getAttribute('data-idx'));
    if (isNaN(idx) || !state.todos[idx]) return;
    state.todos[idx].done = !!e.target.checked;
    var li = e.target.closest('li');
    if (li) li.classList.toggle('is-done', state.todos[idx].done);
    RadarAnalyzer.saveTodos(state.todos);
  }

  function handleTodoDelete(e) {
    if (!state.todos) return;
    var idx = Number(e.currentTarget.getAttribute('data-idx'));
    if (isNaN(idx) || !state.todos[idx]) return;
    state.todos.splice(idx, 1);
    renderTodos(state.todos);
    RadarAnalyzer.saveTodos(state.todos);
  }

  function handleTodoAdd() {
    var input = $('newTodoInput');
    if (!input) return;
    var text = input.value.trim();
    if (!text) { showToast('先输入一条待办内容'); return; }
    if (!state.todos) state.todos = [];
    var newTodo = { id: 't' + Date.now(), text: text, done: false, source: 'manual' };
    state.todos.push(newTodo);
    renderTodos(state.todos);
    RadarAnalyzer.saveTodos(state.todos);
    input.value = '';
    input.focus();
    showToast('已添加到下周待办', 'ok');
  }

  /* =========================
   * Markdown 周报导出
   * ========================= */

  function buildMarkdown(report) {
    var meta = report.meta;
    var md = [];
    md.push('# 📡 AI 对话雷达 · 一周复盘');
    md.push('');
    md.push('> 周期：' + (meta.dateRange || '') + ' · ' + (meta.activeDays || 0) + ' 天活跃 · ' + (meta.totalRounds || 0) + ' 轮对话 · ' + (meta.totalChars || 0) + ' 字');
    md.push('');
    md.push('## 🎯 本周一句话总结');
    md.push(report.headline || '');
    md.push('');
    md.push('## 📊 关键数据');
    (report.topics || []).forEach(function (t) { md.push('- **' + t.name + '**：' + t.count + ' 轮（' + t.percent + '%）'); });
    md.push('');
    md.push('## ✅ 本周搞定了 ' + (report.achievements || []).length + ' 件事');
    (report.achievements || []).forEach(function (a) { md.push('- ' + a.title + (a.evidence ? '  _(' + a.evidence + ')_' : '')); });
    if (!(report.achievements || []).length) md.push('（本周还没闭环的产出）');
    md.push('');
    md.push('## ⚠️ 标红：' + (report.unfinished || []).length + ' 件未闭环事项');
    (report.unfinished || []).forEach(function (u) {
      md.push('- **' + u.title + '**' + (u.evidence ? '  _(' + u.evidence + ')_' : ''));
      if (u.resumePrompt) md.push('  - 💬 续聊 Prompt：`' + u.resumePrompt + '`');
    });
    if (!(report.unfinished || []).length) md.push('（所有计划都闭环了 🎉）');
    md.push('');
    md.push('## 🔍 高频盲区 ' + (report.blindSpots || []).length + ' 处');
    (report.blindSpots || []).forEach(function (b) {
      md.push('- **' + b.topic + '** × ' + b.frequency + (b.evidence ? '  _(' + b.evidence + ')_' : ''));
      if (b.resumePrompt) md.push('  - 💬 续聊 Prompt：`' + b.resumePrompt + '`');
    });
    md.push('');
    md.push('## 📋 下周行动待办');
    (report.nextWeekTodos || []).forEach(function (t) {
      md.push('- [' + (t.done ? 'x' : ' ') + '] ' + t.text);
    });
    md.push('');
    md.push('---');
    md.push('_本报告由 AI 对话雷达 V1.0 在本地浏览器生成，分析结论仅供参考_');
    return md.join('\n');
  }

  function handleCopyMarkdown() {
    if (!state.report) { showToast('还没有扫描报告'); return; }
    var md = buildMarkdown(state.report);
    copyToClipboard(md, function (ok) {
      if (ok) showToast('Markdown 周报已复制，可直接粘贴到飞书/Notion', 'ok');
      else showToast('复制失败，请手动选中文本 Ctrl/Cmd+C');
    });
  }

  function handleReturnImport() {
    // 回到导入页，保留已扫描的投喂篮，方便调整后重新扫
    setTheme(false);
    showView('importView');
    // 如果 agent 目录扫描有结果，默认切回 agent tab
    if (state.segments.length && state.agentExport) switchTab('agent');
    else switchTab('web');
  }

  /* =========================
   * BYOK LLM 配置
   * ========================= */

  function bindLlmConfig() {
    var cfg = RadarAnalyzer.loadLlmConfig();
    state.llmCfg = cfg;
    var base = $('llmBaseUrl');
    var key = $('llmApiKey');
    var model = $('llmModel');
    var enabled = $('llmEnabled');
    if (base) base.value = cfg.baseUrl || '';
    if (key) key.value = cfg.apiKey || '';
    if (model) model.value = cfg.model || '';
    if (enabled) enabled.checked = !!cfg.enabled;

    var save = function () {
      var cur = {
        enabled: !!($('llmEnabled') && $('llmEnabled').checked),
        baseUrl: ($('llmBaseUrl') || {}).value || '',
        apiKey: ($('llmApiKey') || {}).value || '',
        model: ($('llmModel') || {}).value || ''
      };
      state.llmCfg = cur;
      RadarAnalyzer.saveLlmConfig(cur);
    };
    ['input', 'change'].forEach(function (evt) {
      [base, key, model, enabled].forEach(function (el) {
        if (el) el.addEventListener(evt, save);
      });
    });
  }

  /* =========================
   * autoload：URL 参数 ?autoload=xxx
   * ========================= */

  function tryAutoload() {
    var sp = new URLSearchParams(window.location.search);
    var name = sp.get('autoload');
    if (!name) return;
    showToast('正在自动载入 ' + name + '…');
    fetch(name).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    }).then(function (data) {
      // scan_agents.py 导出的格式：{ segments: [...], summary: {...} }
      var segs = data && data.segments ? data.segments : (data && Array.isArray(data) ? data : null);
      if (!segs || !segs.length) throw new Error('JSON 里没有找到 segments');
      state.segments = segs.map(function (s) {
        return {
          id: s.id || uid(),
          platform: s.platform || '本地 Agent',
          date: s.date || null,
          path: s.path || null,
          text: s.text || ''
        };
      });
      refreshBasket();
      refreshTabScanBtn();
      switchTab('agent');
      var summary = data.summary || {};
      showToast('已自动载入 ' + segs.length + ' 个对话文件 · ' + (summary.totalFiles || '') + ' 命中，开始自动扫描…', 'ok');
      // 自动跑
      setTimeout(function () { runScan(); }, 600);
    }).catch(function (err) {
      showToast('自动载入失败：' + err.message + '（手动点「载入示例」或粘贴对话）');
      console.error('autoload fail', err);
    });
  }

  /* =========================
   * 初始化 & 事件绑定
   * ========================= */

  function handleShareCard() {
    if (!state.report) { showToast('还没有扫描报告，先跑一次雷达扫描吧'); return; }
    if (!window.RadarShareCard) { showToast('分享卡模块未加载'); return; }
    window.RadarShareCard.open(state.report);
  }

  function bindEvents() {
    bindPlatformChips();
    bindDropzone();
    bindLlmConfig();

    // radar:toast 自定义事件（由 sharecard.js 派发）
    document.addEventListener('radar:toast', function (ev) {
      if (ev && ev.detail && ev.detail.msg) showToast(ev.detail.msg, ev.detail.type);
    });

    // Tab 切换
    var tabAgent = $('tabAgent');
    var tabWeb = $('tabWeb');
    if (tabAgent) tabAgent.addEventListener('click', function () { switchTab('agent'); });
    if (tabWeb) tabWeb.addEventListener('click', function () { switchTab('web'); });

    // Agent 目录扫描
    var pickDirBtn = $('pickDirBtn');
    if (pickDirBtn) pickDirBtn.addEventListener('click', pickAgentDirectory);
    var dirFb = $('dirInputFallback');
    if (dirFb) dirFb.addEventListener('change', function () {
      scanWebkitFiles(dirFb.files);
      dirFb.value = '';
    });

    // 网页粘贴：加入记录
    els.chatInput.addEventListener('input', syncAddButton);
    els.chatInput.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!els.addBtn.disabled) handleAddFromInput();
      }
    });
    els.addBtn.addEventListener('click', handleAddFromInput);

    // 删除单段
    els.segmentList.addEventListener('click', function (e) {
      var btn = e.target.closest('.delete-btn');
      if (!btn) return;
      handleDeleteSegment(btn.getAttribute('data-id'));
    });

    // 清空 / 示例 / 扫描
    els.clearBtn.addEventListener('click', handleClear);
    els.loadSampleBtn.addEventListener('click', handleLoadSample);
    var ls2 = $('loadSampleBtn2');
    if (ls2) ls2.addEventListener('click', handleLoadSample);
    els.scanBtn.addEventListener('click', handleScan);
    var sba = $('scanBtnAgent');
    if (sba) sba.addEventListener('click', handleScan);

    // —— report 页事件 ——
    var ret = $('returnImportBtn');
    if (ret) ret.addEventListener('click', handleReturnImport);
    var mdBtn = $('copyMarkdownBtn');
    if (mdBtn) mdBtn.addEventListener('click', handleCopyMarkdown);
    var scBtn = $('shareCardBtn');
    if (scBtn) scBtn.addEventListener('click', handleShareCard);
    var addTodoBtn = $('addTodoBtn');
    if (addTodoBtn) addTodoBtn.addEventListener('click', handleTodoAdd);
    var ti = $('newTodoInput');
    if (ti) ti.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); handleTodoAdd(); }
    });
  }

  function init() {
    els = {
      platformChips: $('platformChips'),
      chatInput: $('chatInput'),
      addBtn: $('addBtn'),
      dropzone: $('dropzone'),
      fileInput: $('fileInput'),
      basketEmpty: $('basketEmpty'),
      segmentList: $('segmentList'),
      feedStats: $('feedStats'),
      loadSampleBtn: $('loadSampleBtn'),
      clearBtn: $('clearBtn'),
      scanBtn: $('scanBtn'),
      toast: $('toast')
    };

    renderPlatformChips();
    bindEvents();
    switchTab('agent');  // 默认选中 Agent 目录扫描 Tab
    refreshBasket();
    refreshTabScanBtn();
    syncAddButton();

    // autoload（URL ?autoload=xxx）
    tryAutoload();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
