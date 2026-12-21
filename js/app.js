/**
 * AI 对话雷达 · 主交互（V1.0）
 * Tab 切换（Agent 目录扫描 + 网页粘贴）· Agent 目录递归读取 ·
 * 2.5s 深色雷达扫频过渡 · 浅色周刊报告渲染 ·
 * localStorage 持久化 · Markdown 周报导出 · autoload
 */
(function () {
  'use strict';

  var PLATFORMS = ['豆包', 'DeepSeek', 'Kimi', 'ChatGPT', 'Gemini', '其他'];
  var AGENT_PLATFORMS = ['WorkBuddy', 'TRAE CN', 'TRAE', 'Claude Code', 'Claude', 'Codex', 'Cursor', 'Gemini', 'Antigravity', 'Ollama', 'Marvis', 'Kimi', 'Qwen', 'Coze', 'Cline', 'OpenClaw', 'Copilot', '本地 Agent'];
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
  var LS_DISABLED_AGENTS = 'radar.disabledAgents.v1';

  var state = {
    segments: [],         // 当前投喂篮的 segments
    platform: '豆包',
    currentTab: 'web',    // 'agent' | 'web'
    agentExport: null,    // 目录扫描得到的 export 结构
    localScanner: false,  // 是否已连接 scan_agents.py 本地同源自动扫描服务
    scanningApi: false,
    detectedAgents: [],   // [{ name, installed, fileCount }]
    privateApps: [],      // [{ name, reason }] 活跃但为私有数据库/加密存储的 AI 应用
    disabledAgents: {},   // { [name]: true } 记住用户取消勾选的 Agent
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
    if (panelAgent) {
      panelAgent.hidden = !isAgent;
      panelAgent.classList.toggle('active', isAgent);
    }
    if (panelWeb) {
      panelWeb.hidden = isAgent;
      panelWeb.classList.toggle('active', !isAgent);
    }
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

  function updateScannerModeUI() {
    var label = $('pickDirBtnLabel');
    var hint = $('scannerModeHint');
    var manualBtn = $('pickManualDirBtn');
    var copyCmdBtn = $('copyScanCmdBtn');
    if (state.localScanner) {
      if (label) label.textContent = '一键扫描本机 Agent（免选目录）';
      if (hint) {
        hint.classList.add('is-live');
        hint.innerHTML = '已连接本地自动扫描服务（<code>127.0.0.1</code>）：点左侧按钮直接只读扫描本机所有 Agent 目录，无需手动选文件夹。';
      }
      if (manualBtn) manualBtn.hidden = false;
      if (copyCmdBtn) copyCmdBtn.hidden = true;
    } else {
      if (label) label.textContent = '手动选择 Agent 目录';
      if (hint) {
        hint.classList.remove('is-live');
        hint.innerHTML = '受浏览器安全沙箱限制，纯静态网页不能直接读盘。双击项目目录的 <code>一键扫描.command</code>（Windows 用 <code>一键扫描.bat</code>）或运行 <code>python3 scan_agents.py</code>，即可免选目录真·一键扫描。';
      }
      if (manualBtn) manualBtn.hidden = true;
      if (copyCmdBtn) copyCmdBtn.hidden = false;
    }
  }

  function loadDisabledAgents() {
    try {
      var raw = localStorage.getItem(LS_DISABLED_AGENTS);
      var arr = raw ? JSON.parse(raw) : [];
      var map = {};
      if (Array.isArray(arr)) arr.forEach(function (n) { if (n) map[n] = true; });
      return map;
    } catch (e) {
      return {};
    }
  }

  function saveDisabledAgents() {
    try {
      var arr = Object.keys(state.disabledAgents).filter(function (k) { return state.disabledAgents[k]; });
      localStorage.setItem(LS_DISABLED_AGENTS, JSON.stringify(arr));
    } catch (e) { /* ignore quota */ }
  }

  function getSelectedAgentNames() {
    return (state.detectedAgents || [])
      .filter(function (a) { return a && a.fileCount > 0 && !state.disabledAgents[a.name]; })
      .map(function (a) { return a.name; });
  }

  function renderAgentFilterChips() {
    var row = $('agentFilterRow');
    var wrap = $('agentFilterChips');
    var meta = $('agentFilterMeta');
    var counter = $('deckCounter');
    var devMeta = $('deskDeviceMeta');
    if (!row || !wrap) return;
    row.hidden = false;

    // 静态预览模式（如 TRAE Preview / 双击 HTML）也渲染 6 颗待机实体键帽，保持 AI Deck 完整性
    if (!state.localScanner || !state.detectedAgents.length) {
      var standbyNames = ['WorkBuddy', 'Antigravity', 'TRAE CN', 'Codex', 'Claude Code', 'Gemini'];
      if (meta) meta.textContent = state.localScanner ? '检测中…' : '待机预览 · 6';
      if (counter) counter.textContent = 'RD-06';
      if (devMeta) devMeta.textContent = 'DEVICE: STATIC · MODE: STANDBY · © AI 对话雷达';
      wrap.innerHTML = standbyNames.map(function (name) {
        return '<button type="button" class="agent-chip is-standby" disabled title="运行 python3 scan_agents.py 或双击 一键扫描.command 后自动激活">'
          + '<span class="keycap-top"><i class="keycap-led" aria-hidden="true"></i><span class="agent-chip-count">—</span></span>'
          + '<span class="agent-chip-name">' + escapeHtml(name) + '</span>'
          + '</button>';
      }).join('');
      var privNoteIdle = $('privateAppsNote');
      if (privNoteIdle) {
        privNoteIdle.hidden = false;
        privNoteIdle.textContent = '豆包 / Muse / Gemini 桌面版为私有加密，请切至「网页粘贴」导入';
      }
      return;
    }

    var activeAgents = state.detectedAgents.filter(function (a) { return a.fileCount > 0; });
    var selectedNames = getSelectedAgentNames();
    var selectedFiles = state.detectedAgents.reduce(function (s, a) {
      return s + (a.fileCount > 0 && !state.disabledAgents[a.name] ? a.fileCount : 0);
    }, 0);
    if (meta) {
      meta.textContent = '已选 ' + selectedNames.length + '/' + activeAgents.length + ' · ' + selectedFiles + ' 文件';
    }
    if (counter) {
      counter.textContent = String(selectedFiles).padStart(3, '0');
    }
    if (devMeta) {
      devMeta.textContent = 'DEVICE: LOCALHOST · SYNC: READY · © AI 对话雷达';
    }
    wrap.innerHTML = state.detectedAgents.slice(0, 9).map(function (a) {
      var hasFiles = a.fileCount > 0;
      var selected = hasFiles && !state.disabledAgents[a.name];
      return '<button type="button" class="agent-chip' + (selected ? ' is-selected' : '') + (hasFiles ? '' : ' is-empty') + '"'
        + ' data-agent="' + escapeHtml(a.name) + '"'
        + (hasFiles ? '' : ' disabled title="近 7 天未检测到可解析的对话文件"')
        + ' aria-pressed="' + selected + '">'
        + '<span class="keycap-top">'
        + '<i class="keycap-led" aria-hidden="true"></i>'
        + '<span class="agent-chip-count">' + (hasFiles ? a.fileCount : '0') + '</span>'
        + '</span>'
        + '<span class="agent-chip-name">' + escapeHtml(a.name) + '</span>'
        + '</button>';
    }).join('');

    var scanBtn = $('pickDirBtn');
    if (scanBtn && state.localScanner && !state.scanningApi) {
      scanBtn.disabled = activeAgents.length > 0 && selectedNames.length === 0;
    }

    var privNote = $('privateAppsNote');
    if (privNote) {
      if (state.privateApps && state.privateApps.length) {
        privNote.hidden = false;
        privNote.innerHTML = '另检测到 '
          + state.privateApps.map(function (pa) {
            return '<span class="private-app-tag" title="' + escapeHtml(pa.reason) + '">' + escapeHtml(pa.name) + '</span>';
          }).join(' / ')
          + ' 为私有加密存储，请切至「网页粘贴」导入';
      } else {
        privNote.hidden = false;
        privNote.textContent = '豆包 / Muse / Gemini 桌面版为私有加密，请切至「网页粘贴」导入';
      }
    }
  }

  function loadDetectedAgents() {
    fetch('/api/agents', { headers: { 'X-Radar-Local': '1' }, cache: 'no-store' })
      .then(function (resp) { return resp.ok ? resp.json() : null; })
      .then(function (data) {
        if (!data || !Array.isArray(data.agents)) return;
        state.detectedAgents = data.agents;
        state.privateApps = Array.isArray(data.privateApps) ? data.privateApps : [];
        renderAgentFilterChips();
      })
      .catch(function () { /* 忽略探测失败，回退全量扫描 */ });
  }

  function probeLocalScanner() {
    if (location.protocol !== 'http:' || (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost')) {
      state.localScanner = false;
      updateScannerModeUI();
      renderAgentFilterChips();
      return;
    }
    fetch('/api/health', { cache: 'no-store' })
      .then(function (resp) { return resp.ok ? resp.json() : null; })
      .then(function (data) {
        state.localScanner = !!(data && data.ok && data.scanner === 'local');
        updateScannerModeUI();
        if (state.localScanner) loadDetectedAgents();
        else renderAgentFilterChips();
      })
      .catch(function () {
        state.localScanner = false;
        updateScannerModeUI();
        renderAgentFilterChips();
      });
  }

  function runOneClickLocalApiScan() {
    if (state.scanningApi) return;
    var hasDetected = state.detectedAgents.some(function (a) { return a.fileCount > 0; });
    var selected = getSelectedAgentNames();
    if (hasDetected && !selected.length) {
      showToast('请先至少勾选一个有记录的 Agent');
      return;
    }
    state.scanningApi = true;
    var btn = $('pickDirBtn');
    var label = $('pickDirBtnLabel');
    if (btn) btn.disabled = true;
    if (label) label.textContent = '正在扫描所选 Agent…';

    var scanUrl = hasDetected
      ? '/api/scan?platforms=' + encodeURIComponent(selected.join(','))
      : '/api/scan';

    fetch(scanUrl, { headers: { 'X-Radar-Local': '1' }, cache: 'no-store' })
      .then(function (resp) {
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.json();
      })
      .then(function (data) {
        var segs = data && Array.isArray(data.segments) ? data.segments : [];
        if (!segs.length) {
          showToast('未在本机常用 Agent 目录找到近 7 天对话记录，可尝试手动选目录或载入示例');
          return;
        }
        var platformMap = {};
        segs.forEach(function (s) {
          var p = s.platform || '本地 Agent';
          platformMap[p] = (platformMap[p] || 0) + 1;
        });
        state.agentExport = { segments: segs, platformMap: platformMap };
        loadAgentSegmentsIntoBasket(segs, platformMap);
        showToast('自动扫到 ' + segs.length + ' 个本机对话文件，正在生成周刊…', 'ok');
        setTimeout(function () { runScan(); }, 350);
      })
      .catch(function (err) {
        showToast('本地自动扫描失败：' + (err && err.message ? err.message : String(err)) + '（可点「手动选择其他目录」）');
      })
      .finally(function () {
        state.scanningApi = false;
        if (btn) btn.disabled = false;
        updateScannerModeUI();
        renderAgentFilterChips();
      });
  }

  function pickAgentDirectory(forceManual) {
    if (!forceManual && state.localScanner) {
      runOneClickLocalApiScan();
      return;
    }
    // 降级 / 手动：优先 showDirectoryPicker（Chrome 86+ / Edge 86+）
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
      var text = '';
      try {
        text = await f.file.text();
      } catch (e) {
        continue; // 单个损坏或无权限文件跳过，不中断整次扫描
      }
      platformMap[platform] = (platformMap[platform] || 0) + 1;
      segments.push({
        id: 'agent-' + segments.length,
        platform: platform,
        date: guessDateFromPath(f.path),
        path: f.path,
        text: text
      });
    }
    if (!segments.length) {
      showToast('目录下 7 天内没有可读取的对话记录文件');
      return;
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
    if (/antigravity/i.test(combined)) return 'Antigravity';
    if (/trae/i.test(path)) return 'TRAE';
    if (/claude/i.test(path)) return 'Claude Code';
    if (/codex/i.test(path)) return 'Codex';
    if (/cursor/i.test(path)) return 'Cursor';
    if (/gemini/i.test(path)) return 'Gemini';
    return '本地 Agent';
  }

  function guessDateFromPath(path) {
    var m = String(path || '').match(/(\d{4})[-_](\d{1,2})[-_](\d{1,2})/);
    if (!m) return null;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    var dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return y + '-' + pad2(mo) + '-' + pad2(d);
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function shouldSkipRelativePath(relPath) {
    var parts = String(relPath || '').split('/').filter(Boolean);
    for (var i = 0; i < parts.length - 1; i++) {
      var p = parts[i];
      if (/^(node_modules|\.git|\.hg|\.svn|__pycache__|\.cache|\.npm|\.pnpm)$/i.test(p)) return true;
      if (i > 0 && p.charAt(0) === '.') return true;
    }
    return false;
  }

  function buildExportFromFiles(fileList) {
    var maxMB = 5 * 1024 * 1024;
    var cutoff = Date.now() - 7 * 86400 * 1000;
    var promises = [];
    var platformMap = {};
    var segments = [];

    Array.prototype.forEach.call(fileList, function (file) {
      if (file.size === 0 && !file.name) return;
      var relPath = file.webkitRelativePath || file.name;
      if (shouldSkipRelativePath(relPath)) return;
      if (!/\.(jsonl|json|md|txt)$/i.test(file.name)) return;
      if (file.size > maxMB) return;
      if (file.lastModified < cutoff) return;

      var platform = detectAgentPlatform(relPath, '');
      var root = relPath.split('/')[0] || '';
      if (platform === '本地 Agent' && root) platform = detectAgentPlatform(relPath, root);

      promises.push(new Promise(function (resolve) {
        var reader = new FileReader();
        reader.onload = function () {
          var text = String(reader.result || '');
          if (text.trim()) {
            platformMap[platform] = (platformMap[platform] || 0) + 1;
            segments.push({
              id: 'agent-' + segments.length,
              platform: platform,
              date: guessDateFromPath(relPath),
              path: relPath,
              text: text
            });
          }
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
      state.disabledAgents = loadDisabledAgents();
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
      if (seg.path) metaParts.push(seg.path.split('/').slice(-1)[0]);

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
      var done = function () {
        loaded++;
        if (loaded === accepted.length) {
          refreshBasket();
          refreshTabScanBtn();
          showToast(added ? ('已导入 ' + added + ' 段对话') : '未导入有效对话内容', added ? 'ok' : undefined);
        }
      };
      reader.onload = function () {
        var raw = String(reader.result || '');
        if (raw.trim()) {
          var detected = window.RadarParser.detectPlatformFromText ? window.RadarParser.detectPlatformFromText(raw) : '其他';
          if (addSegment(raw, detected)) added++;
        }
        done();
      };
      reader.onerror = done;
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

    // 1) 先在后台开始分析（真实 Agent 扫描自动仅保留近 7 天轮次；示例数据保留全部）
    var analysisPromise = RadarAnalyzer.analyze({
      segments: state.segments,
      llmConfig: cfg && cfg.enabled ? cfg : null,
      recentDays: state.agentExport ? 7 : 0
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

      // 待办：恢复自动待办勾选状态 + 完整保留所有手动新增待办
      var savedTodos = RadarAnalyzer.loadTodos();
      if (Array.isArray(savedTodos) && savedTodos.length) {
        var autoMap = {};
        var manualTodos = [];
        savedTodos.forEach(function (t) {
          if (!t || !t.text) return;
          if (t.source === 'manual' || String(t.id || '').indexOf('m-') === 0) {
            manualTodos.push({ id: t.id || ('m-' + Date.now() + '-' + manualTodos.length), text: t.text, done: !!t.done, source: 'manual' });
          } else {
            autoMap[t.source || t.text] = t;
          }
        });
        var mergedTodos = (res.report.nextWeekTodos || []).map(function (t) {
          var match = autoMap[t.source] || autoMap[t.text];
          if (match) t.done = !!match.done;
          return t;
        });
        // 追加手动待办（去重同文案）
        manualTodos.forEach(function (mt) {
          var exists = mergedTodos.some(function (t) { return t.text === mt.text; });
          if (!exists) mergedTodos.push(mt);
        });
        res.report.nextWeekTodos = mergedTodos;
        RadarAnalyzer.saveTodos(mergedTodos);
      } else {
        RadarAnalyzer.saveTodos(res.report.nextWeekTodos || []);
      }

      // 切到周刊页（浅色）
      setTheme(true);
      showView('reportView');
      renderReport(res.report, res.source);
      if (res.filteredOutRounds > 0) {
        setTimeout(function () {
          showToast('已自动过滤 ' + res.filteredOutRounds + ' 条超过 7 天的历史轮次', 'ok');
        }, 450);
      }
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
      if (mode === 'llm') label = 'BYOK 深度分析';
      else if (mode === 'local-fallback') label = '本地规则（LLM 失败回退）';
      else label = '本地规则引擎';
      badge.textContent = label;
      badge.classList.toggle('is-llm', mode === 'llm');
    }

    // 日期
    var dr = $('reportDateRange');
    if (dr) dr.textContent = meta.dateRange || '';

    // headline（对末尾关键短语加手绘红笔校对圈，匹配铅印周刊视觉）
    var hl = $('reportHeadline');
    if (hl) {
      var rawHl = String(report.headline || '').trim();
      var loopSvg = '<svg class="proof-loop" viewBox="0 0 220 68" preserveAspectRatio="none" aria-hidden="true">'
        + '<path d="M22 14 C72 2 178 4 206 24 C222 36 202 58 140 62 C68 66 10 54 10 34 C10 18 52 8 118 11" '
        + 'fill="none" stroke="#DC2626" stroke-width="2.4" stroke-linecap="round" stroke-opacity="0.9"/>'
        + '<path d="M28 52 C86 64 168 60 202 42" fill="none" stroke="#DC2626" stroke-width="1.3" stroke-linecap="round" stroke-opacity="0.5"/>'
        + '</svg>';
      var mHl = rawHl.match(/^(.*?)(还没收尾|未闭环|没做完|待收尾|悬而未决|仍未完成|待办清单|未完成)([。！!？?]*)$/);
      if (!mHl) mHl = rawHl.match(/^(.*)(暂时搁置|反复纠结)([\s\S]*)$/);
      if (!mHl) mHl = rawHl.match(/^(.*?)(\d+\s*件[^，。！？]{1,6})([。！!？?]*)$/);
      if (mHl) {
        hl.innerHTML = escapeHtml(mHl[1])
          + '<span class="proof-circle">' + escapeHtml(mHl[2]) + loopSvg + '<sup class="proof-star" aria-hidden="true">*</sup></span>'
          + escapeHtml(mHl[3] || '');
      } else {
        hl.textContent = rawHl;
      }
    }

    // 期号：基于报告日期推算周数
    var issueNoEl = $('issueNo');
    if (issueNoEl) {
      var dm = String(meta.dateRange || '').match(/(\d{4})\.(\d{2})\.(\d{2})/);
      if (dm) {
        var dObj = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]));
        var jan1 = new Date(Number(dm[1]), 0, 1);
        var wk = Math.ceil((((dObj - jan1) / 86400000) + jan1.getDay() + 1) / 7);
        issueNoEl.textContent = 'NO. ' + wk;
      }
    }

    // metrics（4 列报刊数字带：总轮次 / 活跃天数 / 已完成绿 / 待闭环红）
    var peakItem = null;
    (report.dailyActivity || []).forEach(function (d) { if (d.day === meta.peakDay) peakItem = d; });
    var peakCount = peakItem ? peakItem.count : 0;
    var achLen = (report.achievements || []).length;
    var unaLen = (report.unfinished || []).length;
    var metrics = [
      { label: '轮对话', value: formatNumber(meta.totalRounds), sub: '共 ' + formatNumber(meta.totalChars) + ' 字 · 含问答' },
      { label: '天活跃', value: String(meta.activeDays), sub: (meta.peakDay ? (meta.peakDay + '最高峰 ' + peakCount + ' 轮') : (meta.dateRange || '')) },
      { label: '项已完成', value: String(achLen), sub: '核心产出已确认闭环', tone: 'is-green' },
      { label: '项待闭环', value: String(unaLen), sub: '遗留线索待跟进', tone: 'is-red' }
    ];
    var mg = $('reportMetrics');
    if (mg) {
      mg.innerHTML = metrics.map(function (m) {
        return '<div class="metric-card ' + (m.tone || '') + '">'
          + '<div class="metric-value">' + escapeHtml(m.value)
          + '<span class="unit">' + escapeHtml(m.label) + '</span></div>'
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
      listEl.innerHTML = '<li class="ach-empty">这周还没闭环的产出，继续聊、继续做，下一周再见分晓。</li>';
      return;
    }
    listEl.innerHTML = items.map(function (a, idx) {
      return '<li class="ach-row">'
        + '<span class="ach-idx">' + (idx + 1) + '.</span>'
        + '<div class="ach-body">'
        + '<div class="ach-title">' + escapeHtml(a.title || '') + '</div>'
        + (a.detail ? '<div class="ach-detail">' + escapeHtml(a.detail) + '</div>' : '')
        + '</div>'
        + (a.evidence ? '<span class="ach-ev">' + escapeHtml(a.evidence) + '</span>' : '')
        + '</li>';
    }).join('');
  }

  function renderUnfinished(items) {
    var countEl = $('unaCount');
    var listEl = $('unaList');
    if (countEl) countEl.textContent = String(items.length);
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<li class="una-empty"><span class="stamp-ok">已全部闭环</span> 本周计划均已收尾</li>';
      return;
    }
    listEl.innerHTML = items.map(function (u, idx) {
      return '<li class="una-row">'
        + '<div class="una-head">'
        + '<span class="una-title">' + escapeHtml(u.title || '') + '</span>'
        + '<span class="stamp-pending">[未完成]</span>'
        + '</div>'
        + '<div class="una-evidence-clip">'
        + (u.evidence ? escapeHtml(u.evidence) : escapeHtml(u.reason || '检测到未完结线索'))
        + '</div>'
        + '<button type="button" class="resume-btn" data-prompt="' + escapeHtml(u.resumePrompt || '') + '" data-idx="' + idx + '">[复制续聊指令]</button>'
        + '</li>';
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
      listEl.innerHTML = '<li class="blind-card">本周未发现重复卡壳的知识盲区</li>';
      return;
    }
    var circles = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'];
    listEl.innerHTML = items.map(function (b, idx) {
      var mark = circles[idx] || (idx + 1) + '.';
      return '<li class="blind-card">'
        + '<div class="blind-title">'
        + '<span class="blind-num">' + mark + '</span>'
        + '<span>' + escapeHtml(b.topic || '') + '</span>'
        + '<span class="blind-freq">×' + (b.frequency || 0) + '</span>'
        + '</div>'
        + (b.suggestion ? '<p class="blind-detail">' + escapeHtml(b.suggestion) + '</p>' : '')
        + '<div class="blind-foot">'
        + (b.evidence ? '<span class="blind-ev">' + escapeHtml(b.evidence) + '</span>' : '<span></span>')
        + '<button type="button" class="resume-btn is-mini" data-prompt="' + escapeHtml(b.resumePrompt || '') + '" data-idx="' + idx + '">续聊指令</button>'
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
        + '<label class="todo-check-wrap">'
        + '<input type="checkbox" data-idx="' + i + '"' + (t.done ? ' checked' : '') + '>'
        + '<span class="todo-box" aria-hidden="true">'
        + '<svg viewBox="0 0 18 18" width="14" height="14" fill="none">'
        + '<path d="M2.5 9.5L7 14L15.5 3.5" stroke="#15803D" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>'
        + '</svg>'
        + '</span>'
        + '</label>'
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
        if (e.target.closest('input') || e.target.closest('label') || e.target.classList.contains('todo-delete')) return;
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
          btn.textContent = btn.classList.contains('is-mini') ? '续聊指令' : '[复制续聊指令]';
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
    var newTodo = { id: 'm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), text: text, done: false, source: 'manual' };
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
    md.push('_本报告由 AI 对话雷达 V1.1 在本地浏览器生成，分析结论仅供参考_');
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
      var platformMap = {};
      state.segments.forEach(function (s) {
        var p = s.platform || '本地 Agent';
        platformMap[p] = (platformMap[p] || 0) + 1;
      });
      state.agentExport = { segments: state.segments, platformMap: platformMap };
      refreshBasket();
      renderAgentScanStatus(platformMap);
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

    // Agent 选择 Chip 切换
    var agentFilterChips = $('agentFilterChips');
    if (agentFilterChips) agentFilterChips.addEventListener('click', function (e) {
      var chip = e.target.closest('.agent-chip');
      if (!chip || chip.disabled) return;
      var name = chip.getAttribute('data-agent');
      if (!name) return;
      if (state.disabledAgents[name]) delete state.disabledAgents[name];
      else state.disabledAgents[name] = true;
      saveDisabledAgents();
      renderAgentFilterChips();
    });

    // Agent 目录扫描
    var pickDirBtn = $('pickDirBtn');
    if (pickDirBtn) pickDirBtn.addEventListener('click', function () { pickAgentDirectory(false); });
    var pickManualDirBtn = $('pickManualDirBtn');
    if (pickManualDirBtn) pickManualDirBtn.addEventListener('click', function () { pickAgentDirectory(true); });
    var copyScanCmdBtn = $('copyScanCmdBtn');
    if (copyScanCmdBtn) copyScanCmdBtn.addEventListener('click', function () {
      copyToClipboard('python3 scan_agents.py', function (ok) {
        showToast(ok ? '已复制命令：python3 scan_agents.py（在项目目录运行即可免选目录）' : '复制失败，请手动运行 python3 scan_agents.py', ok ? 'ok' : undefined);
      });
    });
    var dirFb = $('dirInputFallback');
    if (dirFb) dirFb.addEventListener('change', function () {
      scanWebkitFiles(dirFb.files);
      dirFb.value = '';
    });

    var copyCloudPromptBtn = $('copyCloudPromptBtn');
    if (copyCloudPromptBtn) copyCloudPromptBtn.addEventListener('click', function () {
      var prompt = [
        '请帮我整理过去 7 天我们对话过的全部要点，用于我的本地周复盘工具。',
        '请严格按以下格式输出（不要添加多余寒暄，尽量保留原始日期和关键原话）：',
        '',
        'YYYY-MM-DD HH:MM 我: <我当时提的核心问题/想做的计划/遇到的卡点>',
        'YYYY-MM-DD HH:MM AI: <你的核心结论/是否已完成/下一步建议>',
        '',
        '要求：',
        '1. 重点列出我【已经做完/搞定/提交】的成果（写清具体事项）。',
        '2. 重点列出我【打算做/纠结/卡住/还没收尾】的未完成事项。',
        '3. 重点列出我【反复追问 2 次以上】的知识点或卡点。',
        '4. 如果记不清准确时间，按大概日期输出 YYYY-MM-DD 即可。'
      ].join('\n');
      copyToClipboard(prompt, function (ok) {
        showToast(ok ? '已复制云端采集 Prompt！直接粘给豆包 / Gemini / Kimi / Muse 即可' : '复制失败，请检查剪贴板权限', ok ? 'ok' : undefined);
      });
    });

    var copyBookmarkletBtn = $('copyBookmarkletBtn');
    if (copyBookmarkletBtn) copyBookmarkletBtn.addEventListener('click', function () {
      var bookmarklet = 'javascript:(function(){try{var d=new Date(),ds=d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"),h=location.hostname.replace(/^www\\./,""),t=document.title||h,sel=window.getSelection&&window.getSelection().toString().trim(),els=document.querySelectorAll("[data-message-author-role],article,[class*=message-content],[class*=chat-item],[class*=bubble]"),out=[];if(sel){out.push(ds+" 我: "+sel);}else{var seen=new Set();els.forEach(function(el){var txt=(el.innerText||"").trim();if(!txt||txt.length<4||seen.has(txt))return;seen.add(txt);var r=el.getAttribute("data-message-author-role")||(/user|me|human/i.test(el.className||"")?"user":"ai");out.push(ds+" "+(r==="user"?"我: ":"AI: ")+txt.replace(/\\n{3,}/g,"\\n\\n"));});}if(!out.length){out.push(ds+" 我: "+(document.body.innerText||"").slice(0,12000));}var res="# "+t+" ("+h+")\\n"+out.join("\\n\\n");var ok=function(){alert("已提取 "+out.length+" 段对话到剪贴板！回到 AI 对话雷达直接粘贴即可。");};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(res).then(ok).catch(function(){prompt("请全选复制（Ctrl/Cmd+C）：",res);});}else{prompt("请全选复制（Ctrl/Cmd+C）：",res);}}catch(e){alert("提取失败："+e.message);}})();';
      copyToClipboard(bookmarklet, function (ok) {
        showToast(ok ? '已复制网页提取书签！新建浏览器书签粘贴为网址，在任意 AI 对话页点一下即可提取' : '复制失败，请检查剪贴板权限', ok ? 'ok' : undefined);
      });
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

    state.disabledAgents = loadDisabledAgents();
    renderPlatformChips();
    bindEvents();
    switchTab('agent');  // 默认选中 Agent 目录扫描 Tab
    refreshBasket();
    refreshTabScanBtn();
    syncAddButton();
    updateScannerModeUI();
    probeLocalScanner();

    var hasAutoload = !!(new URLSearchParams(window.location.search)).get('autoload');
    if (hasAutoload) {
      tryAutoload();
      return;
    }
    // 刷新页面始终停留在干净的导入封面页；若有历史缓存则展示恢复入口条
    var savedReport = RadarAnalyzer.loadReport();
    var lastBar = $('lastReportBar');
    var lastSum = $('lastReportSummary');
    var openLastBtn = $('openLastReportBtn');
    if (savedReport && savedReport.meta && Array.isArray(savedReport.topics) && lastBar) {
      var savedMeta = savedReport.meta;
      lastBar.hidden = false;
      if (lastSum) {
        lastSum.textContent = (savedMeta.dateRange || '最近一次') + ' · ' + (savedMeta.totalRounds || 0) + ' 轮对话 · 含已勾选与自定义待办';
      }
      if (openLastBtn) {
        openLastBtn.addEventListener('click', function () {
          var savedTodos = RadarAnalyzer.loadTodos();
          if (Array.isArray(savedTodos) && savedTodos.length) {
            savedReport.nextWeekTodos = savedTodos;
          }
          state.report = savedReport;
          setTheme(true);
          showView('reportView');
          renderReport(savedReport, savedMeta.mode || 'local');
        });
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
