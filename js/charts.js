/**
 * AI 对话雷达 · 原生 SVG 图表（Risograph 双色印刷杂志风）
 * 零外部依赖：纹理填充环形图（带引出线标签）+ 七日活跃柱状图（带手绘红箭头与倾斜「高峰」章）
 */
(function (global) {
  'use strict';

  var TOPIC_COLORS = {
    '学习备考': '#DC2626',
    '搞钱副业': '#335C67',
    '竞赛项目': '#15803D',
    '生活日常': '#C2410C',
    '闲聊其他': '#57534E'
  };
  var FALLBACK_COLORS = ['#DC2626', '#15803D', '#335C67', '#C2410C', '#57534E'];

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

  function buildRisoGrainDef(id) {
    return '<pattern id="' + id + '" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(28)">'
      + '<circle cx="1.5" cy="1.5" r="0.7" fill="#F8F7F4" fill-opacity="0.24"/>'
      + '<circle cx="4.5" cy="4.2" r="0.55" fill="#18181B" fill-opacity="0.14"/>'
      + '</pattern>';
  }

  /**
   * 话题分布环形图（Risograph 双色网点 + 引出线标签）
   */
  function renderTopics(container, topics) {
    if (!container) return;
    var list = (topics || []).filter(function (t) { return t && t.count > 0; });
    var total = list.reduce(function (sum, t) { return sum + t.count; }, 0);
    if (!total) {
      container.innerHTML = '<div class="chart-empty">暂无话题数据</div>';
      return;
    }

    var W = 520, H = 264;
    var cx = 258, cy = 134, r = 68, stroke = 28;
    var C = 2 * Math.PI * r;
    var offset = 0;
    var gap = list.length > 1 ? 2.5 : 0;

    var arcs = '';
    var leaders = '';
    var leftSlots = [];
    var rightSlots = [];

    list.forEach(function (t, i) {
      var color = colorOf(t.name, i);
      var len = (t.count / total) * C;
      var dash = Math.max(len - gap, 0.8);
      var midFrac = (offset + len / 2) / C;
      var angle = -Math.PI / 2 + midFrac * Math.PI * 2;

      arcs += '<circle class="donut-seg" cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" '
        + 'stroke="' + color + '" stroke-width="' + stroke + '" '
        + 'stroke-dasharray="' + dash.toFixed(2) + ' ' + (C - dash).toFixed(2) + '" '
        + 'stroke-dashoffset="' + (-offset).toFixed(2) + '" '
        + 'transform="rotate(-90 ' + cx + ' ' + cy + ')">'
        + '<title>' + escapeHtml(t.name) + '：' + t.count + ' 轮（' + t.percent + '%）</title>'
        + '</circle>';

      var cosA = Math.cos(angle);
      var sinA = Math.sin(angle);
      var info = { t: t, color: color, cosA: cosA, sinA: sinA, anchorX: cx + cosA * (r + stroke / 2), anchorY: cy + sinA * (r + stroke / 2) };
      if (cosA >= -0.05) rightSlots.push(info);
      else leftSlots.push(info);

      offset += len;
    });

    // 防止同侧标签重叠：按 Y 排序并强制最小行距 46px
    function distributeSide(slots, isRight) {
      slots.sort(function (a, b) { return a.anchorY - b.anchorY; });
      var minGap = 48;
      var ys = slots.map(function (s) {
        return Math.max(38, Math.min(H - 36, cy + s.sinA * (r + 48)));
      });
      for (var i = 1; i < ys.length; i++) {
        if (ys[i] - ys[i - 1] < minGap) ys[i] = ys[i - 1] + minGap;
      }
      if (ys.length && ys[ys.length - 1] > H - 30) {
        var shift = ys[ys.length - 1] - (H - 30);
        for (var j = 0; j < ys.length; j++) ys[j] = Math.max(32, ys[j] - shift);
      }
      slots.forEach(function (s, idx) {
        var ly = ys[idx];
        var elbowX = isRight ? cx + r + 38 : cx - r - 38;
        var endX = isRight ? cx + r + 66 : cx - r - 66;
        var textX = isRight ? endX + 8 : endX - 8;
        var anchor = isRight ? 'start' : 'end';
        leaders += '<polyline points="' + s.anchorX.toFixed(1) + ',' + s.anchorY.toFixed(1) + ' '
          + elbowX.toFixed(1) + ',' + ly.toFixed(1) + ' '
          + endX.toFixed(1) + ',' + ly.toFixed(1) + '" '
          + 'fill="none" stroke="#18181B" stroke-opacity="0.58" stroke-width="1"/>'
          + '<circle cx="' + s.anchorX.toFixed(1) + '" cy="' + s.anchorY.toFixed(1) + '" r="2.2" fill="' + s.color + '"/>'
          + '<text x="' + textX.toFixed(1) + '" y="' + (ly - 2).toFixed(1) + '" text-anchor="' + anchor + '" class="riso-label-name">' + escapeHtml(s.t.name) + '</text>'
          + '<text x="' + textX.toFixed(1) + '" y="' + (ly + 16).toFixed(1) + '" text-anchor="' + anchor + '" class="riso-label-pct">' + s.t.percent + '%</text>';
      });
    }

    distributeSide(leftSlots, false);
    distributeSide(rightSlots, true);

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
      + '<svg class="chart-svg donut-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="话题分布环形图">'
      + '<defs>' + buildRisoGrainDef('risoDonutGrain') + '</defs>'
      + '<circle class="donut-track" cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="#EAE4D9" stroke-width="' + stroke + '"></circle>'
      + arcs
      + '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="url(#risoDonutGrain)" stroke-width="' + stroke + '" pointer-events="none"></circle>'
      + '<text x="' + cx + '" y="' + (cy - 2) + '" text-anchor="middle" class="donut-total">' + total + '</text>'
      + '<text x="' + cx + '" y="' + (cy + 18) + '" text-anchor="middle" class="donut-label">有效轮次</text>'
      + leaders
      + '</svg>'
      + '</div>'
      + '<ul class="legend legend-compact">' + legend + '</ul>'
      + '</div>';
  }

  /**
   * 7 日活跃柱状图（Risograph 墨印柱体 + 倾斜「高峰」红印章与手绘箭头）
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
    var peakMarked = false;

    var W = 560, H = 264;
    var padL = 24, padR = 24, padT = 56, padB = 54;
    var chartW = W - padL - padR;
    var chartH = H - padT - padB;
    var slot = chartW / data.length;
    var barW = Math.min(44, slot * 0.56);

    // 淡横线底纹 + 实墨基线
    var baseY = padT + chartH;
    var grid = '<line class="chart-grid-line" x1="' + padL + '" y1="' + (padT + chartH * 0.33).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + (padT + chartH * 0.33).toFixed(1) + '" stroke="#D5CFC4" stroke-width="0.8" stroke-dasharray="3 6"></line>'
      + '<line class="chart-grid-line" x1="' + padL + '" y1="' + (padT + chartH * 0.66).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + (padT + chartH * 0.66).toFixed(1) + '" stroke="#D5CFC4" stroke-width="0.8" stroke-dasharray="3 6"></line>'
      + '<line class="chart-grid-line is-baseline" x1="' + padL + '" y1="' + baseY.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + baseY.toFixed(1) + '" stroke="#18181B" stroke-width="1.4"></line>';

    var bars = data.map(function (d, idx) {
      var count = d.count || 0;
      var cx = padL + slot * idx + slot / 2;
      var h = count > 0 ? Math.max((count / maxCount) * chartH, 6) : 3;
      var x = cx - barW / 2;
      var y = baseY - h;
      var isPeak = count === peakCount && peakCount > 0 && !peakMarked;
      if (isPeak) peakMarked = true;

      var barFill = '#22211E';
      if (isPeak) barFill = '#15803D';
      else if (idx === data.length - 1 && count > 0 && count <= maxCount * 0.35) barFill = '#C2410C';
      else if (idx % 3 === 2 && count > 0) barFill = '#2F6F4E';

      var dayText = String(d.day || '');
      var dateSub = d.date ? String(d.date).slice(5).replace('-', '.') : '';

      var stampHtml = '';
      if (isPeak) {
        var onRight = idx <= data.length - 3;
        var sx = onRight ? cx + barW / 2 + 26 : cx - barW / 2 - 74;
        var sy = Math.max(8, y - 34);
        var arrowPath = onRight
          ? 'M' + (sx - 2).toFixed(1) + ',' + (sy + 18).toFixed(1) + ' Q' + (cx + barW / 2 + 16).toFixed(1) + ',' + (sy + 24).toFixed(1) + ' ' + (cx + barW / 2 + 3).toFixed(1) + ',' + (y + 4).toFixed(1)
          : 'M' + (sx + 50).toFixed(1) + ',' + (sy + 18).toFixed(1) + ' Q' + (cx - barW / 2 - 14).toFixed(1) + ',' + (sy + 22).toFixed(1) + ' ' + (cx - barW / 2 - 3).toFixed(1) + ',' + (y + 4).toFixed(1);
        var headPath = onRight
          ? 'M' + (cx + barW / 2 + 10).toFixed(1) + ',' + (y - 1).toFixed(1) + ' L' + (cx + barW / 2 + 3).toFixed(1) + ',' + (y + 4).toFixed(1) + ' L' + (cx + barW / 2 + 11).toFixed(1) + ',' + (y + 8).toFixed(1)
          : 'M' + (cx - barW / 2 - 10).toFixed(1) + ',' + (y - 1).toFixed(1) + ' L' + (cx - barW / 2 - 3).toFixed(1) + ',' + (y + 4).toFixed(1) + ' L' + (cx - barW / 2 - 11).toFixed(1) + ',' + (y + 8).toFixed(1);
        stampHtml = '<path d="' + arrowPath + '" fill="none" stroke="#DC2626" stroke-width="1.6" stroke-linecap="round"/>'
          + '<path d="' + headPath + '" fill="none" stroke="#DC2626" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'
          + '<g transform="translate(' + sx.toFixed(1) + ',' + sy.toFixed(1) + ') rotate(-7)">'
          + '<rect x="0" y="0" width="48" height="26" fill="#F8F7F4" stroke="#DC2626" stroke-width="1.6" rx="1"/>'
          + '<rect x="2.5" y="2.5" width="43" height="21" fill="none" stroke="#DC2626" stroke-opacity="0.45" stroke-width="0.7"/>'
          + '<text x="24" y="18" text-anchor="middle" class="peak-stamp-text">高峰</text>'
          + '</g>';
      }

      return '<g class="bar-group">'
        + '<rect class="bar-rect' + (isPeak ? ' is-peak' : '') + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" '
        + 'rx="1" fill="' + barFill + '">'
        + '<title>' + escapeHtml(dayText) + '：' + count + ' 轮</title>'
        + '</rect>'
        + '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="1" fill="url(#risoBarGrain)" pointer-events="none"/>'
        + '<text x="' + cx.toFixed(1) + '" y="' + (y - 7).toFixed(1) + '" text-anchor="middle" class="bar-value' + (isPeak ? ' is-peak' : '') + '">' + count + '</text>'
        + (dateSub
          ? '<text x="' + cx.toFixed(1) + '" y="' + (H - 30) + '" text-anchor="middle" class="bar-date">' + escapeHtml(dateSub) + '</text>'
            + '<text x="' + cx.toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle" class="bar-day' + (isPeak ? ' is-peak' : '') + '">' + escapeHtml(dayText.replace('周', '')) + '</text>'
          : '<text x="' + cx.toFixed(1) + '" y="' + (H - 22) + '" text-anchor="middle" class="bar-day' + (isPeak ? ' is-peak' : '') + '">' + escapeHtml(dayText) + '</text>')
        + stampHtml
        + '</g>';
    }).join('');

    container.innerHTML =
      '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="七日活跃柱状图">'
      + '<defs>' + buildRisoGrainDef('risoBarGrain') + '</defs>'
      + grid
      + bars
      + '</svg>';
  }

  global.RadarCharts = {
    renderTopics: renderTopics,
    renderDaily: renderDaily
  };
})(window);
