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

  // V1.4：数据层保留 Markdown 原文用于复制；页面展示统一转纯文本（链接保留锚文本）
  function plainText(s) {
    return String(s == null ? '' : s)
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+|file:[^)\s]+)\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/(^|\n)\s{0,3}#{1,6}\s+/g, '$1')
      .replace(/(^|\n)\s*>\s?/g, '$1')
      .replace(/\*\*/g, '');
  }

  // 产物标识展示：file:// 与绝对路径只保留末级文件名，hash/短标识原样保留
  function artifactLabel(x) {
    var s = String(x == null ? '' : x).replace(/^file:\/\//, '');
    if (s.indexOf('/') >= 0) {
      var parts = s.split('/').filter(Boolean);
      if (parts.length >= 2 && /[.]/.test(parts[parts.length - 1])) return parts[parts.length - 1];
    }
    return s;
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
   * 待办合并（runScan 共用）：恢复自动待办勾选状态 + 完整保留手动新增待办
   * ========================= */
  function mergeSavedTodos(report) {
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
      var mergedTodos = (report.nextWeekTodos || []).map(function (t) {
        var match = autoMap[t.source] || autoMap[t.text];
        if (match) t.done = !!match.done;
        return t;
      });
      // 追加手动待办（去重同文案）
      manualTodos.forEach(function (mt) {
        var exists = mergedTodos.some(function (t) { return t.text === mt.text; });
        if (!exists) mergedTodos.push(mt);
      });
      report.nextWeekTodos = mergedTodos;
      RadarAnalyzer.saveTodos(mergedTodos);
    } else {
      RadarAnalyzer.saveTodos(report.nextWeekTodos || []);
    }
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

    // 1) 先在后台开始分析（真实 Agent 扫描固定仅保留近 7 天轮次；示例数据保留全部）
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
      mergeSavedTodos(res.report);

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
    // V1.3：旧 metric-grid 隐藏，新 Hero 区渲染 KPI + Agent 分布
    var peakItem = null;
    (report.dailyActivity || []).forEach(function (d) { if (d.day === meta.peakDay) peakItem = d; });
    var peakCount = peakItem ? peakItem.count : 0;
    var achLen = (report.achievements || []).length;
    var unaLen = (report.unfinished || []).length;
    var abanLen = (report.abandoned || []).length;

    // ═══ V1.3 Hero 区渲染 ═══
    renderHeroKPI({
      rounds: meta.totalRounds || 0, ach: achLen, una: unaLen, aban: abanLen,
      agentDist: meta.agentDistribution || []
    });

    // 旧 headline 渲染（带校对圈）也同步更新
    var hl = $('reportHeadline');
    if (hl) hl.textContent = String(report.headline || '');

    // SVG 双图
    RadarCharts.renderTopics($('topicsChart'), report.topics);
    RadarCharts.renderDaily($('dailyChart'), report.dailyActivity);

    // ═══ V1.3：关键节点快照（在 section-block 之前）═══
    renderRoundHighlights(report.roundHighlights || []);

    // Agent 名称 → 主题色（未闭环多 Agent 徽标共用）
    state.agentColors = {};
    ((meta.agentDistribution) || []).forEach(function (a) {
      if (a && a.name) state.agentColors[a.name] = a.color || null;
    });

    // V1.2：核心重点（插在已完成后、未闭环前）
    renderAchievements(report.achievements || []);
    renderKeyFocus(report.keyFocus || []);
    renderTechTrace(report.techTrace || null);
    renderUnfinished(report.unfinished || []);
    renderAbandoned(report.abandoned || []);
    renderBlindSpots(report.blindSpots || []);
    renderTodos(report.nextWeekTodos || []);

    // 如果是 AI 失败回退，给个 toast
    if (meta.mode === 'local-fallback' && report._llmError) {
      setTimeout(function () {
        showToast('AI 扫描失败：' + report._llmError.slice(0, 60) + '（已自动回退本地引擎）');
      }, 400);
    }
  }

  /* ═══ V1.3 新函数：Hero KPI + Agent 分布 + 关键节点 ═══ */

  function chipName(name) {
    if (!name) return 'Agent';
    if (name.length > 8) name = name.replace(/ Code$/, '').replace(/ CN$/, '');
    return name;
  }

  function agentChip(name, color) {
    var safeName = chipName(name);
    var safeColor = color || '#9CA3AF';
    return '<span class="agent-chip" style="background:' + safeColor + '1A;color:' + safeColor + ';border-color:' + safeColor + '40;">'
      + escapeHtml(safeName) + '</span>';
  }

  function renderHeroKPI(data) {
    var el;
    if ((el = $('kpiRounds'))) el.textContent = String(data.rounds || 0);
    if ((el = $('kpiAch'))) el.textContent = String(data.ach || 0);
    if ((el = $('kpiUna'))) el.textContent = String(data.una || 0);
    if ((el = $('kpiAban'))) el.textContent = String(data.aban || 0);

    // Agent 分布进度条
    var distEl = $('agentDistribution');
    if (!distEl) return;
    var dist = data.agentDist || [];
    if (!dist.length) { distEl.innerHTML = '<div class="agent-empty">未检测到具体 Agent 标识</div>'; return; }
    distEl.innerHTML = dist.map(function (d) {
      var chip = agentChip(d.name, d.color);
      return '<div class="agent-row">'
        + chip
        + '<div class="agent-bar-track">'
        + '<div class="agent-bar-fill" style="width:' + d.percent + '%;background:' + d.color + ';"></div>'
        + '</div>'
        + '<span class="agent-pct">' + d.percent + '%</span>'
        + '</div>';
    }).join('');
  }

  function renderRoundHighlights(hl) {
    var countEl = $('hlCount');
    var listEl = $('hlList');
    if (countEl) countEl.textContent = String(hl.length);
    if (!listEl) return;
    if (!hl.length) {
      listEl.innerHTML = '<li class="hl-empty">本周没有足够多的可识别节点，下周继续积累对话。</li>';
      return;
    }
    var kindIcon = { breakthrough: '🎯', warning: '⚠️', 'knowledge-gap': '🔍', decision: '🧭', milestone: '🏁' };
    listEl.innerHTML = hl.map(function (h, idx) {
      var icon = kindIcon[h.kind] || '•';
      var timeStr = (h.weekday || '') + (h.time ? ' ' + h.time : '');
      var chip = h.platform ? agentChip(h.platform) : '';
      return '<li class="hl-row">'
        + '<span class="hl-idx">' + (idx + 1) + '</span>'
        + '<span class="hl-icon">' + icon + '</span>'
        + '<div class="hl-body">'
        + '<div class="hl-meta">'
        + '<span class="hl-time">' + escapeHtml(timeStr) + '</span>'
        + chip
        + '</div>'
        + '<div class="hl-summary">' + escapeHtml(h.summary || '') + '</div>'
        + '</div>'
        + '</li>';
    }).join('');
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
      var chip = a.platform ? agentChip(a.platform) : '';
      var arts = (a.artifacts || []).filter(Boolean);
      return '<li class="ach-row">'
        + '<span class="ach-idx">' + (idx + 1) + '.</span>'
        + '<div class="ach-body">'
        + '<div class="ach-title">' + escapeHtml(a.title || '') + chip + '</div>'
        + (a.detail ? '<div class="ach-detail">' + escapeHtml(a.detail) + '</div>' : '')
        + (arts.length ? '<div class="ach-artifacts">' + arts.slice(0, 4).map(function (x) {
          return '<code>' + escapeHtml(artifactLabel(x)) + '</code>';
        }).join('') + '</div>' : '')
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
      // 多 Agent 徽标：同一线索跨多个 Agent 出现时全部列出
      var agentNames = (u.agents && u.agents.length)
        ? u.agents
        : (u.platform ? [u.platform] : []);
      var chips = agentNames.map(function (n) {
        var c = (state.agentColors || {})[n] || null;
        return agentChip(n, c);
      }).join('');
      var prio = u.priority === 'P0'
        ? '<span class="badge-prio is-p0">P0 阻塞</span>'
        : '<span class="badge-prio is-p1">P1 待推进</span>';
      var metaLine = [
        u._weekday ? (u._weekday + ' ' + (u._date || '') + ' ' + (u._time || '')).trim() : '',
        u.project ? ('项目：' + u.project) : '',
        (typeof u._daysStuck === 'number' && u._daysStuck > 0) ? ('已停留 ' + u._daysStuck + ' 天') : ''
      ].filter(Boolean).join(' · ');
      return '<li class="una-row">'
        + '<div class="una-head">'
        + '<span class="una-title">' + escapeHtml(u.title || '') + '</span>'
        + '<span class="stamp-pending">[未闭环]</span>'
        + prio
        + chips
        + '</div>'
        + (metaLine ? '<div class="una-meta">' + escapeHtml(metaLine) + '</div>' : '')
        + (u.context ? '<div class="una-context"><span class="una-label">原始对话上下文</span>' + escapeHtml(plainText(u.context)) + '</div>' : '')
        + '<div class="una-evidence-clip">'
        + (u.evidence ? escapeHtml(plainText(u.evidence)) : escapeHtml(plainText(u.reason || '检测到未完结线索')))
        + '</div>'
        + (u.currentStatus ? '<div class="una-status"><span class="una-label">当前状态</span>' + escapeHtml(plainText(u.currentStatus)) + '</div>' : '')
        + (u.nextAction ? '<div class="una-next"><span class="una-label">待跟进动作</span>' + escapeHtml(plainText(u.nextAction)) + '</div>' : '')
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
      var prio = t.priority === 'P0'
        ? '<span class="todo-prio is-p0">P0</span>'
        : (t.priority === 'P1' ? '<span class="todo-prio is-p1">P1</span>' : '');
      var est = (typeof t.estimate === 'number' && t.estimate > 0)
        ? '<span class="todo-est">· 估 ' + t.estimate + 'min</span>' : '';
      return '<li data-idx="' + i + '" class="' + (t.done ? 'is-done' : '') + '">'
        + '<label class="todo-check-wrap">'
        + '<input type="checkbox" data-idx="' + i + '"' + (t.done ? ' checked' : '') + '>'
        + '<span class="todo-box" aria-hidden="true">'
        + '<svg viewBox="0 0 18 18" width="14" height="14" fill="none">'
        + '<path d="M2.5 9.5L7 14L15.5 3.5" stroke="#15803D" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>'
        + '</svg>'
        + '</span>'
        + '</label>'
        + '<span class="todo-text">' + escapeHtml(t.text) + prio + est + '</span>'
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
   * V1.2：核心重点 + 已放弃渲染（复用现有 CSS，视觉不变）
   * ========================= */

  function renderKeyFocus(items) {
    var countEl = $('focusCount');
    var listEl = $('focusList');
    if (countEl) countEl.textContent = String(items.length);
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<li class="focus-empty">本周对话没有明显的聚集重心，下周可以有意识地集中推进 1–2 个方向。</li>';
      return;
    }
    listEl.innerHTML = items.map(function (f) {
      var prio = f.priority === 'P0'
        ? '<span class="badge-prio is-p0">P0 必拍板</span>'
        : (f.priority === 'P2'
          ? '<span class="badge-prio is-p2">P2 关注</span>'
          : '<span class="badge-prio is-p1">P1 保持节奏</span>');
      // 数据层 title 可能自带 "P0 · " 前缀，徽标已表达优先级，渲染时去掉重复前缀
      var title = String(f.title || '').replace(/^P[0-2]\s*[·:：-]\s*/, '');
      var tools = (f.tools || []).filter(Boolean);
      var bugs = (f.bugs || []).filter(Boolean);
      return '<li class="focus-row">'
        + '<div class="focus-title">' + escapeHtml(title) + prio + '</div>'
        + '<div class="focus-reason">为啥重要：' + escapeHtml(plainText(f.reason || '')) + '</div>'
        + (f.scope ? '<div class="focus-scope"><span class="focus-k">影响范围</span>' + escapeHtml(plainText(f.scope)) + '</div>' : '')
        + (tools.length ? '<div class="focus-tags"><span class="focus-k">涉及工具</span>' + tools.map(function (t) {
          return '<span class="focus-tool-tag">' + escapeHtml(t) + '</span>';
        }).join('') + '</div>' : '')
        + (bugs.length ? '<div class="focus-bugs"><span class="focus-k">关联报错</span>' + bugs.slice(0, 3).map(function (b) {
          return '<code>' + escapeHtml(plainText(b)) + '</code>';
        }).join('') + '</div>' : '')
        + (f.action ? '<div class="focus-action"><span class="focus-k">下一步</span>' + escapeHtml(plainText(f.action)) + '</div>' : '')
        + '</li>';
    }).join('');
  }

  /* =========================
   * V1.4：技术轨迹（工具榜 / 项目模块 / 真实 Bug 状态）
   * 数据全部来自 analyzeLocal 的 extractTechTrace，空数组不渲染对应分组
   * ========================= */
  function ttStatusClass(status) {
    var s = String(status || '');
    if (/已验证|已修复|已解决|已闭环/.test(s)) return 'tt-bug-status is-ok';
    if (/复测|解释|关注|观察/.test(s)) return 'tt-bug-status is-warn';
    if (/出现于|交接|记录|归档/.test(s)) return 'tt-bug-status is-muted';
    return 'tt-bug-status is-open';
  }

  function renderTechTrace(tt) {
    var box = $('techTrace');
    if (!box) return;
    tt = tt || {};
    var tools = tt.tools || [];
    var projects = tt.projects || [];
    var bugs = tt.bugs || [];
    if (!tools.length && !projects.length && !bugs.length) {
      box.innerHTML = '';
      box.style.display = 'none';
      return;
    }
    box.style.display = '';

    var html = '<div class="tt-head"><h4 class="tt-title">技术轨迹 · 工具 / 项目模块 / Bug 证据链</h4>'
      + '<span class="tt-sub">按本周真实对话中的出现次数与报错原文聚合</span></div>';

    if (tools.length) {
      html += '<div class="tt-group"><span class="tt-group-label">高频工具</span><div class="tt-tools">'
        + tools.slice(0, 16).map(function (t) {
          var plats = (t.platforms || []).join('、');
          return '<span class="tt-tool" title="' + escapeHtml(plats ? ('出现于 ' + plats) : '') + '">'
            + escapeHtml(t.name) + '<b>' + (t.count || 1) + '</b></span>';
        }).join('')
        + '</div></div>';
    }

    if (projects.length) {
      html += '<div class="tt-group"><span class="tt-group-label">项目与改动模块</span><div class="tt-projects">'
        + projects.slice(0, 9).map(function (p) {
          var mods = (p.modules || []).slice(0, 4);
          var bits = [];
          bits.push('<span class="tt-proj-name">' + escapeHtml(p.name) + '</span>');
          if (p.count) bits.push('<span class="tt-proj-stat">对话 ' + p.count + ' 轮</span>');
          if (p.files) bits.push('<span class="tt-proj-stat">文件 ' + p.files + '</span>');
          if (p.commits) bits.push('<span class="tt-proj-stat">commit ' + p.commits + '</span>');
          if (mods.length) bits.push('<span class="tt-proj-mods">' + mods.map(function (m) {
            return '<code>' + escapeHtml(m) + '</code>';
          }).join('') + '</span>');
          if ((p.platforms || []).length) bits.push('<span class="tt-proj-platform">' + escapeHtml(p.platforms.join('、')) + '</span>');
          return '<div class="tt-project">' + bits.join('') + '</div>';
        }).join('')
        + '</div></div>';
    }

    if (bugs.length) {
      html += '<div class="tt-group"><span class="tt-group-label">报错与问题轨迹（' + bugs.length + '）</span><div class="tt-bugs">'
        + bugs.slice(0, 12).map(function (b) {
          var plats = (b.platforms && b.platforms.length) ? b.platforms : [b.platform].filter(Boolean);
          var when = [b.weekday, b.date, b.time].filter(Boolean).join(' ');
          var scopeTxt = b.scope && (b.scope.project || b.scope.module)
            ? [b.scope.project, b.scope.module].filter(Boolean).join(' / ')
            : '';
          return '<div class="tt-bug">'
            + '<div class="tt-bug-msg"><code>' + escapeHtml(plainText(b.message || '')) + '</code>'
            + '<span class="' + ttStatusClass(b.status) + '">' + escapeHtml(b.status || '待确认') + '</span></div>'
            + '<div class="tt-bug-meta">'
            + (scopeTxt ? '<span class="tt-bug-scope">范围：' + escapeHtml(scopeTxt) + '</span>' : '')
            + (plats.length ? '<span>' + escapeHtml(plats.join('、')) + '</span>' : '')
            + (when ? '<span>' + escapeHtml(when) + '</span>' : '')
            + (b.kind === 'machine' ? '<span class="tt-bug-kind">机器报错签名 ×' + (b.count || 1) + '</span>' : '<span class="tt-bug-kind">用户报告</span>')
            + '</div>'
            + (b.fix ? '<div class="tt-bug-fix">AI 反馈：' + escapeHtml(plainText(b.fix)) + '</div>' : '')
            + '</div>';
        }).join('')
        + '</div></div>';
    }

    box.innerHTML = html;
  }

  function renderAbandoned(items) {
    var countEl = $('abanCount');
    var listEl = $('abanList');
    if (countEl) countEl.textContent = String(items.length);
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<li class="aban-empty">本周没有明确说"算了/放弃"的事，保持住这种推进节奏。</li>';
      // 整个 section 可以保留但内容是空态
      return;
    }
    listEl.innerHTML = items.map(function (a) {
      var chip = a.platform ? agentChip(a.platform) : '';
      return '<li class="aban-row">'
        + '<span class="aban-stamp">✕ 已放弃</span>'
        + '<div class="aban-body">'
        + '<div class="aban-title">' + escapeHtml(a.title || '') + chip + '</div>'
        + (a.evidence ? '<div class="aban-ev">' + escapeHtml(a.evidence) + '</div>' : '')
        + '</div>'
        + '</li>';
    }).join('');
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

  function legacyCopyText(text) {
    // 降级：textarea + execCommand（无头浏览器/权限被拒/非安全上下文时仍可复制）
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function copyToClipboard(text, cb) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { cb(true); }).catch(function () {
        cb(legacyCopyText(text));
      });
      return;
    }
    cb(legacyCopyText(text));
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
    // V1.2：核心重点
    if ((report.keyFocus || []).length) {
      md.push('## 🔥 核心重点（' + (report.keyFocus || []).length + ' 项）');
      (report.keyFocus || []).forEach(function (f) {
        var tag = f.priority === 'P0' ? '🔴 P0' : '🟡 P1';
        md.push('- **' + f.title + '** `' + tag + '`');
        md.push('  - 为啥重要：' + (f.reason || ''));
      });
      md.push('');
    }
    md.push('## ⚠️ 标红：' + (report.unfinished || []).length + ' 件未闭环事项');
    (report.unfinished || []).forEach(function (u) {
      md.push('- **' + u.title + '**  _' + (u.reason || u.evidence || '') + '_');
      if (u.resumePrompt) md.push('  - 💬 续聊 Prompt：`' + u.resumePrompt + '`');
    });
    if (!(report.unfinished || []).length) md.push('（所有计划都闭环了 🎉）');
    md.push('');
    // V1.2：已放弃
    if ((report.abandoned || []).length) {
      md.push('## ✕ 已放弃（' + (report.abandoned || []).length + ' 项，明确主动放弃）');
      (report.abandoned || []).forEach(function (a) {
        md.push('- ' + a.title + (a.evidence ? '  _(' + a.evidence + ')_' : ''));
      });
      md.push('');
    }
    md.push('## 🔍 高频盲区 ' + (report.blindSpots || []).length + ' 处');
    (report.blindSpots || []).forEach(function (b) {
      md.push('- **' + b.topic + '** × ' + b.frequency + (b.suggestion ? ' → ' + b.suggestion : ''));
      if (b.resumePrompt) md.push('  - 💬 续聊 Prompt：`' + b.resumePrompt + '`');
    });
    md.push('');
    md.push('## 📋 下周行动待办');
    (report.nextWeekTodos || []).forEach(function (t) {
      var prio = t.priority === 'P0' ? '🔴' : (t.priority === 'P1' ? '🟡' : '⚪️');
      var est = (typeof t.estimate === 'number' && t.estimate > 0) ? ' ~' + t.estimate + 'min' : '';
      md.push('- [' + (t.done ? 'x' : ' ') + '] ' + prio + ' ' + t.text + est);
    });
    md.push('');
    md.push('---');
    md.push('_本报告由 AI 对话雷达 V1.2 在本地浏览器生成，分析结论仅供参考，数据永不上传任何服务器_');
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

    // —— 报告分区折叠/展开（data-target 支持多个 id，空格分隔，如 "todoList todoAddRow"） ——
    document.querySelectorAll('.sec-toggle').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var ids = (btn.getAttribute('data-target') || '').split(/\s+/).filter(Boolean);
        var first = null;
        var collapsed = false;
        ids.forEach(function (id) {
          var el = $(id);
          if (!el) return;
          if (!first) first = el;
          collapsed = el.classList.toggle('is-collapsed');
        });
        if (!first) return;
        btn.textContent = collapsed
          ? '展开 ' + first.children.length + ' 项'
          : '收起';
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      });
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
