/**
 * AI 对话雷达 · 杂志风分享卡（原生 Canvas 2D · 零外部依赖）
 *
 * 设计约束（来自经验 4669 + SPEC 5.5）：
 *  - 同一份 draw() 函数同时服务"所见即所得预览"与"高清 PNG 导出"
 *  - 预览容器 aspect-ratio: 3/4 锁定比例永不拉伸；内部用 transform scale 等比缩放
 *  - 导出始终绘制到固定 1500×2000 离屏 canvas（750×1000 逻辑 × 2x HD）
 *  - 中英文混排自动换行：按 measureText 宽度断行，不允许字符重叠或溢出
 *
 * 暴露：window.RadarShareCard
 */
(function (global) {
  'use strict';

  // ============== 常量 ==============

  // 逻辑画布尺寸（竖版 3:4 杂志封面）
  var LOGICAL_W = 750;
  var LOGICAL_H = 1000;
  var EXPORT_SCALE = 2; // 导出 1500×2000

  var THEMES = {
    paper: {
      name: 'paper',
      bg: '#F8F7F4',
      bgStripe: '#F0EEE8',
      panel: '#FFFFFF',
      text: '#18181B',
      muted: '#6B6B6F',
      dim: '#8A8A8F',
      green: '#15803D',
      greenSoft: 'rgba(21,128,61,0.10)',
      accent: '#B8860B', // 副标题点缀
      line: '#E5E1D8',
      danger: '#DC2626',
      radarLine: '#2A3A33',
      logoRing: 'rgba(21,128,61,0.22)',
      logoSweep: '#15803D',
      gridDot: 'rgba(20,20,27,0.06)'
    },
    ink: {
      name: 'ink',
      bg: '#0F1110',
      bgStripe: '#181C1A',
      panel: '#141816',
      text: '#F5F5F7',
      muted: '#B0B8C2',
      dim: '#8E9F97',
      green: '#22C55E',
      greenSoft: 'rgba(34,197,94,0.14)',
      accent: '#F0C26D',
      line: '#22302A',
      danger: '#F87171',
      radarLine: '#3D5249',
      logoRing: 'rgba(34,197,94,0.32)',
      logoSweep: '#22C55E',
      gridDot: 'rgba(34,197,94,0.08)'
    }
  };

  // ============== 工具函数 ==============

  function roundRect(ctx, x, y, w, h, r) {
    if (r < 1) { ctx.fillRect(x, y, w, h); return; }
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function formatNum(n) {
    var s = String(n == null ? 0 : n);
    // 千分位
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function safeText(s, fallback) {
    var t = String(s == null ? '' : s).trim();
    return t || fallback || '';
  }

  /**
   * 中英文混排自动换行（按 ctx.measureText 宽度断行）
   * 中文按字符断，英文按词断；超长无空格英文按字符硬切。
   * 若 ctx.measureText 不可用（极端兜底），回退到按字符数平均切分。
   * @returns {Array<string>} 行数组
   */
  function wrapText(ctx, text, maxWidth, maxLines) {
    var raw = String(text == null ? '' : text).replace(/\r\n/g, '\n');
    var paragraphs = raw.split(/\n/);
    var lines = [];
    var hasMeasure = typeof ctx.measureText === 'function';

    // 兜底：无 measureText 时按字符估算（中文 14px ≈ 14px/字, 英文 6px/字符）
    function estWidth(chunk) {
      if (hasMeasure) {
        try { return ctx.measureText(chunk).width; } catch (e) {}
      }
      var w = 0;
      for (var i = 0; i < chunk.length; i++) {
        w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(chunk[i]) ? 14 : 7;
      }
      return w;
    }

    // 先收集全部行（不提前 break），再按 maxLines 截断并正确加省略号
    for (var p = 0; p < paragraphs.length; p++) {
      var para = paragraphs[p];
      if (!para) { lines.push(''); continue; }

      var i = 0;
      while (i < para.length) {
        if (maxLines > 0 && lines.length > maxLines) break;

        // 二分查找最佳换行点
        var best = i;
        var lo = i + 1;
        var hi = para.length;
        while (lo <= hi) {
          var mid = (lo + hi) >> 1;
          var cand = para.slice(i, mid);
          if (estWidth(cand) <= maxWidth) {
            best = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        if (best === i) best = i + 1;

        var line = para.slice(i, best);

        // 英文单词边界修正
        var j = line.length - 1;
        if (j >= 0 && /[A-Za-z]/.test(line[j]) && best < para.length) {
          var lastSpace = line.lastIndexOf(' ');
          if (lastSpace > Math.floor(line.length * 0.4)) {
            line = line.slice(0, lastSpace);
            best = i + lastSpace;
          }
        }

        lines.push(line);
        i = best;
        while (i < para.length && para[i] === ' ') i++;
      }
      if (maxLines > 0 && lines.length > maxLines) break;
    }

    // 超出最大行数时在末行追加省略号
    if (maxLines > 0 && lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      var last = lines[lines.length - 1];
      var ellipsis = '…';
      var ew = estWidth(ellipsis);
      while (last.length > 1 && estWidth(last) + ew > maxWidth) {
        last = last.slice(0, -1);
      }
      lines[lines.length - 1] = last.replace(/[\s，,；;。]+$/, '') + ellipsis;
    }

    return lines;
  }

  // ============== 绘制函数 ==============

  function drawStatic(ctx, report, theme) {
    theme = THEMES[theme] || THEMES.paper;
    if (!ctx) return;

    // --- 1. 纸感底 + 点阵纹理 ---
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    ctx.fillStyle = theme.gridDot;
    for (var dx = 40; dx < LOGICAL_W; dx += 30) {
      for (var dy = 40; dy < LOGICAL_H; dy += 30) {
        ctx.fillRect(dx - 0.5, dy - 0.5, 1, 1);
      }
    }

    // --- 2. 顶部报头 ---
    ctx.fillStyle = theme.green;
    ctx.fillRect(0, 0, LOGICAL_W, 6);

    ctx.font = '700 20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = theme.text;
    ctx.textBaseline = 'top';
    ctx.fillText('AI 对话雷达', 48, 34);

    var dateRange = safeText(report && report.meta && report.meta.dateRange, '');
    ctx.font = '500 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = theme.muted;
    ctx.textAlign = 'right';
    ctx.fillText('VOL.01  ·  ' + (dateRange || '-'), LOGICAL_W - 48, 37);
    ctx.textAlign = 'left';

    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(48, 72);
    ctx.lineTo(LOGICAL_W - 48, 72);
    ctx.stroke();

    // --- 3. 一句话本周主题（大衬线标题，自动换行 + 省略号兜底） ---
    ctx.font = '600 34px "Songti SC", "STSong", "Noto Serif SC", Georgia, "Times New Roman", serif';
    ctx.fillStyle = theme.text;
    var headline = safeText(report && report.headline, '本周没有足够的对话可供分析\n把下一周过得更丰盈吧。');
    var headlineLines = wrapText(ctx, headline, LOGICAL_W - 96, 4);
    var hy = 104;
    for (var hi = 0; hi < headlineLines.length; hi++) {
      ctx.fillText(headlineLines[hi], 48, hy);
      hy += 48;
    }

    // 根据标题行数动态微调间距，避免短标题出现底部大块留白
    var extraGap = Math.max(0, (4 - headlineLines.length) * 14);

    // --- 4. 3 个核心数字（瑞士杂志通栏竖线分隔，告别圆角小盒子） ---
    var metrics = [
      { label: '总轮次', value: formatNum(report && report.meta && report.meta.totalRounds || 0), unit: 'ROUNDS' },
      { label: '已完成', value: formatNum((report && report.achievements || []).length), unit: 'DONE', isGreen: true },
      { label: '待收尾', value: formatNum((report && report.unfinished || []).length), unit: 'PENDING', accent: true }
    ];
    var cardY = hy + 26 + extraGap;
    var stripH = 112;
    var colW = Math.floor((LOGICAL_W - 96) / 3);

    // 顶底双细线
    ctx.strokeStyle = theme.text;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(48, cardY);
    ctx.lineTo(LOGICAL_W - 48, cardY);
    ctx.stroke();

    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(48, cardY + stripH);
    ctx.lineTo(LOGICAL_W - 48, cardY + stripH);
    ctx.stroke();

    for (var mi = 0; mi < 3; mi++) {
      var m = metrics[mi];
      var cx = 48 + mi * colW;
      var padX = mi === 0 ? 0 : 22;

      if (mi > 0) {
        ctx.strokeStyle = theme.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx, cardY + 14);
        ctx.lineTo(cx, cardY + stripH - 14);
        ctx.stroke();
      }

      ctx.font = '500 12px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = theme.dim;
      ctx.fillText(m.label + '  ·  ' + m.unit, cx + padX, cardY + 18);

      ctx.font = '600 48px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.fillStyle = m.accent ? theme.danger : (m.isGreen ? theme.green : theme.text);
      ctx.textBaseline = 'bottom';
      ctx.fillText(m.value, cx + padX, cardY + stripH - 16);
      ctx.textBaseline = 'top';
    }
    var cardH = stripH;

    // --- 5. Top 3 话题占比条 ---
    var topics = (report && report.topics || []).slice(0, 3);
    if (!topics.length) topics = [{ name: '无话题', percent: 0, count: 0 }];
    var topicY = cardY + cardH + 46 + Math.floor(extraGap * 0.5);

    ctx.font = '700 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillStyle = theme.text;
    ctx.fillText('TOPIC DISTRIBUTION', 48, topicY);
    ctx.font = '400 12.5px -apple-system, "PingFang SC", sans-serif';
    ctx.fillStyle = theme.dim;
    ctx.fillText('本周高频话题占比', 48, topicY + 22);

    var barAreaW = LOGICAL_W - 48 * 2;
    var barTop = topicY + 58;
    var barGap = 28;
    var barH = 22;

    var colors = [theme.green, theme.accent, theme.muted];
    for (var ti = 0; ti < topics.length; ti++) {
      var t = topics[ti];
      var pct = Math.max(0, Math.min(100, Number(t.percent) || 0));
      ctx.font = '600 14.5px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = theme.text;
      ctx.fillText(safeText(t.name, '-').slice(0, 10), 48, barTop);

      ctx.font = '600 13.5px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = theme.muted;
      ctx.textAlign = 'right';
      ctx.fillText(Math.round(pct) + '%', LOGICAL_W - 48, barTop + 1);
      ctx.textAlign = 'left';

      ctx.fillStyle = theme.bgStripe;
      roundRect(ctx, 48, barTop + 22, barAreaW, barH, 4);
      ctx.fill();
      if (pct > 0) {
        var fgw = Math.max(8, (pct / 100) * barAreaW);
        ctx.fillStyle = colors[ti] || theme.green;
        roundRect(ctx, 48, barTop + 22, fgw, barH, 4);
        ctx.fill();
      }

      barTop += 22 + barH + barGap;
    }

    // --- 6. 活跃天数 + 最高峰 ---
    var metaLineY = Math.min(barTop + 8, LOGICAL_H - 196);
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(48, metaLineY);
    ctx.lineTo(LOGICAL_W - 48, metaLineY);
    ctx.stroke();

    var peakDay = report && report.meta && report.meta.peakDay || '-';
    var activeDays = report && report.meta && report.meta.activeDays || 0;
    ctx.font = '500 12.5px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = theme.muted;
    ctx.fillText('ACTIVE ' + activeDays + 'D  ·  PEAK ' + peakDay, 48, metaLineY + 14);
    ctx.textAlign = 'right';
    ctx.fillText('AI CHAT RADAR · WEEKLY ISSUE', LOGICAL_W - 48, metaLineY + 14);
    ctx.textAlign = 'left';

    // --- 7. 底部落款（预留充足底边距，绝不裁切） ---
    ctx.font = '500 13px -apple-system, "PingFang SC", sans-serif';
    ctx.fillStyle = theme.muted;
    ctx.textAlign = 'center';
    ctx.fillText('本地生成  ·  AI 对话雷达', LOGICAL_W / 2, LOGICAL_H - 58);
    ctx.font = '400 11.5px -apple-system, "PingFang SC", sans-serif';
    ctx.fillStyle = theme.dim;
    ctx.fillText('分析结论仅供参考', LOGICAL_W / 2, LOGICAL_H - 36);
    ctx.textAlign = 'left';
  }

  /**
   * 核心绘制：把 report 渲染到给定 ctx（逻辑尺寸坐标系 750×1000）
   * 外层 try/catch：任何极端输入都不崩溃，只绘制默认占位卡片
   */
  function draw(ctx, report, theme) {
    try {
      theme = THEMES[theme] || THEMES.paper;
      if (!ctx) return;

      ctx.save();
      drawStatic(ctx, report, theme.name);
      drawRadarLogo(ctx, LOGICAL_W / 2, LOGICAL_H - 118, 44, theme);
      ctx.restore();
    } catch (err) {
      try { ctx.restore(); } catch (e) {}
      try {
        ctx.fillStyle = (THEMES[theme] || THEMES.paper).bg;
        ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
        ctx.fillStyle = (THEMES[theme] || THEMES.paper).text;
        ctx.font = '400 16px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('AI 对话雷达 · 周复盘', LOGICAL_W / 2, LOGICAL_H / 2);
        ctx.fillStyle = (THEMES[theme] || THEMES.paper).dim;
        ctx.font = '400 12px sans-serif';
        ctx.fillText('（分享卡绘制出错，请检查输入内容）', LOGICAL_W / 2, LOGICAL_H / 2 + 24);
      } catch (e2) { /* 彻底放弃 */ }
    }
  }

  /** 纯 Canvas 雷达 logo（3 同心圆 + 旋转扫频 + 中心点） */
  function drawRadarLogo(ctx, cx, cy, r, theme) {
    ctx.save();
    // 脉冲环（3 圈）
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = theme.logoRing;
    for (var i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, (r / 3) * i, 0, Math.PI * 2);
      ctx.stroke();
    }
    // 十字参考线
    ctx.strokeStyle = theme.radarLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - r + 4, cy);
    ctx.lineTo(cx + r - 4, cy);
    ctx.moveTo(cx, cy - r + 4);
    ctx.lineTo(cx, cy + r - 4);
    ctx.stroke();

    // 扫频扇形（纯色三角形）
    var t = (Date.now() / 14) % 360;
    var ang = t * Math.PI / 180;
    ctx.fillStyle = theme.logoSweep;
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r - 4, ang - 0.45, ang);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    // 扫频线
    ctx.strokeStyle = theme.logoSweep;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * (r - 4), cy + Math.sin(ang) * (r - 4));
    ctx.stroke();

    // 中心点
    ctx.fillStyle = theme.logoSweep;
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // ============== 预览 + 弹窗 ==============

  var modal = null;
  var previewCanvas = null;
  var previewCtx = null;
  var staticCache = null;
  var currentTheme = 'paper';
  var currentReport = null;
  var animHandle = null;
  var lastFrameTs = 0;

  function onGlobalKeydown(e) {
    if (e.key === 'Escape' && modal && modal.classList.contains('open')) closeModal();
  }

  function rebuildStaticCache() {
    if (!currentReport) return;
    if (!staticCache) {
      staticCache = document.createElement('canvas');
      staticCache.width = LOGICAL_W;
      staticCache.height = LOGICAL_H;
    }
    var sctx = staticCache.getContext('2d');
    sctx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
    try {
      drawStatic(sctx, currentReport, currentTheme);
    } catch (e) {
      staticCache = null;
    }
  }

  function buildModal() {
    modal = document.createElement('div');
    modal.className = 'share-card-modal';
    modal.innerHTML =
      '<div class="share-card-backdrop"></div>'
      + '<div class="share-card-dialog" role="dialog" aria-label="分享卡预览">'
      + '  <div class="share-card-header">'
      + '    <h3>分享卡预览</h3>'
      + '    <div class="share-card-actions">'
      + '      <button type="button" class="theme-toggle" data-theme="paper">纸感暖白</button>'
      + '      <button type="button" class="theme-toggle" data-theme="ink">深炭黑</button>'
      + '      <button type="button" class="download-btn">保存图片（PNG）</button>'
      + '      <button type="button" class="close-btn" aria-label="关闭">×</button>'
      + '    </div>'
      + '  </div>'
      + '  <div class="share-card-preview-wrap">'
      + '    <div class="share-card-canvas-box" id="shareCardBox">'
      + '      <canvas class="share-card-canvas" width="750" height="1000"></canvas>'
      + '    </div>'
      + '  </div>'
      + '  <p class="share-card-tip">双击预览图也能下载 · 纯 Canvas 绘制 · 不上传任何数据</p>'
      + '</div>';
    document.body.appendChild(modal);

    previewCanvas = modal.querySelector('.share-card-canvas');
    previewCtx = previewCanvas.getContext('2d');

    modal.querySelector('.close-btn').addEventListener('click', closeModal);
    modal.querySelector('.share-card-backdrop').addEventListener('click', closeModal);
    modal.querySelector('.download-btn').addEventListener('click', handleDownload);
    modal.addEventListener('dblclick', function (e) {
      if (e.target.closest('.share-card-canvas-box')) handleDownload();
    });
    modal.querySelectorAll('.theme-toggle').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTheme(btn.getAttribute('data-theme'));
      });
    });
  }

  function renderPreviewFrame() {
    if (!previewCtx || !currentReport) return;
    if (staticCache) {
      previewCtx.drawImage(staticCache, 0, 0);
      drawRadarLogo(previewCtx, LOGICAL_W / 2, LOGICAL_H - 118, 44, THEMES[currentTheme] || THEMES.paper);
    } else {
      draw(previewCtx, currentReport, currentTheme);
    }
  }

  function openModal(report) {
    currentReport = report;
    if (!modal) buildModal();
    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onGlobalKeydown);
    switchTheme(currentTheme);
    startLogoAnimation();
  }

  function closeModal() {
    if (!modal) return;
    modal.classList.remove('open');
    document.body.style.overflow = '';
    document.removeEventListener('keydown', onGlobalKeydown);
    stopLogoAnimation();
  }

  function switchTheme(themeName) {
    currentTheme = (themeName === 'ink') ? 'ink' : 'paper';
    if (!modal) return;
    modal.setAttribute('data-theme', currentTheme);
    rebuildStaticCache();
    renderPreviewFrame();
  }

  function startLogoAnimation() {
    stopLogoAnimation();
    lastFrameTs = 0;
    function tick(ts) {
      if (!modal || !modal.classList.contains('open')) return;
      if (!lastFrameTs || ts - lastFrameTs >= 33) {
        lastFrameTs = ts;
        renderPreviewFrame();
      }
      animHandle = requestAnimationFrame(tick);
    }
    animHandle = requestAnimationFrame(tick);
  }

  function stopLogoAnimation() {
    if (animHandle) cancelAnimationFrame(animHandle);
    animHandle = null;
  }

  function handleDownload() {
    if (!currentReport) return;
    // 离屏高清 canvas 2x
    var off = document.createElement('canvas');
    off.width = LOGICAL_W * EXPORT_SCALE;
    off.height = LOGICAL_H * EXPORT_SCALE;
    var octx = off.getContext('2d');
    octx.scale(EXPORT_SCALE, EXPORT_SCALE);
    draw(octx, currentReport, currentTheme);

    var link = document.createElement('a');
    var stamp = (currentReport.meta && currentReport.meta.dateRange
      ? currentReport.meta.dateRange.replace(/\s+/g, '').replace(/\./g, '')
      : new Date().toISOString().slice(0, 10));
    link.download = 'ai-radar-weekly-' + stamp + '-' + currentTheme + '.png';
    link.href = off.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    // 派发事件：由 app.js 监听并调用 showToast
    try {
      document.dispatchEvent(new CustomEvent('radar:toast', {
        detail: { msg: '分享卡已保存到下载目录', type: 'ok' }
      }));
    } catch (e) { /* IE 不支持 CustomEvent，忽略 */ }
  }

  // ============== 公开 API ==============

  global.RadarShareCard = {
    // 静态绘制（调试用）
    draw: draw,
    LOGICAL_SIZE: { w: LOGICAL_W, h: LOGICAL_H },
    THEMES: Object.keys(THEMES),

    // UI 方法
    open: function (report) { openModal(report); },
    close: closeModal,
    destroy: function () {
      stopLogoAnimation();
      if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
      modal = null;
      previewCanvas = null;
      previewCtx = null;
    }
  };

})(window);
