/**
 * AI 对话雷达 · 双轨分析引擎 V1.2
 * 输出严格对齐 SPEC.md 第 7 节 JSON Schema，并扩展：
 *   meta / headline / topics / dailyActivity
 *   achievements（已完成）/ unfinished（未闭环）/ abandoned（已放弃）/ keyFocus（核心重点）
 *   blindSpots / nextWeekTodos
 *
 * V1.2 核心升级：
 *  - 成果标题：去"搞定X"模板，用上下文动词短语拼成具体动作 + 对象 + 产出
 *  - 未闭环：人话转述"卡在哪 + 卡了多久"，证据禁用原文片段，按搁置时长倒序
 *  - 明确放弃信号 → abandoned[] 独立板块，从 unfinished 排除
 *  - 核心重点 keyFocus：从 top1 话题 + top1 成果 + top1 未完成提炼，带"为什么重要"
 *  - 盲区 Top 5，每条带真实案例引用（≤30 字用户原话）
 *  - 下周待办 P0/P1 优先级 + 预估耗时（分钟），上限 5 条
 *  - 话题分类由 parser.js 维护（8 类，其他 ≤15%）
 */
(function (global) {
  'use strict';

  var LS_CFG = 'radar.llmConfig.v1';
  var LS_REPORT = 'radar.lastReport.v1';
  var LS_TODOS = 'radar.todos.v1';

  /* ===========================================================
   * 一、本地规则引擎词典（V1.2：双场景 + 明确放弃信号）
   * =========================================================== */

  // 完成态动词：每组只保留"完成态宣称"短语（带了/好/出/完后缀），裸动词置后
  var COMPLETE_VERBS = [
    ['搞定了'],
    ['跑通了', '跑起来了', '能跑了', '已跑通'],
    ['提交上去了', '提交了', '已经提交了', '已提交', '提交成功'],
    ['写完了', '写好了', '定稿了', '定好了'],
    ['发出去了', '发布了', '上线了', '已发布', '已上线'],
    ['弄完了', '做完了', '已经做完了'],
    ['完成了', '已经完成了', '已完成'],
    ['通过了', '通过了答辩', '已通过', '测试通过', '验证通过', '构建成功', '打包成功'],
    ['调通了'],
    ['定下来了', '敲定了', '确定了'],
    ['部署好了', '部署完成了', '部署成功了', '已部署'],
    ['已修复', '修好了', '修复完成', '已解决', '解决了'],
    ['已实现', '实现了', '已添加', '已更新', '已清理', '已优化', '已重构', '已配置'],
    ['已合并', '合并了', '已推送', '推送了']
  ];

  var COMPLETE_EN_RE = /\b(fixed|resolved|implemented|completed|deployed|merged|committed|pushed|verified|all checks passed|tests?\s+pass(?:ed|ing)?|build\s+succeeded|working\s+now)\b/i;
  var ACH_NEGATE_RE = /(还没|尚未|未能|没有|没法|无法|未通过|未完成|失败|not\s+(?:yet\s+)?|didn't\s+|can't\s+|couldn't\s+|failed\s+to\s+)$/i;

  var REQUEST_PATTERNS = [
    /帮我写/, /帮我润色/, /帮我优化/, /帮我精简/, /帮我检查/, /帮我列/,
    /帮我总结/, /帮我改/, /帮我生成/, /帮我做/, /能不能帮我/,
    /求帮/, /帮我出/, /帮我整理/, /帮我起/,
    /帮我画/, /帮我 review/, /帮我 review 一下/
  ];
  var QUESTION_START_PATTERNS = /^(怎么|为什么|什么是|如何|到底|有没有|是不是|能否|哪|哪些|哪个|哪儿|有啥|咋)/;

  // 未完成信号（带权重）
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
    ['待修复', 1.3], ['待处理', 1.2], ['待优化', 1.1], ['待确认', 1.1],
    ['待测试', 1.1], ['待补充', 1.0], ['还没修', 1.3], ['没解决', 1.3],
    ['暂未', 1.1], ['暂时跳过', 1.2], ['先不管', 1.1], ['先留着', 1.0],
    ['回头改', 1.1], ['需要继续', 1.1], ['还要继续', 1.1], ['下一步', 0.8],
    ['阻塞', 1.2], ['fixme', 1.2], ['wip', 1.1], ['still broken', 1.3],
    ['still failing', 1.3], ['blocked', 1.1], ['skipped for now', 1.2],
    ['need to fix', 1.2], ['needs to fix', 1.2], ['not yet', 1.0], ['follow-up', 0.9],
    ['follow up', 0.9], ['remaining', 0.8]
  ];

  // 日常即时决策白名单
  var DAILY_DECISION_PATTERNS = [
    /天气怎么样/, /要不要带伞/, /食堂吃什么/, /今晚吃什么/, /明天吃什么/,
    /喝什么/, /买什么/, /周末看什么电影/, /看什么电影/, /吃啥/,
    /穿什么/, /睡几个小时/, /几点起床/, /晚上吃什么/, /中午吃什么/
  ];

  // V1.2：明确放弃信号 → 进 abandoned[]（从 unfinished 完全排除）
  var ABANDON_SIGNALS = [
    ['算了不搞', 5], ['算了不做', 5], ['算了不', 4], ['放弃了', 4], ['放弃掉了', 5],
    ['不搞了', 5], ['不做了', 4], ['不弄了', 5], ['搁置了', 4], ['放下了', 4],
    ['拉黑', 5], ['算了就这样', 4], ['暂时放弃', 5], ['暂时不搞', 4],
    ['没必要了', 4], ['不值得', 4], ['没意义', 4], ['不想搞了', 5], ['不想做了', 5],
    ['算了就放弃', 5], ['我还是放弃', 5], ['不继续了', 4], ['退赛了', 5], ['退了', 3]
  ];

  // 主题 / 对象词典（V1.2 扩展：覆盖 8 类话题的所有可能对象）
  var SUBJECT_KEYWORDS = [
    ['蓝桥杯', ['蓝桥杯', '蓝桥杯 Python', '蓝桥杯算法']],
    ['挑战杯', ['挑战杯', '挑战杯作品', '挑战杯答辩']],
    ['ACM', ['ACM', '算法竞赛']],
    ['比赛报名', ['报名比赛', '报名蓝桥杯', '报名挑战杯', '要不要报名']],
    ['简历', ['简历', '履历', '求职', '简历优化', '简历要点', '项目经历']],
    ['面试', ['面试', '笔试', '一面', '二面', '三面', 'offer']],
    ['期末', ['期末', '期末前', '考研', '备考', '复习计划']],
    ['错题本', ['错题本', '错题集', '错题整理']],
    ['高数极限', ['高数', '考研数学', '极限', '高数极限']],
    ['中值定理', ['中值定理', '罗尔', '拉格朗日', '辅助函数']],
    ['泰勒展开', ['泰勒展开', '泰勒', '展开阶数']],
    ['数据库范式', ['数据库', '范式', '候选码', 'BCNF', '3NF', '函数依赖', '无损连接']],
    ['实验代码', ['实验代码', '实验报告', '课程实验', '课程设计', '小组作业', '作业']],
    ['小红书', ['小红书', '自媒体', '账号', '简介', '发布笔记', '话题标签', '封面', '起号']],
    ['公众号', ['公众号', '文案', '自媒体']],
    ['社团文案', ['社团', '招新', '通知', '文案', '宣传文案', '社团通知']],
    ['爬虫反爬', ['爬虫', '反爬', 'User-Agent', 'Cookie', '滑块验证码']],
    ['定时任务', ['定时任务', 'crontab', '调度', 'scheduler']],
    ['Next.js 部署', ['Next.js', 'Server Action', 'Vercel 部署', '部署到 Vercel']],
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
    ['Canvas SVG', ['Canvas', 'SVG', 'PNG', '分享卡', '环形图', '柱状图', 'measureText', 'DPI']],
    ['部署 CI', ['部署', 'CI/CD', 'GitHub Actions', 'Docker', '构建失败', '构建成功']],
    ['权限端口', ['PermissionError', '权限', '403', '端口', '8765', 'localhost', 'CORS', '同源', '沙箱']],
    ['正则解析', ['正则', 'regex', 'JSON', 'JSONL', '解析', 'timestamp', '截断', 'UTF-8', 'GBK']],
    ['Canvas 分享卡', ['Canvas', 'SVG', 'PNG', '分享卡', '导出', '渲染', 'measureText', '环形图', '柱状图']]
  ];

  // 盲区：高频重复提问的知识域（V1.2：加真实案例，5 条不重复）
  var KNOWLEDGE_DOMAINS = [
    ['高数极限与泰勒展开', [
      '高数极限', '泰勒展开', 'lim(', '极限题', '展开到',
      '等价无穷小', '洛必达', '高阶', '阶数'
    ]],
    ['中值定理', ['中值定理', '拉格朗日', '罗尔', '辅助函数', 'ξ']],
    ['数据库范式', ['范式', 'BCNF', '3NF', '函数依赖', '候选码', '无损连接', '分解']],
    ['Python / pandas', ['pandas', 'groupby', 'MultiIndex', 'CSV', 'matplotlib', 'savefig', 'UnicodeDecodeError', '乱码']],
    ['简历写作', ['简历', '项目经历', '背景—动作—结果', '量化']],
    ['自媒体选题', ['选题', '简介', '话题标签', '封面图', '点击欲']],
    ['爬虫反爬', ['反爬', 'Cookie', 'User-Agent', '滑块验证码']],
    ['Next.js 部署', ['Next.js', 'Server Action', 'Next.js 15', 'Vercel']],
    ['代码调试', ['报错', 'error', '500 错误', 'stack trace', 'debug', 'debugger', 'exception', 'traceback', 'crash']],
    ['PR / 代码评审', ['PR review', 'pull request review', '代码评审', 'sanitize']],
    ['Git 仓库管理', ['git ', 'commit', 'gitignore', 'merge', 'branch', 'push', 'pycache', 'tracked']],
    ['前端布局 CSS', ['CSS', '溢出', 'overflow', '响应式', '375px', '移动端', 'hidden', 'display', 'flex', '裁切']],
    ['正则与数据解析', ['正则', 'regex', 'JSON', 'JSONL', '解析', 'timestamp', '截断', 'UTF-8', 'GBK']],
    ['权限与端口', ['PermissionError', '权限', '403', '端口', 'localhost', 'CORS', '同源', '沙箱']],
    ['Canvas SVG 绘图', ['Canvas', 'SVG', 'PNG', '导出', '渲染', 'measureText', '环形图', '柱状图', 'DPI']],
    ['测试与验收', ['Playwright', 'E2E', '断言', 'assert', '验收', '回归', '复测', 'console error']],
    ['实习求职面试', ['简历', '面试', '笔试', 'offer', '一面', '二面', '秋招', '春招']]
  ];

  /* ===========================================================
   * 二、辅助函数
   * =========================================================== */
  function pad2(n) { return String(n).padStart(2, '0'); }

  function extractSubject(text) {
    var t = String(text || '').toLowerCase();
    var best = null, bestHits = 0;
    for (var i = 0; i < SUBJECT_KEYWORDS.length; i++) {
      var g = SUBJECT_KEYWORDS[i];
      var hits = 0;
      for (var j = 0; j < g[1].length; j++) {
        if (g[1][j].toLowerCase() && t.indexOf(g[1][j].toLowerCase()) >= 0) hits++;
      }
      if (hits > bestHits) { bestHits = hits; best = g[0]; }
    }
    return best;
  }

  function humanWeekday(round) { return round.weekday || '某日'; }

  function cmpDate(date, time) {
    if (!date) return 0;
    var ymd = date.replace(/-/g, '');
    var t = (time || '00:00').replace(':', '');
    return Number(ymd + t);
  }

  /** 计算搁置时长（天数）：从给定日期到当前周最后一天（周日）的天数差 */
  function daysStuck(unclosedDate, weekRounds) {
    if (!unclosedDate || !weekRounds || !weekRounds.length) return 0;
    var lastRound = weekRounds[weekRounds.length - 1];
    var lastDate = lastRound.date || unclosedDate;
    var d1 = new Date(unclosedDate);
    var d2 = new Date(lastDate);
    var diffMs = Math.abs(d2 - d1);
    return Math.max(0, Math.round(diffMs / (24 * 60 * 60 * 1000)));
  }

  /** 从完成态动词 + 上下文生成具体成果标题（去"搞定X"模板 + 去用户请求尾巴） */
  function buildAchievementTitle(verbBefore, verbAfter, claimText) {
    var subject = extractSubject(verbBefore + verbAfter) || extractSubject(claimText) || '本轮任务';
    var afterFlat = verbAfter.replace(/\s+/g, ' ').trim();
    // V1.2：去掉用户请求尾巴（"帮我写一段" / "帮我润色" / "帮我总结" 这类）
    afterFlat = afterFlat.replace(/，?帮我[写写好润色总结检查列改出生成做画画个画一下写一份写篇写个整理起][^，。？！；]*/g, '')
                         .replace(/^[,，、\s]+/, '');
    var piece = afterFlat.slice(0, 28);
    if (piece.indexOf(subject) >= 0) return piece.replace(/[。？！；,，]$/, '');
    var verbPhrase = afterFlat.split(/[\s,，。？！；]+/)[0];
    if (verbPhrase && verbPhrase.length <= 6) {
      var rest = afterFlat.slice(verbPhrase.length).replace(/^[\s:：]+/, '').slice(0, 20);
      if (rest) return verbPhrase + rest.replace(/[。？！；,，]$/, '');
      return verbPhrase + subject;
    }
    return piece.replace(/[。？！；,，]$/, '') || ('完成了 ' + subject);
  }

  /** 从 unclosed 轮次 + 放弃信号生成 abandoned 标题（人话） */
  function buildAbandonedTitle(subject, signal) {
    var s = signal || '';
    if (/退赛|退了/.test(s)) return '放弃参与' + subject;
    if (/算了|不想|不搞|不做|搁置|放下/.test(s)) return '搁置了' + subject;
    if (/不值得|没必要|没意义/.test(s)) return '认为' + subject + '投入产出不成正比';
    return '放弃推进' + subject;
  }

  /** 生成 unclosed 人话 reason（卡在哪 + 卡了多久，无原文） */
  function buildUnclosedReason(signals, subject, days) {
    var s = signals.slice().sort(function (a, b) { return b[1] - a[1]; });
    var topSignal = s[0] ? s[0][0] : '相关计划';
    var where = '';
    if (/纠结|犹豫|要不要/.test(topSignal)) where = '在是否推进的决策上';
    else if (/待修|待处理|卡着|卡壳|阻塞/.test(topSignal)) where = '在技术实现阶段被卡住';
    else if (/待办|TODO|还没|没来得及/.test(topSignal)) where = '因为其他优先级更高的事被推迟';
    else where = '在推进过程中';

    var timeStr = days > 0 ? '已搁置 ' + days + ' 天' : '本周内';
    return where + '，' + timeStr + '，「' + subject + '」仍未闭环。';
  }

  /** 从用户消息片段生成盲区真实案例（≤30 字） */
  function buildBlindCase(userSnippet) {
    var flat = String(userSnippet || '').replace(/\s+/g, ' ').trim();
    // 去掉首尾标点
    flat = flat.replace(/^[。？！？!?；;]+/, '').replace(/[。？！？!?；;]+$/, '');
    if (flat.length > 30) flat = flat.slice(0, 30) + '…';
    return flat;
  }

  /* ===========================================================
   * V1.4 精准证据层
   *  - cleanUserIntent：只保留用户真实意图，剥系统/工具/JSON/噪声
   *  - extractArtifacts：真实文件 / commit / 命令 / 报错
   *  - extractTechTrace：工具、Bug（含状态与修复证据）、项目模块
   *  - extractAchievementItems / extractUnfinishedItems：
   *      同轮 AI 闭环判定，成果必须有完成态+产物/验证，
   *      未闭环必须带 Agent 标识、原话上下文、当前状态、下一步
   *  - findBlindSpotsV2：盲区只来自真实用户提问/报错，按轮去重
   * =========================================================== */

  function v14Flat(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function v14Clip(s, n) { s = v14Flat(s); return s.length > n ? s.slice(0, n) + '…' : s; }
  function v14Unescape(s) {
    return String(s == null ? '' : s)
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ');
  }
  function v14MaxDate(rounds) {
    var max = '';
    (rounds || []).forEach(function (r) { if (r && r.date && String(r.date) > max) max = r.date; });
    return max;
  }

  var V14_FILE_RE = /([A-Za-z0-9_./-]+\.(?:js|jsx|ts|tsx|py|html?|css|json|jsonl|md|sh|sql|vue|ya?ml|docx|pdf|zip|mov|mp4|png|jpe?g|gif|svg))/g;
  var V14_HASH_RE = /\b(?:commit\s*[:：]?\s*)?([0-9a-f]{7,40})\b/gi;
  var V14_CMD_RE = /((?:node|python3?|npm|npx|git|wrangler|pip3?|brew|curl|ffmpeg|bash|zsh|docker|pytest)\s+[A-Za-z0-9_./-][^\n`"'，。；;]{0,70})/g;
  var V14_ERR_RE = /((?:[A-Za-z_][A-Za-z0-9_]*(?:Error|Exception|Warning)|Traceback \(most recent call last\))[^\n]{0,100}|HTTP\/?\d?(?:\.\d)?"?\s+[45]\d{2}[^\n]{0,60}|\b(?:403|404|500|502|ECONNREFUSED|ECONNRESET|ERR_[A-Z_]+|exit code \d+|Permission denied|Module not found|command not found|UnicodeDecodeError|PermissionError|LookupError)\b[^\n]{0,80})/g;

  // 规格/元话语：用户在给 AI 提需求或 AI 在复述规则，不能当成"已发生的成果/盲区提问"
  var V14_SPEC_RE = /(?:禁止|严格按照|请按.{0,16}(?:规范|结构|格式)|本阶段(?:请)?|SPEC\.md|JSON\s*结构|json schema|字段(?:必须|如下|说明|定义)|正则(?:规则)?|词典|聚类|证据锚点|续聊启动词|双轨|示例数据|sampleData|系统提示词|SYSTEM_PROMPT|输出严格遵循|按照下方|验收(?:标准|清单)|再次确认|零外部\s*(?:CDN|请求|外网)|全站(?:零|无)|断网(?:双击|打开|可用|验证)|硬刷新|Cmd\+Shift|控制台(?:零|无)?报错|Node 全量断言|真实浏览器实测|一键回退|友好提示|若[^。\n]{0,32}(?:请求|解析|加载|校验)?(?:失败|报错|异常)[^。\n]{0,40}(?:自动(?:给出|提示|回退|降级)|一键|回退到|兜底))/i;
  function v14IsSpec(s) {
    s = String(s || '');
    return V14_SPEC_RE.test(s)
      && !/(?:已(?:提交|修复|完成|通过|部署|生成|新建|修改|实现)|commit\s*[0-9a-f]{7}|验证通过|实测|exit code 0)/i.test(s);
  }
  // 工作计划/验收条目句（编号任务、要求完善/兜底），不是已发生的 Bug 报告
  function v14IsPlanRequirement(s) {
    s = String(s || '');
    if (/^\s*(?:\d+[.、)]|[一二三四五六七八九十]+[、.])\s*(?:先|通读|启动|完整|排查|给我|完善|补充|实现|优化|输出|按照|确保|开发|生成|做一|梳理)/.test(s)) return true;
    return /(?:完善项目现有|补充必要的(?:错误处理|数据校验|格式标准化)|全面优化[^。]{0,24}(?:采集|报告|逻辑)|完整准确的数据采集|结构化专业报告|呈现要求|逻辑清晰、可读性强|极端输入兜底|不崩溃、不撑破|按 P0\/P1 排好优先级)/.test(s);
  }
  // 虽是用户原话但属于"要求 AI 总结经验"而非故障本身（仅用于 Bug 轨迹过滤，不能误杀整个迭代需求轮）
  function v14IsMetaReviewClause(s) {
    return /(?:总结前两期的错误与经验|总结.{0,8}错误与经验|错误与经验吧)/.test(String(s || ''));
  }
  function v14IsLargeSpec(u) {
    u = String(u || '');
    if (u.length <= 280) return false;
    var numbered = /(?:\n\s*\d+[.、)]|^\s*\d+[.、)])/m.test(u);
    var meta = /(?:SPEC\.md|本阶段|请完成以下|具体要求|要求如下|以下内容|JSON\s*结构|json schema|字段(?:必须|如下|说明|定义)|系统提示词|SYSTEM_PROMPT|验收标准|严格按照)/i.test(u);
    if (!numbered && !meta) return false;
    // 仅当整段以真实故障/反馈为主、且规格元话语很弱时才豁免（防止长 SPEC 里偶然出现"还是"而漏过）
    var strongSpec = /(?:SPEC\.md|本阶段|请完成以下|JSON\s*结构|json schema|系统提示词|验收标准|严格按照)/i.test(u)
      || (numbered && /(?:字段|正则|词典|聚类|schema|接口|模块|分析引擎|渲染|CSS|按钮)/i.test(u));
    if (strongSpec) return true;
    var realFail = /(?:打不开|用不了|报错|崩溃|异常|并没有|只有一个|未解决|没解决|仍然[^，。\n]{0,10}(?:失败|报错|不行|打不开))/.test(u);
    return !realFail;
  }

  // V1.4 故障标题清洗：把口语化问题句归一为可追溯的具体对象
  function v14IssueTitle(intent) {
    var s = String(intent || '');
    if (/(?:谷歌|google|chrome)[\s\S]{0,14}(?:打不开|用不了|无法访问|访问不了)/i.test(s)) return 'Google/Chrome 无法访问（代理或浏览器配置待排查）';
    if (/(?:浏览器|游览器)[\s\S]{0,12}(?:打不开|卡死|卡住|没反应|空白|渲染)/.test(s)) return '内置浏览器页面打不开/渲染卡死（抖音等页面超时）';
    if (/vpn|代理|fclash|shadowrocket|tun/i.test(s) && /(?:打不开|用不了|不稳定|连不上|无法访问)/.test(s)) return '代理/VPN 开启后仍无法访问 Google 等境外服务';
    if (/(?:图片|截图|终端|运行界面)[\s\S]{0,18}(?:假|真实)|(?:都是|是)假的/.test(s) && /(?:真实|实际|终端|运行)/.test(s)) return '要求提供真实运行终端截图以验证结果（质疑素材真实性）';
    if (/圣诞树|粒子/.test(s) && /(?:不美观|不好看|唯美|炫酷|特效|开场(?:粒子)?动画|拍立得|差距(?:这么)?大|学习(?:别人|抖音)|对齐方案)/.test(s)) return '圣诞树视觉效果重做：唯美粒子特效 + 开场粒子动画 + 拍立得照片墙（先调研抖音案例再对齐方案）';
    var m = s.match(/([A-Za-z0-9_./-]+\.(?:mov|mp4|docx?|xlsx?|zip|js|py|html?|json|md))/i);
    if (m) return m[1] + ' 相关问题';
    return '';
  }

  /** 只保留用户真实意图；WorkBuddy 整段 JSON 事件也能挖出 text */
  function cleanUserIntent(raw) {
    var s = String(raw == null ? '' : raw);
    var t = s.replace(/^\s+/, '');

    // WorkBuddy / 通用：整段是 message JSON
    if (t.charAt(0) === '{' && /"(?:role|type)"\s*:\s*"(?:user|message)"/.test(t)) {
      var texts = [];
      try {
        var o = JSON.parse(t);
        (function walk(x) {
          if (!x || typeof x !== 'object') return;
          if (typeof x.text === 'string' && x.text.trim()) texts.push(x.text);
          if (typeof x.content === 'string' && x.content.trim()) texts.push(x.content);
          if (Array.isArray(x)) { x.forEach(walk); return; }
          Object.keys(x).forEach(function (k) { if (k !== 'content' && k !== 'text') walk(x[k]); });
        })(o);
        if (texts.length) s = texts.join('\n');
      } catch (e) {
        var m = t.match(/"text"\s*:\s*"((?:[^"\\]|\\.)*)"/);
        if (m) { try { s = JSON.parse('"' + m[1] + '"'); } catch (e2) { s = m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"'); } }
      }
    }

    s = v14Unescape(s);
    // 整块剥离系统/工具/引用噪声
    s = s.replace(/<system-reminder\b[\s\S]*?<\/system-reminder>/gi, ' ');
    s = s.replace(/<task-notification\b[\s\S]*?<\/task-notification>/gi, ' ');
    s = s.replace(/<message_quote\b[\s\S]*?<\/message_quote>/gi, ' ');
    s = s.replace(/<user_info>[\s\S]*?<\/user_info>/gi, ' ');
    s = s.replace(/<user-context\b[\s\S]*?<\/user-context>/gi, ' ');
    s = s.replace(/<additional-data>[\s\S]*?<\/additional-data>/gi, ' ');
    s = s.replace(/<current_time>[\s\S]*?<\/current_time>/gi, ' ');
    s = s.replace(/<workspace_folder>[\s\S]*?<\/workspace_folder>/gi, ' ');
    s = s.replace(/<environment_context\b[\s\S]*?<\/environment_context>/gi, ' ');
    s = s.replace(/<\/?user_query>/gi, '');
    s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
    s = s.replace(/<[^>]{1,40}>/g, ' ');

    // @image / @文件 引用 → 保留文件名作为范围信号
    s = s.replace(/@image#\d+:[^\s，。]+/gi, ' ');
    s = s.replace(/@"([^"]+)"/g, function (_m, p) { return ' 文件「' + String(p).split('/').pop() + '」 '; });
    s = s.replace(/@(\/[^\s，。；;]+)/g, function (_m, p) { return ' 文件「' + String(p).split('/').pop() + '」 '; });
    // URL 去掉（域名信息由 techTrace 另行统计）
    s = s.replace(/https?:\/\/[^\s，。；;）)】\]]+/g, ' ');
    // 斜杠命令：/compact 等直接删；/grill-me 保留其后的真实反馈
    s = s.replace(/(?:^|\s)\/(?:compact|clear|new|reset|help|model|init|review)\b[^\n]*/gi, ' ');
    s = s.replace(/(?:^|\s)\/[a-z][a-z0-9-]*\b/gi, ' ');

    s = s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n');
    return s.trim();
  }

  function v14Sentences(intent) {
    return String(intent || '').split(/\n+|[。！!？?；;]+/)
      .map(function (x) { return v14Flat(x); })
      .filter(function (x) { return x && x.length >= 5; });
  }

  function v14UniquePush(arr, val, keyFn, cap) {
    if (!val) return;
    var k = keyFn ? keyFn(val) : val;
    for (var i = 0; i < arr.length; i++) { if ((keyFn ? keyFn(arr[i]) : arr[i]) === k) return; }
    if (arr.length < (cap || 999)) arr.push(val);
  }

  /** 从文本抽取真实产物证据 */
  function extractArtifacts(text) {
    var s = String(text || '');
    var out = { files: [], commits: [], commands: [], errors: [] };
    var m;
    V14_FILE_RE.lastIndex = 0;
    while ((m = V14_FILE_RE.exec(s))) {
      var f = m[1];
      if (/^(?:https?|www)$/i.test(f)) continue;
      v14UniquePush(out.files, f, function (x) { return x.toLowerCase(); }, 24);
    }
    V14_HASH_RE.lastIndex = 0;
    while ((m = V14_HASH_RE.exec(s))) {
      var h = m[1];
      // 过滤明显不是 commit 的长 UUID 片段之外的短常见词（7 位以上十六进制才收）
      if (h && h.length >= 7 && /[0-9]/.test(h) && /[a-f]/i.test(h)) {
        v14UniquePush(out.commits, h.slice(0, 12), function (x) { return x; }, 8);
      }
    }
    V14_CMD_RE.lastIndex = 0;
    while ((m = V14_CMD_RE.exec(s))) {
      v14UniquePush(out.commands, v14Clip(m[1], 70), function (x) { return x.slice(0, 24); }, 10);
    }
    V14_ERR_RE.lastIndex = 0;
    while ((m = V14_ERR_RE.exec(s))) {
      v14UniquePush(out.errors, v14Clip(m[1], 100), function (x) { return x.slice(0, 40); }, 10);
    }
    return out;
  }

  var PROJECT_RULES = [
    { key: 'ai-chat-radar', name: 'AI 对话雷达（本机 Agent 周报）', re: /ai-chat-radar|ui_redesign_prompt|anti-?ai-?slop|radar\.lastReport|agent-scan-export|分享卡|周刊|复盘报告/i },
    { key: 'xmas-tree', name: '粒子圣诞树网页（Cloudflare 部署）', re: /luxury-particle-christmas-tree|starlight-noel-ultimate|starlight-christmas|christmas-tree|圣诞树|xmas/i },
    { key: 'areno', name: 'AReno 巴什取石子强化学习实验', re: /areno|巴什取石子|gspo/i },
    { key: 'linux-course', name: 'Linux 网络编程课程设计', re: /linux\s*网络编程|网络编程课程设计/i },
    { key: 'wuxishui-video', name: '「无水溪」AI 短视频提示词与剪辑', re: /无水溪|dji_export|穿瀑布|视频提示词|douyin\.com/i },
    { key: 'v5a-pet', name: 'v5a-pet 桌宠（Codex）', re: /v5a-pet|work-pets|create-pet/i },
    { key: 'localsend', name: 'LocalSend 局域网传输工具', re: /localsend/i },
    { key: 'agent-migration', name: '多 Agent 配置 / MCP / Skills 迁移', re: /migrated-settings|mcp\s*servers?,?\s*skills|按上述方案全部迁移|插件目录创建|官方\s*\d+\s*个\s*skill/i },
    { key: 'network-vpn', name: '本机网络与代理环境（VPN/TUN/Chrome）', re: /fclash|shadowrocket|\bclash\b|vpn|代理节点|tun\s*模式|127\.0\.0\.1:7890/i }
  ];

  var MODULE_LABELS = {
    'analyzer.js': '分析引擎 analyzer', 'parser.js': '解析器 parser', 'app.js': '主交互 app',
    'charts.js': '图表 charts', 'sharecard.js': '分享卡 sharecard', 'scan_agents.py': '本地扫描脚本 scan_agents',
    'index.html': '报告页结构 index.html', 'style.css': '周刊样式 style.css',
    'sampleData.js': '示例数据 sampleData', 'engine.js': '圣诞树渲染引擎 engine',
    'presets.js': '粒子预设 presets', 'shaders.js': '着色器 shaders', 'ui.js': '交互 ui',
    '_worker.js': 'Cloudflare Worker 接口', 'build_singlefile.py': '单文件打包脚本'
  };

  function inferProject(text) {
    var s = String(text || '');
    for (var i = 0; i < PROJECT_RULES.length; i++) {
      if (PROJECT_RULES[i].re.test(s)) return PROJECT_RULES[i];
    }
    return null;
  }
  function inferModule(text) {
    var s = String(text || '');
    var m = V14_FILE_RE.exec(s);
    V14_FILE_RE.lastIndex = 0;
    if (!m) return '';
    var base = m[1].split('/').pop();
    return MODULE_LABELS[base] || base;
  }

  var TOOL_RULES = [
    { name: 'TRAE', re: /\btrae(?:\s*cn)?\b/i },
    { name: 'Antigravity', re: /antigravity|反重力/i },
    { name: 'WorkBuddy', re: /workbuddy/i },
    { name: 'Codex', re: /\bcodex\b/i },
    { name: 'Gemini', re: /gemini/i },
    { name: 'Claude Code', re: /claude code|\.claude/i },
    { name: 'Cursor', re: /\bcursor\b/i },
    { name: 'GitHub / Git', re: /github|\bgit\s+(?:commit|push|clone|merge|pull)\b|\bcommit\b/i },
    { name: 'Cloudflare Pages/KV', re: /cloudflare|workers?\s*kv|wrangler|pages\.dev/i },
    { name: 'Node.js', re: /node\.js|\bnode\s|npm\b|npx\b/i },
    { name: 'Python', re: /python3?|\.venv|\bpip3?\b/i },
    { name: 'Playwright', re: /playwright|e2e\.spec/i },
    { name: 'Chrome', re: /google chrome|chrome|谷歌浏览器/i },
    { name: 'Shadowrocket', re: /shadowrocket/i },
    { name: 'Fclash/Clash', re: /fclash|\bclash\b/i },
    { name: 'Obsidian', re: /obsidian/i },
    { name: 'LocalSend', re: /localsend/i },
    { name: 'Three.js', re: /three\.js/i },
    { name: 'SQLite/vscdb', re: /sqlite|vscdb/i },
    { name: 'ffmpeg', re: /ffmpeg/i },
    { name: 'Muse', re: /\bmuse\b/i },
    { name: 'Veo', re: /\bveo\b/i }
  ];

  /** 技术轨迹：工具使用频次、具体 Bug（现象/报错/状态/修复）、项目与模块 */
  function extractTechTrace(rounds) {
    var toolMap = {}, projMap = {}, bugMap = {};

    function addBug(rec) {
      var key = rec.kind === 'machine' ? ('e:' + rec.message.slice(0, 48)) : ('u:' + rec.message.replace(/[\s，。？！,.!?、的了吗呢吧]+/g, '').slice(0, 24));
      if (bugMap[key]) {
        var b = bugMap[key];
        b.count++;
        if (rec.platform && b.platforms.indexOf(rec.platform) < 0) b.platforms.push(rec.platform);
        if (rec.fix && !b.fix) b.fix = rec.fix;
        if (rec.status && b.status === '未知') b.status = rec.status;
        return;
      }
      rec.key = key;
      rec.platforms = rec.platform ? [rec.platform] : [];
      bugMap[key] = rec;
    }

    // 预扫：每个项目最后一次"已闭环/已充分解答"的时间，用于抑制跨轮已解决的用户报错
    var closedProject = {};
    (rounds || []).forEach(function (r) {
      var ci = closureInfo(String(r.ai || ''));
      if (ci.closed || ci.answered) {
        var p = inferProject(cleanUserIntent(r.user) + '\n' + String(r.ai || '').slice(0, 800));
        if (p) {
          var dt = cmpDate(r.date || '', r.time || '');
          if (!closedProject[p.key] || dt > closedProject[p.key]) closedProject[p.key] = dt;
        }
      }
    });

    (rounds || []).forEach(function (r) {
      var user = cleanUserIntent(r.user);
      var ai = String(r.ai || '');
      var all = user + '\n' + ai;
      var anchor = { date: r.date || '', weekday: r.weekday || '', time: r.time || '', platform: r.platform || '未知' };

      // 工具
      TOOL_RULES.forEach(function (rule) {
        if (rule.re.test(all)) {
          if (!toolMap[rule.name]) toolMap[rule.name] = { name: rule.name, count: 0, platforms: [] };
          toolMap[rule.name].count++;
          if (r.platform && toolMap[rule.name].platforms.indexOf(r.platform) < 0) toolMap[rule.name].platforms.push(r.platform);
        }
      });

      // 项目与模块
      var proj = inferProject(all);
      if (proj) {
        if (!projMap[proj.key]) projMap[proj.key] = { key: proj.key, name: proj.name, count: 0, platforms: [], modules: [], files: [], commits: [] };
        var pp = projMap[proj.key];
        pp.count++;
        if (r.platform && pp.platforms.indexOf(r.platform) < 0) pp.platforms.push(r.platform);
        var art = extractArtifacts(all);
        art.files.forEach(function (f) {
          var base = f.split('/').pop();
          var label = MODULE_LABELS[base] || base;
          if (label && pp.modules.indexOf(label) < 0 && pp.modules.length < 8) pp.modules.push(label);
          v14UniquePush(pp.files, f, function (x) { return x.toLowerCase(); }, 10);
        });
        art.commits.forEach(function (h) { v14UniquePush(pp.commits, h, function (x) { return x; }, 5); });
      }

      // Bug 来源 1：用户真实问题/报错句（知识原理提问、纯主观吐槽、计划/验收条目不算 Bug）
      v14Sentences(user).forEach(function (sent) {
        if (v14IsSpec(sent) || v14IsPlanRequirement(sent) || v14IsMetaReviewClause(sent)) return;
        V14_ERR_RE.lastIndex = 0;
        var hasErrSig = V14_ERR_RE.test(sent); V14_ERR_RE.lastIndex = 0;
        var isIssue = (v14HasFailure(v14StripResourceClause(sent)) && !v14IsSoftComplaint(sent)) || hasErrSig;
        if (!isIssue) return;
        // 知识/原理类提问且 AI 已给出充实解答 → 归高频盲区，不进 Bug 轨迹
        if (v14IsKnowledgeQ(sent, ai) && !hasErrSig) return;
        var scopeProj = inferProject(all);
        var fixInfo = closureInfo(ai);
        // 跨轮闭环：该项目在更晚轮次已有完成/充分解答，且本句不是持续失败追问 → 不再记为未闭环 Bug
        var persistentBug = /(?:还是|仍然|依然|并没有|只有一个|没解决|未解决)/.test(sent);
        if (!fixInfo.closed && !fixInfo.answered && !persistentBug && scopeProj
          && closedProject[scopeProj.key] && closedProject[scopeProj.key] >= cmpDate(anchor.date, anchor.time)) return;
        var bugStatus = fixInfo.strong ? 'AI 已验证修复'
          : (fixInfo.closed ? 'AI 称已修复/解释，建议复测'
            : (fixInfo.answered ? 'AI 已解释/给出方案，建议复测' : '未在对话中闭环'));
        addBug({
          message: v14Clip(sent, 96),
          kind: 'user-report',
          count: 1,
          platform: r.platform || '未知',
          date: anchor.date, weekday: anchor.weekday, time: anchor.time,
          scope: { project: scopeProj ? scopeProj.name : '', module: inferModule(all) },
          status: bugStatus,
          fix: fixInfo.claim ? v14Clip(fixInfo.claim, 90) : ''
        });
      });

      // Bug 来源 2：机器报错签名（去源码/规则行）
      var em;
      V14_ERR_RE.lastIndex = 0;
      while ((em = V14_ERR_RE.exec(ai))) {
        var sig = v14Clip(em[1], 100);
        var lineCtx = ai.slice(Math.max(0, em.index - 60), em.index + sig.length + 20);
        if (/(?:V14_ERR_RE|function\s|\.replace\(|new RegExp|报错词典|错误码表)/.test(lineCtx)) continue;
        var scopeProj2 = inferProject(all);
        var fixInfo2 = closureInfo(ai);
        addBug({
          message: sig,
          kind: 'machine',
          count: 1,
          platform: r.platform || '未知',
          date: anchor.date, weekday: anchor.weekday, time: anchor.time,
          scope: { project: scopeProj2 ? scopeProj2.name : '', module: inferModule(lineCtx) },
          status: fixInfo2.strong ? 'AI 已验证修复' : (/(已修复|已解决|修复完成|resolved|fixed)/i.test(lineCtx) ? '已修复' : '出现于对话/交接文档'),
          fix: fixInfo2.claim ? v14Clip(fixInfo2.claim, 90) : ''
        });
      }
    });

    // Agent/平台名已在 meta.agentDistribution 统计，不混入"具体工具"榜
    var AGENT_AS_TOOL = { 'Gemini': 1, 'Antigravity': 1, 'TRAE': 1, 'TRAE CN': 1, 'Codex': 1, 'WorkBuddy': 1, 'Claude Code': 1, 'ChatGPT': 1, 'DeepSeek': 1, '豆包': 1, 'Kimi': 1 };
    var tools = Object.keys(toolMap).map(function (k) { return toolMap[k]; })
      .filter(function (t) { return !AGENT_AS_TOOL[t.name]; })
      .sort(function (a, b) { return b.count - a.count; }).slice(0, 16);
    var projects = Object.keys(projMap).map(function (k) { return projMap[k]; }).sort(function (a, b) { return b.count - a.count; }).slice(0, 9);
    var bugs = Object.keys(bugMap).map(function (k) { return bugMap[k]; }).sort(function (a, b) {
      var rank = { '未在对话中闭环': 0, 'AI 称已修复/解释，建议复测': 1, 'AI 已验证修复': 2, '已修复': 2, '出现于对话/交接文档': 3, '未知': 4 };
      var ra = Object.prototype.hasOwnProperty.call(rank, a.status) ? rank[a.status] : 9;
      var rb = Object.prototype.hasOwnProperty.call(rank, b.status) ? rank[b.status] : 9;
      if (ra !== rb) return ra - rb;
      return b.count - a.count;
    }).slice(0, 12);

    return { tools: tools, projects: projects, bugs: bugs };
  }

  /** 同轮 AI 闭环判定：返回是否有完成态表述与可追溯结果句 */
  function closureInfo(aiText) {
    var ai = String(aiText || '');
    if (!ai) return { closed: false, strong: false, claim: '', answered: false };
    var CLOSED_RE = /(已(?:经)?(?:修复|解决|完成|实现|部署|提交|推送|创建|建好|迁移|合并|整理|生成|写好|做完|跑通|通过|上线|成功|保存|上传|发布|重构|优化|添加|接入|绑定|查到|确认|推送到|转换成?)|修复(?:完成|好了)?|部署(?:成功|完成)|上传完成|推送完成|提交完成|转换成功|写入完成|校验通过|检查通过|测试通过|验证通过|全部通过|门禁通过|success(?:fully)?|succeeded|fixed|resolved|completed|deployed|committed|pushed|merged)/i;
    var closed = CLOSED_RE.test(ai);
    var strong = closed && /(?:验证|实测|复测|测试|断言|通过|HTTP\s*\d{3}|success|succeeded|截图|浏览器|production|exit code 0|工作区干净|键\s*[A-Za-z]{2,}:|https:\/\/[^\s）)]+)/i.test(ai);
    // 解释性闭环：AI 给出了具体原因/操作路径且回复充实（用于"只有一个显示"这类误解已解答）
    var answered = !closed && v14Flat(ai).length >= 160
      && /(?:原因(?:是|很简单|如下)|这是因为|之所以|直接点击|点(?:进|击)[^。\n]{0,20}就能|就能看到|已经帮你(?:查|看|确认|核对)|我刚刚帮你|解决办法|步骤如下|你可以(?:直接|按照)|下面按你的机器|工作流程|正确的做法是|答案是)/.test(ai);
    var claim = '';
    if (closed) {
      var lines = ai.split(/\n+|。/).map(v14Flat).filter(function (l) {
        return l && l.length >= 8 && l.length <= 220 && CLOSED_RE.test(l);
      });
      // 优先含产物/链接/验证的一句
      lines.sort(function (a, b) {
        var sa = /(?:https?:\/\/|`|\.js|\.py|\.html|commit|[0-9a-f]{7}|KV|验证|实测|通过|成功)/i.test(a) ? 0 : 1;
        var sb = /(?:https?:\/\/|`|\.js|\.py|\.html|commit|[0-9a-f]{7}|KV|验证|实测|通过|成功)/i.test(b) ? 0 : 1;
        return sa - sb;
      });
      claim = lines[0] || '';
    }
    return { closed: closed, strong: strong, claim: claim, answered: answered };
  }

  // V1.4 共享：真实故障信号（知识问答中的"为什么不"不算故障）
  var V14_FAILURE_RE = /(打不开|用不了|没法用|无法(?:访问|打开|连接|同步|上传|生成|安装|启动)|失败|报错|错误|异常|崩溃|闪退|卡住|卡壳|超时|不显示|没了|丢失|没有照片|并没有|不同步|不一致|只显示一个|没有同步|不对|太假|仍(?:然|旧)?(?:打不开|不行|失败|报错|没|无法)|还是(?:打不开|不行|失败|报错|没|不能|只有)|未解决|没解决|permission denied|traceback|exception|exit code \d+)/i;
  function v14HasFailure(text) { return V14_FAILURE_RE.test(String(text || '')); }
  // 视觉/创意类主观吐槽（不是硬故障，不产生 P0 Bug / 机器报错）
  var V14_SOFT_RE = /(太假|好假|假假|很假|不够(?:好看|新潮|年轻|有新意|炫酷|大气|美观|高级|自然|真实)|老气|不好看|有点丑|太丑|有点慢|太慢|差距(?:太)?大|不够吸引|不够震撼|不够科技|不够精致)/;
  function v14IsSoftComplaint(text) {
    var s = String(text || '');
    return V14_SOFT_RE.test(s) && !/(报错|错误|异常|崩溃|打不开|失败|超时|不显示|丢失)/.test(s);
  }
  // 资源/额度不可用短语（"阿里云额度用完用不了"不是产品 Bug）
  function v14StripResourceClause(intent) {
    return String(intent || '').replace(/[^，。；\n]*((?:免费)?(?:额度|热度|余额|服务器|gpu|GPU)[^，。；\n]{0,14}用完|用完(?:免费)?(?:额度|热度|余额)[^，。；\n]{0,12}|余额不足|欠费)[^，。；\n]*/g, '');
  }
  // 知识/原理类提问且 AI 已给出充实解答 → 属于盲区素材，不进未闭环
  function v14IsKnowledgeQ(intent, ai) {
    var q = /[?？]|为什么|为啥|是什么|什么是|区别|原理|机制|怎么(?:回事|理解|算|形成)|如何理解|本质|干什么用|有什么用/.test(String(intent || ''));
    if (!q) return false;
    var know = /(?:题|公式|定理|极限|导数|积分|展开|等价无穷小|泰勒|梯度|batch|step|GSPO|GRPO|MoE|Cot|参数|反向传播|学习率|优化器|算法|机制|原理|概念|范式|数据库|SQL|正则|token|噪声|策略|奖励|模型|项目是干什么)/i.test(String(intent || ''));
    if (!know) return false;
    return v14Flat(ai).length >= 60;
  }

  // 编码/创作工作流模板：仅用于给已识别事项补具体标题、项目与下一步（不强行造事项）
  var STREAM_RULES = [
    { key: 'xmas-photo-share', project: '粒子圣诞树网页（Cloudflare 部署）', priority: 'P0',
      re: /(?:分享链接|手机|跨设备|别的设备|别人).{0,36}(?:照片|图片|头像|背景).{0,20}(?:没|丢|不显示|消失|加载|拿不到)|(?:上传|添加|选择).{0,14}(?:照片|图片).{0,24}(?:没|消失|丢失|并没有)|树上并没有照片/,
      title: '圣诞树分享链接在手机/跨设备上照片丢失',
      next: '确认照片已上传 Cloudflare KV/R2（而非只存浏览器本地），分享页按 ?s= 链接 id 读取；用手机无痕窗口打开线上链接复测照片、头像与自定义背景。' },
    { key: 'xmas-kv-links', project: '粒子圣诞树网页（Cloudflare 部署）', priority: 'P1',
      re: /(?:两个|多个|不同的人).{0,24}(?:链接|专属)|只有一个显示|workers?\s*kv|KV\s*(?:在哪|键|面板|命名空间)|专属链接/,
      title: 'Cloudflare KV 多专属链接的查看与数据隔离',
      next: '在 Cloudflare 控制台进入 KV 命名空间（如 starlight-christmas-shares）查看 share:<id> 键；用 `wrangler kv:key list --namespace-id <ID>` 核对每个收件人链接独立保存，并验证 ?s=<id> 只读取对应键。' },
    { key: 'xmas-merge', project: '粒子圣诞树网页（Cloudflare 部署）', priority: 'P1',
      re: /两个项目合并|合并成.{0,8}(?:一个|同一)|两份代码|还是用了两份|上次的版本|删掉吧|删除那两个旧目录/,
      title: '圣诞树多版本合并后的旧目录清理',
      next: '确认 starlight-noel-ultimate 为唯一版本后，停掉旧本地服务（如 8791），删除 aura-noel-christmas-tree、luxury-particle-christmas-tree 等旧目录，重新构建单文件并部署。' },
    { key: 'radar-scan-coverage', project: 'AI 对话雷达（本机 Agent 周报）', priority: 'P0',
      re: /没扫到|扫不到|没有扫描到|全部\s*agent|所有(?:别的|其他|好多)?\s*ai|豆包|\bmuse\b|手动选目录|并不是一键|扫描的完整|扫描完整性|好多别的/,
      title: '补全本机全部 AI Agent 目录的一键扫描覆盖',
      next: '在 scan_agents.py 的 AGENT_DIR_CANDIDATES / AGENT_PATH_PATTERNS 补入豆包、Muse 等真实数据目录；先用只读的近 7 天文件计数干跑核对，再实扫确认每个平台都能解析出 platform 与轮次。' },
    { key: 'radar-report-quality', project: 'AI 对话雷达（本机 Agent 周报）', priority: 'P1',
      re: /报告(?:设计|框架|结构|数据|回显)|复盘报告|核心重点|未闭环|高频盲区|幻觉|可追溯/,
      title: '复盘报告的数据精准化与可追溯改造',
      next: '按「真实用户意图 + 产物证据 + 同轮闭环判定」校验报告：每条结论可回溯到时间、Agent 与原话/产物，删除无证据条目后在浏览器硬刷新复测。' },
    { key: 'areno-obsidian', project: 'AReno 巴什取石子强化学习实验', priority: 'P1',
      re: /整理[到进]\s*obsidian|obsidian.{0,12}(?:整理|文件夹)|单独(?:创建|建|建立)强化学习文件夹|整套教程|强化学习.{0,12}教程|知识点.{0,12}整理/,
      title: '把 AReno 强化学习问答整理成 Obsidian 系列教程',
      next: '在 Obsidian 新建「AReno 强化学习」文件夹，按 GSPO 机制、Cot/MoE、batch 与 step、反向传播与参数更新时机、梯度累加、学习率更新分篇写入，每篇附实验命令与结论。' },
    { key: 'areno-github', project: 'AReno 巴什取石子强化学习实验', priority: 'P1',
      re: /实验过程.{0,12}实验结果.{0,12}上传.{0,12}github|上传到我的\s*github|还没建仓库|建一个仓库/,
      title: '将 AReno 实验代码与结果整理成 GitHub 仓库',
      next: '创建 areno 实验仓库，补 README（任务书、运行命令、训练曲线、实验结论）与 .gitignore（排除 .venv、checkpoint、TensorBoard 大文件），push 后把链接补充到简历项目经历。' },
    { key: 'linux-report', project: 'Linux 网络编程课程设计', priority: 'P0',
      re: /linux\s*网络编程课程设计报告|报告颜色换成黑色|首页格式要完全一样|学校的图标|根据实验填充这份报告|项目代码单独打包|没用的东西不要打包/,
      title: '按学校模板完成 Linux 网络编程课设报告并打包代码',
      next: '用 python-docx 按《Linux网络编程课程设计报告.docx》模板填充正文（保留校徽/首页/黑色标题样式），将课程代码清理无用文件后单独打成 zip，最后逐页打开 docx 核对格式。' },
    { key: 'localsend-usage', project: 'LocalSend 局域网传输工具', priority: 'P1',
      re: /localsend|克隆仓库不需要|我要使用这个项目|教我怎么使用/,
      title: '提供 LocalSend 实际使用步骤（而非克隆源码）',
      next: '给出桌面/手机端下载安装、同一局域网互发文件、防火墙放行与找不到设备时的排查步骤。' },
    { key: 'video-large-edit', project: '「无水溪」AI 短视频提示词与剪辑', priority: 'P1',
      re: /大于\s*20\s*mb|没办法传到分段|限制大小|dji_export|穿瀑布|全自动剪辑|高燃/,
      title: '大体积视频的分段压缩与全自动剪辑',
      next: '先用 ffmpeg 将 >20MB 的 MOV 切片或转 1080p 低码率，再按穿瀑布高燃片段列剪辑点、BGM 鼓点与慢动作区间，输出剪辑清单后合成。' },
    { key: 'video-prompt', project: '「无水溪」AI 短视频提示词与剪辑', priority: 'P1',
      re: /第三期|提示词.{0,16}(?:重新|再|约束)|转场|老气|年轻人.{0,8}审美|15\s*-\s*20\s*秒|数字的流向/,
      title: '按反馈迭代「无水溪」短视频提示词（时长/转场/流向）',
      next: '把时长改为 15–20 秒，统一数字流向与河流流向、让数字方向跟随创作意图；强化前 3 秒钩子与新奇转场，产出第三期完整提示词并记录版本差异。' },
    { key: 'network-vpn', project: '本机网络与代理环境', priority: 'P0',
      re: /vpn|shadowrocket|fclash|clash|tun|节点配置|谷歌[\s\S]{0,12}(?:用不了|打不开|打不开)|google[\s\S]{0,18}(?:打不开|用不了|can'?t reach|unreachable)|(?:打不开|用不了)[\s\S]{0,8}谷歌/i,
      title: '代理开启后仍无法访问 Google / Chrome 异常',
      next: '依次排查：切换可用节点与协议 → 开启 Fclash/Shadowrocket 的 TUN/虚拟网卡 → 检查分流规则是否把 google.com 走了直连 → 用 `curl -I https://www.google.com` 与 Chrome 交叉验证并修正系统代理端口。' },
    { key: 'mcp-migrate', project: 'Antigravity 工具链迁移', priority: 'P1',
      re: /import my mcp|mcp servers, skills|按上述方案全部迁移|from claude code, codex, cursor, and gemini/,
      title: '把多 Agent 的 MCP / Skills / 指令迁移到 Antigravity',
      next: '逐个复制 Claude Code/Codex/Cursor/Gemini 的 MCP 配置与 skills 到 Antigravity 插件目录，重启后在 MCP 面板确认每个服务连接成功，失败项保留原配置路径与报错。' },
    { key: 'cua-install', project: 'Antigravity 工具链迁移', priority: 'P1',
      re: /trycua\/cua|把这个插件装到反重力|设个代理地址/,
      title: '在 Antigravity 安装 trycua/cua 插件并配置代理',
      next: '按 trycua/cua 说明安装插件，需要时代理环境变量填入本地代理地址，安装后用一条最小指令验证插件可调用。' }
  ];

  function matchStream(intent, allText) {
    for (var i = 0; i < STREAM_RULES.length; i++) {
      if (STREAM_RULES[i].re.test(intent) || (allText && STREAM_RULES[i].re.test(allText.slice(0, 400)))) return STREAM_RULES[i];
    }
    return null;
  }

  var PENDING_USER_RE = /(等你(?:确认|回复|拍板|选择|提供|决定)|待你(?:确认|回复|选择)|请你(?:确认|回复|选择|拍板)|如果你确认[^。\n]{0,24}|回复一声[^。\n]{0,24}|确认后我就|你确认后(?:我就)?|满意[^。\n]{0,12}回复)/;
  var LEGACY_UNFINISHED_RE = null; // 复用 UNFINISHED_SIGNALS 评分

  function legacySignalScore(text) {
    var score = 0; var matched = [];
    for (var i = 0; i < UNFINISHED_SIGNALS.length; i++) {
      if (text.toLowerCase().indexOf(UNFINISHED_SIGNALS[i][0].toLowerCase()) >= 0) {
        score += UNFINISHED_SIGNALS[i][1]; matched.push(UNFINISHED_SIGNALS[i]);
      }
    }
    for (var p = 0; p < DAILY_DECISION_PATTERNS.length; p++) {
      if (DAILY_DECISION_PATTERNS[p].test(text)) { score -= 2.5; break; }
    }
    return { score: score, matched: matched };
  }

  /** 从用户意图抽取一个具体对象（标题用） */
  function deriveObject(intent, stream) {
    if (stream) return stream.title;
    var bracket = intent.match(/[【《「“"]([^】》」”"]{2,30})[】》」”"]/);
    if (bracket) return bracket[1];
    var subj = extractSubject(intent);
    if (subj && subj !== 'Bug修复' && subj !== '待办事项') return subj;
    var action = intent.match(/(?:修复|解决|完成|整理|提交|部署|合并|补充|优化|检查|安装|配置|学习|制作|生成|写|做|搞|调整|修改|克隆|下载)([A-Za-z0-9一-龥][^，。？！,.!?\n]{1,22})/);
    if (action) return v14Clip(action[1], 24);
    return v14Clip(intent.replace(/^(?:请|麻烦|帮我|你帮我|我想|我要|那个|这个|就是|然后|还有|请问)+/, ''), 26) || '待跟进事项';
  }

  function genericNextAction(obj, intent, issue) {
    if (/(?:打不开|用不了|报错|失败|异常|崩溃|卡住|不显示|丢失|没有|为什么[^。]{0,10}不)/.test(intent)) {
      return '复现「' + obj + '」并保留完整报错/截图，定位到具体项目文件或配置后修复，再按原操作路径复测；若依赖网络或云服务，先确认服务状态、账号权限与代理配置。';
    }
    if (/(?:要不要|该不该|选哪个|哪个好用|区别)/.test(intent)) {
      return '列出「' + obj + '」的两个备选方案与各自成本，先拍板其中一个，并设定 25 分钟内可完成的第一步。';
    }
    return '把「' + obj + '」拆成 25 分钟内可交付的第一步（明确输入、产物与完成标准），回到对应 Agent 会话推进并更新结果。';
  }

  /** V1.4 成果抽取：记忆动作 + 已闭环任务 + 带产物/验证的 AI 完成宣称 */
  function extractAchievementItems(rounds) {
    var items = [];
    var seenTitle = {};
    function pushItem(it) {
      var titleKey = it.title.replace(/[\s，。、；;：:！!？?「」【】《》"'`（）()]+/g, '').slice(0, 28).toLowerCase();
      // 去重必须带项目：不同项目里相同的笼统完成句（如两个仓库都"上传完成，工作区干净"）不能互相吞掉
      var key = String(it.subject || '其他') + '|' + titleKey;
      if (!titleKey || seenTitle[key]) return;
      seenTitle[key] = true;
      items.push(it);
    }

    (rounds || []).forEach(function (r) {
      var anchor = { _date: r.date || '', _time: r.time || '', _weekday: r.weekday || '', platform: r.platform || '未知' };
      var user = cleanUserIntent(r.user);
      var ai = String(r.ai || '');

      // 来源 A：TRAE session_memory 结构化动作（高可信）
      if (r.kind === 'memory' && /已执行动作/.test(ai)) {
        var intentShort = v14Clip(user, 42) || '会话总结';
        var resultLine = '';
        var rm = ai.match(/结果[:：]\s*([^\n]+)/);
        if (rm) resultLine = v14Clip(rm[1], 80);
        var lines = ai.split('\n');
        lines.forEach(function (line) {
          var mm = line.match(/^\s*[·•\-*]\s*(.+)$/);
          if (!mm) return;
          var act = v14Clip(mm[1], 56);
          if (act.length < 6 || /^(?:无|暂无)/.test(act)) return;
          var art = extractArtifacts(act + ' ' + user);
          var proj = inferProject(act + ' ' + user);
          pushItem({
            _src: 'mem',
            title: act.replace(/[。；;]+$/, ''),
            subject: proj ? proj.name : (extractSubject(act) || intentShort),
            detail: art.files.length ? ('涉及 ' + art.files.slice(0, 3).join('、') + (art.commits.length ? '；commit ' + art.commits[0] : '')) : (resultLine || ''),
            evidence: [anchor._weekday, anchor._time].filter(Boolean).join(' ') + ' · ' + anchor.platform + ' 会话记忆：' + intentShort,
            platform: anchor.platform,
            artifacts: art.files.slice(0, 4).concat(art.commits.slice(0, 1)),
            _date: anchor._date, _time: anchor._time, _weekday: anchor._weekday
          });
        });
        if (resultLine && items.length < 12) {
          // 结果行作为补充成果（仅当与已有条目不重复时）
          pushItem({
            _src: 'mem',
            title: resultLine.replace(/[。；;]+$/, '').slice(0, 56),
            subject: intentShort, detail: '',
            evidence: [anchor._weekday, anchor._time].filter(Boolean).join(' ') + ' · ' + anchor.platform + ' 会话记忆：' + intentShort,
            platform: anchor.platform, artifacts: [],
            _date: anchor._date, _time: anchor._time, _weekday: anchor._weekday
          });
        }
        return;
      }

      // 来源 B/C：同轮 AI 的完成宣称（必须带产物或验证线索，过滤规格句）
      if (!ai) return;
      var info = closureInfo(ai);
      if (!info.closed) return;
      // 候选句：按行切分；以冒号结尾的引导句合并下一行（常是 URL / 部署 ID / 产物清单）
      var rawLines = ai.split(/\n+|。/).map(v14Flat);
      var candidates = [];
      for (var li = 0; li < rawLines.length; li++) {
        var l = rawLines[li];
        if (l && /[:：]\s*$/.test(l) && rawLines[li + 1]
          && /(?:https?:\/\/|[0-9a-f]{7,40}|^[`"']?[A-Za-z0-9_./-]{6,})/i.test(rawLines[li + 1])
          && (l.length + rawLines[li + 1].length + 1) <= 240) {
          l = l.replace(/[:：]\s*$/, '') + ' ' + rawLines[li + 1];
          li++;
        }
        if (!l || l.length < 8 || l.length > 240) continue;
        if (v14IsSpec(l)) continue;
        if (!/(已(?:经)?(?:修复|解决|完成|实现|部署|提交|推送|创建|建好|迁移|合并|整理|生成|写好|做完|跑通|通过|上线|成功|保存|上传|发布|重构|优化|添加|接入|绑定|查到|确认|推送到|转换成?)|修复(?:完成|好了)?|部署(?:成功|完成)|上传完成|推送完成|提交完成|转换成功|写入完成|校验通过|检查通过|测试通过|验证通过|门禁通过|success|succeeded|fixed|resolved|deployed|completed|merged)/i.test(l)) continue;
        // 证据线索：本句自带，或同轮 AI 前 1200 字内含 URL/commit/产物（冒号引导句的证据常在下一行）
        var sentenceEvidence = /(?:`[^`]{2,}`|https?:\/\/|[A-Za-z0-9_.-]+\.(?:js|py|html?|css|json|md|zip|docx|mov)|[0-9a-f]{7,40}|[0-9]+\s*(?:个|条|张|次|项|MB|分钟|%)|验证|实测|复测|测试|断言|通过|success|production|KV|commit|仓库名|工作区干净)/i.test(l);
        var contextEvidence = /(?:https?:\/\/[^\s）)】]+|[0-9a-f]{7,40}|[A-Za-z0-9_.-]+\.(?:js|py|html?|css|json|md|zip|docx|mov))/i.test(ai.slice(0, 1200));
        if (!sentenceEvidence && !contextEvidence) continue;
        // 剔除纯标签引导句（合并后仍以冒号结尾且无实质内容）
        if (/^[-\s*]*[^：:]{2,18}[：:]\s*$/.test(l)) continue;
        // 剔除进行时/计划句与纯状态描述句（避免选到 "I am running…" 这类非成果句）
        if (/^(?:当前|目前)?(?:本地)?仓库状态(?:为|是)/.test(l)) continue;
        // 仅仅"打开/刷新本地页面"不算可复盘成果（除非同句含部署/commit/修复重做等实质动作）
        if (/(?:127\.0\.0\.1|localhost)/.test(l) && /(?:打开|刷新|浏览器页面)/.test(l)
          && !/(?:部署|commit\s*[0-9a-f]|[0-9a-f]{7,40}|修复|重做|重构|上线|全站)/.test(l)) continue;
        if (/(?:正在|进行中|开始(?:运行|执行|实施|验证)|接下来我|稍后|马上|I am (?:running|now|going)|Let me|Now I will|I will )/i.test(l)
          && !/(?:已(?:经)?(?:修复|完成|部署|成功|通过|上线|创建|推送|提交)|验证通过|部署成功|推送成功|转换成功)/.test(l)) continue;
        candidates.push(l);
      }
      candidates.sort(function (a, b) {
        var score = function (l) {
          var s = 0;
          if (/https?:\/\/(?!127\.0\.0\.1|localhost)[^\s）)]+/.test(l)) s += 3;
          if (/[A-Za-z0-9_.-]+\.(?:js|py|html?|css|json|md|zip|docx)/.test(l)) s += 2;
          if (/[0-9a-f]{7,40}/.test(l)) s += 2;
          if (/(?:已(?:经)?(?:修复|部署|上线|推送|提交|转换|写入|迁移|重构)|部署成功|推送成功|转换成功|校验通过|验证通过|测试通过|门禁通过)/.test(l)) s += 2;
          if (/验证|实测|复测|断言|通过|success/i.test(l)) s += 1;
          if (/^(?:当前|目前|现在)/.test(l)) s -= 2;
          if (/(?:正在|进行中|尝试|准备|将要|下一步)/.test(l)) s -= 3;
          return -s;
        };
        return score(a) - score(b);
      });
      if (candidates.length) {
        var claim = candidates[0]
          .replace(/\[([^\]]+)\]\((?:file|https?|customization):[^)]+\)/g, '$1')
          .replace(/file:\/\/\/[^\s)）]+/g, function (p) { return p.split('/').pop(); })
          .replace(/^[\s\-*•·]+/, '')
          .replace(/[*`#]/g, '')
          .replace(/\s+/g, ' ').trim();
        var art = extractArtifacts(claim + '\n' + ai.slice(0, 1600));
        var proj = inferProject(claim + '\n' + ai.slice(0, 1600) + '\n' + user + '\n' + (r.topic || ''));
        var streamB = matchStream(user, null);
        var detail = '';
        var urlM = claim.match(/https?:\/\/(?!127\.0\.0\.1|localhost)[^\s）)】]+/);
        if (urlM) detail = '线上地址：' + urlM[0];
        else if (art.files.length) detail = '涉及 ' + art.files.slice(0, 3).join('、');
        else if (art.commits.length) detail = 'commit ' + art.commits[0];
        // 完成句过于笼统时（如"上传完成，工作区干净"），用工作流/项目名补全具体事项
        var weakClaim = /^(?:已?完成|搞定|好了|上传完成|推送完成|提交完成|转换成功|部署成功|全部通过|门禁通过|校验通过|检查通过)[，。！!\s]*(?:工作区干净|记录一下[^。]*)?[。！!]?$/.test(claim);
        var titleText = claim
          .replace(/https?:\/\/[^\s）)】]+/g, '')
          .replace(/[。；;：:]+$/, '')
          .replace(/[\s\-—–|]*(?:仓库地址|线上地址|访问地址|地址|部署\s*ID|Commit)\s*[：:]?\s*$/i, '')
          .replace(/\s{2,}/g, ' ').trim();
        if (weakClaim && (streamB || proj)) {
          titleText = (streamB ? streamB.title : proj.name) + '（' + v14Clip(claim, 34) + '）';
        }
        pushItem({
          _src: 'claim',
          title: v14Clip(titleText, 62),
          subject: proj ? proj.name : (streamB ? streamB.project : (extractSubject(claim) || extractSubject(user) || '本轮任务')),
          detail: detail,
          evidence: [anchor._weekday, anchor._time].filter(Boolean).join(' ') + ' · ' + anchor.platform + (info.strong ? ' · AI 已给出验证证据' : ' · AI 称已完成（建议人工确认）'),
          platform: anchor.platform,
          artifacts: art.files.slice(0, 4).concat(art.commits.slice(0, 1)),
          _date: anchor._date, _time: anchor._time, _weekday: anchor._weekday
        });
      }
    });

    // 配额选择：跨轮完成宣称（轮询覆盖各项目，每项目最多 4 条、共 ≤16 条），记忆拆条补充，总数 ≤20
    var claims = items.filter(function (x) { return x._src === 'claim'; });
    var mems = items.filter(function (x) { return x._src === 'mem'; });
    var quality = function (x) {
      return (x.artifacts && x.artifacts.length ? 1 : 0) + (x.detail ? 1 : 0) + (/https?:\/\//.test(x.detail || '') ? 1 : 0);
    };
    var byNew = function (a, b) { return cmpDate(b._date, b._time) - cmpDate(a._date, a._time); };
    claims.sort(function (a, b) {
      var q = quality(b) - quality(a);
      if (q) return q;
      return byNew(a, b);
    });
    mems.sort(byNew);

    // 按项目分组后轮询选取：先保证每个项目的最佳成果各 1 条，再取第 2、3、4 条，避免单一项目占满名额
    var byProj = {}, projOrder = [];
    claims.forEach(function (x) {
      var pk = x.subject || '其他';
      if (!byProj[pk]) { byProj[pk] = []; projOrder.push(pk); }
      byProj[pk].push(x);
    });
    var picked = [], projTaken = {};
    for (var pass = 0; pass < 4 && picked.length < 16; pass++) {
      projOrder.forEach(function (pk) {
        if (picked.length >= 16) return;
        var idx = projTaken[pk] || 0;
        if (idx === pass && byProj[pk][idx]) {
          picked.push(byProj[pk][idx]);
          projTaken[pk] = idx + 1;
        }
      });
    }
    // 记忆拆条最多补 6 条，总量 ≤20
    for (var i = 0; i < mems.length && picked.length < 20 && i < 6; i++) picked.push(mems[i]);

    picked.sort(function (a, b) {
      var q = quality(b) - quality(a);
      if (q) return q;
      return byNew(a, b);
    });
    return picked.slice(0, 20);
  }

  /** V1.4 未闭环打捞：只从真实用户意图出发，同轮/跨轮已闭环则排除 */
  function extractUnfinishedItems(rounds) {
    var groups = {};
    function dtOf(date, time) { return String(date || '') + ' ' + String(time || ''); }

    function addGroup(key, rec, round) {
      rec._statusRank = rec.statusRank;
      rec._lastDT = dtOf(rec._date, rec._time);
      if (groups[key]) {
        var g = groups[key];
        g._score += rec.score || 1;
        if (round.platform && g.agents.indexOf(round.platform) < 0) g.agents.push(round.platform);
        var rdt = dtOf(round.date, round.time);
        if (rdt > (g._lastDT || '')) g._lastDT = rdt;
        // 状态优先级：更小 rank 胜出；同级时优先带 AI 回复的更完整记录与更新时间
        var better = rec._statusRank < (g._statusRank == null ? 9 : g._statusRank);
        var tieRicher = rec._statusRank === g._statusRank && String(round.ai || '').length > 40;
        var tieNewer = rec._statusRank === g._statusRank && rdt >= (g._lastDT || '');
        if (better || tieRicher || tieNewer) {
          g.context = rec.context; g.currentStatus = rec.currentStatus; g.nextAction = rec.nextAction;
          g._statusRank = rec._statusRank;
          g._date = rec._date; g._time = rec._time; g._weekday = rec._weekday;
          g.platform = rec.platform;
        }
        return;
      }
      rec.agents = [round.platform || '未知'];
      groups[key] = rec;
    }

    // 跨轮闭环索引：请求可能在后续轮次才完成（如 #158 要教程 → #160/#161 写完校验通过）
    var closedStream = {}, closedProject = {};
    (rounds || []).forEach(function (r) {
      var intent0 = cleanUserIntent(r.user);
      if (!intent0) return;
      var ci0 = closureInfo(r.ai);
      if (!ci0.closed && !ci0.answered) return;
      var dt = dtOf(r.date, r.time);
      var st0 = matchStream(intent0, null);
      if (st0 && (!closedStream[st0.key] || dt > closedStream[st0.key])) closedStream[st0.key] = dt;
      var p0 = inferProject(intent0 + '\n' + String(r.ai || '').slice(0, 600));
      if (p0 && (!closedProject[p0.key] || dt > closedProject[p0.key])) closedProject[p0.key] = dt;
    });

    (rounds || []).forEach(function (r) {
      var intent = cleanUserIntent(r.user);
      var ai = String(r.ai || '');
      var anchor = { _date: r.date || '', _time: r.time || '', _weekday: r.weekday || '' };
      if (!intent) return;

      // 0) 无具体对象的"继续/下一步"碎片不打捞
      if (/^(?:继续|继续吧|接着来?|继续执行|下一步|然后呢|go\s*on|continue|next)[啊吧呀哦么!！。.\s]*$/i.test(intent)) return;

      // 1) 大段规格/需求原文必须在 pending 判定之前跳过（防止 SPEC 元话语变成悬置项）
      if (v14IsLargeSpec(intent)) return;
      // 1b) 编号工作计划/验收条目不是未闭环故障
      if (v14IsPlanRequirement(intent)) return;

      var info = closureInfo(ai);
      var stream = matchStream(intent, null); // 只用用户意图归类，避免 AI 回声误匹配工作流
      var persistentFail = /(?:还是|仍然|依然|并没有|只有一个|没解决|未解决|还没(?:修复|解决|好)|并没有解决)/.test(intent);
      // 视觉/创意类主观吐槽（"太假了/不够新潮"）不是硬故障，不允许产生 P0 Bug
      var softComplaint = v14IsSoftComplaint(intent);
      var issueText = v14StripResourceClause(intent);
      var hardFail = !softComplaint && v14HasFailure(issueText);
      // 项目推断参考 AI 回复前 800 字与 parser 主题（"下载到桌面"这类短指令需靠上下文定位）
      var projHit = inferProject(intent + '\n' + ai.slice(0, 800) + '\n' + (r.topic || ''));
      var projName = stream ? stream.project : (projHit ? projHit.name : '');
      var projKey = projHit ? projHit.key : '';

      // 2) AI 明确等待用户确认/拍板（真实悬置动作）
      var pu = ai.match(PENDING_USER_RE);
      if (pu && !(info.closed && info.strong && !persistentFail)) {
        var waitSentence = ai.split(/\n+|。/).map(v14Flat).filter(function (l) { return PENDING_USER_RE.test(l); })[0] || pu[0];
        var waitObj = (function () {
          if (stream) return stream.title;
          var verb = waitSentence.match(/(删除|删掉|清理|覆盖|合并|重启|安装|部署|上传|提交|推送|替换|保留|确认)[^。，,\n]{0,22}/);
          if (verb) return v14Clip(verb[0], 24);
          var t = v14Clip(intent, 24);
          return t.length >= 4 ? t : (projName ? projName + '相关确认操作' : '等待确认的操作');
        })();
        addGroup(stream ? stream.key : ('wait:' + waitObj), {
          title: stream ? stream.title : waitObj,
          subject: waitObj, project: projName, priority: (stream && stream.priority) || 'P1',
          reason: 'AI 已完成当前步骤，正在等待你确认后继续。',
          context: v14Clip(intent, 140),
          currentStatus: 'AI 当前停在等待确认：' + v14Clip(waitSentence, 104),
          nextAction: stream ? stream.next : ('先回复 AI 的确认问题（' + v14Clip(waitSentence, 56) + '）；若涉及删除目录、授权或付费等动作，先核对路径与影响范围，再让 AI 继续。'),
          score: 2, statusRank: 1,
          platform: r.platform || '未知',
          _streamKey: stream ? stream.key : '', _projectKey: projKey, _persistentFail: persistentFail,
          _date: anchor._date, _time: anchor._time, _weekday: anchor._weekday
        }, r);
      }

      // 3) 知识/原理类提问且 AI 已给出充实解答 → 归高频盲区，不进未闭环
      if (v14IsKnowledgeQ(intent, ai)) return;

      // 3b) 超短无对象碎片（"到桌面""打开运行啊"）且无故障/工作流/等待确认 → 丢弃
      var intentCore = intent.replace(/[\s，。、；;：:！!？?「」【】《》"'`（）()~～…·\-—,.!?*#\\/]+/g, '');
      if (intentCore.length < 8 && !hardFail && !stream && !pu) return;

      var isTask = /(帮我|给我|你帮我|能不能|可不可以|怎么办|怎么做|如何|为什么|继续|重试|修复|解决|部署|合并|迁移|上传|打包|整理|修改|改一下|检查|安装|配置|做一个|做个|生成一|出一|写一|补一|优化|重构|接入|下载|打开|运行|调整)/.test(intent);
      var unanswered = isTask && v14Flat(ai).length < 40;

      // 5) 同轮闭环：解释性回答或完成态（无持续失败追问）不打捞
      // 创意/主观反馈中带明确继续迭代要求的，保留为 P1 迭代项；纯吐槽且 AI 已长回复则丢弃
      var softAction = softComplaint && (/(重新|再改|再来|重做|迭代|第[一二三四五六七八九十\d]+期|下期|继续|调整|优化|改一下|改成|约束|更新|你重新|按我[^。]{0,12}(?:案例|审美|参考))/.test(intent)
        || (stream && /video|prompt|视频|提示词|xmas|创意|christmas/i.test(stream.key + ' ' + stream.title)));
      // 强闭环（AI 已完成并给出验证证据）对所有类型生效，包括软反馈迭代
      if (info.closed && info.strong && !persistentFail) return;
      if (softComplaint && info.answered && !softAction) return;
      if (!softAction && info.answered && !(persistentFail && hardFail)) return;
      if (!softAction && info.closed && !persistentFail) return;

      var sig = legacySignalScore(intent);
      var open = false, score = sig.score;
      var status = '', statusRank = 2;
      if (sig.score >= 1.0) { open = true; status = '对话中出现搁置/待办/犹豫信号，尚未检索到完成证据。'; statusRank = 2; }
      if (hardFail && (persistentFail || !info.closed)) {
        open = true; score += 1.5; statusRank = 0;
        status = info.answered
          ? '你反馈了具体问题，AI 当轮给出了诊断/解释，但对话记录里没有你确认恢复或修复验证通过的后续。'
          : (info.closed
            ? 'AI 曾给出修复/解释，但你随后仍反馈问题存在，需要按原操作路径复测或继续修复。'
            : '你反馈了具体问题，这段对话里没有修复完成或验证通过的记录。');
      }
      if (unanswered) {
        open = true; score += 1.2;
        if (!status) { status = '该请求之后没有记录到 AI 的有效回复（可能发生在另一个未采集文件，或会话被中断）。'; statusRank = 1; }
      }
      if (softAction) {
        open = true; score += 1.0;
        if (!status) {
          status = '你对成片/方案给出了主观质量反馈并要求继续迭代；AI 当轮给出了新方案，但对话记录中没有你确认满意或最终产物验证通过的后续。';
          statusRank = 2;
        }
      }
      if (!open) return;

      var issueTitle = v14IssueTitle(intent);
      var obj = issueTitle || deriveObject(intent, stream);
      // 非工作流分组键带项目，避免不同项目里相同的泛化对象（如"前端样式"）错误合并
      var key = stream ? stream.key : ('g:' + (projKey || 'np') + ':' + obj);
      var next = stream ? stream.next : genericNextAction(obj, intent, hardFail);
      var prio = softAction ? 'P1' : ((stream && stream.priority) || (statusRank === 0 ? 'P0' : (score >= 2.5 ? 'P0' : 'P1')));

      addGroup(key, {
        title: stream ? stream.title : obj,
        subject: obj,
        project: projName,
        priority: prio,
        reason: '',
        context: v14Clip(intent, 150),
        currentStatus: status,
        nextAction: next,
        score: score, statusRank: statusRank,
        platform: r.platform || '未知',
        _streamKey: stream ? stream.key : '', _projectKey: projKey, _persistentFail: persistentFail,
        _date: anchor._date, _time: anchor._time, _weekday: anchor._weekday
      }, r);
    });

    var maxDate = v14MaxDate(rounds);
    function cleanInline(s) {
      return String(s == null ? '' : s)
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).，。；;]|$)/g, '$1$2')
        .replace(/^>\s?/, '')
        .replace(/[ \t]+/g, ' ')
        .trim();
    }

    var list = Object.keys(groups).map(function (k) {
      var g = groups[k];
      var days = daysStuck(g._date, [{ date: maxDate }]);
      g._daysStuck = days;
      g.title = cleanInline(g.title);
      g.subject = cleanInline(g.subject);
      g.context = cleanInline(g.context);
      g.currentStatus = cleanInline(g.currentStatus);
      g.nextAction = cleanInline(g.nextAction);
      g.reason = (g.currentStatus || '在推进过程中尚未闭环。') + (days > 0 ? ' 距最后一次提及已 ' + days + ' 天。' : '');
      g.evidence = [g._weekday, g._time].filter(Boolean).join(' ') + ' · ' + (g.agents || []).join('/') + ' · ' + g.reason;
      return g;
    });

    // 6) 跨轮闭环抑制：该工作流/项目在更晚轮次已有强闭环，且本分组最后提及不晚于闭环时间 → 移除
    list = list.filter(function (g) {
      var lastDT = g._lastDT || dtOf(g._date, g._time);
      if (g._streamKey && closedStream[g._streamKey] && lastDT <= closedStream[g._streamKey]) return false;
      if (!g._streamKey && g._projectKey && closedProject[g._projectKey] && g._statusRank >= 1
        && lastDT <= closedProject[g._projectKey]) return false;
      return true;
    });

    list.sort(function (a, b) {
      if (a._statusRank !== b._statusRank) return a._statusRank - b._statusRank;
      if (b._daysStuck !== a._daysStuck) return b._daysStuck - a._daysStuck;
      return b._score - a._score;
    });
    return list.slice(0, 8);
  }

  /* ===========================================================
   * 三、成果识别（V1.2：结构化 + 去"搞定X"模板）
   * =========================================================== */
  function matchAchievement(round) {
    var userText = String(round.user || '');
    var aiText = String(round.ai || '');

    function isNegated(src, idx) {
      return ACH_NEGATE_RE.test(src.slice(Math.max(0, idx - 12), idx));
    }

    function buildAch(verbIdx, source, claimant) {
      var before = source.slice(Math.max(0, verbIdx - 60), verbIdx);
      var after = source.slice(verbIdx, verbIdx + 100);
      var subject = extractSubject(before) || extractSubject(after) || extractSubject(userText + '\n' + aiText);
      if (!subject) subject = '本轮任务';

      var flatAfter = after.replace(/\s+/g, ' ').trim();
      var title = buildAchievementTitle(before, flatAfter, source);
      // 兜底：如果 title 还是很短（只有 subject），补动词短语
      if (title.length <= subject.length + 2) {
        var verbPhrase = COMPLETE_VERBS.reduce(function (acc, g) {
          g.forEach(function (v) { if (after.indexOf(v) >= 0 && v.length > acc.length) acc = v; });
          return acc;
        }, '');
        title = verbPhrase ? verbPhrase + subject : ('完成了 ' + subject);
      }

      var weekday = humanWeekday(round);
      var time = round.time || '';
      // 产出证据：从 after 里取结果型描述（≤60 字，无自证话术）
      var resultPiece = flatAfter.slice(0, 60);
      resultPiece = resultPiece.replace(/\s+/g, ' ').trim();
      // 去掉"已在对话中确认"这类自证
      resultPiece = resultPiece.replace(/已在(本周|对话|本周记录|回复)?(中)?确认完成并闭环/, '')
                               .replace(/已在对话回复中确认达成进展/, '');

      var evidence = weekday + (time ? ' ' + time : '') + ' · ' + resultPiece.slice(0, 60);

      return {
        title: title,
        subject: subject,
        claimant: claimant,
        evidence: evidence,
        _date: round.date || '',
        _time: round.time || '',
        _weekday: round.weekday || ''
      };
    }

    for (var i = 0; i < COMPLETE_VERBS.length; i++) {
      var group = COMPLETE_VERBS[i];
      for (var j = 0; j < group.length; j++) {
        var verb = group[j];

        var idx = userText.indexOf(verb);
        var claimant = 'user';
        if (idx >= 0 && isNegated(userText, idx)) idx = -1;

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

    var um = COMPLETE_EN_RE.exec(userText);
    if (um && !isNegated(userText, um.index)) return buildAch(um.index, userText, 'user');

    var isReq = REQUEST_PATTERNS.some(function (re) { return re.test(userText); });
    if (!isReq && !QUESTION_START_PATTERNS.test(userText.trim())) {
      var am = COMPLETE_EN_RE.exec(aiText);
      if (am && !isNegated(aiText, am.index)) return buildAch(am.index, aiText, 'ai');
    }
    return null;
  }

  /* ===========================================================
   * 四、明确放弃识别（V1.2：独立 abandoned[]）
   * =========================================================== */
  function matchAbandoned(round) {
    var text = String(round.user || '') + '\n' + String(round.ai || '');
    var lower = text.toLowerCase();
    var matched = [];
    var bestScore = 0;

    for (var i = 0; i < ABANDON_SIGNALS.length; i++) {
      var sig = ABANDON_SIGNALS[i];
      if (lower.indexOf(sig[0].toLowerCase()) >= 0 && sig[1] > bestScore) {
        bestScore = sig[1];
        matched.push(sig);
      }
    }
    if (!matched.length) return null;

    // 白名单抑制：纯闲聊
    for (var p = 0; p < DAILY_DECISION_PATTERNS.length; p++) {
      if (DAILY_DECISION_PATTERNS[p].test(text)) return null;
    }

    var subject = extractSubject(text) || '某个计划';
    var topSignal = matched[matched.length - 1][0];
    var title = buildAbandonedTitle(subject, topSignal);

    var weekday = humanWeekday(round);
    var time = round.time || '';
    var evidence = weekday + (time ? ' ' + time : '') + ' · 对话中明确提到「' + topSignal + '」，该事项已被主动放弃。';

    return {
      title: title,
      subject: subject,
      evidence: evidence,
      _date: round.date || '',
      _time: round.time || '',
      _weekday: round.weekday || ''
    };
  }

  function mergeAbandoned(items) {
    if (!items.length) return [];
    var groups = {};
    items.forEach(function (it) {
      // 同 subject：取最早那条（最早放弃说明决策更明确）
      var prev = groups[it.subject];
      if (!prev || cmpDate(it._date, it._time) <= cmpDate(prev._date, prev._time)) {
        groups[it.subject] = it;
      }
    });
    return Object.keys(groups).map(function (k) { return groups[k]; });
  }

  /* ===========================================================
   * 五、未闭环打捞（V1.2：人话转述 + 搁置时长倒序 + 去原文）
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
        matched.push(sig);
      }
    }
    if (score < 1.0) return null;

    for (var p = 0; p < DAILY_DECISION_PATTERNS.length; p++) {
      if (DAILY_DECISION_PATTERNS[p].test(text)) { score -= 2.5; break; }
    }
    if (score < 1.0) return null;

    // subject 提取
    var subject = extractSubject(text);
    if (!subject) {
      for (var k = 0; k < matched.length && !subject; k++) {
        var mIdx = text.indexOf(matched[k][0]);
        if (mIdx < 0) continue;
        var win = text.slice(Math.max(0, mIdx - 30), Math.min(text.length, mIdx + matched[k][0].length + 40));
        subject = extractSubject(win);
      }
    }
    if (!subject) subject = '待办事项';

    var title = subject;
    var weekday = humanWeekday(round);
    var time = round.time || '';

    return {
      title: title,
      subject: subject,
      signals: matched,
      score: score,
      _date: round.date || '',
      _time: round.time || '',
      _weekday: round.weekday || ''
    };
  }

  function mergeUnfinished(items, achievementsBySubject, abandonedBySubject, allRounds) {
    if (!items.length) return [];

    // 按 subject 聚合，取最高分那条
    var groups = {};
    items.forEach(function (it) {
      var prev = groups[it.subject];
      if (!prev || it.score > prev.score) groups[it.subject] = it;
    });

    var merged = [];
    for (var key in groups) {
      var it = groups[key];
      // 被 achievements 后续完成了 → 排除
      var ach = achievementsBySubject[key];
      if (ach) {
        var achT = cmpDate(ach._date, ach._time);
        var unaT = cmpDate(it._date, it._time);
        if (achT > 0 && unaT > 0 && achT >= unaT) continue;
      }
      // 被 abandoned 放弃了 → 排除
      if (abandonedBySubject[key]) continue;

      // 计算搁置时长
      var days = daysStuck(it._date, allRounds);
      // 生成人话 reason（无原文片段）
      var reason = buildUnclosedReason(it.signals, it.subject, days);
      var weekday = it._weekday || '某日';
      var time = it._time || '';
      var evidence = weekday + (time ? ' ' + time : '') + ' · ' + reason;

      merged.push({
        title: it.subject,
        reason: reason,
        evidence: evidence,
        subject: it.subject,
        _daysStuck: days,
        _score: it.score,
        _date: it._date,
        _time: it._time
      });
    }

    // V1.2：按搁置时长倒序（最长的排最前）
    merged.sort(function (a, b) {
      if (b._daysStuck !== a._daysStuck) return b._daysStuck - a._daysStuck;
      return (b._score || 0) - (a._score || 0);
    });
    return merged;
  }

  /* ===========================================================
   * 六、核心重点提炼（V1.2 新增）
   * =========================================================== */
  function buildKeyFocus(report) {
    var focus = [];
    var usedTitles = {};
    function add(f) {
      var k = f.title.slice(0, 24);
      if (usedTitles[k]) return;
      usedTitles[k] = true;
      focus.push(f);
    }
    var tt = report.techTrace || { tools: [], bugs: [], projects: [] };
    var toolRuleByName = {};
    TOOL_RULES.forEach(function (r) { toolRuleByName[r.name] = r.re; });
    function relatedTools(text) {
      var out = [];
      (tt.tools || []).forEach(function (t) {
        var re = toolRuleByName[t.name];
        if (re && re.test(String(text || '')) && out.indexOf(t.name) < 0) out.push(t.name);
      });
      return out.slice(0, 6);
    }
    function bigrams(s) {
      var compact = String(s || '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
      var set = {};
      for (var i = 0; i < compact.length - 1; i++) set[compact.slice(i, i + 2)] = true;
      return Object.keys(set);
    }
    function bugRelatedTo(u) {
      var text = [u.title, u.context, u.currentStatus, u.nextAction].filter(Boolean).join(' ');
      var bg = bigrams(text);
      var uStream = matchStream(text, null);
      return (tt.bugs || []).filter(function (b) {
        // 同一工作流（如 VPN/代理）直接判定相关，解决中英文/同义词 bigram 重合低的问题
        var bStream = matchStream(b.message, null);
        if (uStream && bStream && uStream.key === bStream.key) return true;
        if (u.project && b.scope && b.scope.project && b.scope.project === u.project) {
          if (!uStream || !bStream || uStream.key === bStream.key) return true;
        }
        var tokens = text.match(/[A-Za-z][A-Za-z0-9_./-]{3,}/g) || [];
        for (var i = 0; i < tokens.length; i++) { if (b.message.indexOf(tokens[i]) >= 0) return true; }
        var bb = bigrams(b.message);
        if (!bb.length || !bg.length) return false;
        var hit = bb.filter(function (g) { return bg.indexOf(g) >= 0; }).length;
        return hit / Math.min(bb.length, bg.length) >= 0.34;
      }).slice(0, 2).map(function (b) { return b.message; });
    }

    // 1) 未闭环事项中优先级最高的（带 Agent / 项目范围 / 相关工具与 Bug / 下一步）
    var unaBugMessages = {};
    if (report.unfinished && report.unfinished.length) {
      report.unfinished.slice(0, 2).forEach(function (u) {
        var days = u._daysStuck || 0;
        var agents = (u.agents && u.agents.length ? u.agents : [u.platform]).filter(Boolean);
        var relateText = [u.title, u.context, u.currentStatus, u.nextAction].filter(Boolean).join('\n');
        var relatedBugs = bugRelatedTo(u);
        relatedBugs.forEach(function (m) { unaBugMessages[m] = true; });
        add({
          title: (u.priority === 'P0' ? 'P0 · ' : 'P1 · ') + u.title,
          reason: (u.currentStatus || u.reason || '尚未闭环。')
            + (days > 0 ? '（距最后提及 ' + days + ' 天）' : '')
            + ' 来源 Agent：' + agents.join('、') + '。',
          priority: u.priority || (days >= 3 ? 'P0' : 'P1'),
          scope: u.project || (function () { var p = inferProject(relateText); return p ? p.name : ''; })(),
          tools: relatedTools(relateText),
          bugs: relatedBugs,
          action: u.nextAction || ''
        });
      });
    }

    // 2) 技术轨迹里未闭环/待复测的具体 Bug（已挂在上方未闭环卡的不重复出卡）
    (tt.bugs || []).filter(function (b) {
      if (unaBugMessages[b.message]) return false;
      return b.status === '未在对话中闭环' || b.status.indexOf('建议复测') >= 0;
    })
      .slice(0, 2).forEach(function (b) {
        add({
          title: 'Bug · ' + b.message,
          reason: '现象/报错来自 ' + (b.platforms || [b.platform]).join('、')
            + (b.scope && b.scope.project ? '；范围：' + b.scope.project + (b.scope.module ? ' / ' + b.scope.module : '') : '')
            + '；当前状态：' + b.status + '。',
          priority: b.status === '未在对话中闭环' ? 'P0' : 'P1',
          scope: (b.scope && (b.scope.project + (b.scope.module ? ' / ' + b.scope.module : ''))) || '',
          tools: [],
          bugs: [b.message],
          action: b.fix ? ('AI 曾反馈：' + b.fix + '；建议按原路径复测确认。') : '复现并保留完整报错，定位到具体模块后修复并用原操作路径验证。'
        });
      });

    // 3) 最大高频盲区（真实案例）
    if (report.blindSpots && report.blindSpots.length) {
      var b = report.blindSpots[0];
      if (b.frequency >= 2) {
        var c = b._bestCase || (b._caseList && b._caseList[0]) || null;
        add({
          title: '高频卡点 · ' + b.topic,
          reason: '跨 ' + b.frequency + ' 轮真实对话重复出现'
            + (c ? '；代表性案例 ' + [c.weekday, c.time].filter(Boolean).join(' ') + '（' + c.platform + '）：「' + c.snippet + '」' : '') + '。',
          priority: b.frequency >= 5 ? 'P0' : 'P1',
          scope: '', tools: [], bugs: [],
          action: b.suggestion || ''
        });
      }
    }

    // 4) Top 话题作为精力分布背景（必须带具体占比与项目，不做空泛模板）
    if (focus.length < 3 && report.topics && report.topics.length) {
      var top = report.topics[0];
      if (top.percent >= 20 && top.name !== '其他' && top.name !== '生活日常') {
        var projNames = (tt.projects || []).slice(0, 3).map(function (p) { return p.name; }).join('、');
        add({
          title: '本周精力分布 · ' + top.name + '占 ' + top.percent + '%',
          reason: '共 ' + (report.meta && report.meta.totalRounds ? report.meta.totalRounds : '') + ' 轮对话中 ' + top.name + '类最多'
            + (projNames ? '；主要落在：' + projNames : '') + '。',
          priority: top.percent >= 55 ? 'P1' : 'P2',
          scope: projNames,
          tools: (tt.tools || []).slice(0, 6).map(function (t) { return t.name; }),
          bugs: [], action: ''
        });
      }
    }

    // 排序 P0 → P1 → P2，最多 4 条（核心重点区信息密度优先；注意 rank 0 不能用 `|| 9` 兜底）
    var rank = { P0: 0, P1: 1, P2: 2 };
    function rankOf(p) { return Object.prototype.hasOwnProperty.call(rank, p) ? rank[p] : 9; }
    focus.sort(function (a, b) { return rankOf(a.priority) - rankOf(b.priority); });
    return focus.slice(0, 4);
  }

  /* ===========================================================
   * 七、高频盲区聚类（V1.2：Top 5 + 真实案例）
   * =========================================================== */
  function extractUserQuestions(round) {
    var userText = String(round.user || '');
    var pieces = [];
    var sentences = userText.split(/[。？？!?\n；;，,]/);
    sentences.forEach(function (s) {
      s = s.trim();
      if (!s || s.length < 6) return;
      var looksLikeQuestion = /[?？]/.test(s)
        || /怎么|为什么|到底|有没有|是不是|如何|哪|哪些|什么/.test(s)
        || /卡住|卡壳|没思路|没头绪|纠结|犹豫|报错|失败|溢出|裁切|模糊/.test(s);
      if (looksLikeQuestion) pieces.push(s);
    });
    return pieces;
  }

  function matchKnowledgeDomain(text) {
    var t = String(text || '').toLowerCase();
    var best = null, bestHits = 0;
    for (var i = 0; i < KNOWLEDGE_DOMAINS.length; i++) {
      var group = KNOWLEDGE_DOMAINS[i];
      var hits = 0;
      for (var j = 0; j < group[1].length; j++) {
        var kw = group[1][j].toLowerCase();
        if (kw && t.indexOf(kw) >= 0) hits++;
      }
      if (hits > bestHits) { bestHits = hits; best = group[0]; }
    }
    return bestHits >= 1 ? best : null;
  }

  function suggestionForDomain(domain) {
    if (/高数|中值定理|极限|泰勒|概率|线代/.test(domain)) {
      return '整理 3–5 道经典变式题 + 建立 3 个判别口诀，20 分钟搞定';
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

  // V1.4 编码/创作类真实高频卡点领域（全部来自本机真实对话中反复出现的问题簇）
  var V14_BLIND_CODING_DOMAINS = [
    { topic: 'Cloudflare 部署与 Workers KV 数据持久化',
      keys: ['cloudflare', 'workers kv', 'kv 命名空间', 'wrangler', 'pages.dev', '专属链接', '分享链接', '控制面板', 'kv 键', '生产地址', '重新部署', '自动部署'],
      suggest: '打通「本地改动 → 部署 → Pages 生产域名」的闭环：用 wrangler deploy 或 Git 集成发布；用 `wrangler kv:key list --namespace-id <ID>` 和 `wrangler kv:key get share:<id>` 核对专属链接数据，照片等大对象改存 R2/KV，并在手机无痕窗口复测 ?s= 链接。' },
    { topic: '代理/VPN（TUN、分流与节点稳定性）',
      keys: ['vpn', 'shadowrocket', 'fclash', 'clash', 'tun', '节点配置', '谷歌浏览器', '打不开谷歌', 'google', '节点'],
      suggest: '沉淀一张网络排查 Runbook：切换节点/协议验证可用性 → 开启 TUN/虚拟网卡 → 检查分流规则是否把 google.com 走了代理 → `curl -I https://www.google.com` 与 Chrome 交叉验证 → 记录可用配置与端口。' },
    { topic: '强化学习核心机制（GSPO/Cot/MoE/梯度更新）',
      keys: ['gspo', 'cot', 'moe', 'batch', 'step', '梯度', '学习率', '反向传播', '参数更新', '强化学习', '奖励', '策略', '累积'],
      suggest: '画一张「batch/step → 前向 → 损失 → 反向传播 → 梯度累加 → 优化器更新学习率/参数」时序图，结合 AReno 训练日志逐段对应，并用 batch=4/8 对照实验验证 GSPO 相对机制的影响。' },
    { topic: '前端照片上传与跨设备数据持久化',
      keys: ['上传照片', '照片的呈现', '树上并没有照片', '手机打开', '跨设备', '头像', '自定义背景', 'indexeddb', 'localstorage', '照片'],
      suggest: '梳理「选图 → 本地预览 → 上传 KV/R2 → 链接 id 读取」完整数据流，明确哪些数据只在浏览器本地、哪些在云端；补一份手机无痕窗口端到端复测清单（照片、头像、背景、署名）。' },
    { topic: 'AI 视频生成模型与提示词工程',
      keys: ['视频生成', '视频模型', 'veo', 'omni', '提示词', '转场', 'bgn', '剪辑', '短视频', '抖音', '15-20 秒', '创意', '样例视频'],
      suggest: '建立提示词版本表（主体/风格/镜头/时长/转场/配色/模型），每条记录生成模型、时长与成片反馈；把「前 3 秒钩子 + 一次意想不到的变身 + 结尾停 2 秒」固化为可复用模板。' },
    { topic: '多 Agent 扫描覆盖与配置迁移',
      keys: ['扫描', 'agent 目录', '全部 agent', '豆包', 'muse', 'mcp', 'skills', '迁移', 'antigravity', 'claude code', 'codex', 'cursor', '完整性', '手动选目录'],
      suggest: '维护一张「Agent → 数据目录 → 原生格式 → platform 标识」对照表，每接入一个 Agent 用固定样本验证解析轮次与日期；MCP/skills 迁移后在目标端逐个确认连接与最小调用。' },
    { topic: '本地模型训练环境与报错排查',
      keys: ['.venv', 'python', '训练', 'cuda', 'gpu', '显存', '阿里云服务器', 'permissionerror', 'unicode', 'traceback', '报错', '电脑有点烫', 'batch=8'],
      suggest: '把环境信息（Python/依赖/设备/权限）与每条报错的完整 traceback、根因、修复命令记入排查 Runbook；长训练用后台日志与退出码确认 completed，checkpoint 与 TensorBoard 大文件不进 Git。' },
    { topic: 'Git/GitHub 协作与多版本管理',
      keys: ['github', 'git', 'commit', '仓库', '提交', '推送', 'clone', '克隆', '版本', '同步代码'],
      suggest: '固定「改完即提交、提交信息写清对象与结果」的节奏；多版本合并后只保留一个主目录，用 `git status` 与 `git log --oneline` 核对本地与远端是否一致，再清理旧目录。' }
  ];

  function v14BlindCandidateSentences(round) {
    var intent = cleanUserIntent(round.user);
    if (!intent || v14IsLargeSpec(intent)) return [];
    return v14Sentences(intent).filter(function (s) {
      if (v14IsSpec(s)) return false;
      // 粘贴的代码/日志行（含 2 个以上文件路径或大量符号）不作为"提问案例"
      var art = extractArtifacts(s);
      if (art.files.length >= 2 && s.length > 50) return false;
      if (/^[{}\[\]<>]/.test(s) && s.length > 60) return false;
      return true;
    });
  }

  function v14MatchBlindDomain(sentence) {
    var low = String(sentence || '').toLowerCase();
    var best = null, bestScore = 0;
    V14_BLIND_CODING_DOMAINS.forEach(function (g) {
      var score = 0;
      g.keys.forEach(function (kw) {
        var k = kw.toLowerCase();
        if (k && low.indexOf(k) >= 0) score += k.length >= 4 ? 2 : 1;
      });
      if (score > bestScore) { bestScore = score; best = { topic: g.topic, suggest: g.suggest, coding: true }; }
    });
    var legacy = matchKnowledgeDomain(sentence);
    if (legacy) {
      // 旧校园/通用领域命中数（按词典键计数）
      var hits = 0;
      for (var i = 0; i < KNOWLEDGE_DOMAINS.length; i++) {
        if (KNOWLEDGE_DOMAINS[i][0] === legacy) {
          KNOWLEDGE_DOMAINS[i][1].forEach(function (kw) { if (low.indexOf(kw.toLowerCase()) >= 0) hits++; });
          break;
        }
      }
      var legacyScore = Math.max(1, hits);
      if (!best || legacyScore > bestScore) best = { topic: legacy, suggest: suggestionForDomain(legacy), coding: false };
    }
    return best;
  }

  function findBlindSpots(rounds) {
    var counts = {};
    var caseEvidence = {};    // domain → [{weekday,time,platform,snippet}]
    var domainSuggest = {};

    (rounds || []).forEach(function (round) {
      var sentences = v14BlindCandidateSentences(round);
      var seenThisRound = {};  // 同一轮同一领域只计一次
      sentences.forEach(function (q) {
        var looksLikeQuestion = /[?？]/.test(q)
          || /怎么|为什么|到底|有没有|是不是|如何|哪些|什么|吗|啥|怎么办|哪一/.test(q)
          || /卡住|卡壳|没思路|纠结|犹豫|报错|失败|溢出|裁切|模糊|打不开|用不了|不显示|丢失|太慢|差距/.test(q);
        var matched = v14MatchBlindDomain(q);
        if (!matched) return;
        // 非提问、非问题句（纯陈述需求）不计入盲区，避免把任务清单当卡点
        if (!looksLikeQuestion && !(matched.coding && /报错|失败|打不开|用不了|不显示|丢失|太慢|为什么|怎么办/.test(q))) return;
        var domain = matched.topic;
        if (seenThisRound[domain]) return;
        seenThisRound[domain] = true;

        counts[domain] = (counts[domain] || 0) + 1;
        domainSuggest[domain] = matched.suggest;
        if (!caseEvidence[domain]) caseEvidence[domain] = [];
        if (caseEvidence[domain].length < 8) {
          caseEvidence[domain].push({
            weekday: round.weekday || '某日',
            time: round.time || '',
            platform: round.platform || '未知',
            snippet: v14Clip(q, 46)
          });
        }
      });
    });

    var blind = [];
    for (var domain in counts) {
      if (counts[domain] < 2) continue;  // 真实重复卡点才进入高频盲区，绝不用单句/假数据凑数
      var caseList = caseEvidence[domain] || [];
      // 代表性案例：优先真正的提问句（为什么/是什么/怎么），惩罚"文件+任务书"类启动需求句
      var caseScore = function (c) {
        var s = String(c.snippet || '');
        var sc = 0;
        if (/[?？]/.test(s)) sc += 2;
        if (/为什么|为啥|是什么|什么是|怎么|如何|区别|原理|机制|哪些/.test(s)) sc += 2;
        if (s.length <= 34) sc += 1;
        if (/文件「|任务书|有什么办法能完成|请继续参考|本阶段|再次确认|全站|CDN/.test(s)) sc -= 4;
        if (/报错|失败|打不开|用不了|不显示|丢失/.test(s)) sc += 1;
        return sc;
      };
      var bestCase = caseList.slice().sort(function (a, b) { return caseScore(b) - caseScore(a); })[0]
        || { weekday: '某日', time: '', platform: '', snippet: '' };
      var mainEvidence = '跨 ' + counts[domain] + ' 轮真实对话重复出现（共收录 ' + caseList.length + ' 条原话案例）';
      var caseStr = '  代表性案例：' + bestCase.weekday + (bestCase.time ? ' ' + bestCase.time : '')
        + (bestCase.platform ? ' · ' + bestCase.platform : '') + ' 的「' + bestCase.snippet + '」';
      blind.push({
        topic: domain,
        frequency: counts[domain],
        suggestion: domainSuggest[domain] || suggestionForDomain(domain),
        evidence: mainEvidence + caseStr,
        resumePrompt: '',
        _caseList: caseList,
        _bestCase: bestCase
      });
    }

    blind.sort(function (a, b) { return b.frequency - a.frequency; });
    var seen = {};
    return blind.filter(function (b) {
      if (seen[b.topic]) return false;
      seen[b.topic] = true;
      return true;
    }).slice(0, 5);
  }

  /* ===========================================================
   * 八、续聊启动词 + headline + nextWeekTodos（V1.2 全升级）
   * =========================================================== */
  function buildResumePrompt(kind, item) {
    if (kind === 'unfinished') {
      return '上周我在推进【' + item.subject + '】时卡住了没收尾。当时提到：'
        + (item.reason || item.evidence || '').slice(0, 80)
        + '。请帮我拆成"今天 20 分钟内能立刻动手"的第一步——要具体、可执行、不超过 3 句。';
    }
    if (kind === 'blind') {
      var freq = item.frequency || 2;
      var caseSnippet = '';
      var bc = item._bestCase || (item._caseList && item._caseList[0]);
      if (bc) caseSnippet = '（例如：' + bc.snippet + '）';
      return '上周我反复问了 ' + freq + ' 次关于【' + item.topic + '】的问题' + caseSnippet + '。请用最朴素的话重新讲一遍：\n'
        + '1. 关键判别点是什么？\n'
        + '2. 最容易踩的坑有哪些？\n'
        + '3. 给我 1 道能立刻检验自己掌握程度的小题。';
    }
    return '';
  }

  function buildHeadline(report) {
    var meta = report.meta || {};
    var parts = [];
    if (meta.totalRounds > 0) {
      parts.push('本周 ' + meta.totalRounds + ' 轮对话覆盖 ' + (meta.activeDays || 0) + ' 天' + (meta.peakDay ? '，峰值在' + meta.peakDay : ''));
    }

    // 项目/工具轨迹（真实可追溯，替代空泛的"工具折腾占比最高"）
    var tt = report.techTrace;
    if (tt && tt.projects && tt.projects.length) {
      parts.push('涉及 ' + tt.projects.slice(0, 3).map(function (p) { return p.name.replace(/（.*?）/g, ''); }).join('、') + (tt.projects.length > 3 ? ' 等 ' + tt.projects.length + ' 个项目' : ''));
    } else if (report.topics && report.topics[0]) {
      parts.push(report.topics[0].name + '类对话占比最高（' + report.topics[0].percent + '%）');
    }

    var openBugs = (tt && tt.bugs || []).filter(function (b) { return b.status === '未在对话中闭环'; });
    if (openBugs.length) {
      parts.push(openBugs.length + ' 个问题未闭环：' + openBugs.slice(0, 2).map(function (b) { return v14Clip(b.message, 22); }).join('；'));
    } else if ((report.unfinished || []).length) {
      parts.push('待跟进：' + report.unfinished.slice(0, 2).map(function (u) { return v14Clip(u.title, 20); }).join('；'));
    }
    if ((report.blindSpots || []).length && !openBugs.length) {
      parts.push('高频卡点：' + report.blindSpots[0].topic);
    }
    return parts.join('；') + '。';
  }

  // V1.4：下周行动必须是从未闭环下一步 / 具体 Bug / 盲区建议派生的可执行动作
  function buildNextWeekTodos(report) {
    var todos = [];
    var seen = {};
    var idx = 1;
    function push(text, priority, estimate, source) {
      text = v14Clip(String(text || '').replace(/^[A-Z]?\d?[.、)\s]*/, ''), 96);
      if (text.length < 6) return;
      var key = text.replace(/[\s，。、；;：:！!？?「」【】《》"'`（）()]+/g, '').slice(0, 24);
      if (seen[key]) return;
      seen[key] = true;
      todos.push({ id: 't' + (idx++), text: text, priority: priority || 'P1', estimate: estimate || 25, done: false, source: source || '' });
    }

    // 1) 未闭环事项的具体下一步（最高优先级）
    (report.unfinished || []).forEach(function (u) {
      push(u.nextAction || ('推进【' + u.title + '】并给出明确结果'), u.priority || 'P1', u.priority === 'P0' ? 30 : 25, 'unfinished:' + (u.subject || u.title));
    });

    // 2) 未闭环/待复测 Bug
    ((report.techTrace && report.techTrace.bugs) || []).forEach(function (b) {
      if (b.status === '未在对话中闭环') {
        push('复现并修复「' + v14Clip(b.message, 30) + '」（' + ((b.scope && b.scope.project) || b.platform) + '），保留报错与验证记录', 'P0', 30, 'bug:' + b.key);
      }
    });

    // 3) 高频盲区的定制建议（与未闭环动作去重）
    (report.blindSpots || []).slice(0, 3).forEach(function (b) {
      push(b.suggestion, b.frequency >= 5 ? 'P0' : 'P1', 20, 'blind:' + b.topic);
    });

    // 4) 核心重点里的 action 补充
    (report.keyFocus || []).forEach(function (f) {
      if (f.action) push(f.action, f.priority === 'P2' ? 'P1' : (f.priority || 'P1'), 25, 'focus:' + f.title.slice(0, 12));
    });

    // 兜底：真实数据条目不足时只给一条通用筛选动作，不造多条假待办
    if (!todos.length) {
      push('把本周报告中的未闭环事项逐条核对，挑出最重要的 1 件拆成 25 分钟第一步', 'P1', 20, 'fallback');
    }

    todos.sort(function (a, b) {
      if (a.priority !== b.priority) return a.priority === 'P0' ? -1 : 1;
      return (a.estimate || 0) - (b.estimate || 0);
    });
    // 重排 id
    return todos.slice(0, 5).map(function (t, i) { t.id = 't' + (i + 1); return t; });
  }

  /* ===========================================================
   * 九、Agent 参与分布（V1.3 新增）
   * =========================================================== */
  var AGENT_COLORS = {
    'TRAE': '#22C55E',
    'TRAE CN': '#22C55E',
    'Antigravity': '#F59E0B',
    'WorkBuddy': '#0EA5E9',
    'Claude Code': '#F0C26D',
    'Claude': '#F0C26D',
    'Codex': '#3B82F6',
    'Cursor': '#8B5CF6',
    'Gemini': '#EC4899',
    '豆包': '#06B6D4',
    'DeepSeek': '#14B8A6',
    'Kimi': '#F43F5E',
    'ChatGPT': '#6366F1',
    '其他': '#9CA3AF',
    '本地 Agent': '#A78BFA'
  };

  function agentDistribution(rounds) {
    var counts = {};
    rounds.forEach(function (r) {
      var p = String(r.platform || '其他').trim() || '其他';
      counts[p] = (counts[p] || 0) + 1;
    });
    var total = rounds.length || 1;
    var arr = [];
    for (var name in counts) {
      arr.push({ name: name, count: counts[name], percent: Math.round((counts[name] / total) * 100) });
    }
    arr.sort(function (a, b) { return b.count - a.count; });
    // 补颜色
    return arr.map(function (a) {
      return {
        name: a.name,
        count: a.count,
        percent: a.percent,
        color: AGENT_COLORS[a.name] || '#9CA3AF'
      };
    });
  }

  /* ===========================================================
   * 十、关键节点快照（V1.3 新增：从已完成/未闭环/盲区里提炼 5 条最关键）
   * =========================================================== */
  function buildRoundHighlights(report, rounds) {
    var highlights = [];

    // 1) 最有代表性的已完成（取前 3 条，不同 subject）
    var used = {};
    (report.achievements || []).slice(0, 3).forEach(function (a) {
      if (!a.subject) return;
      var platform = a.platform || '未知';
      // URL 不能按固定 24 字硬切（会把完整仓库地址切成 https://github.com/ 假象）：
      // 含链接的 detail 放宽到 90 字整体保留，普通 detail 仍按 24 字裁剪
      var detailTxt = String(a.detail || '');
      var detailClip = detailTxt
        ? (/(?:https?:\/\/|file:)/.test(detailTxt) ? v14Clip(detailTxt, 90) : v14Clip(detailTxt, 24))
        : '';
      highlights.push({
        date: a._date || '', weekday: a._weekday || '', time: a._time || '',
        platform: platform,
        kind: 'breakthrough',
        summary: v14Clip(a.title, 46) + (detailClip ? ' · ' + detailClip : '')
      });
      used[a.subject] = true;
    });

    // 2) 最严重的未闭环（状态优先级，其次搁置时长）
    var una = (report.unfinished || [])[0];
    if (una) {
      highlights.push({
        date: una._date || '', weekday: una._weekday || '', time: una._time || '',
        platform: una.platform || ((una.agents || [])[0]) || '未知',
        kind: 'warning',
        summary: '「' + una.title + '」' + v14Clip(una.currentStatus || una.reason || '', 42)
      });
    }

    // 3) 盲区最高频：直接用真实案例自带的 Agent/时间
    if (highlights.length < 5) {
      var b = (report.blindSpots || [])[0];
      if (b) {
        var c = b._bestCase || (b._caseList && b._caseList[0]) || null;
        highlights.push({
          date: c ? (c.date || '') : '',
          weekday: c ? c.weekday : '', time: c ? c.time : '',
          platform: c ? c.platform : '未知',
          kind: 'knowledge-gap',
          summary: '跨 ' + b.frequency + ' 轮反复出现【' + b.topic + '】' + (c ? ' · 例如「' + c.snippet + '」' : '')
        });
      }
    }

    return highlights.slice(0, 5);
  }

  /* ===========================================================
   * 十一、本地规则引擎主入口（V1.2 + V1.3）
   * =========================================================== */
  function analyzeLocal(rounds, baseReport) {
    // 0) V1.4 技术轨迹：工具 / 项目模块 / 报错（全部来自真实轮次）
    var techTrace = extractTechTrace(rounds);

    // 1) V1.4 成果识别：会话记忆拆条 + 同轮完成宣称（产物/验证双门槛）
    var achList = extractAchievementItems(rounds);

    // 1b) 回退：校园/口语类成果（如示例数据"跑通了实验代码"），
    //     仅当 V1.4 未覆盖同标题/同主题时用旧匹配补充，且不放松规格句门槛。
    var achTitleKeys = {};
    var achSubjectKeys = {};
    achList.forEach(function (a) {
      achTitleKeys[String(a.title || '').replace(/[\s，。、；;：:！!？?「」【】《》"'`（）()]+/g, '').slice(0, 24)] = true;
      if (a.subject) achSubjectKeys[a.subject] = true;
    });
    var fallbackAch = [];
    rounds.forEach(function (round) {
      var ach = matchAchievement(round);
      if (!ach) return;
      // 规格元话语（用户给 AI 的需求原文）不得作为成果回流
      var userClean = cleanUserIntent(round.user);
      if (v14IsSpec(userClean) && !/(?:已(?:修复|部署|提交|验证)|https?:\/\/|[0-9a-f]{7,40})/i.test(String(round.ai || ''))) return;
      var tKey = String(ach.title || '').replace(/[\s，。、；;：:！!？?「」【】《》"'`（）()]+/g, '').slice(0, 24);
      if (achTitleKeys[tKey]) return;
      if (achSubjectKeys[ach.subject] && achList.length >= 6) return;
      achTitleKeys[tKey] = true;
      if (ach.subject) achSubjectKeys[ach.subject] = true;
      fallbackAch.push({
        title: ach.title, subject: ach.subject, detail: '', evidence: ach.evidence,
        platform: round.platform || '未知', artifacts: [],
        _date: ach._date, _time: ach._time, _weekday: ach._weekday
      });
    });
    achList = achList.concat(fallbackAch).slice(0, 20);

    // 2) abandoned：只扫清洗后的真实用户意图（避免 AI 回声误判）
    var rawAban = [];
    rounds.forEach(function (round) {
      var userOnlyRound = {
        user: cleanUserIntent(round.user), ai: '',
        date: round.date, time: round.time, weekday: round.weekday, platform: round.platform
      };
      if (!userOnlyRound.user) return;
      var a = matchAbandoned(userOnlyRound);
      if (a) { a._platform = round.platform || '未知'; rawAban.push(a); }
    });
    var abanList = mergeAbandoned(rawAban);

    // 3) V1.4 未闭环打捞（用户意图 + 同轮闭环判定 + Agent 标识 + 上下文/状态/下一步）
    var unaList = extractUnfinishedItems(rounds);
    // 3b) 已明确放弃的主题不再进入未闭环（与旧 mergeUnfinished 互斥逻辑一致）
    if (abanList.length) {
      var abanKeys = abanList.map(function (a) {
        return String(a.subject || a.title || '').replace(/[\s，。、；;：:！!？?「」【】《》"'`（）()]+/g, '').toLowerCase();
      }).filter(function (s) { return s.length >= 2; });
      unaList = unaList.filter(function (u) {
        var keys = [u.title, u.subject, u.context].map(function (s) {
          return String(s || '').replace(/[\s，。、；;：:！!？?「」【】《》"'`（）()]+/g, '').toLowerCase();
        });
        for (var i = 0; i < abanKeys.length; i++) {
          var ak = abanKeys[i];
          for (var j = 0; j < keys.length; j++) {
            var uk = keys[j];
            if (uk && (uk.indexOf(ak) >= 0 || (ak.length >= 4 && ak.indexOf(uk) >= 0 && uk.length >= 4))) return false;
          }
        }
        return true;
      });
    }

    // 4) V1.4 盲区（真实提问轮次，同轮同域去重，≥2 轮，带案例）
    var blindList = findBlindSpots(rounds);

    // 5) 组装 report
    var report = {};
    report.meta = JSON.parse(JSON.stringify(baseReport.meta));
    report.topics = baseReport.topics;
    report.dailyActivity = baseReport.dailyActivity;

    // Agent 参与分布
    report.meta.agentDistribution = agentDistribution(rounds);
    report.techTrace = techTrace;

    report.achievements = achList.map(function (a) {
      return {
        title: a.title, subject: a.subject, detail: a.detail || '',
        evidence: a.evidence, platform: a.platform || '未知',
        artifacts: Array.isArray(a.artifacts) ? a.artifacts : [],
        _date: a._date || '', _time: a._time || '', _weekday: a._weekday || ''
      };
    });

    report.unfinished = unaList.map(function (u) {
      u.resumePrompt = buildResumePrompt('unfinished', u);
      return u;
    });

    report.abandoned = abanList.map(function (a) {
      return { title: a.title, subject: a.subject, evidence: a.evidence, platform: a._platform || '未知' };
    });

    report.blindSpots = blindList.map(function (b) {
      b.resumePrompt = buildResumePrompt('blind', b);
      return b;
    });

    // 6) 核心重点 + 关键节点（preReport 必须带 techTrace）
    var preReport = {
      meta: report.meta, topics: report.topics, techTrace: report.techTrace,
      achievements: report.achievements,
      unfinished: report.unfinished,
      blindSpots: report.blindSpots
    };
    report.keyFocus = buildKeyFocus(preReport);
    report.roundHighlights = buildRoundHighlights(preReport, rounds);

    report.headline = buildHeadline(report);
    report.nextWeekTodos = buildNextWeekTodos(report);
    report.meta.mode = 'local';

    return report;
  }

  /* ===========================================================
   * 十、BYOK LLM 直连（V1.2：同步升级 SYSTEM_PROMPT）
   * =========================================================== */
  var LLM_SYSTEM_PROMPT = [
    '你是 AI 对话雷达的深度分析引擎。以下是一名用户本周与 AI 的全部对话轮次。',
    '请分析并严格按照下方 JSON Schema 输出，所有字段必须存在。',
    '',
    'JSON Schema：',
    '{',
    '  "headline": "一句话本周主题总结，不超过 60 字，要具体、带数字",',
    '  "achievements": [{ "title": "具体成果标题：动词短语 + 对象（禁止"搞定X"模板，如"跑通了蓝桥杯的参数校验报错"）", "subject": "该成果的主题对象", "evidence": "周X HH:MM · 动作 + 结果（禁止"已在对话中确认"这类自证话术）" }],',
    '  "unfinished": [{ "title": "未闭环事项（用具体对象名，如"蓝桥杯报名"）", "subject": "主题对象", "reason": "人话转述：卡在哪 + 卡了多久（禁止贴对话原文片段）", "context": "用户最近一次提出该事项的原话摘录（≤120字，必须真实）", "currentStatus": "当前状态：AI 做到哪一步 / 等待谁确认 / 仍报什么错", "nextAction": "下一步具体跟进动作（谁做、做什么、验证标准）", "agents": ["来源 Agent 平台名，可多个"], "evidence": "周X HH:MM · Agent · 已搁置 N 天", "resumePrompt": "一段让 AI 直接接着干的 Prompt，开头写「上周我在推进【X】时卡住了没收尾…」" }],',
    '  "abandoned": [{ "title": "已放弃事项（如"放弃参与蓝桥杯"）", "subject": "主题对象", "evidence": "周X HH:MM · 对话中明确提到放弃信号" }],',
    '  "keyFocus": [{ "title": "本周核心重点（如"本周重心：工具折腾"）", "reason": "为什么重要（带数字，如"占比 32%"）", "priority": "P0 或 P1" }],',
    '  "blindSpots": [{ "topic": "盲区名", "frequency": 3, "suggestion": "具体建议（20 字内）", "evidence": "周X HH:MM · 真实案例：用户原话 ≤30 字", "resumePrompt": "一段让 AI 直接帮你拆盲区的 Prompt" }],',
    '  "nextWeekTodos": [{ "text": "可执行具体动作（≤25 字）", "priority": "P0 或 P1", "estimate": 30, "done": false }]',
    '}',
    '',
    '规则：',
    '- achievements 最多 8 条，每条 title 用动词短语（跑通/提交/发布/完成）+ 具体对象，禁止"搞定X"模板。',
    '- unfinished 最多 5 条，reason 必须是人话转述（禁止贴对话原文），明确放弃的事项进 abandoned 不进 unfinished。',
    '- abandoned 只收用户明确说"算了/放弃/不搞了"的事项，最多 3 条。',
    '- keyFocus 最多 3 条，覆盖：Top 话题（占比 ≥20%）、最大未闭环（搁置 ≥3 天）、最大盲区（被卡 ≥3 次），每条带"为什么重要"的数字依据。',
    '- blindSpots 取跨轮次重复提问 ≥ 2 次的知识域，最多 5 条不重复，每条 evidence 里必须有一段 ≤30 字的真实用户原话案例引用。',
    '- nextWeekTodos 3-5 条，每条必须是具体可执行动作，带 priority（P0 优先级）和 estimate（分钟预估），P0 优先排前。',
    '- 所有字符串必须用中文；不要解释，只输出 JSON 对象。'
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

  function normalizeLlmResponse(llmObj, baseReport, rounds) {
    rounds = rounds || [];
    var report = {};
    report.meta = JSON.parse(JSON.stringify(baseReport.meta));
    report.topics = baseReport.topics;
    report.dailyActivity = baseReport.dailyActivity;
    report.headline = String(llmObj.headline || baseReport.headline || '').slice(0, 120);

    function cleanList(arr, fallback) {
      if (!Array.isArray(arr) || !arr.length) return fallback;
      return arr.map(function (it) {
        if (!it || typeof it !== 'object') return null;
        return JSON.parse(JSON.stringify(it));
      }).filter(Boolean);
    }

    report.achievements = cleanList(llmObj.achievements, []).map(function (a) {
      a.detail = a.detail || '';
      a.artifacts = Array.isArray(a.artifacts) ? a.artifacts : [];
      a.platform = a.platform || 'LLM 综合';
      return a;
    });
    report.unfinished = cleanList(llmObj.unfinished, []).map(function (u) {
      u.context = u.context || u.evidence || '';
      u.currentStatus = u.currentStatus || u.reason || '';
      u.nextAction = u.nextAction || '';
      u.agents = Array.isArray(u.agents) && u.agents.length ? u.agents : (u.platform ? [u.platform] : []);
      u.platform = u.platform || (u.agents[0] || '未知');
      return u;
    });
    report.abandoned = cleanList(llmObj.abandoned, []);
    report.keyFocus = cleanList(llmObj.keyFocus, []).map(function (f) {
      f.scope = f.scope || '';
      f.tools = Array.isArray(f.tools) ? f.tools : [];
      f.bugs = Array.isArray(f.bugs) ? f.bugs : [];
      f.action = f.action || '';
      return f;
    });
    report.blindSpots = cleanList(llmObj.blindSpots, []).map(function (b) {
      b._caseList = Array.isArray(b._caseList) ? b._caseList : [];
      return b;
    });

    // V1.4：技术轨迹始终由本地证据引擎补充（LLM 不允许编造工具/报错）
    report.techTrace = extractTechTrace(rounds || []);

    // 兜底 resumePrompt
    report.unfinished.forEach(function (u) {
      if (!u.resumePrompt) u.resumePrompt = buildResumePrompt('unfinished', u);
    });
    report.blindSpots.forEach(function (b) {
      if (!b.resumePrompt) b.resumePrompt = buildResumePrompt('blind', b);
    });

    if (!report.keyFocus.length) report.keyFocus = buildKeyFocus(report);
    report.roundHighlights = buildRoundHighlights(report, rounds || []);
    if (!report.headline) report.headline = buildHeadline(report);

    report.nextWeekTodos = cleanList(llmObj.nextWeekTodos, buildNextWeekTodos(report));
    report.nextWeekTodos.forEach(function (t, i) {
      if (!t.id) t.id = 't' + (i + 1);
      if (t.done == null) t.done = false;
      if (!t.priority) t.priority = 'P1';
      if (typeof t.estimate !== 'number') t.estimate = 20;
    });

    report.meta.mode = 'llm';
    return report;
  }

  function tryParseJson(text) {
    function asObj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : null; }
    try { var d = asObj(JSON.parse(String(text || '').trim())); if (d) return d; } catch (e) {}
    var m = String(text || '').match(/\{[\s\S]*\}/);
    if (m) { try { return asObj(JSON.parse(m[0])); } catch (e) { return null; } }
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
        return normalizeLlmResponse(obj, baseReport, rounds);
      });
  }

  /* ===========================================================
   * 十一、统一入口 + 持久化
   * =========================================================== */
  function analyze(opts) {
    opts = opts || {};
    var segments = Array.isArray(opts.segments) ? opts.segments : [];
    var llmCfg = opts.llmConfig || null;
    var recentDays = Number(opts.recentDays) || 0;
    var dateRange = opts.dateRange || null;
    var hasDateRange = !!(dateRange && dateRange.start && dateRange.end);

    // 自定义时间区间优先；否则沿用 recentDays 近 N 天；两者皆无则全量
    var parseOpts = hasDateRange
      ? { dateRange: { start: String(dateRange.start), end: String(dateRange.end) } }
      : (recentDays > 0 ? { recentDays: recentDays } : undefined);

    var parsed = (global.RadarParser || {}).parseSegments
      ? global.RadarParser.parseSegments(segments, parseOpts)
      : { report: { meta: { mode: 'local', dateRange: '', totalRounds: 0, totalChars: 0, activeDays: 0, peakDay: '' }, topics: [], dailyActivity: [], headline: '' }, rounds: [], filteredOutRounds: 0 };

    var rounds = parsed.rounds || [];
    var baseReport = parsed.report;
    var filteredOutRounds = parsed.filteredOutRounds || 0;

    if (llmCfg && llmCfg.enabled && llmCfg.apiKey && llmCfg.baseUrl && llmCfg.model) {
      return analyzeByLLM(rounds, baseReport, llmCfg)
        .then(function (report) {
          return { report: report, source: 'llm', filteredOutRounds: filteredOutRounds };
        })
        .catch(function (err) {
          var localReport = analyzeLocal(rounds, baseReport);
          localReport.meta.mode = 'local-fallback';
          localReport._llmError = err && err.message ? err.message : String(err);
          return { report: localReport, source: 'local-fallback', error: localReport._llmError, filteredOutRounds: filteredOutRounds };
        });
    }

    return Promise.resolve({ report: analyzeLocal(rounds, baseReport), source: 'local', filteredOutRounds: filteredOutRounds });
  }

  /* ---------- localStorage 持久化 ---------- */
  function safeGet(key) { try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
  function safeSet(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
  function safeDel(key) { try { localStorage.removeItem(key); } catch (e) {} }

  function saveReport(r) { safeSet(LS_REPORT, r); }
  function loadReport() { return safeGet(LS_REPORT); }
  function clearReport() { safeDel(LS_REPORT); }
  function saveTodos(t) { safeSet(LS_TODOS, t); }
  function loadTodos() { return safeGet(LS_TODOS); }
  function clearTodos() { safeDel(LS_TODOS); }
  function saveLlmConfig(c) { safeSet(LS_CFG, c); }
  function loadLlmConfig() { var c = safeGet(LS_CFG); if (!c) return { enabled: false, baseUrl: '', apiKey: '', model: '' }; return c; }
  function clearLlmConfig() { safeDel(LS_CFG); }

  global.RadarAnalyzer = {
    analyze: analyze,
    saveReport: saveReport, loadReport: loadReport, clearReport: clearReport,
    saveTodos: saveTodos, loadTodos: loadTodos, clearTodos: clearTodos,
    saveLlmConfig: saveLlmConfig, loadLlmConfig: loadLlmConfig, clearLlmConfig: clearLlmConfig,
    _DICT: {
      COMPLETE_VERBS: COMPLETE_VERBS, UNFINISHED_SIGNALS: UNFINISHED_SIGNALS,
      ABANDON_SIGNALS: ABANDON_SIGNALS, SUBJECT_KEYWORDS: SUBJECT_KEYWORDS,
      KNOWLEDGE_DOMAINS: KNOWLEDGE_DOMAINS
    },
    _v14: {
      cleanUserIntent: cleanUserIntent,
      extractArtifacts: extractArtifacts,
      extractTechTrace: extractTechTrace,
      extractAchievementItems: extractAchievementItems,
      extractUnfinishedItems: extractUnfinishedItems,
      findBlindSpots: findBlindSpots,
      buildKeyFocus: buildKeyFocus,
      closureInfo: closureInfo,
      matchStream: matchStream,
      inferProject: inferProject
    }
  };

})(window);
