/**
 * AI 对话雷达 · 双轨分析引擎（本地规则 + BYOK LLM）
 * 输出严格对齐 SPEC.md 第 7 节 JSON Schema：
 *   meta / headline / topics / dailyActivity / achievements / unfinished / blindSpots / nextWeekTodos
 *
 * 用法：
 *   RadarAnalyzer.analyze({ segments, llmConfig? }).then(res => { report = res.report; source = res.source })
 *   RadarAnalyzer.saveReport(report) / loadReport() / clearReport()
 *   RadarAnalyzer.saveTodos(todos) / loadTodos()
 *   RadarAnalyzer.saveLlmConfig(cfg) / loadLlmConfig()
 */
(function (global) {
  'use strict';

  var LS_CFG = 'radar.llmConfig.v1';
  var LS_REPORT = 'radar.lastReport.v1';
  var LS_TODOS = 'radar.todos.v1';

  /* ===========================================================
   * 一、本地规则引擎词典（双场景：校园生活 + Agent 开发）
   * =========================================================== */

  // ---------- 1. 成果识别：完成态动词 + 排除规则 ----------
  // 每组：动词短语列表（按"完整宣称"优先、"裸动词"置后）
  var COMPLETE_VERBS = [
    ['搞定了'],
    ['跑通了', '跑起来了', '能跑了', '已跑通'],
    ['提交上去了', '提交了', '已经提交了', '已提交'],
    ['写完了', '写好了', '定稿了', '定好了'],
    ['发出去了', '发布了', '上线了', '已发布', '已上线'],
    ['弄完了', '做完了', '已经做完了'],
    ['完成了', '已经完成了', '已完成'],
    ['通过了', '通过了答辩', '已通过', '测试通过', '验证通过', '构建成功', '打包成功'],
    ['调通了'],
    ['定下来了', '敲定了', '确定了'],
    ['部署好了', '部署完成了', '部署成功了', '已部署'],
    // Agent / 开发完成态（中文）
    ['已修复', '修好了', '修复完成', '已解决', '解决了'],
    ['已实现', '实现了', '已添加', '已更新', '已清理', '已优化', '已重构', '已配置'],
    ['已合并', '合并了', '已推送', '推送了', '提交成功']
  ];

  // 英文开发完成态（需词边界匹配，避免子串误伤）
  var COMPLETE_EN_RE = /\b(fixed|resolved|implemented|completed|deployed|merged|committed|pushed|verified|all checks passed|tests?\s+pass(?:ed|ing)?|build\s+succeeded|working\s+now)\b/i;

  // 否定词（出现于完成态动词前 8 字符内则不算成果）
  var ACH_NEGATE_RE = /(还没|尚未|未能|没有|没法|无法|未通过|未完成|失败|not\s+(?:yet\s+)?|didn't\s+|can't\s+|couldn't\s+|failed\s+to\s+)$/i;

  // 排除：用户消息明显是"请求 AI 写一段总结 / 结论 / 文档"
  // 这种即使 AI 回复里说"跑通了"也不是用户成果
  var REQUEST_PATTERNS = [
    /帮我写/, /帮我润色/, /帮我优化/, /帮我精简/, /帮我检查/, /帮我列/,
    /帮我总结/, /帮我改/, /帮我生成/, /帮我做/, /能不能帮我/,
    /求帮/, /帮我出/, /帮我整理/, /帮我生成/, /帮我起/, /帮我写个/,
    /帮我写一段/, /帮我写一下/, /帮我写一个/, /帮我写份/, /帮我写篇/,
    /帮我画/, /帮我画个/, /帮我画一下/, /帮我写个/, /帮我写一份/,
    /帮我 review/, /帮我 review 一下/
  ];

  // 排除：用户消息明显是纯提问（开头是疑问词，且没有动词宣称）
  var QUESTION_START_PATTERNS = /^(怎么|为什么|什么是|如何|到底|有没有|是不是|能否|哪|哪些|哪个|哪儿|有啥|咋)/;

  // ---------- 2. 未完成打捞：意图 / 拖延 / 未决信号 ----------
  var UNFINISHED_SIGNALS = [
    ['打算', 1.2], ['准备', 0.8], ['计划', 0.8],
    ['周末前', 1.0], ['周六之前', 1.0], ['周日之前', 1.0],
    ['周六', 0.5], ['周日', 0.5], ['周五', 0.4], ['下周', 0.6],
    ['今天一定', 1.2], ['明天一定', 1.2], ['这周一定要', 1.1],
    ['以后', 0.6], ['还没', 1.0], ['没来得及', 1.2],
    ['待会弄', 1.3], ['待会', 0.7],
    ['待办', 0.9], ['TODO', 0.9], ['todo', 0.9], ['tbd', 0.8], ['TBD', 0.8],
    ['纠结', 1.3], ['犹豫', 1.2],
    ['要不要报名', 1.4], ['要不要继续', 1.2], ['要不要搞', 1.2],
    ['要不要', 0.9], ['值不值得', 1.1],
    ['等下弄', 1.0], ['晚点弄', 1.0], ['下次弄', 1.0],
    ['以后再说', 1.1], ['回头再说', 1.1], ['到时候再说', 1.1],
    ['等我有空', 1.0], ['有空再', 1.0],
    ['下次一定', 1.1], ['改天', 0.7],
    ['鸽了', 1.3], ['欠着', 1.2], ['挂着', 1.0], ['拖着', 1.2],
    ['没时间做', 1.2], ['忙不过来', 1.2], ['没空', 0.9],
    ['卡着', 1.0], ['卡壳', 1.1],
    ['没想好', 0.9], ['没头绪', 1.0],
    // Agent / 开发 WIP & 阻塞信号
    ['待修复', 1.3], ['待处理', 1.2], ['待优化', 1.1], ['待确认', 1.1],
    ['待测试', 1.1], ['待补充', 1.0], ['还没修', 1.3], ['没解决', 1.3],
    ['暂未', 1.1], ['暂时跳过', 1.2], ['先不管', 1.1], ['先留着', 1.0],
    ['回头改', 1.1], ['需要继续', 1.1], ['还要继续', 1.1], ['下一步', 0.8],
    ['阻塞', 1.2], ['fixme', 1.2], ['wip', 1.1], ['still broken', 1.3],
    ['still failing', 1.3], ['blocked', 1.1], ['skipped for now', 1.2],
    ['need to fix', 1.2], ['needs to fix', 1.2], ['not yet', 1.0], ['follow-up', 0.9],
    ['follow up', 0.9], ['remaining', 0.8]
  ];

  // 日常即时决策白名单："要不要 / 怎么样"如果搭配这些，不算未完成
  var DAILY_DECISION_PATTERNS = [
    /天气怎么样/, /要不要带伞/, /食堂吃什么/, /今晚吃什么/, /明天吃什么/,
    /喝什么/, /买什么/, /周末看什么电影/, /看什么电影/, /吃啥/,
    /穿什么/, /睡几个小时/, /几点起床/, /晚上吃什么/, /中午吃什么/
  ];

  // 明确放弃信号：扣分到 -2 直接过滤
  var DONE_NEGATE = [
    ['算了不', 1.3], ['放弃了', 1.2], ['不拉倒', 1.1], ['放弃', 1.2],
    ['不搞了', 1.3], ['不做了', 1.2]
  ];

  // ---------- 3. 主题 / 对象提取：双场景词典 ----------
  // 用于从对话中提取"搞定了 / 纠结着"的对象名称
  var SUBJECT_KEYWORDS = [
    // —— 校园学习 ——
    ['比赛', ['比赛', '竞赛', '大赛', '创新赛', '挑战赛', '线上赏金', '报名', '作品', '参赛']],
    ['简历', ['简历', '履历', '求职']],
    ['考试', ['考研', '期末', '备考', '复习计划', '考试']],
    ['错题本', ['错题本', '错题集', '错题整理']],
    ['高数', ['高数', '考研数学', '数学一', '数学二', '数学一', '高数极限']],
    ['中值定理', ['中值定理', '罗尔', '拉格朗日']],
    ['泰勒展开', ['泰勒展开', '泰勒', '展开阶数']],
    ['数据库', ['数据库', '范式', '候选码', 'BCNF', '3NF', '函数依赖', '无损连接']],
    ['课程实验', ['实验代码', '实验报告', '实验', '跑通', '作业']],
    ['自媒体账号', ['小红书', '自媒体', '账号', '简介定稿', '发布笔记', '话题标签']],
    ['社团文案', ['社团', '招新', '通知', '文案', '宣传文案', '社团通知']],
    ['简历更新', ['简历更新', '简历要点']],
    // —— Agent / 开发场景 ——
    ['爬虫反爬', ['爬虫', '反爬', 'User-Agent', 'Cookie', 'UA 池']],
    ['定时任务', ['定时任务', 'crontab', '调度', 'scheduler']],
    ['Next.js 部署', ['Next.js', 'Server Action', 'pages router', 'Vercel 部署', '部署到 Vercel', '部署 Vercel']],
    ['Prisma', ['Prisma', 'prisma client', 'regenerate']],
    ['PR review', ['PR', 'pull request', 'review', '代码评审']],
    ['前端框架', ['React', 'Vue', 'Svelte', '前端框架', 'SPA']],
    ['后端 API', ['API', '接口', 'endpoint', 'RESTful', 'GraphQL', 'router']],
    ['构建部署', ['部署', 'deploy', 'Docker', 'CI/CD', 'GitHub Actions', '构建失败']],
    ['代码重构', ['重构', 'refactor', '拆分', '抽离', '优化结构']],
    ['Bug修复', ['bug', 'Bug', '报错', 'error', '500 错误', '调试', 'debug', '卡壳', '修复', 'fix', '异常']],
    ['数据分析', ['pandas', 'matplotlib', 'CSV', '数据分析', 'groupby']],
    ['前端样式', ['UI', 'CSS', 'HTML', '布局', '样式', '响应式', '移动端', '375px', '弹窗', '渲染', '动画']],
    ['自动化脚本', ['Python', '脚本', 'CLI', '自动化', '扫描', 'scan_agents', '启动器']],
    ['Git 仓库', ['git', 'commit', 'branch', 'merge', 'PR', 'push', '仓库', '冲突', 'gitignore']],
    ['测试验收', ['test', '测试', 'E2E', 'Playwright', '断言', '校验', '验收', '联调']],
    ['安全与权限', ['安全', '隐私', '权限', '鉴权', 'token', 'API Key', 'CORS', 'XSS', 'CSRF', '403']],
    ['数据解析', ['JSON', 'JSONL', '正则', '解析', '字段', 'Schema', 'localStorage', '导出']],
    ['文档与提交', ['README', '文档', 'SPEC', '规格', '说明', '截图', '视频', '留档']]
  ];

  // 盲区：高频重复提问的知识域
  var KNOWLEDGE_DOMAINS = [
    // —— 校园 ——
    ['高数极限与泰勒展开', [
      '高数极限', '泰勒展开', 'lim(', '极限题', '展开到',
      '等价无穷小', '洛必达', '三阶而不是二阶', '阶数', '高阶'
    ]],
    ['中值定理', ['中值定理', '拉格朗日', '罗尔', '辅助函数', 'ξ']],
    ['数据库范式', ['范式', 'BCNF', '3NF', '函数依赖', '候选码', '无损连接', '分解']],
    ['Python / pandas', ['pandas', 'groupby', 'MultiIndex', 'CSV', 'matplotlib', 'savefig', 'UnicodeDecodeError', '乱码']],
    ['英语 / 四六级', ['英语', '四六级', '作文', '听力']],
    ['简历写作', ['简历', '项目经历', '背景—动作—结果', '量化']],
    ['自媒体选题', ['选题', '简介', '话题标签', '封面图', '点击欲']],
    ['社团文案', ['通知文案', '招新', '文案']],
    // —— Agent 开发 ——
    ['爬虫反爬', ['反爬', 'Cookie', 'User-Agent', '滑块验证码']],
    ['Next.js 15', ['Next.js 15', 'Server Action', 'Next.js', 'Vercel']],
    ['Prisma / DB', ['Prisma', 'prisma client', 'regenerate']],
    ['部署 / CI', ['部署', 'deploy', 'CI/CD', 'GitHub Actions', 'Docker']],
    ['代码调试', ['报错', 'error', '500 错误', 'stack trace', 'debug', 'debugger', 'exception', 'traceback', 'crash']],
    ['PR / 代码评审', ['PR review', 'pull request review', '代码评审', 'sanitize']],
    ['Git / 仓库管理', ['git ', 'commit', 'gitignore', 'merge', 'branch', 'push', 'pycache', 'tracked']],
    ['前端布局 / CSS', ['CSS', '溢出', 'overflow', '响应式', '375px', '移动端', 'hidden', 'display', 'flex', '裁切']],
    ['正则与数据解析', ['正则', 'regex', 'JSON', 'JSONL', '解析', 'timestamp', '截断', 'UTF-8', 'GBK']],
    ['权限 / 环境 / 端口', ['PermissionError', '权限', '403', '端口', '8765', 'localhost', 'CORS', '同源', '沙箱']],
    ['Canvas / SVG 绘图', ['Canvas', 'SVG', 'PNG', '导出', '渲染', 'measureText', '环形图', '柱状图', 'DPI']],
    ['测试与验收', ['Playwright', 'E2E', '断言', 'assert', '验收', '回归', '复测', 'console error']]
  ];

  /* ===========================================================
   * 二、辅助函数
   * =========================================================== */

  function pad2(n) { return String(n).padStart(2, '0'); }

  function extractSubject(text) {
    var t = String(text || '').toLowerCase();
    var best = null;
    var bestHits = 0;
    // 正向遍历所有组，取命中关键词数最多的那个（越具体的组关键词越多，优先命中）
    for (var i = 0; i < SUBJECT_KEYWORDS.length; i++) {
      var group = SUBJECT_KEYWORDS[i];
      var name = group[0];
      var kws = group[1];
      var hits = 0;
      for (var j = 0; j < kws.length; j++) {
        var kw = kws[j].toLowerCase();
        if (kw && t.indexOf(kw) >= 0) hits++;
      }
      // 平局：当前 best 和新组命中数相同 → 保持不变（数组前面的组定义更早，视为更重要）
      if (hits > bestHits) {
        bestHits = hits;
        best = name;
      }
    }
    return best;
  }

  function getEvidence(round, snippet, signalLabel) {
    var weekday = round.weekday || '某日';
    var time = round.time || '';
    var who = '';
    if (round.user && round.user.indexOf(snippet) < 0) {
      who = '（对方）';
    }
    var evidence = weekday + (time ? ' ' + time : '') + ' · ' + signalLabel + snippet;
    if (who) evidence += who;
    return evidence;
  }

  function humanWeekday(round) {
    return round.weekday || '某日';
  }

  // 从某轮里找出"信号词附近"的原文片段，尽量对齐标点边界，避免半词截断
  function snippetNear(text, trigger, around) {
    if (!trigger) return '';
    var flat = String(text || '').replace(/\s+/g, ' ').trim();
    var idx = flat.indexOf(trigger);
    if (idx < 0) return '';
    var maxBefore = around || 20;
    var maxAfter = around || 30;
    var a = Math.max(0, idx - maxBefore);
    var b = Math.min(flat.length, idx + trigger.length + maxAfter);
    // 尽量向前对齐到句号/问号/叹号/分号/换行空格
    var stopBefore = -1;
    for (var i = idx - 1; i >= a; i--) {
      if (/[。？！；\n?!;]/.test(flat[i])) { stopBefore = i + 1; break; }
    }
    if (stopBefore >= 0 && stopBefore <= idx) a = stopBefore;
    // 尽量向后对齐到句界
    var stopAfter = -1;
    for (var j = idx + trigger.length; j < b; j++) {
      if (/[。？！；\n?!;]/.test(flat[j])) { stopAfter = j + 1; break; }
    }
    if (stopAfter > idx) b = stopAfter;
    var piece = flat.slice(a, b).trim();
    var lead = a > 0 && !/[。？！；?!;]\s*$/.test(flat.slice(Math.max(0, a - 2), a)) ? '…' : '';
    var tail = b < flat.length && !/[。？！；?!;]$/.test(piece) ? '…' : '';
    return lead + piece + tail;
  }

  function dedupeSignals(matched) {
    // 长的信号词优先保留，过滤被包含的短词（如 "要不要" 被 "要不要报名" 包含）
    var sorted = matched.slice().sort(function (a, b) { return b.length - a.length; });
    var kept = [];
    sorted.forEach(function (sig) {
      var low = sig.toLowerCase();
      var covered = kept.some(function (k) { return k.toLowerCase().indexOf(low) >= 0; });
      if (!covered) kept.push(sig);
    });
    return kept;
  }

  /* ===========================================================
   * 三、成果识别
   * =========================================================== */

  function matchAchievement(round) {
    var userText = String(round.user || '');
    var aiText = String(round.ai || '');

    function isNegated(src, idx) {
      return ACH_NEGATE_RE.test(src.slice(Math.max(0, idx - 12), idx));
    }

    function buildAch(verbIdx, source, claimant) {
      var before = source.slice(Math.max(0, verbIdx - 60), verbIdx);
      var after = source.slice(verbIdx, verbIdx + 80);
      var snippet = (before + after).replace(/\s+/g, ' ').trim();
      var subject = extractSubject(before) || extractSubject(after) || extractSubject(source) || extractSubject(userText + '\n' + aiText);
      if (!subject) subject = '本轮任务';
      return {
        title: '搞定' + subject,
        detail: (claimant === 'user' ? '已在本周记录中确认完成并闭环' : '已在对话回复中确认达成进展') + '（' + subject + '）',
        evidence: humanWeekday(round) + (round.time ? ' ' + round.time : '') + ' · ' + snippet.slice(0, 88),
        subject: subject,
        _claimant: claimant,
        _date: round.date || '',
        _time: round.time || '',
        _weekday: round.weekday || ''
      };
    }

    for (var i = 0; i < COMPLETE_VERBS.length; i++) {
      var group = COMPLETE_VERBS[i];
      for (var j = 0; j < group.length; j++) {
        var verb = group[j];

        // 1) 优先在用户文本中找（用户宣称"搞定了"）
        var idx = userText.indexOf(verb);
        var claimant = 'user';
        if (idx >= 0 && isNegated(userText, idx)) idx = -1;

        // 2) 其次 AI 回复中找（前提：这一轮用户消息不是"帮我 X 写 Y 结论"）
        if (idx < 0) {
          var isRequest = REQUEST_PATTERNS.some(function (re) { return re.test(userText); });
          if (isRequest) continue;
          if (QUESTION_START_PATTERNS.test(userText.trim())) continue;
          idx = aiText.indexOf(verb);
          if (idx >= 0 && isNegated(aiText, idx)) idx = -1;
          claimant = 'ai';
        }
        if (idx < 0) continue;

        return buildAch(idx, claimant === 'user' ? userText : aiText, claimant);
      }
    }

    // 3) 英文 Agent 开发完成态兜底
    var um = COMPLETE_EN_RE.exec(userText);
    if (um && !isNegated(userText, um.index)) {
      return buildAch(um.index, userText, 'user');
    }
    var isReq = REQUEST_PATTERNS.some(function (re) { return re.test(userText); });
    if (!isReq && !QUESTION_START_PATTERNS.test(userText.trim())) {
      var am = COMPLETE_EN_RE.exec(aiText);
      if (am && !isNegated(aiText, am.index)) {
        return buildAch(am.index, aiText, 'ai');
      }
    }
    return null;
  }

  /* ===========================================================
   * 四、未完成打捞
   * =========================================================== */

  function matchUnfinished(round) {
    var userText = String(round.user || '');
    var aiText = String(round.ai || '');
    var text = userText + '\n' + aiText;
    var lower = text.toLowerCase();
    var score = 0;
    var matched = [];

    for (var i = 0; i < UNFINISHED_SIGNALS.length; i++) {
      var sig = UNFINISHED_SIGNALS[i];
      if (lower.indexOf(sig[0].toLowerCase()) >= 0) {
        score += sig[1];
        matched.push(sig[0]);
      }
    }
    if (score < 1.0) return null;

    // 白名单抑制：纯闲聊 / 即时决策类不算
    for (var p = 0; p < DAILY_DECISION_PATTERNS.length; p++) {
      if (DAILY_DECISION_PATTERNS[p].test(text)) { score -= 2.5; break; }
    }

    // 明确放弃（算了不 / 放弃了）→ 扣分到 -2 直接过滤
    for (var d = 0; d < DONE_NEGATE.length; d++) {
      if (lower.indexOf(DONE_NEGATE[d][0].toLowerCase()) >= 0) score -= DONE_NEGATE[d][1];
    }
    if (score < 1.0) return null;

    // subject 提取：优先整轮 → 信号词邻近窗口
    var subject = extractSubject(text);
    if (!subject) {
      for (var k = 0; k < matched.length && !subject; k++) {
        var mIdx = text.indexOf(matched[k]);
        if (mIdx < 0) continue;
        var win = text.slice(Math.max(0, mIdx - 30), Math.min(text.length, mIdx + matched[k].length + 40));
        subject = extractSubject(win);
      }
    }
    if (!subject) subject = '待办事项';

    // 原文 reason 截取（信号词去重 + 片段去重，避免重复拼接）
    var cleanMatched = dedupeSignals(matched);
    var reasonParts = [];
    var rawUser = userText.replace(/\s+/g, ' ').trim();
    cleanMatched.slice(0, 2).forEach(function (m) {
      // 优先从用户原话截取，避免把 AI 回答误当用户未完成计划
      var piece = snippetNear(rawUser, m, 18) || snippetNear(text, m, 18);
      if (!piece) return;
      var dup = reasonParts.some(function (prev) {
        var pCore = prev.replace(/^…|…$/g, '').slice(0, 16);
        var cCore = piece.replace(/^…|…$/g, '').slice(0, 16);
        return prev === piece || (pCore && piece.indexOf(pCore) >= 0) || (cCore && prev.indexOf(cCore) >= 0);
      });
      if (!dup) reasonParts.push(piece);
    });
    var reason = reasonParts.join('；') || ('提及「' + cleanMatched[0] + '」，疑似计划尚未闭环');

    var title = '未完成 · ' + subject;
    var evidence = humanWeekday(round) + (round.time ? ' ' + round.time : '') + ' · ' + reason.slice(0, 88);

    return {
      title: title,
      reason: reason,
      evidence: evidence,
      subject: subject,
      signalKey: cleanMatched[0],
      score: score,
      _date: round.date || '',
      _time: round.time || '',
      _weekday: round.weekday || ''
    };
  }

  // 把 "YYYY-MM-DD HH:MM" 格式化成可比较的数字时间戳
  function cmpDate(date, time) {
    if (!date) return 0;
    var ymd = date.replace(/-/g, '');
    var t = (time || '00:00').replace(':', '');
    return Number(ymd + t);
  }

  // 合并同主题未完成、排除后续被 achievements 标记完成的
  function mergeUnfinished(items, achievementsBySubject) {
    if (!items.length) return [];

    // 按 subject 聚合：取最高分那条（同分取较晚一条）
    var groups = {};
    items.forEach(function (it) {
      var key = it.subject;
      var prev = groups[key];
      if (!prev || it.score > prev.score || (it.score === prev.score && cmpDate(it._date, it._time) >= cmpDate(prev._date, prev._time))) {
        groups[key] = it;
      }
    });

    var merged = [];
    for (var key in groups) {
      var it = groups[key];
      // 如果同 subject 有 achievement，只有当 achievement 的时间在这条 unfinished **之后**
      // 才视为"后续完成闭环"排除——不同时间段的不同事件（如：先搞定比赛 A，后纠结比赛 B）
      // 不应被一刀切排除
      var ach = achievementsBySubject[key];
      if (ach) {
        var achT = cmpDate(ach._date, ach._time);
        var unaT = cmpDate(it._date, it._time);
        if (achT > 0 && unaT > 0 && achT >= unaT) continue;  // 被后续完成了 → 排除
      }
      merged.push(it);
    }

    merged.sort(function (a, b) { return b.score - a.score; });
    return merged;
  }

  /* ===========================================================
   * 五、高频盲区聚类
   * =========================================================== */

  function extractUserQuestions(round) {
    var userText = String(round.user || '');
    // 把用户消息拆成句子片段，留下明显是提问 / 疑问 / 纠结的 >= 8 字片段
    var pieces = [];
    var sentences = userText.split(/[。？？!?\n；;，,]/);
    sentences.forEach(function (s) {
      s = s.trim();
      if (!s || s.length < 6) return;
      var looksLikeQuestion = /[?？]/.test(s)
        || /怎么|为什么|到底|有没有|是不是|如何|哪|哪些|什么/.test(s)
        || /卡住|卡壳|没思路|没头绪|纠结|犹豫|待修复|还没修|没解决|报错|失败|溢出|裁切|模糊/.test(s);
      if (looksLikeQuestion) pieces.push(s);
    });
    return pieces;
  }

  function matchKnowledgeDomain(text) {
    var t = String(text || '').toLowerCase();
    var best = null;
    var bestHits = 0;
    for (var i = 0; i < KNOWLEDGE_DOMAINS.length; i++) {
      var group = KNOWLEDGE_DOMAINS[i];
      var name = group[0];
      var kws = group[1];
      var hits = 0;
      for (var j = 0; j < kws.length; j++) {
        var kw = kws[j].toLowerCase();
        if (kw && t.indexOf(kw) >= 0) hits++;
      }
      if (hits > bestHits) {
        bestHits = hits;
        best = name;
      }
    }
    return bestHits >= 1 ? best : null;
  }

  function suggestionForDomain(domain) {
    if (/高数|中值定理|极限|泰勒|概率|线代/.test(domain)) {
      return '集中整理 3–5 道经典变式题 + 建立 3 个判别口诀';
    }
    if (/数据库范式/.test(domain)) {
      return '画一张范式判定对比表，集中练 3 道分解与候选码题';
    }
    if (/Python|pandas|Next\.js|Prisma|部署|代码|爬虫|PR|Git|CSS|正则|权限|Canvas|SVG|测试/.test(domain)) {
      return '沉淀成一页排查 Checklist，记录复现条件、根因与验证命令';
    }
    if (/自媒体|选题|文案|简历/.test(domain)) {
      return '整理 3 个可复用模板，用 1 个真实作品直接迭代检验';
    }
    if (/英语|四六级/.test(domain)) {
      return '集中复盘高频错题句型，本周完成 2 篇限时专项练习';
    }
    return '针对该主题做一次 20 分钟集中拆解，整理 3 条关键要点';
  }

  function todoTextForBlind(domain) {
    if (/高数|中值定理|极限|泰勒|概率|线代/.test(domain)) {
      return '本周内花 20 分钟整理【' + domain + '】的 3 个判别口诀 + 5 道变式题';
    }
    if (/数据库|Python|pandas|Next\.js|Prisma|部署|代码|爬虫|PR|Git|CSS|正则|权限|Canvas|SVG|测试/.test(domain)) {
      return '本周内花 20 分钟把【' + domain + '】踩坑整理成可复用排查清单';
    }
    if (/自媒体|选题|文案|简历/.test(domain)) {
      return '本周内花 20 分钟沉淀【' + domain + '】的 3 个模板并产出 1 版初稿';
    }
    return '本周内花 20 分钟集中复盘【' + domain + '】并总结 3 条关键要点';
  }

  function findBlindSpots(rounds) {
    var counts = {};            // domain -> frequency
    var firstEvidence = {};     // domain -> { weekday, time, snippet }
    var totalEvidence = {};     // domain -> 数组 of 证据

    rounds.forEach(function (round) {
      var questions = extractUserQuestions(round);
      questions.forEach(function (q) {
        var domain = matchKnowledgeDomain(q);
        if (!domain) return;
        counts[domain] = (counts[domain] || 0) + 1;
        if (!firstEvidence[domain]) {
          firstEvidence[domain] = {
            weekday: round.weekday || '某日',
            time: round.time || '',
            snippet: q.slice(0, 80)
          };
          totalEvidence[domain] = [q];
        } else {
          totalEvidence[domain].push(q);
        }
      });
    });

    var blind = [];
    for (var domain in counts) {
      if (counts[domain] < 2) continue;  // < 2 次不算盲区
      var ev = firstEvidence[domain];
      var evidence = ev.weekday + (ev.time ? ' ' + ev.time : '') + ' · ' + ev.snippet;
      blind.push({
        topic: domain,
        frequency: counts[domain],
        suggestion: suggestionForDomain(domain),
        evidence: evidence,
        _allEvidence: totalEvidence[domain]
      });
    }
    blind.sort(function (a, b) { return b.frequency - a.frequency; });
    return blind;
  }

  /* ===========================================================
   * 六、续聊启动词 + headline + nextWeekTodos
   * =========================================================== */

  function buildResumePrompt(kind, item) {
    if (kind === 'unfinished') {
      return '上周我在推进【' + item.subject + '】时卡住了没收尾。当时提到：'
        + (item.reason || item.evidence || '').slice(0, 80)
        + '。请帮我拆成"今天 20 分钟内能立刻动手"的第一步——要具体、可执行、不超过 3 句。';
    }
    if (kind === 'blind') {
      var freq = item.frequency || 2;
      return '上周我反复问了 ' + freq + ' 次关于【' + item.topic + '】的问题（例如：'
        + (item.evidence || '').slice(0, 60)
        + '）。请用最朴素的话重新讲一遍：\n'
        + '1. 关键判别点是什么？\n'
        + '2. 最容易踩的坑有哪些？\n'
        + '3. 给我 1 道能立刻检验自己掌握程度的小题。';
    }
    return '';
  }

  function buildHeadline(report) {
    var meta = report.meta;
    var topicNames = (report.topics || []).map(function (t) { return t.name; });
    var topTopic = topicNames[0] || '日常';

    var parts = [];
    // 高峰日
    if (meta.peakDay && meta.totalRounds > 0) {
      parts.push('这周你在' + meta.peakDay + '聊得最凶（共 ' + meta.totalRounds + ' 轮）');
    }
    // 主导话题
    parts.push(topTopic + '是本周最集中的话题');
    // 最大未完成
    if ((report.unfinished || []).length) {
      var una = report.unfinished[0];
      var sub = una.subject || una.title.replace(/^未完成 · /, '');
      parts.push('在【' + sub + '】上反复纠结、暂时搁置');
    }
    // 盲区
    if ((report.blindSpots || []).length) {
      parts.push('知识盲区集中在【' + report.blindSpots[0].topic + '】一带');
    }
    return parts.join('；') + '。';
  }

  function buildNextWeekTodos(report) {
    var todos = [];
    var idx = 1;
    // 从未完成生成"决策/推进"类待办
    (report.unfinished || []).forEach(function (una) {
      var sub = una.subject || una.title.replace(/^未完成 · /, '');
      todos.push({
        id: 't' + (idx++),
        text: '周一晚前决定要不要继续推进【' + sub + '】，给它一个确定结果',
        done: false,
        source: 'unfinished:' + sub
      });
    });
    // 从盲区生成"专项突破"类待办
    (report.blindSpots || []).slice(0, 3).forEach(function (b) {
      todos.push({
        id: 't' + (idx++),
        text: todoTextForBlind(b.topic),
        done: false,
        source: 'blind:' + b.topic
      });
    });
    // 兜底：至少 3 条
    if (todos.length < 3) {
      todos.push({ id: 't' + (idx++), text: '把本周所有未闭环的计划做一次 20 分钟决策筛选', done: false });
    }
    todos = todos.slice(0, 5);
    return todos;
  }

  /* ===========================================================
   * 七、本地规则引擎主入口
   * =========================================================== */

  function analyzeLocal(rounds, baseReport) {
    // 1) 成果
    var achList = [];
    var achBySubject = {};
    rounds.forEach(function (round) {
      var ach = matchAchievement(round);
      if (!ach) return;
      // 同一个 subject 只保留第一条（最早宣称的那轮）
      if (achBySubject[ach.subject]) return;
      achBySubject[ach.subject] = ach;
      achList.push({ title: ach.title, detail: ach.detail, evidence: ach.evidence });
    });

    // 2) 未完成
    var rawUna = [];
    rounds.forEach(function (round) {
      var u = matchUnfinished(round);
      if (u) rawUna.push(u);
    });
    var unaList = mergeUnfinished(rawUna, achBySubject);

    // 3) 盲区
    var blindList = findBlindSpots(rounds);

    // 4) 装 resumePrompt 并清理内部临时字段
    var publicUna = unaList.map(function (u) {
      return {
        title: u.title,
        reason: u.reason,
        evidence: u.evidence,
        resumePrompt: buildResumePrompt('unfinished', u)
      };
    });
    blindList.forEach(function (b) { b.resumePrompt = buildResumePrompt('blind', b); delete b._allEvidence; });

    // 5) 拼完整 report（基于 parser 给的 baseReport，补上缺失字段）
    var report = {};
    report.meta = baseReport.meta;
    report.headline = baseReport.headline;
    report.topics = baseReport.topics;
    report.dailyActivity = baseReport.dailyActivity;
    report.achievements = achList;
    report.unfinished = publicUna;
    report.blindSpots = blindList;
    report.nextWeekTodos = [];

    report.headline = buildHeadline(report);
    report.nextWeekTodos = buildNextWeekTodos(report);

    report.meta.mode = 'local';
    return report;
  }

  /* ===========================================================
   * 八、BYOK LLM 直连（OpenAI 兼容接口）
   * =========================================================== */

  var LLM_SYSTEM_PROMPT = [
    '你是 AI 对话雷达的深度分析引擎。以下是一名用户本周与 AI 的全部对话轮次。',
    '请分析并严格按照下方 JSON Schema 输出。',
    '',
    'JSON Schema（所有字段必须存在）：',
    '{',
    '  "headline": "一句话本周主题总结，不超过 60 字",',
    '  "achievements": [{ "title": "成果标题", "detail": "细节", "evidence": "周X HH:MM · 原话摘录" }],',
    '"unfinished": [{ "title": "未完成事项标题", "reason": "为何未完成", "evidence": "周X HH:MM · 原话", "resumePrompt": "一段让 AI 直接接着干的 Prompt，开头写「上周我在推进【X】时卡住了没收尾…」" }],',
    '  "blindSpots": [{ "topic": "盲区名", "frequency": 2, "suggestion": "建议", "evidence": "周X HH:MM · 原话", "resumePrompt": "一段让 AI 直接帮你拆盲区的 Prompt" }],',
    '  "nextWeekTodos": [{ "text": "可执行待办", "done": false }]',
    '}',
    '',
    '规则：',
    '- achievements 最多 5 条，只收用户明确宣称"搞定了/提交了/跑通了/完成了"的。',
    '- unfinished 最多 5 条，抓"打算/纠结/要不要/待会弄/还没/以后再说"等信号词，每条 evidence 必须来自原始对话。',
    '- blindSpots 取跨轮次重复提问 >= 2 次的知识域。',
    '- nextWeekTodos 3-5 条，每条具体、可执行，用 10-15 字。',
    '- 所有字符串必须用中文；不要解释，只输出 JSON 对象。',
  ].join('\n');

  function buildRoundsText(rounds, maxChars) {
    maxChars = maxChars || 18000;
    var parts = [];
    var total = 0;
    rounds.forEach(function (r) {
      var prefix = (r.date || '') + ' ' + (r.weekday || '') + ' ' + (r.time || '') + ' ' + (r.platform || '') + ': ';
      var block = prefix + '\n用户: ' + (r.user || '') + '\nAI: ' + (r.ai || '');
      if (total + block.length > maxChars) return;
      parts.push(block);
      total += block.length;
    });
    return parts.join('\n\n');
  }

  function normalizeLlmResponse(llmObj, baseReport) {
    var report = {};
    report.meta = JSON.parse(JSON.stringify(baseReport.meta));
    report.topics = baseReport.topics;
    report.dailyActivity = baseReport.dailyActivity;

    report.headline = String(llmObj.headline || baseReport.headline || '').slice(0, 120);

    function cleanList(arr, fallback) {
      if (!Array.isArray(arr) || !arr.length) return fallback;
      return arr.map(function (it) {
        if (!it || typeof it !== 'object') return null;
        var obj = {};
        for (var k in it) obj[k] = it[k];
        return obj;
      }).filter(Boolean);
    }

    report.achievements = cleanList(llmObj.achievements, []);
    report.unfinished = cleanList(llmObj.unfinished, []);
    report.blindSpots = cleanList(llmObj.blindSpots, []);

    // LLM 可能漏 resumePrompt → 本地兜底
    report.unfinished.forEach(function (u) {
      if (!u.resumePrompt) u.resumePrompt = buildResumePrompt('unfinished', u);
    });
    report.blindSpots.forEach(function (b) {
      if (!b.resumePrompt) b.resumePrompt = buildResumePrompt('blind', b);
    });

    report.nextWeekTodos = cleanList(llmObj.nextWeekTodos, buildNextWeekTodos(report));
    report.nextWeekTodos.forEach(function (t, i) {
      if (!t.id) t.id = 't' + (i + 1);
      if (t.done == null) t.done = false;
    });

    report.meta.mode = 'llm';
    return report;
  }

  function tryParseJson(text) {
    function asObj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : null; }
    try {
      var direct = asObj(JSON.parse(String(text || '').trim()));
      if (direct) return direct;
    } catch (e) { /* fallthrough */ }
    // 兜底：用正则抓第一个 {...}
    var m = String(text || '').match(/\{[\s\S]*\}/);
    if (m) {
      try { return asObj(JSON.parse(m[0])); } catch (e) { return null; }
    }
    return null;
  }

  function analyzeByLLM(rounds, baseReport, cfg) {
    var url = String(cfg.baseUrl || '').replace(/\/$/, '') + '/chat/completions';
    var body = JSON.stringify({
      model: cfg.model,
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: LLM_SYSTEM_PROMPT },
        { role: 'user', content: buildRoundsText(rounds) }
      ]
    });

    var headers = {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + cfg.apiKey
    };

    return fetch(url, { method: 'POST', headers: headers, body: body, signal: AbortSignal.timeout ? AbortSignal.timeout(28000) : undefined })
      .then(function (resp) {
        if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + resp.statusText);
        return resp.json();
      })
      .then(function (data) {
        var content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        var obj = tryParseJson(content);
        if (!obj) throw new Error('LLM 返回内容无法解析为 JSON');
        return normalizeLlmResponse(obj, baseReport);
      });
  }

  /* ===========================================================
   * 九、统一入口 + 持久化
   * =========================================================== */

  function analyze(opts) {
    opts = opts || {};
    var segments = Array.isArray(opts.segments) ? opts.segments : [];
    var llmCfg = opts.llmConfig || null;
    var recentDays = Number(opts.recentDays) || 0;

    // 先 parser.js 做基础切分 + topics/dailyActivity/meta
    var parsed = (global.RadarParser || {}).parseSegments
      ? global.RadarParser.parseSegments(segments, recentDays > 0 ? { recentDays: recentDays } : undefined)
      : { report: { meta: { mode: 'local', dateRange: '', totalRounds: 0, totalChars: 0, activeDays: 0, peakDay: '' }, topics: [], dailyActivity: [], headline: '' }, rounds: [], filteredOutRounds: 0 };

    var rounds = parsed.rounds || [];
    var baseReport = parsed.report;
    var filteredOutRounds = parsed.filteredOutRounds || 0;

    // LLM 优先（若配置启用）
    if (llmCfg && llmCfg.enabled && llmCfg.apiKey && llmCfg.baseUrl && llmCfg.model) {
      return analyzeByLLM(rounds, baseReport, llmCfg)
        .then(function (report) {
          return { report: report, source: 'llm', filteredOutRounds: filteredOutRounds };
        })
        .catch(function (err) {
          // 失败 → 自动回退本地引擎
          var localReport = analyzeLocal(rounds, baseReport);
          localReport.meta.mode = 'local-fallback';
          localReport._llmError = err && err.message ? err.message : String(err);
          return { report: localReport, source: 'local-fallback', error: localReport._llmError, filteredOutRounds: filteredOutRounds };
        });
    }

    // 默认走本地规则引擎
    return Promise.resolve({ report: analyzeLocal(rounds, baseReport), source: 'local', filteredOutRounds: filteredOutRounds });
  }

  /* ---------- localStorage 持久化 ---------- */
  function safeGet(key) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
  }
  function safeSet(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* ignore quota */ }
  }
  function safeDel(key) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } }

  function saveReport(report) { safeSet(LS_REPORT, report); }
  function loadReport() { return safeGet(LS_REPORT); }
  function clearReport() { safeDel(LS_REPORT); }

  function saveTodos(todos) { safeSet(LS_TODOS, todos); }
  function loadTodos() { return safeGet(LS_TODOS); }
  function clearTodos() { safeDel(LS_TODOS); }

  function saveLlmConfig(cfg) { safeSet(LS_CFG, cfg); }
  function loadLlmConfig() {
    var cfg = safeGet(LS_CFG);
    if (!cfg) return { enabled: false, baseUrl: '', apiKey: '', model: '' };
    return cfg;
  }
  function clearLlmConfig() { safeDel(LS_CFG); }

  global.RadarAnalyzer = {
    analyze: analyze,
    // 持久化
    saveReport: saveReport, loadReport: loadReport, clearReport: clearReport,
    saveTodos: saveTodos, loadTodos: loadTodos, clearTodos: clearTodos,
    saveLlmConfig: saveLlmConfig, loadLlmConfig: loadLlmConfig, clearLlmConfig: clearLlmConfig,
    // 词典（供外部扩展 / 调试用）
    _DICT: {
      COMPLETE_VERBS: COMPLETE_VERBS,
      UNFINISHED_SIGNALS: UNFINISHED_SIGNALS,
      SUBJECT_KEYWORDS: SUBJECT_KEYWORDS,
      KNOWLEDGE_DOMAINS: KNOWLEDGE_DOMAINS
    }
  };
})(window);
