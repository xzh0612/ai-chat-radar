/**
 * AI 对话雷达 · 本地解析器（极速本地扫描）
 * 职责：
 *  1. 对话切分兜底：识别 User:/AI:、我:/豆包:、时间戳等格式；无标记纯文本按空行段落切分
 *  2. 本地规则引擎：5 大话题加权词典分类、7 天活跃统计
 *  3. 输出严格遵循 SPEC.md 第 7 节 JSON 协议的报告对象
 */
(function (global) {
  'use strict';

  var PLATFORMS = ['豆包', 'DeepSeek', 'Kimi', 'ChatGPT', 'Gemini', '其他'];
  var AGENT_PLATFORMS = ['TRAE', 'Claude Code', 'Claude', 'Codex', 'Cursor', 'Gemini'];
  // V1.2：8 类细分，"其他"占比硬控 ≤15%
  var TOPIC_NAMES = ['竞赛项目', '课程作业', '实习求职', '内容创作', '工具折腾', '学习备考', '生活日常', '其他'];
  var WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  var JS_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  // 8 大话题加权词典（V1.2 重构：关键词重映射，每类 ≥6 个高权重词，其他占比自然 ≤15%）
  var TOPIC_KEYWORDS = {
    '竞赛项目': [
      ['比赛', 4], ['竞赛', 5], ['大赛', 4], ['创新赛', 5], ['蓝桥杯', 5], ['挑战杯', 5],
      ['报名', 3], ['提交', 4], ['作品', 3], ['赏金', 3], ['算法题', 4], ['ACM', 4],
      ['408', 4], ['初赛', 3], ['决赛', 3], ['demo', 3], ['原型', 3], ['赛道', 4], ['线上赛', 3]
    ],
    '课程作业': [
      ['作业', 4], ['实验报告', 5], ['实验代码', 5], ['错题本', 4], ['错题集', 4], ['期末', 4],
      ['期末前', 3], ['课程设计', 5], ['小组作业', 4], ['答辩', 5], ['课程论文', 4], ['课程项目', 4],
      ['quiz', 3], ['小测', 3], ['lab', 3], ['assignment', 3], ['作业截止', 4]
    ],
    '实习求职': [
      ['简历', 5], ['简历优化', 5], ['简历要点', 5], ['求职', 4], ['实习', 4], ['面试', 5],
      ['offer', 5], ['笔试', 5], ['一面', 4], ['二面', 4], ['三面', 4], ['项目经历', 4],
      ['大厂', 3], ['字节', 3], ['阿里', 3], ['腾讯', 3], ['简历更新', 5], ['职业规划', 3], ['秋招', 5], ['春招', 5]
    ],
    '内容创作': [
      ['小红书', 5], ['自媒体', 5], ['变现', 5], ['流量', 4], ['起号', 5], ['简介', 3],
      ['选题', 4], ['内容方向', 5], ['发布', 3], ['笔记', 3], ['干货', 4], ['笔记标题', 4],
      ['话题标签', 4], ['封面', 4], ['曝光', 3], ['引流', 4], ['运营', 3], ['个人ip', 5],
      ['文案', 2], ['公众号', 4], ['广告', 2], ['涨粉', 4], ['粉丝', 3], ['带货', 4]
    ],
    '工具折腾': [
      ['代码', 3], ['报错', 5], ['bug', 5], ['调试', 5], ['跑通', 5], ['修复', 5],
      ['重构', 4], ['部署', 4], ['CI/CD', 5], ['github', 3], ['git', 3], ['commit', 3],
      ['PR', 4], ['pull request', 4], ['push', 3], ['merge', 3], ['pandas', 4], ['matplotlib', 4],
      ['csv', 3], ['groupby', 3], ['playwright', 4], ['agent', 3], ['trae', 3], ['claude', 3],
      ['codex', 3], ['cursor', 3], ['canvas', 4], ['svg', 4], ['localhost', 3], ['server', 3],
      ['config', 3], ['环境', 3], ['依赖', 3], ['版本', 2], ['冲突', 4], ['构建失败', 5],
      ['canvas', 4], ['svg', 4], ['node', 3], ['npm', 3], ['python', 3], ['api', 3], ['接口', 3],
      ['json', 3], ['jsonl', 3], ['js', 3], ['html', 3], ['css', 3], ['javascript', 3],
      ['前端', 3], ['后端', 3], ['程序', 2], ['脚本', 3], ['api key', 4], ['token', 3],
      ['sandbox', 4], ['权限错误', 5], ['cors', 4], ['403', 4], ['404', 3], ['500错误', 5],
      ['localhost', 3], ['端到端', 4], ['自动化', 3], ['cli', 3], ['启动器', 3]
    ],
    '学习备考': [
      ['高数', 5], ['考研', 5], ['泰勒', 5], ['极限', 4], ['中值定理', 5], ['罗尔', 4],
      ['拉格朗日', 4], ['等价无穷小', 5], ['洛必达', 4], ['微积分', 4], ['线性代数', 4],
      ['概率论', 4], ['专业课', 4], ['复习', 3], ['论文', 4], ['考试', 3], ['英语', 3],
      ['四六级', 4], ['笔记', 2], ['证明题', 4], ['辅助函数', 4], ['求导', 3], ['积分', 3],
      ['刷题', 3], ['网课', 3], ['知识点', 2], ['概念', 1], ['数学', 3], ['数据库', 4],
      ['范式', 4], ['函数依赖', 4], ['bcnf', 5], ['3nf', 4], ['候选码', 5], ['无损连接', 5],
      ['分解', 3], ['python', 2], ['乱码', 4], ['编码', 3], ['savefig', 4]
    ],
    '生活日常': [
      ['天气', 5], ['食堂', 5], ['吃什么', 4], ['奶茶', 5], ['热量', 4], ['外卖', 4],
      ['周末', 2], ['睡觉', 4], ['宿舍', 4], ['衣服', 3], ['快递', 4], ['社团', 4],
      ['通知', 3], ['招新', 4], ['聚餐', 4], ['地铁', 3], ['带伞', 4], ['下雨', 4],
      ['气温', 4], ['零食', 3], ['减肥', 3], ['健身', 3], ['校园', 3], ['生活', 2],
      ['推荐', 2], ['好玩', 3], ['午饭', 3], ['晚饭', 3], ['早餐', 3], ['咖啡', 3], ['逛街', 3]
    ],
    '其他': [
      // 其他类关键词尽量少，让真正的闲聊类归到生活日常
      ['电影', 3], ['电影推荐', 3], ['追剧', 3], ['综艺', 3], ['游戏', 3], ['音乐', 3],
      ['小说', 3], ['闲聊', 3], ['随便聊聊', 3], ['无聊', 2], ['八卦', 2], ['段子', 2], ['星座', 2]
    ]
  };

  var USER_SPEAKER_RE = /^(User|You|我|用户|提问|问|Q|Human)\s*[:：]\s*/i;
  var AI_SPEAKER_RE = /^(AI|Assistant|ChatGPT|GPT|Claude|豆包|DeepSeek|Kimi|Gemini|通义千问|通义|文心一言|文心|讯飞星火|智谱清言|助手|机器人|Bot)\s*[:：]\s*/i;

  var PLATFORM_NAMES = ['豆包', 'DeepSeek', 'Kimi', 'ChatGPT', 'Gemini'];

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function normalizeWeekday(token) {
    if (!token) return null;
    var t = String(token).trim().replace(/^星期/, '周');
    if (t === '周天') t = '周日';
    return WEEKDAYS.indexOf(t) >= 0 ? t : null;
  }

  function isValidYMD(y, m, d) {
    var dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function normalizeDate(y, m, d) {
    var yy = Number(y), mm = Number(m), dd = Number(d);
    if (!isValidYMD(yy, mm, dd)) return null;
    return yy + '-' + pad2(mm) + '-' + pad2(dd);
  }

  function weekdayFromISO(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return null;
    var dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return JS_WEEKDAYS[dt.getDay()];
  }

  function formatDotDate(iso) {
    return iso ? iso.replace(/-/g, '.') : '';
  }

  function todayISO() {
    var now = new Date();
    return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
  }

  function todayWeekday() {
    return JS_WEEKDAYS[new Date().getDay()];
  }

  // 解析行首的日期 / 星期 / 时间戳，返回剩余文本
  function extractPrefix(line) {
    var rest = line.trim();
    var date = null, time = null, weekday = null;
    var m;

    // 完整日期：[2026-12-14 09:12] / 2026/12/14 09:12 / 2026年12月14日
    var fullDateRe = /^[\[【(（]?\s*(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\s*日)?(?:[T\s]+(\d{1,2}):(\d{2})(?::\d{2})?)?\s*[\]】)）]?\s*(?:[-–—|·]\s*)?/;
    m = rest.match(fullDateRe);
    if (m) {
      date = normalizeDate(m[1], m[2], m[3]);
      if (m[4]) time = pad2(m[4]) + ':' + m[5];
      rest = rest.slice(m[0].length);
      return { date: date, time: time, weekday: date ? weekdayFromISO(date) : null, rest: rest };
    }

    // 短日期：12-14 / 12/14 / 12月14日（避免误伤 1/2、10.5 元等分数或小数）
    var shortDateRe = /^([\[【(（]?)\s*(\d{1,2})\s*([-/.月])\s*(\d{1,2})(\s*日)?(?:[T\s]+(\d{1,2}):(\d{2}))?\s*([\]】)）]?)\s*([-–—|·]\s*)?/;
    m = rest.match(shortDateRe);
    if (m) {
      var hasBracket = !!(m[1] && m[8]);
      var hasCN = m[3] === '月' || !!m[5];
      var hasTime = !!m[6];
      var hasSep = !!m[9];
      var afterShort = rest.slice(m[0].length);
      var followedBySpeaker = USER_SPEAKER_RE.test(afterShort) || AI_SPEAKER_RE.test(afterShort);
      if (hasBracket || hasCN || hasTime || hasSep || followedBySpeaker) {
        var year = new Date().getFullYear();
        date = normalizeDate(year, m[2], m[4]);
        if (date) {
          if (m[6]) time = pad2(m[6]) + ':' + m[7];
          rest = afterShort;
          return { date: date, time: time, weekday: weekdayFromISO(date), rest: rest };
        }
      }
    }

    // 星期前缀：仅在带括号、带时间、带分隔符或紧跟说话人标记时匹配，避免剥离正文里的"周三要交的..."
    var wdRe = /^([\[【(（]?)\s*(周[一二三四五六日天]|星期[一二三四五六日天])\s*(?:(\d{1,2}):(\d{2}))?\s*([\]】)）]?)\s*([-–—|·]\s*)?/;
    m = rest.match(wdRe);
    if (m) {
      var wdBracket = !!(m[1] && m[5]);
      var wdTime = !!m[3];
      var wdSep = !!m[6];
      var afterWd = rest.slice(m[0].length);
      var wdSpeaker = USER_SPEAKER_RE.test(afterWd) || AI_SPEAKER_RE.test(afterWd);
      if (wdBracket || wdTime || wdSep || wdSpeaker) {
        weekday = normalizeWeekday(m[2]);
        if (m[3]) time = pad2(m[3]) + ':' + m[4];
        rest = afterWd;
        return { date: null, time: time, weekday: weekday, rest: rest };
      }
    }

    // 纯时间前缀：[09:12] 或 09:12（仅当后面紧跟说话人标记时才视为时间戳）
    var timeRe = /^[\[【(（]?\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*[\]】)）]?\s*(?:[-–—|·]\s*)?/;
    m = rest.match(timeRe);
    if (m) {
      var afterTime = rest.slice(m[0].length);
      if (USER_SPEAKER_RE.test(afterTime) || AI_SPEAKER_RE.test(afterTime)) {
        return { date: null, time: pad2(m[1]) + ':' + m[2], weekday: null, rest: afterTime };
      }
    }

    return { date: null, time: null, weekday: null, rest: rest };
  }

  function findDateInText(text) {
    var m = String(text || '').match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/);
    return m ? normalizeDate(m[1], m[2], m[3]) : null;
  }

  function findTimeInText(text) {
    var m = String(text || '').match(/\b(\d{1,2}):(\d{2})\b/);
    return m ? pad2(m[1]) + ':' + m[2] : null;
  }

  function findWeekdayInText(text) {
    var m = String(text || '').match(/(周[一二三四五六日天]|星期[一二三四五六日天])/);
    return m ? normalizeWeekday(m[1]) : null;
  }

  function stripBoldSpeaker(rest) {
    return rest.replace(/^\*\*(.+?)\*\*\s*[:：]\s*/, '$1: ');
  }

  /* ===========================================================
   * Agent 日志格式检测 + 解析
   * 支持 .jsonl / OpenAI & Claude 风格 JSON / Agent Markdown
   * 统一输出 messages: [{role, content, date, time, weekday}]
   * =========================================================== */

  // 尝试把一个 timestamp（可能是 ISO / Unix 秒 / Unix 毫秒 / 简单日期字符串）解析成 {date, time}
  function parseTimestamp(ts) {
    if (!ts) return { date: null, time: null };
    var s = String(ts);
    // 纯数字 → Unix 时间戳
    if (/^\d+$/.test(s)) {
      var ms = s.length > 10 ? Number(s) : Number(s) * 1000;
      var dt = new Date(ms);
      if (!isNaN(dt.getTime())) {
        return {
          date: normalizeDate(dt.getFullYear(), dt.getMonth() + 1, dt.getDate()),
          time: pad2(dt.getHours()) + ':' + pad2(dt.getMinutes())
        };
      }
    }
    // ISO 格式 2026-12-19T14:22:03Z / 2026-12-19 14:22:03
    var iso = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::\d{2})?)?/);
    if (iso) {
      var d = normalizeDate(iso[1], iso[2], iso[3]);
      var t = iso[4] ? pad2(iso[4]) + ':' + iso[5] : null;
      return { date: d, time: t };
    }
    return { date: null, time: null };
  }

  // 清理 Agent 注入的系统上下文包裹标签（避免把环境 XML 当作用户聊天）
  function stripSystemBlocks(text) {
    var s = String(text || '');
    // WorkBuddy / 通用：<system-reminder ...>...</system-reminder>（含 user-context / additional-data 等）
    s = s.replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi, '');
    // Antigravity：模型设置变更、附加元数据
    s = s.replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '');
    s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
    // 常见系统包裹块
    s = s.replace(/<(environment_context|permissions instructions|app_context|collaboration_mode|INSTRUCTIONS|SYSTEM_MESSAGE|user_info|user-context|additional-data|current_time|workspace_folder|user_context)>[\s\S]*?<\/\1>/gi, '');
    // <user_query> 包裹时优先取内部真实提问
    var uq = s.match(/<user_query\b[^>]*>([\s\S]*?)<\/user_query>/i);
    if (uq) s = uq[1];
    s = s.replace(/<\/?USER_REQUEST>/gi, '');
    s = s.replace(/<\/?user_query>/gi, '');
    s = s.replace(/^\s*#\s*AGENTS\.md instructions[\s\S]*?(<\/INSTRUCTIONS>|$)/i, '');
    // 残留的孤立 XML 开/闭标签
    s = s.replace(/<\/?(?:system-reminder|user_info|user-context|additional-data|current_time|workspace_folder|user_query|USER_REQUEST|USER_SETTINGS_CHANGE|ADDITIONAL_METADATA)\b[^>]*>/gi, '');
    return s.trim();
  }

  /* ===========================================================
   * 平台归一：各扫描器/目录名 → 统一 Agent 标识（V1.4）
   * =========================================================== */
  var PLATFORM_ALIASES = {
    'trae cn': 'TRAE', 'trae-cn': 'TRAE', 'traecn': 'TRAE', 'trae': 'TRAE',
    'antigravity': 'Antigravity', 'anti-gravity': 'Antigravity',
    'workbuddy': 'WorkBuddy', 'work buddy': 'WorkBuddy',
    'claude code': 'Claude Code', 'claudecode': 'Claude Code', 'claude': 'Claude Code',
    'codex': 'Codex', 'cursor': 'Cursor', 'gemini': 'Gemini', 'gemini cli': 'Gemini',
    'chatgpt': 'ChatGPT', 'openai': 'ChatGPT',
    '豆包': '豆包', 'deepseek': 'DeepSeek', 'kimi': 'Kimi'
  };

  function normalizePlatform(raw, seg) {
    if (raw != null && String(raw).trim()) {
      var key = String(raw).trim().toLowerCase();
      if (PLATFORM_ALIASES[key]) return PLATFORM_ALIASES[key];
      if (/trae/.test(key)) return 'TRAE';
      if (/antigravity|anti.gravity/.test(key)) return 'Antigravity';
      if (/work\s?buddy/.test(key)) return 'WorkBuddy';
      if (/codex/.test(key)) return 'Codex';
      if (/gemini/.test(key)) return 'Gemini';
      if (/cursor/.test(key)) return 'Cursor';
      if (/claude/.test(key)) return 'Claude Code';
      if (/chatgpt|openai/.test(key)) return 'ChatGPT';
    }
    var p = (seg && seg.path) ? String(seg.path) : '';
    if (/trae-cn|Trae CN|\.trae-cn|\.trae\//.test(p)) return 'TRAE';
    if (/WorkBuddy/.test(p)) return 'WorkBuddy';
    if (/[Aa]ntigravity/.test(p)) return 'Antigravity';
    if (/\.codex|codex/i.test(p)) return 'Codex';
    if (/gemini/i.test(p)) return 'Gemini';
    if (/Cursor/.test(p)) return 'Cursor';
    if (/\.claude|Claude/.test(p)) return 'Claude Code';
    return '其他';
  }

  /* ===========================================================
   * TRAE 记忆文件适配器（V1.4）
   *  - session_memory_*.jsonl：{intent, actions[], outcome?}
   *  - topics.md：[session_id:.. | topic_summary_time:..] 摘要块
   *  - project_memory.md / user_profile.md：静态规则，非对话 → 跳过
   * =========================================================== */
  function parseTraeMemory(raw, segDate, segWeekday, platform, segPath) {
    var path = String(segPath || '');
    var base = path.split('/').pop() || '';

    // 静态记忆规则文件：不是对话事件，直接空轮次
    if (/^project_memory\.md$/i.test(base) || /^user_profile\.md$/i.test(base)) {
      return [];
    }

    // topics.md：按 [session_id: 切块
    if (/^topics\.md$/i.test(base) || /topic_summary_time/.test(raw.slice(0, 400))) {
      var blocks = raw.split(/\n?(?=\[\s*session_id\s*:)/i);
      var rounds = [];
      blocks.forEach(function (blk) {
        blk = blk.trim();
        if (!blk || !/topic_summary_time\s*:/.test(blk)) return;
        var tm = blk.match(/topic_summary_time\s*:\s*(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::\d{2})?/);
        var sum = blk.replace(/^\[[^\]]*\]\s*/, '').trim();
        if (sum.length < 8) return;
        var d = tm ? tm[1] : segDate;
        rounds.push({
          user: '', ai: sum,
          date: d, time: tm ? tm[2] : null,
          weekday: d ? weekdayFromISO(d) : segWeekday,
          platform: platform, kind: 'memory'
        });
      });
      if (rounds.length) return rounds;
    }

    // session_memory JSONL：每行一个结构化记忆对象
    if (/session_memory|memory_.*\.jsonl$/i.test(base) || /"intent"\s*:/.test(raw.slice(0, 2000))) {
      var lines = raw.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
      var out = [];
      lines.forEach(function (line) {
        var obj = null;
        try { obj = JSON.parse(line); } catch (e) { return; }
        if (!obj || typeof obj !== 'object') return;
        if (!obj.intent && !(Array.isArray(obj.actions) && obj.actions.length)) return;
        var aiParts = [];
        if (Array.isArray(obj.actions) && obj.actions.length) {
          aiParts.push('已执行动作：\n' + obj.actions.map(function (a) { return '· ' + String(a); }).join('\n'));
        }
        if (obj.outcome || obj.result || obj.summary) aiParts.push('结果：' + String(obj.outcome || obj.result || obj.summary));
        if (Array.isArray(obj.learned) && obj.learned.length) aiParts.push('经验：' + obj.learned.map(String).join('；'));
        var ts = obj.timestamp || obj.created_at || obj.time || null;
        var tp = parseTimestamp(ts);
        var d = tp.date || segDate;
        out.push({
          user: String(obj.intent || ''),
          ai: aiParts.join('\n\n'),
          date: d, time: tp.time,
          weekday: d ? weekdayFromISO(d) : segWeekday,
          platform: platform, kind: 'memory'
        });
      });
      if (out.length) return out;
    }

    return null;
  }

  function unwrapContentValue(val) {
    if (val == null) return '';
    if (typeof val === 'string') return val;
    if (Array.isArray(val)) {
      return val.map(function (part) {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          if (part.type === 'tool_use' || part.type === 'tool_result' || part.type === 'reasoning') return '';
          if (part.text != null) return String(part.text);
          if (part.content != null) return unwrapContentValue(part.content);
        }
        return '';
      }).filter(Boolean).join('\n');
    }
    if (typeof val === 'object') {
      if (val.content != null) return unwrapContentValue(val.content);
      if (val.text != null) return unwrapContentValue(val.text);
      if (val.message != null && val.message !== val) return unwrapContentValue(val.message);
      return '';
    }
    return String(val);
  }

  function extractMessageText(obj) {
    if (obj == null) return '';
    // Codex response_item：仅保留 payload.type === 'message'，忽略 reasoning / custom_tool_call
    if (obj.type === 'response_item' && obj.payload && obj.payload.type && obj.payload.type !== 'message') {
      return '';
    }
    if (obj.payload && typeof obj.payload === 'object' && obj.payload.content != null) {
      return stripSystemBlocks(unwrapContentValue(obj.payload.content));
    }
    if (obj.message && typeof obj.message === 'object') {
      return stripSystemBlocks(unwrapContentValue(obj.message));
    }
    var c = obj.content != null ? obj.content : (obj.message != null ? obj.message : obj.text);
    return stripSystemBlocks(unwrapContentValue(c));
  }

  function guessRole(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var topType = String(obj.type || '').toLowerCase();
    if (/^(session_meta|session-meta|token_usage_record|turn_context|world_state|event_msg|file-history-snapshot|ai-title|reasoning|function_call|function_call_result|acp-terminal-state|context-usage)$/.test(topType)) {
      return null;
    }
    if (topType === 'response_item' && obj.payload && obj.payload.type && obj.payload.type !== 'message') {
      return null;
    }
    // Codex response_item / Claude Code nested message 对象
    var target = (obj.payload && typeof obj.payload === 'object' && obj.payload.role)
      ? obj.payload
      : ((obj.message && typeof obj.message === 'object' && obj.message.role) ? obj.message : obj);
    var r = String(target.role || obj.role || target.author || obj.author || target.sender || obj.sender || obj.type || '').toLowerCase();
    if (!r && (target.name || obj.name)) r = String(target.name || obj.name).toLowerCase();
    if (!r) return null;
    // 排除 developer / system 提示词角色
    if (/^(developer|system|tool|function)$/.test(r)) return null;
    if (/^(user|human|me|role_user|我|提问)$/.test(r) || /\b(user|human)\b/.test(r)) return 'user';
    if (/^(assistant|ai|bot|role_voice|role_assistant|role_model|claude|gpt|豆包|deepseek|kimi|chatgpt|gemini|helper)$/.test(r) || /\b(assistant|voice|model|claude|gpt|deepseek|kimi|chatgpt|gemini)\b/.test(r)) return 'ai';
    return null;
  }

  // 尝试把任意一个 JSON 对象转成 {role, content, date, time, weekday}
  function coerceMessage(obj) {
    if (obj == null) return null;
    var role = guessRole(obj);
    var content = extractMessageText(obj);
    if (!role || !content) return null;
    // timestamp 可能叫 timestamp / ts / createdAt / created_at / date / time
    var rawTs = obj.timestamp != null ? obj.timestamp
      : (obj.ts != null ? obj.ts
        : (obj.createdAt != null ? obj.createdAt
          : (obj.created_at != null ? obj.created_at
            : (obj.date != null ? obj.date : (obj.time != null ? obj.time : null)))));
    var tp = parseTimestamp(rawTs);
    return {
      role: role,
      content: content.trim(),
      date: tp.date,
      time: tp.time,
      weekday: tp.date ? weekdayFromISO(tp.date) : null
    };
  }

  // 提取 ChatGPT 官方导出 conversations.json（mapping 树）或 Claude 官方导出（chat_messages）
  function extractOfficialExport(data) {
    var convs = Array.isArray(data) ? data : (data && typeof data === 'object' ? [data] : []);
    if (!convs.length) return null;
    var out = [];

    for (var c = 0; c < convs.length; c++) {
      var conv = convs[c];
      if (!conv || typeof conv !== 'object') continue;

      // 1) ChatGPT: { mapping: { id: { message, parent } }, current_node? }
      if (conv.mapping && typeof conv.mapping === 'object') {
        var nodes = [];
        if (conv.current_node && conv.mapping[conv.current_node]) {
          var curId = conv.current_node;
          var seen = {};
          while (curId && conv.mapping[curId] && !seen[curId]) {
            seen[curId] = true;
            var nd = conv.mapping[curId];
            if (nd && nd.message) nodes.push(nd.message);
            curId = nd.parent;
          }
          nodes.reverse();
        } else {
          for (var nk in conv.mapping) {
            if (conv.mapping[nk] && conv.mapping[nk].message) nodes.push(conv.mapping[nk].message);
          }
          nodes.sort(function (a, b) { return (Number(a.create_time) || 0) - (Number(b.create_time) || 0); });
        }
        nodes.forEach(function (msgObj) {
          var authorRole = msgObj.author && msgObj.author.role ? String(msgObj.author.role).toLowerCase() : '';
          if (authorRole !== 'user' && authorRole !== 'assistant') return;
          var parts = msgObj.content && Array.isArray(msgObj.content.parts) ? msgObj.content.parts : null;
          var text = '';
          if (parts) {
            text = parts.map(function (p) {
              if (typeof p === 'string') return p;
              if (p && typeof p === 'object' && typeof p.text === 'string') return p.text;
              return '';
            }).filter(Boolean).join('\n').trim();
          } else if (msgObj.content && typeof msgObj.content.text === 'string') {
            text = msgObj.content.text.trim();
          }
          if (!text) return;
          var tp = parseTimestamp(msgObj.create_time || conv.create_time);
          out.push({
            role: authorRole === 'user' ? 'user' : 'ai',
            content: text,
            date: tp.date,
            time: tp.time,
            weekday: tp.date ? weekdayFromISO(tp.date) : null
          });
        });
        continue;
      }

      // 2) Claude: { chat_messages: [{ sender: 'human'|'assistant', text, created_at }] }
      if (Array.isArray(conv.chat_messages)) {
        conv.chat_messages.forEach(function (cm) {
          if (!cm || typeof cm !== 'object') return;
          var sr = String(cm.sender || cm.role || '').toLowerCase();
          var role = /human|user/.test(sr) ? 'user' : (/assistant|claude|ai/.test(sr) ? 'ai' : null);
          var text = typeof cm.text === 'string' ? cm.text.trim() : unwrapContentValue(cm.content).trim();
          if (!role || !text) return;
          var tp2 = parseTimestamp(cm.created_at || cm.updated_at || conv.created_at);
          out.push({
            role: role,
            content: text,
            date: tp2.date,
            time: tp2.time,
            weekday: tp2.date ? weekdayFromISO(tp2.date) : null
          });
        });
      }
    }

    return out.length >= 2 ? out : null;
  }

  /**
   * 检测 text 是否为 Agent 日志格式，并返回 messages 数组；否则返回 null
   */
  function parseAgentFormat(text) {
    var raw = String(text || '').trim();
    if (!raw) return null;

    // --- 1. JSONL：逐行 JSON ---
    if (raw.charAt(0) === '{') {
      var firstLf = raw.indexOf('\n');
      var firstLine = (firstLf > 0 ? raw.slice(0, firstLf) : raw).trim();
      if (firstLine.charAt(0) === '{') {
        var lines = raw.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
        var jsonlMsgs = [];
        var jsonlOk = false;
        for (var i = 0; i < Math.min(lines.length, 20000); i++) {
          try {
            var obj = JSON.parse(lines[i]);
            var msg = coerceMessage(obj);
            if (msg) { jsonlMsgs.push(msg); jsonlOk = true; }
          } catch (e) { /* 忽略坏行 */ }
        }
        if (jsonlOk && jsonlMsgs.length >= 2) return jsonlMsgs;
      }
    }

    // --- 2. JSON：数组 / 官方导出包（ChatGPT mapping / Claude chat_messages） / 嵌套数组 ---
    if ((raw.charAt(0) === '[') || (raw.charAt(0) === '{')) {
      try {
        var data = JSON.parse(raw);
        // 优先检测 ChatGPT / Claude 官方导出结构
        var official = extractOfficialExport(data);
        if (official) return official;

        if (Array.isArray(data)) {
          // 顶层数组
          var msgs = [];
          var hasReal = false;
          data.forEach(function (it) {
            var msg = coerceMessage(it);
            if (msg) { msgs.push(msg); hasReal = true; }
          });
          if (hasReal && msgs.length >= 2) return msgs;
        } else if (data && typeof data === 'object') {
          // 嵌套：{ messages: [...] } / { conversation: [...] } / { history: [...] } / { chats: [{ lines: [...] }] }
          var arr = Array.isArray(data.messages) ? data.messages
            : (Array.isArray(data.conversation) ? data.conversation
              : (Array.isArray(data.history) ? data.history
                : null));
          if (!arr && Array.isArray(data.chats)) {
            var flat = [];
            data.chats.forEach(function (ch) {
              if (ch && Array.isArray(ch.lines)) {
                ch.lines.forEach(function (ln) { flat.push(ln); });
              } else if (ch) {
                flat.push(ch);
              }
            });
            arr = flat;
          }
          if (arr) {
            var msgs2 = [];
            arr.forEach(function (it) {
              var msg = coerceMessage(it);
              if (msg) msgs2.push(msg);
            });
            if (msgs2.length >= 2) return msgs2;
          }
        }
      } catch (e) { /* fallthrough */ }
    }

    return null;
  }

  /**
   * 把 parseAgentFormat 返回的 messages 数组合并成标准轮次
   * 与 parseSegment 内部的轮次合并逻辑复用
   */
  function mergeMessagesToRounds(messages, segDate, segWeekday, platform) {
    var rounds = [];
    var lastMeta = { date: segDate || null, time: null, weekday: segWeekday || null };

    for (var j = 0; j < messages.length; j++) {
      var msg = messages[j];
      if (!msg.content) continue;
      if (msg.date) lastMeta.date = msg.date;
      if (msg.time) lastMeta.time = msg.time;
      if (msg.weekday) lastMeta.weekday = msg.weekday;

      if (msg.role === 'user') {
        rounds.push({
          user: msg.content,
          ai: '',
          date: msg.date || lastMeta.date,
          time: msg.time || lastMeta.time,
          weekday: msg.weekday || (msg.date ? weekdayFromISO(msg.date) : lastMeta.weekday),
          platform: platform
        });
      } else if (msg.role === 'ai') {
        var last = rounds[rounds.length - 1];
        if (last && !last.ai) {
          last.ai = msg.content;
        } else if (last && last.user) {
          // V1.4：同一轮内的多条 AI 消息（进度碎碎念/分段回复）并入上一轮，避免孤儿轮
          last.ai = (last.ai ? last.ai + '\n' : '') + msg.content;
        } else {
          rounds.push({
            user: '',
            ai: msg.content,
            date: msg.date || lastMeta.date,
            time: msg.time || lastMeta.time,
            weekday: msg.weekday || (msg.date ? weekdayFromISO(msg.date) : lastMeta.weekday),
            platform: platform
          });
        }
      }
    }
    return rounds;
  }

  /**
   * 将单段文本切分为对话轮次
   * @returns {Array<{user:string, ai:string, date:string|null, time:string|null, weekday:string|null, platform:string}>}
   */
  function parseSegment(segment) {
    segment = segment || {};
    var platform = normalizePlatform(segment.platform, segment);
    var raw = String(segment.text || '').replace(/\r\n?/g, '\n');
    var segDate = findDateInText(segment.date || '') || (segment.date ? normalizeDate.apply(null, String(segment.date).split('-')) : null);
    var segWeekday = segDate ? weekdayFromISO(segDate) : findWeekdayInText(segment.date || '');

    // —— V1.4：TRAE 记忆文件适配器（intent/actions、topics 摘要；静态规则文件直接跳过）——
    var memoryRounds = parseTraeMemory(raw, segDate, segWeekday, platform, segment.path || segment.file || '');
    if (Array.isArray(memoryRounds)) return memoryRounds;

    // —— Agent 日志格式优先检测 ——
    var agentMsgs = parseAgentFormat(raw);
    if (agentMsgs && agentMsgs.length >= 2) {
      return mergeMessagesToRounds(agentMsgs, segDate, segWeekday, platform);
    }

    // —— 纯文本兜底：原有逻辑 ——
    var lines = raw.split('\n');
    var messages = [];
    var current = null;
    var markerCount = 0;
    var lastMeta = { date: segDate, time: null, weekday: segWeekday };

    for (var i = 0; i < lines.length; i++) {
      var trimmed = lines[i].trim();
      if (!trimmed) continue;

      var meta = extractPrefix(trimmed);
      if (meta.date) lastMeta.date = meta.date;
      if (meta.time) lastMeta.time = meta.time;
      if (meta.weekday) lastMeta.weekday = meta.weekday;

      var rest = stripBoldSpeaker(meta.rest);
      var role = null;
      var content = rest;

      var um = rest.match(USER_SPEAKER_RE);
      if (um) {
        role = 'user';
        content = rest.slice(um[0].length);
      } else {
        var am = rest.match(AI_SPEAKER_RE);
        if (am) {
          role = 'ai';
          content = rest.slice(am[0].length);
        }
      }

      if (role) {
        markerCount++;
        current = {
          role: role,
          content: content.trim(),
          date: meta.date || lastMeta.date || null,
          time: meta.time || lastMeta.time || null,
          weekday: meta.weekday || (meta.date ? weekdayFromISO(meta.date) : null) || lastMeta.weekday || null
        };
        messages.push(current);
      } else if (current) {
        // 多行消息的续行
        current.content += (current.content ? '\n' : '') + trimmed;
      }
    }

    // 兜底：无任何说话人标记的纯文本，按空行段落切分，每段视为一轮
    if (markerCount === 0) {
      var paragraphs = raw.split(/\n\s*\n+/).map(function (p) { return p.trim(); }).filter(Boolean);
      return paragraphs.map(function (p) {
        var d = findDateInText(p) || segDate;
        var wd = d ? weekdayFromISO(d) : (findWeekdayInText(p) || segWeekday);
        return {
          user: p,
          ai: '',
          date: d || null,
          time: findTimeInText(p),
          weekday: wd || null,
          platform: platform
        };
      });
    }

    // 将消息流合并为轮次：每个 user 消息开启新一轮，紧随的 AI 回复归入该轮
    var rounds = [];
    for (var j = 0; j < messages.length; j++) {
      var msg = messages[j];
      if (!msg.content) continue;
      if (msg.role === 'user') {
        rounds.push({
          user: msg.content,
          ai: '',
          date: msg.date,
          time: msg.time,
          weekday: msg.weekday,
          platform: platform
        });
      } else {
        var last = rounds[rounds.length - 1];
        if (last && !last.ai) {
          last.ai = msg.content;
        } else if (last && last.user) {
          last.ai = (last.ai ? last.ai + '\n' : '') + msg.content;
        } else {
          rounds.push({
            user: '',
            ai: msg.content,
            date: msg.date,
            time: msg.time,
            weekday: msg.weekday,
            platform: platform
          });
        }
      }
    }
    return rounds;
  }

  function countChars(text) {
    return String(text || '').replace(/\s+/g, '').length;
  }

  function classifyRound(round) {
    var userText = (round.user || '').toLowerCase();
    var aiText = (round.ai || '').toLowerCase();
    var best = scoreTopic(userText);
    if (best.score === 0 && aiText) {
      best = scoreTopic(userText + '\n' + aiText);
    }
    return best.score > 0 ? best.name : '其他';
  }

  function scoreTopic(text) {
    var bestName = '其他';
    var bestScore = 0;
    for (var i = 0; i < TOPIC_NAMES.length; i++) {
      var name = TOPIC_NAMES[i];
      var words = TOPIC_KEYWORDS[name] || [];
      var score = 0;
      for (var k = 0; k < words.length; k++) {
        var kw = words[k][0].toLowerCase();
        if (kw && text.indexOf(kw) >= 0) score += words[k][1];
      }
      if (score > bestScore) {
        bestScore = score;
        bestName = name;
      }
    }
    return { name: bestName, score: bestScore };
  }

  function isWithinRecentDays(isoDate, recentDays) {
    if (!isoDate || !recentDays || recentDays <= 0) return true;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
    if (!m) return true;
    var dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var diffDays = (today.getTime() - dt.getTime()) / 86400000;
    return diffDays >= -1 && diffDays <= recentDays;
  }

  /**
   * 解析全部投喂段，返回轮次明细与严格遵循 SPEC 第 7 节协议的报告
   * @param {Array} segments
   * @param {Object=} opts { recentDays?: number, dateRange?: { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' } }
   */
  function parseSegments(segments, opts) {
    opts = opts || {};
    var recentDays = Number(opts.recentDays) || 0;
    var dateRange = opts.dateRange || null;
    var hasDateRange = !!(dateRange && dateRange.start && dateRange.end);
    var list = Array.isArray(segments) ? segments : [];
    var rounds = [];
    var filteredOutRounds = 0;
    for (var i = 0; i < list.length; i++) {
      var seg = list[i] || {};
      var parsed = parseSegment(seg);
      for (var j = 0; j < parsed.length; j++) {
        var rItem = parsed[j];
        if (hasDateRange && rItem.date) {
          // 自定义区间：ISO 日期可直接按字符串比较，双端闭区间
          if (rItem.date < dateRange.start || rItem.date > dateRange.end) {
            filteredOutRounds++;
            continue;
          }
        } else if (recentDays > 0 && rItem.date && !isWithinRecentDays(rItem.date, recentDays)) {
          filteredOutRounds++;
          continue;
        }
        rounds.push(rItem);
      }
    }

    var totalRounds = rounds.length;
    var totalChars = 0;
    var topicCount = {};
    TOPIC_NAMES.forEach(function (n) { topicCount[n] = 0; });

    var dailyMap = {};
    WEEKDAYS.forEach(function (d) { dailyMap[d] = 0; });
    var fallbackWeekday = todayWeekday();
    var dates = [];

    for (var r = 0; r < rounds.length; r++) {
      var round = rounds[r];
      totalChars += countChars(round.user) + countChars(round.ai);

      var topic = classifyRound(round);
      round.topic = topic;
      topicCount[topic]++;

      var wd = round.weekday || (round.date ? weekdayFromISO(round.date) : null) || fallbackWeekday;
      round.weekday = wd;
      if (dailyMap[wd] !== undefined) dailyMap[wd]++;
      if (round.date) dates.push(round.date);
    }

    // 话题占比：保留 5 大类，按轮次降序
    var topics = TOPIC_NAMES.map(function (name) {
      return {
        name: name,
        count: topicCount[name],
        percent: totalRounds > 0 ? Math.round((topicCount[name] / totalRounds) * 100) : 0
      };
    });
    if (totalRounds > 0) {
      var sumPercent = topics.reduce(function (s, t) { return s + t.percent; }, 0);
      var diff = 100 - sumPercent;
      if (diff !== 0) {
        var largest = topics.reduce(function (a, b) { return b.count > a.count ? b : a; }, topics[0]);
        largest.percent += diff;
      }
    }
    topics.sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count;
      return TOPIC_NAMES.indexOf(a.name) - TOPIC_NAMES.indexOf(b.name);
    });

    // 7 天活跃
    var dailyActivity = WEEKDAYS.map(function (day) {
      return { day: day, count: dailyMap[day] };
    });

    // 活跃天数 & 最高峰日期
    var activeDays = 0;
    var peakDay = '—';
    var peakCount = 0;
    dailyActivity.forEach(function (d) {
      if (d.count > 0) activeDays++;
      if (d.count > peakCount) {
        peakCount = d.count;
        peakDay = d.day;
      }
    });

    // 日期范围
    var dateRange;
    if (dates.length) {
      dates.sort();
      var minDate = dates[0];
      var maxDate = dates[dates.length - 1];
      dateRange = minDate === maxDate
        ? formatDotDate(minDate)
        : formatDotDate(minDate) + ' - ' + formatDotDate(maxDate);
    } else {
      dateRange = formatDotDate(todayISO());
    }

    // 一句话主题（V0.5 基础版，阶段 2 将升级为更精准的主题定调）
    var headline;
    if (!totalRounds) {
      headline = '本周还没有可分析的对话记录';
    } else {
      var topTopic = topics[0];
      headline = peakDay + '聊得最凶，' + topTopic.name + '是本周最主要的话题，共 ' + totalRounds + ' 轮对话。';
    }

    var report = {
      meta: {
        mode: 'local',
        dateRange: dateRange,
        totalRounds: totalRounds,
        totalChars: totalChars,
        activeDays: activeDays,
        peakDay: peakDay
      },
      headline: headline,
      topics: topics,
      dailyActivity: dailyActivity,
      achievements: [],
      unfinished: [],
      blindSpots: [],
      nextWeekTodos: []
    };

    return { report: report, rounds: rounds, filteredOutRounds: filteredOutRounds };
  }

  function parse(segments) {
    return parseSegments(segments).report;
  }

  function estimate(segments) {
    var list = Array.isArray(segments) ? segments : [];
    var rounds = 0;
    for (var i = 0; i < list.length; i++) {
      rounds += parseSegment(list[i] || {}).length;
    }
    return { segments: list.length, rounds: rounds };
  }

  // 从文本中的 AI 说话人名称推测来源平台（用于拖拽文件默认标签）
  function detectPlatformFromText(text) {
    var raw = String(text || '');
    var lines = raw.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var rest = extractPrefix(lines[i]).rest;
      var m = rest.match(AI_SPEAKER_RE);
      if (!m) continue;
      var name = m[1].toLowerCase();
      for (var p = 0; p < PLATFORM_NAMES.length; p++) {
        if (name.indexOf(PLATFORM_NAMES[p].toLowerCase()) >= 0) return PLATFORM_NAMES[p];
      }
    }
    return null;
  }

  global.RadarParser = {
    PLATFORMS: PLATFORMS,
    TOPIC_NAMES: TOPIC_NAMES,
    WEEKDAYS: WEEKDAYS,
    parseSegment: parseSegment,
    parseSegments: parseSegments,
    parse: parse,
    parseAgentFormat: parseAgentFormat,
    normalizePlatform: normalizePlatform,
    estimate: estimate,
    detectPlatformFromText: detectPlatformFromText
  };
})(window);
