/**
 * AI 对话雷达 · 主交互（V0.5）
 * 对话投喂篮：多段追加 / 平台标签 / 单段删除 / 清空 / 文件拖拽 / 示例数据 / 本地扫描
 */
(function () {
  'use strict';

  var PLATFORMS = ['豆包', 'DeepSeek', 'Kimi', 'ChatGPT', 'Gemini', '其他'];
  var state = {
    segments: [],
    platform: '豆包',
    result: null,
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
    var toast = els.toast;
    toast.textContent = msg;
    toast.className = 'toast show' + (type === 'ok' ? ' ok' : '');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      toast.className = 'toast' + (type === 'ok' ? ' ok' : '');
    }, 2400);
  }

  /* ---------- 平台标签 ---------- */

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

  /* ---------- 投喂篮数据操作 ---------- */

  function addSegment(text, platform, extra) {
    var trimmed = String(text || '').trim();
    if (!trimmed) return false;
    var seg = {
      id: uid(),
      platform: PLATFORMS.indexOf(platform) >= 0 ? platform : '其他',
      text: trimmed
    };
    if (extra && extra.date) seg.date = extra.date;
    state.segments.push(seg);
    return true;
  }

  function invalidateResult() {
    if (!state.result) return;
    state.result = null;
    els.resultSection.hidden = true;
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
      if (first.date) {
        metaParts.push(first.date + (first.weekday ? ' ' + first.weekday : ''));
      } else if (first.weekday) {
        metaParts.push(first.weekday);
      } else {
        metaParts.push('未标注日期');
      }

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

  function refreshBasket() {
    renderBasket();
  }

  /* ---------- 加入本周记录 ---------- */

  function syncAddButton() {
    els.addBtn.disabled = !els.chatInput.value.trim();
  }

  function handleAddFromInput() {
    var text = els.chatInput.value;
    if (!text.trim()) {
      showToast('先粘贴一段对话内容');
      return;
    }
    addSegment(text, state.platform);
    els.chatInput.value = '';
    syncAddButton();
    invalidateResult();
    refreshBasket();
    showToast('已加入本周记录（' + state.platform + '）', 'ok');
    els.chatInput.focus();
  }

  function handleDeleteSegment(id) {
    var before = state.segments.length;
    state.segments = state.segments.filter(function (s) { return s.id !== id; });
    if (state.segments.length === before) return;
    invalidateResult();
    refreshBasket();
    showToast('已删除该段记录');
  }

  function handleClear() {
    if (!state.segments.length) {
      showToast('投喂篮已经是空的');
      return;
    }
    state.segments = [];
    invalidateResult();
    refreshBasket();
    showToast('已清空投喂篮');
  }

  /* ---------- 载入示例数据 ---------- */

  function handleLoadSample() {
    var sample = window.SAMPLE_WEEK;
    if (!sample || !Array.isArray(sample.segments)) {
      showToast('示例数据缺失');
      return;
    }
    state.segments = sample.segments.map(function (s) {
      return {
        id: uid(),
        platform: s.platform,
        date: s.date,
        text: s.text
      };
    });
    invalidateResult();
    refreshBasket();
    var est = window.RadarParser.estimate(state.segments);
    showToast('已载入大学生一周示例：' + est.segments + ' 天 / ' + est.rounds + ' 轮对话', 'ok');
  }

  /* ---------- 文件拖拽导入（原生 FileReader） ---------- */

  function isAllowedFile(name) {
    return /\.(txt|md|markdown|json)$/i.test(name);
  }

  function extractJsonText(content) {
    try {
      var data = JSON.parse(content);
      return convertJsonToText(data, content);
    } catch (e) {
      return content;
    }
  }

  function convertJsonToText(data, fallback) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data)) {
      if (data.every(function (it) { return typeof it === 'string'; })) {
        return data.join('\n\n');
      }
      return data.map(function (item) {
        if (item && typeof item === 'object') {
          var role = String(item.role || item.author || item.sender || '').toLowerCase();
          var isUser = /user|human|me|我/.test(role);
          var text = item.content != null ? item.content : (item.text != null ? item.text : (item.message != null ? item.message : ''));
          if (typeof text !== 'string') text = JSON.stringify(text);
          return (isUser ? 'User' : 'AI') + ': ' + text;
        }
        return String(item);
      }).join('\n');
    }
    if (data && typeof data === 'object') {
      if (Array.isArray(data.messages)) return convertJsonToText(data.messages, fallback);
      if (Array.isArray(data.segments)) {
        return data.segments.map(function (s) { return s && s.text ? s.text : ''; }).filter(Boolean).join('\n\n');
      }
      if (Array.isArray(data.conversation)) return convertJsonToText(data.conversation, fallback);
    }
    return fallback;
  }

  function importFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var accepted = files.filter(function (f) { return isAllowedFile(f.name); });
    if (!accepted.length) {
      showToast('仅支持 .txt / .md / .json 文件');
      return;
    }
    var loaded = 0;
    var failed = 0;
    var added = 0;

    accepted.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function () {
        loaded++;
        var raw = String(reader.result || '');
        var text = /\.json$/i.test(file.name) ? extractJsonText(raw) : raw;
        if (text.trim()) {
          var detected = window.RadarParser.detectPlatformFromText(text) || '其他';
          if (addSegment(text, detected)) added++;
        }
        if (loaded === accepted.length) finishImport();
      };
      reader.onerror = function () {
        loaded++;
        failed++;
        if (loaded === accepted.length) finishImport();
      };
      reader.readAsText(file, 'utf-8');
    });

    function finishImport() {
      if (added > 0) {
        invalidateResult();
        refreshBasket();
        showToast('已从文件导入 ' + added + ' 段对话' + (failed ? '（' + failed + ' 个读取失败）' : ''), 'ok');
      } else {
        showToast('文件里没有可读取的对话文本');
      }
    }
  }

  function bindDropzone() {
    var dz = els.dropzone;
    ['dragenter', 'dragover'].forEach(function (evt) {
      dz.addEventListener(evt, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dz.classList.add('dragover');
      });
    });
    ['dragleave', 'dragend'].forEach(function (evt) {
      dz.addEventListener(evt, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dz.classList.remove('dragover');
      });
    });
    dz.addEventListener('drop', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files) importFiles(e.dataTransfer.files);
    });
    dz.addEventListener('click', function (e) {
      if (e.target === els.fileInput) return;
      els.fileInput.click();
    });
    dz.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        els.fileInput.click();
      }
    });
    els.fileInput.addEventListener('change', function () {
      importFiles(els.fileInput.files);
      els.fileInput.value = '';
    });
    // 阻止拖到页面其他位置时浏览器直接打开文件
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  /* ---------- 雷达扫描 & 结果渲染 ---------- */

  function handleScan() {
    if (!state.segments.length) {
      showToast('投喂篮还是空的，先粘贴对话或载入示例数据');
      return;
    }
    var parsed = window.RadarParser.parseSegments(state.segments);
    state.result = parsed;
    renderResult(parsed.report);

    els.resultSection.hidden = false;
    els.resultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderResult(report) {
    var meta = report.meta;
    var peakItem = null;
    (report.dailyActivity || []).forEach(function (d) {
      if (d.day === meta.peakDay) peakItem = d;
    });
    var peakCount = peakItem ? peakItem.count : 0;

    var metrics = [
      { label: '总对话轮次', value: formatNumber(meta.totalRounds), unit: '轮', sub: '共 ' + state.segments.length + ' 段投喂记录' },
      { label: '总字数', value: formatNumber(meta.totalChars), unit: '字', sub: '含提问与回答内容' },
      { label: '活跃天数', value: formatNumber(meta.activeDays), unit: '天', sub: meta.dateRange },
      { label: '最高峰日期', value: meta.peakDay, unit: '', sub: peakCount + ' 轮 · 本周聊得最凶', accent: true }
    ];

    els.metricGrid.innerHTML = metrics.map(function (m) {
      return '<div class="metric-card">'
        + '<div class="metric-label">' + escapeHtml(m.label) + '</div>'
        + '<div class="metric-value' + (m.accent ? ' is-accent' : '') + '">' + escapeHtml(m.value)
        + (m.unit ? '<span class="unit">' + escapeHtml(m.unit) + '</span>' : '') + '</div>'
        + '<div class="metric-sub">' + escapeHtml(m.sub) + '</div>'
        + '</div>';
    }).join('');

    els.resultHeadline.textContent = report.headline || '';
    els.resultRange.textContent = meta.dateRange || '';

    window.RadarCharts.renderTopics($('topicsChart'), report.topics);
    window.RadarCharts.renderDaily($('dailyChart'), report.dailyActivity);
  }

  /* ---------- 初始化 ---------- */

  function bindEvents() {
    bindPlatformChips();

    els.chatInput.addEventListener('input', syncAddButton);
    els.chatInput.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!els.addBtn.disabled) handleAddFromInput();
      }
    });
    els.addBtn.addEventListener('click', handleAddFromInput);

    els.segmentList.addEventListener('click', function (e) {
      var btn = e.target.closest('.delete-btn');
      if (!btn) return;
      handleDeleteSegment(btn.getAttribute('data-id'));
    });

    els.clearBtn.addEventListener('click', handleClear);
    els.loadSampleBtn.addEventListener('click', handleLoadSample);
    els.scanBtn.addEventListener('click', handleScan);

    bindDropzone();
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
      resultSection: $('resultSection'),
      resultHeadline: $('resultHeadline'),
      resultRange: $('resultRange'),
      metricGrid: $('metricGrid'),
      topicsChart: $('topicsChart'),
      dailyChart: $('dailyChart'),
      toast: $('toast')
    };

    renderPlatformChips();
    bindEvents();
    refreshBasket();
    syncAddButton();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
