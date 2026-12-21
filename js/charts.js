/**
 * AI 对话雷达 · 原生 SVG 图表
 * 零外部依赖：手写 SVG 环形图（5 大话题分布）与柱状图（周一至周日 7 天活跃）
 */
(function (global) {
  'use strict';

  var TOPIC_COLORS = {
    '学习备考': '#15803D',
    '搞钱副业': '#B45309',
    '竞赛项目': '#334155',
    '生活日常': '#6D28D9',
    '闲聊其他': '#A8A29E'
  };
  var FALLBACK_COLORS = ['#15803D', '#B45309', '#334155', '#6D28D9', '#A8A29E'];

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function colorOf(name, index) {
    return TOPIC_COLORS[name] || FALLBACK_COLORS[index % FALLBACK_COLORS.length];
  }

  /**
   * 5 大话题分布环形图
   * @param {HTMLElement} container
   * @param {Array<{name:string,count:number,percent:number}>} topics
   */
  function renderTopics(container, topics) {
    if (!container) return;
    var list = (topics || []).filter(function (t) { return t && t.count > 0; });
    var total = list.reduce(function (sum, t) { return sum + t.count; }, 0);
    if (!total) {
      container.innerHTML = '<div class="chart-empty">暂无话题数据</div>';
      return;
    }

    var size = 240, cx = 120, cy = 120, r = 90, stroke = 18;
    var C = 2 * Math.PI * r;
    var offset = 0;
    var gap = list.length > 1 ? 3 : 0;

    var arcs = list.map(function (t, i) {
      var color = colorOf(t.name, i);
      var len = (t.count / total) * C;
      var dash = Math.max(len - gap, 0.6);
      var arc = '<circle class="donut-seg" cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" '
        + 'stroke="' + color + '" stroke-width="' + stroke + '" '
        + 'stroke-dasharray="' + dash.toFixed(2) + ' ' + (C - dash).toFixed(2) + '" '
        + 'stroke-dashoffset="' + (-offset).toFixed(2) + '" '
        + 'transform="rotate(-90 ' + cx + ' ' + cy + ')">'
        + '<title>' + escapeHtml(t.name) + '：' + t.count + ' 轮（' + t.percent + '%）</title>'
        + '</circle>';
      offset += len;
      return arc;
    }).join('');

    var legend = list.map(function (t, i) {
      var color = colorOf(t.name, i);
      return '<li class="legend-item">'
        + '<span class="legend-dot" style="background:' + color + '"></span>'
        + '<span class="legend-name">' + escapeHtml(t.name) + '</span>'
        + '<span class="legend-val"><b>' + t.count + '</b> 轮 · ' + t.percent + '%</span>'
        + '</li>';
    }).join('');

    container.innerHTML =
      '<div class="topics-layout">'
      + '<div class="donut-wrap">'
      + '<svg class="chart-svg donut-svg" viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="5 大话题分布环形图">'
      + '<circle class="donut-track" cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="#1C2622" stroke-width="' + stroke + '"></circle>'
      + arcs
      + '<text x="' + cx + '" y="' + (cy - 3) + '" text-anchor="middle" class="donut-total">' + total + '</text>'
      + '<text x="' + cx + '" y="' + (cy + 19) + '" text-anchor="middle" class="donut-label">有效轮次</text>'
      + '</svg>'
      + '</div>'
      + '<ul class="legend">' + legend + '</ul>'
      + '</div>';
  }

  /**
   * 周一至周日 7 天活跃柱状图（高亮最高峰日）
   * @param {HTMLElement} container
   * @param {Array<{day:string,count:number}>} daily
   */
  function renderDaily(container, daily) {
    if (!container) return;
    var data = (daily || []).slice();
    if (!data.length) {
      container.innerHTML = '<div class="chart-empty">暂无活跃数据</div>';
      return;
    }

    var maxCount = Math.max.apply(null, data.map(function (d) { return d.count || 0; }).concat([1]));
    var peakCount = Math.max.apply(null, data.map(function (d) { return d.count || 0; }).concat([0]));

    var W = 560, H = 286;
    var padL = 42, padR = 18, padT = 38, padB = 52;
    var chartW = W - padL - padR;
    var chartH = H - padT - padB;
    var slot = chartW / data.length;
    var barW = Math.min(46, slot * 0.5);

    // 计算均匀整数刻度（避免 0/1/1/2/2 或 0/3/5/8/10 不等距）
    var tickStep = Math.max(1, Math.ceil(maxCount / 4));
    if (tickStep > 2 && tickStep % 2 === 1 && maxCount > 8) tickStep++;
    var scaleMax = Math.max(tickStep, Math.ceil(maxCount / tickStep) * tickStep);
    var grid = '';
    for (var val = 0; val <= scaleMax; val += tickStep) {
      var gy = padT + chartH - (chartH * val) / scaleMax;
      var isBase = val === 0;
      grid += '<line class="chart-grid-line' + (isBase ? ' is-baseline' : '') + '" '
        + 'x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" '
        + 'stroke="#1E2A26" stroke-width="1"' + (isBase ? '' : ' stroke-dasharray="3 5"') + '></line>';
      grid += '<text x="' + (padL - 10) + '" y="' + (gy + 4).toFixed(1) + '" text-anchor="end" class="axis-tick">' + val + '</text>';
    }

    // 柱体
    var bars = data.map(function (d, idx) {
      var count = d.count || 0;
      var cx = padL + slot * idx + slot / 2;
      var h = count > 0 ? Math.max((count / scaleMax) * chartH, 5) : 2;
      var x = cx - barW / 2;
      var y = padT + chartH - h;
      var isPeak = count === peakCount && peakCount > 0;

      return '<g class="bar-group">'
        + '<rect class="bar-rect' + (isPeak ? ' is-peak' : '') + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" '
        + 'rx="2" fill="' + (isPeak ? '#15803D' : '#D1CBC0') + '">'
        + '<title>' + escapeHtml(d.day) + '：' + count + ' 轮</title>'
        + '</rect>'
        + '<text x="' + cx.toFixed(1) + '" y="' + (y - 8).toFixed(1) + '" text-anchor="middle" '
        + 'class="bar-value' + (isPeak ? ' is-peak' : '') + '">' + count + '</text>'
        + '<text x="' + cx.toFixed(1) + '" y="' + (H - 26) + '" text-anchor="middle" '
        + 'class="bar-day' + (isPeak ? ' is-peak' : '') + '">' + escapeHtml(d.day) + '</text>'
        + (isPeak
          ? '<text x="' + cx.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" class="peak-tag">高峰</text>'
          : '')
        + '</g>';
    }).join('');

    container.innerHTML =
      '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="周一至周日 7 天活跃柱状图">'
      + '<defs>'
      + '<filter id="peakGlow" x="-60%" y="-60%" width="220%" height="220%">'
      + '<feDropShadow dx="0" dy="0" stdDeviation="6" flood-color="#22C55E" flood-opacity="0.45"/>'
      + '</filter>'
      + '</defs>'
      + grid
      + bars
      + '</svg>';
  }

  global.RadarCharts = {
    renderTopics: renderTopics,
    renderDaily: renderDaily
  };
})(window);
