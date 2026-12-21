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
  var TOPIC_NAMES = ['学习备考', '搞钱副业', '竞赛项目', '生活日常', '闲聊其他'];
  var WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  var JS_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  // 5 大话题加权词典（本地规则引擎兜底）
  var TOPIC_KEYWORDS = {
    '学习备考': [
      ['高数', 4], ['考研', 4], ['泰勒', 4], ['极限', 3], ['中值定理', 4], ['罗尔', 3], ['拉格朗日', 3],
      ['等价无穷小', 4], ['洛必达', 3], ['微积分', 3], ['线性代数', 3], ['概率论', 3], ['408', 4],
      ['专业课', 3], ['作业', 2], ['复习', 2], ['错题本', 3], ['错题', 3], ['论文', 3], ['考试', 2],
      ['期末', 2], ['实验报告', 3], ['数据库', 3], ['范式', 3], ['函数依赖', 3], ['bcnf', 3], ['3nf', 3],
      ['候选码', 4], ['无损连接', 4], ['分解', 2], ['英语', 2], ['四六级', 3], ['笔记', 1], ['证明题', 3],
      ['辅助函数', 3], ['求导', 2], ['积分', 2], ['刷题', 2], ['网课', 2], ['知识点', 2], ['概念', 1],
      ['数学', 2]
    ],
    '搞钱副业': [
      ['小红书', 4], ['自媒体', 4], ['变现', 4], ['副业', 4], ['流量', 3], ['涨粉', 3], ['粉丝', 3],
      ['账号', 2], ['起号', 3], ['简介', 2], ['选题', 2], ['内容方向', 4], ['内容', 2], ['发布', 2],
      ['笔记', 2], ['干货', 3], ['接单', 3], ['兼职', 3], ['实习', 3], ['简历', 4], ['求职', 3],
      ['面试', 3], ['offer', 3], ['创业', 3], ['带货', 3], ['笔记标题', 2], ['话题标签', 2], ['封面', 2],
      ['曝光', 2], ['引流', 3], ['运营', 2], ['个人ip', 4], ['文案', 1], ['公众号', 3], ['广告', 1]
    ],
    '竞赛项目': [
      ['比赛', 3], ['竞赛', 4], ['大赛', 4], ['创新赛', 4], ['赏金', 3], ['报名', 2], ['提交', 3],
      ['作品', 3], ['项目', 2], ['代码', 3], ['报错', 3], ['bug', 3], ['调试', 3], ['跑通', 3],
      ['原型', 3], ['开发', 2], ['部署', 3], ['python', 2], ['pandas', 2], ['matplotlib', 2], ['csv', 2],
      ['groupby', 2], ['dataframe', 2], ['列名', 1], ['乱码', 3], ['编码', 2], ['savefig', 3], ['画布', 2],
      ['算法', 2], ['github', 2], ['readme', 3], ['演示视频', 2], ['实验代码', 3], ['接口', 1],
      ['前端', 1], ['后端', 1], ['程序', 2], ['脚本', 1], ['项目经历', 2]
    ],
    '生活日常': [
      ['天气', 4], ['食堂', 4], ['吃什么', 3], ['奶茶', 4], ['热量', 3], ['外卖', 3], ['周末', 1],
      ['睡觉', 3], ['宿舍', 3], ['衣服', 2], ['快递', 3], ['社团', 3], ['通知', 2], ['文案', 2], ['招新', 3],
      ['聚餐', 3], ['地铁', 2], ['带伞', 3], ['下雨', 3], ['气温', 3], ['零食', 2], ['减肥', 2],
      ['健身', 2], ['校园', 2], ['生活', 1], ['推荐', 1], ['好玩', 2], ['午饭', 2], ['晚饭', 2],
      ['早餐', 2], ['咖啡', 2], ['逛街', 2]
    ],
    '闲聊其他': [
      ['电影', 3], ['电影推荐', 3], ['追剧', 2], ['综艺', 2], ['游戏', 2], ['音乐', 2], ['小说', 2],
      ['闲聊', 3], ['随便聊聊', 3], ['无聊', 2], ['八卦', 2], ['段子', 2], ['星座', 2], ['心情', 2]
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

    // 短日期：12-14 / 12月14日（默认当年）
    var shortDateRe = /^[\[【(（]?\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\s*日)?(?:[T\s]+(\d{1,2}):(\d{2}))?\s*[\]】)）]?\s*(?:[-–—|·]\s*)?/;
    m = rest.match(shortDateRe);
    if (m) {
      var year = new Date().getFullYear();
      date = normalizeDate(year, m[1], m[2]);
      if (m[3]) time = pad2(m[3]) + ':' + m[4];
      rest = rest.slice(m[0].length);
      return { date: date, time: time, weekday: date ? weekdayFromISO(date) : null, rest: rest };
    }

    // 星期前缀：周三 20:15 / [星期四] / 周日
    var wdRe = /^[\[【(（]?\s*(周[一二三四五六日天]|星期[一二三四五六日天])\s*(?:(\d{1,2}):(\d{2}))?\s*[\]】)）]?\s*(?:[-–—|·]\s*)?/;
    m = rest.match(wdRe);
    if (m) {
      weekday = normalizeWeekday(m[1]);
      if (m[2]) time = pad2(m[2]) + ':' + m[3];
      rest = rest.slice(m[0].length);
      return { date: null, time: time, weekday: weekday, rest: rest };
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

  function extractMessageText(obj) {
    if (obj == null) return '';
    // content 可能是字符串，也可能是 [{type:'text', text:'...'}] 数组（Claude 风格）
    var c = obj.content != null ? obj.content : (obj.message != null ? obj.message : obj.text);
    if (Array.isArray(c)) {
      return c.map(function (part) {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          if (part.text) return part.text;
          if (part.content) return extractMessageText(part);
        }
        return '';
      }).join('\n');
    }
    if (typeof c !== 'string') c = String(c || '');
    return c;
  }

  function guessRole(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var r = String(obj.role || obj.author || obj.sender || obj.type || '').toLowerCase();
    if (!r && obj.name) r = String(obj.name).toLowerCase();
    if (r) {
      if (/user|human|me|我|提问/.test(r)) return 'user';
      if (/assistant|ai|bot|claude|gpt|豆包|deepseek|kimi|chatgpt|gemini|helper/.test(r)) return 'ai';
    }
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
        for (var i = 0; i < Math.min(lines.length, 200); i++) {
          try {
            var obj = JSON.parse(lines[i]);
            var msg = coerceMessage(obj);
            if (msg) { jsonlMsgs.push(msg); jsonlOk = true; }
          } catch (e) { /* 忽略坏行 */ }
        }
        if (jsonlOk && jsonlMsgs.length >= 2) return jsonlMsgs;
      }
    }

    // --- 2. JSON：数组 [{role, content, timestamp}] ---
    if ((raw.charAt(0) === '[') || (raw.charAt(0) === '{')) {
      try {
        var data = JSON.parse(raw);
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
          // 嵌套：{ messages: [...] } / { conversation: [...] }
          var arr = Array.isArray(data.messages) ? data.messages
            : (Array.isArray(data.conversation) ? data.conversation
              : (Array.isArray(data.history) ? data.history
                : null));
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
    var platform = PLATFORMS.indexOf(segment.platform) >= 0 ? segment.platform
      : (AGENT_PLATFORMS.indexOf(segment.platform) >= 0 ? segment.platform : '其他');
    var raw = String(segment.text || '').replace(/\r\n?/g, '\n');
    var segDate = findDateInText(segment.date || '') || (segment.date ? normalizeDate.apply(null, String(segment.date).split('-')) : null);
    var segWeekday = segDate ? weekdayFromISO(segDate) : findWeekdayInText(segment.date || '');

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
    return best.score > 0 ? best.name : '闲聊其他';
  }

  function scoreTopic(text) {
    var bestName = '闲聊其他';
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

  /**
   * 解析全部投喂段，返回轮次明细与严格遵循 SPEC 第 7 节协议的报告
   */
  function parseSegments(segments) {
    var list = Array.isArray(segments) ? segments : [];
    var rounds = [];
    for (var i = 0; i < list.length; i++) {
      var seg = list[i] || {};
      var parsed = parseSegment(seg);
      for (var j = 0; j < parsed.length; j++) rounds.push(parsed[j]);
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

    return { report: report, rounds: rounds };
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
    estimate: estimate,
    detectPlatformFromText: detectPlatformFromText
  };
})(window);
