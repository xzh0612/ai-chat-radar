#!/usr/bin/env python3
"""
AI 对话雷达 · 本地 AI Agent 目录一键扫描脚本
- 纯 Python 3 标准库，零第三方依赖
- 扫描本机常见 AI Agent 目录近 7 天内修改的 .jsonl / .json / .md / .txt 文件
- 跳过 node_modules / .git / 隐藏缓存目录 / 超过 5MB 的大文件
- 生成 agent-scan-export.json（前端可直接 autoload）
- 启动本地静态服务器并自动在浏览器打开 index.html?autoload=agent-scan-export.json

用法：python3 scan_agents.py
"""
import sys
import os
import json
import time
import glob
import sqlite3
import mimetypes
import http.server
import socketserver
import threading
import webbrowser
from pathlib import Path
from datetime import datetime, timedelta
from urllib.parse import urlencode, quote, parse_qs, urlparse

# ============ 常见 Agent 目录候选列表（可直扫纯文本会话） ============
AGENT_DIR_CANDIDATES = [
    # WorkBuddy（腾讯）
    ("WorkBuddy", os.path.expanduser("~/.workbuddy/projects")),
    # OpenAI Codex
    ("Codex", os.path.expanduser("~/.codex/sessions")),
    ("Codex", os.path.expanduser("~/Library/Application Support/Codex")),
    # Claude Code
    ("Claude Code", os.path.expanduser("~/.claude")),
    ("Claude Code", os.path.expanduser("~/Library/Application Support/Claude")),
    ("Claude Code", os.path.expanduser("~/Library/Application Support/Claude Code")),
    # TRAE / TRAE CN
    ("TRAE", os.path.expanduser("~/.trae")),
    ("TRAE", os.path.expanduser("~/Library/Application Support/Trae")),
    ("TRAE CN", os.path.expanduser("~/.trae-cn")),
    # Google Gemini（仅语音会话/文本，避免混入插件与缓存）
    ("Gemini", os.path.expanduser("~/.gemini/antigravity/voice_chats")),
    # Cursor
    ("Cursor", os.path.expanduser("~/.cursor")),
    ("Cursor", os.path.expanduser("~/Library/Application Support/Cursor/User")),
    # 其他常见 CLI / Agent
    ("Kimi", os.path.expanduser("~/.kimi")),
    ("Qwen", os.path.expanduser("~/.qwen")),
    ("Coze", os.path.expanduser("~/.coze")),
    ("Cline", os.path.expanduser("~/.cline")),
    ("OpenClaw", os.path.expanduser("~/.openclaw")),
    ("Copilot", os.path.expanduser("~/.copilot")),
    ("本地 Agent", os.path.expanduser("~/.ai")),
    ("本地 Agent", os.path.expanduser("~/.agents")),
]

# ============ 仅探测存在与活跃度（云端/私有缓存/无本地对话正文，不强行读取） ============
PRIVATE_STORAGE_APPS = [
    ("豆包", [os.path.expanduser("~/Library/Application Support/Doubao")], "云端同步 · 本地仅 Electron 缓存（可用网页版 AI Exporter 导出）"),
    ("Gemini 桌面版", [os.path.expanduser("~/Library/Application Support/com.google.GeminiMacOS")], "云端同步 · 本地 .store 仅存头像与协议状态"),
    ("Muse", [os.path.expanduser("~/Library/Application Support/Muse")], "云端/私有应用数据，无明文对话文件"),
    ("CodeBuddy", [os.path.expanduser("~/.codebuddy")], "本地仅运行日志（.log），无对话正文"),
]

# ============ 专项只读适配器路径 ============
ANTIGRAVITY_TRANSCRIPT_GLOB = os.path.expanduser("~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl")
TRAE_CN_VSCDB_GLOB = os.path.expanduser("~/Library/Application Support/Trae CN/User/**/state.vscdb")
TRAE_VSCDB_GLOB = os.path.expanduser("~/Library/Application Support/Trae/User/**/state.vscdb")
CURSOR_VSCDB_GLOB = os.path.expanduser("~/Library/Application Support/Cursor/User/**/state.vscdb")
OLLAMA_DB_PATH = os.path.expanduser("~/Library/Application Support/Ollama/db.sqlite")
MARVIS_DB_GLOB = os.path.expanduser("~/.marvis/**/data.db")

# ============ 扫描配置 ============
MAX_FILE_AGE_DAYS = 7
MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024  # 普通 .json/.md/.txt 上限 5 MB
MAX_JSONL_SIZE_BYTES = 25 * 1024 * 1024  # .jsonl 流式提取纯对话消息，放宽至 25 MB
MAX_TOTAL_EXPORT_BYTES = 25 * 1024 * 1024  # 导出总量保护 25 MB
ALLOWED_EXTENSIONS = {".jsonl", ".json", ".md", ".txt"}
SKIP_DIR_NAMES = {
    "node_modules", ".git", ".hg", ".svn", "__pycache__", ".cache", ".npm", ".pnpm",
    "cache", "plugins", "mcp", "mcps", "sidecar_data", "browser_sandbox", "extensions", "_locales",
    "logs", "temp", "tmp", "dictation-history", "traces", "audit-log", "diagnostics",
    "code cache", "gpucache", "dawncache", "blob_storage", "indexeddb", "tool-results",
}
SKIP_FILE_NAMES = {
    "manifest.json", "session_index.jsonl", "skill.md",
    "package.json", "package-lock.json", "tsconfig.json", "settings.json",
    # Agent 长期记忆/用户画像规则文件（非对话记录，parser 也不产出轮次，采集层直接跳过）
    "project_memory.md", "user_profile.md",
}
# 专门存放纯对话的目录：直接放行（不依赖文件名关键词）
TRUSTED_JSONL_DIR_HINTS = ("/projects/", "/sessions/")
TRUSTED_JSON_DIR_HINTS = ("/voice_chats/",)
# 文件名/路径里明显是 Agent 日志的模式
AGENT_PATH_PATTERNS = [
    "conversation", "dialog", "chat", "message", "session", "history",
    "对话", "会话", "聊天", "记录", "thread", "rollout", "transcript",
    ".jsonl",
]

OUTPUT_JSON = "agent-scan-export.json"


def log(msg):
    print(f"[scan_agents] {msg}", flush=True)


def collect_dirs():
    """去重、去不存在目录，返回 [(platform, path), ...]"""
    seen = set()
    result = []
    for platform, path in AGENT_DIR_CANDIDATES:
        real = os.path.realpath(path)
        key = (platform, real)
        if key in seen:
            continue
        seen.add(key)
        if os.path.isdir(real):
            result.append((platform, real))
        else:
            log(f"跳过不存在的目录：{path}")
    return result


def is_in_skip_dir(file_path, root_dir=None):
    """检查文件相对路径中是否包含要跳过的目录名或嵌套隐藏目录"""
    try:
        rel_parts = Path(file_path).relative_to(root_dir).parts[:-1] if root_dir else Path(file_path).parts[:-1]
    except ValueError:
        rel_parts = Path(file_path).parts[:-1]
    for p in rel_parts:
        if p in SKIP_DIR_NAMES or p.lower() in SKIP_DIR_NAMES:
            return True
        if p.startswith(".") and p not in (".", ".."):
            return True
    return False


def should_include_file(file_path, age_days, size_bytes, root_dir=None):
    """判断文件是否符合扫描条件"""
    p = Path(file_path)
    name_low = p.name.lower()
    if name_low.startswith(".") or name_low in SKIP_FILE_NAMES:
        return False
    ext = p.suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        return False
    if is_in_skip_dir(file_path, root_dir):
        return False
    if age_days > MAX_FILE_AGE_DAYS:
        return False
    max_limit = MAX_JSONL_SIZE_BYTES if ext == ".jsonl" else MAX_FILE_SIZE_BYTES
    if size_bytes > max_limit or size_bytes == 0:
        return False
    lowered = file_path.lower().replace("\\", "/")
    if ext == ".jsonl" and any(h in lowered for h in TRUSTED_JSONL_DIR_HINTS):
        return True
    if ext == ".json" and any(h in lowered for h in TRUSTED_JSON_DIR_HINTS):
        return True
    if "/.workbuddy/projects/" in lowered:
        return False
    if any(name in lowered for name in AGENT_PATH_PATTERNS):
        return True
    return False


def stream_filter_jsonl(file_path):
    """流式提取 .jsonl 中真正的 user/assistant 对话行，剔除工具输出/推理/快照噪声，避免大文件卡死浏览器"""
    kept_lines = []
    ignore_types = {
        "session_meta", "session-meta", "token_usage_record", "turn_context",
        "world_state", "event_msg", "file-history-snapshot", "ai-title",
        "reasoning", "function_call", "function_call_result",
        "acp-terminal-state", "context-usage",
    }
    try:
        with open(file_path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                s = line.strip()
                if not s or not s.startswith("{"):
                    continue
                try:
                    obj = json.loads(s)
                except ValueError:
                    continue
                if not isinstance(obj, dict):
                    continue
                t = str(obj.get("type") or "").lower()
                if t in ignore_types:
                    continue
                # Codex response_item 仅保留 message 且排除 developer/system
                if t == "response_item":
                    pl = obj.get("payload")
                    if not isinstance(pl, dict) or pl.get("type") != "message":
                        continue
                    role = str(pl.get("role") or "").lower()
                    if role not in ("user", "assistant", "human"):
                        continue
                else:
                    msg = obj.get("message")
                    role = str(
                        (msg.get("role") if isinstance(msg, dict) else None)
                        or obj.get("role")
                        or ""
                    ).lower()
                    if role in ("developer", "system", "tool", "function"):
                        continue
                    if role and role not in ("user", "assistant", "human", "ai", "bot"):
                        continue
                kept_lines.append(s)
    except OSError:
        return None
    if len(kept_lines) < 2:
        return None
    return "\n".join(kept_lines)


def extract_date_from_text(text):
    """从文件内容中尝试提取近 7 天内的日期（YYYY-MM-DD），否则交由 mtime 兜底"""
    import re
    now = datetime.now()
    m = re.search(r'(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})', text[:4000])
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        try:
            dt = datetime(y, mo, d)
            diff_days = (now - dt).days
            if -1 <= diff_days <= MAX_FILE_AGE_DAYS:
                return dt.strftime("%Y-%m-%d")
        except ValueError:
            return None
    return None


def read_file_text(file_path):
    """安全读取文本（UTF-8 / GBK / GB18030）；跳过不可读、权限受限或疑似二进制文件"""
    try:
        with open(file_path, "rb") as bf:
            raw = bf.read(MAX_FILE_SIZE_BYTES + 1)
    except OSError:
        return None
    if len(raw) > MAX_FILE_SIZE_BYTES or b"\x00" in raw[:4096]:
        return None
    for enc in ("utf-8", "utf-8-sig", "gbk", "gb18030"):
        try:
            return raw.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return None


def scan_one_dir(platform, dir_path, files_found, agent_counts, seen_files=None):
    """递归扫描单个目录，把符合条件的文件添加到 files_found 列表"""
    now = time.time()
    if seen_files is None:
        seen_files = set()
    for root, dirs, files in os.walk(dir_path):
        # 原地修改 dirs 让 os.walk 跳过不需要的子目录
        dirs[:] = [
            d for d in dirs
            if d not in SKIP_DIR_NAMES and d.lower() not in SKIP_DIR_NAMES and not d.startswith(".")
        ]
        for fname in files:
            fpath = os.path.join(root, fname)
            real = os.path.realpath(fpath)
            if real in seen_files:
                continue
            try:
                st = os.stat(fpath)
            except OSError:
                continue
            age_days = (now - st.st_mtime) / 86400
            size_bytes = st.st_size
            if not should_include_file(fpath, age_days, size_bytes, dir_path):
                continue

            if fpath.lower().endswith(".jsonl"):
                text = stream_filter_jsonl(fpath)
            else:
                text = read_file_text(fpath)
            if text is None:
                continue
            if len(text.strip()) < 20:
                continue

            seen_files.add(real)
            file_date = extract_date_from_text(text)
            if not file_date:
                file_date = datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d")

            entry = {
                "platform": platform,
                "path": fpath,
                "mtime": datetime.fromtimestamp(st.st_mtime).isoformat(),
                "size": len(text.encode("utf-8")),
                "date": file_date,
                "text": text,
            }
            files_found.append(entry)
            agent_counts[platform] = agent_counts.get(platform, 0) + 1


def build_export(files_found, agent_counts):
    """把扫描到的文件列表组装成前端能直接吃的 JSON"""
    segments = []
    for i, f in enumerate(files_found):
        segments.append({
            "id": f"agent-{i:03d}",
            "platform": f["platform"],
            "date": f["date"],
            "path": f["path"],
            "text": f["text"],
        })

    summary = {
        "exportAt": datetime.now().isoformat(),
        "maxAgeDays": MAX_FILE_AGE_DAYS,
        "maxFileSizeMB": MAX_FILE_SIZE_BYTES / 1024 / 1024,
        "agentCounts": agent_counts,
        "totalFiles": len(files_found),
        "totalChars": sum(len(f["text"]) for f in files_found),
    }
    return {"segments": segments, "summary": summary}


def write_json(data, path):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def find_free_port(start=8765, end=8999):
    for port in range(start, end + 1):
        try:
            with socketserver.TCPServer(("127.0.0.1", port), http.server.SimpleHTTPRequestHandler) as t:
                return port
        except OSError:
            continue
    return start  # 兜底


def _get_dedup_dirs(quiet=False, platforms=None):
    """返回去重后的有效 [(platform, real_path), ...]，可选按平台过滤"""
    allowed = {p.strip() for p in platforms if p and p.strip()} if platforms is not None else None
    raw_dirs = collect_dirs() if not quiet else [
        (platform, os.path.realpath(path))
        for platform, path in AGENT_DIR_CANDIDATES
        if os.path.isdir(os.path.realpath(path))
    ]
    dedup_dirs = []
    seen_dirs = set()
    for platform, real in raw_dirs:
        if allowed is not None and platform not in allowed:
            continue
        if (platform, real) in seen_dirs:
            continue
        seen_dirs.add((platform, real))
        dedup_dirs.append((platform, real))
    return dedup_dirs


def detect_private_apps():
    """仅用 os.stat 检测本机活跃但采用私有数据库/Electron 存储的 AI 应用（不读取内容）"""
    now = time.time()
    result = []
    for name, paths, reason in PRIVATE_STORAGE_APPS:
        found = False
        active_7d = False
        for p in paths:
            if not os.path.isdir(p):
                continue
            found = True
            try:
                for root, dirs, files in os.walk(p):
                    if os.path.relpath(root, p).count(os.sep) >= 3:
                        dirs[:] = []
                        continue
                    for fn in files[:200]:
                        try:
                            st = os.stat(os.path.join(root, fn))
                        except OSError:
                            continue
                        if (now - st.st_mtime) / 86400 <= MAX_FILE_AGE_DAYS:
                            active_7d = True
                            break
                    if active_7d:
                        break
            except OSError:
                continue
            if active_7d:
                break
        if found and active_7d:
            result.append({"name": name, "reason": reason})
    return result


def _is_recent_iso(iso_str, max_days=MAX_FILE_AGE_DAYS):
    """检查 ISO 日期/时间戳是否在近 max_days 天内"""
    import re
    m = re.search(r'(\d{4})-(\d{1,2})-(\d{1,2})', str(iso_str or ""))
    if not m:
        return True
    try:
        dt = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        diff = (datetime.now() - dt).days
        return -1 <= diff <= max_days
    except ValueError:
        return True


def _open_sqlite_ro(db_path):
    """以只读模式打开 SQLite，避免锁库或修改原文件"""
    try:
        return sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
    except Exception:
        return sqlite3.connect(f"file:{db_path}?mode=ro&immutable=1", uri=True, timeout=2.0)


def _read_antigravity_transcript(fpath):
    """读取 Antigravity transcript.jsonl，仅保留 USER_INPUT 与带正文内容的 PLANNER_RESPONSE"""
    kept = []
    try:
        with open(fpath, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                s = line.strip()
                if not s or not s.startswith("{"):
                    continue
                try:
                    obj = json.loads(s)
                except ValueError:
                    continue
                if not isinstance(obj, dict):
                    continue
                t = obj.get("type")
                ts = obj.get("created_at") or obj.get("timestamp")
                content = obj.get("content")
                if not isinstance(content, str) or not content.strip():
                    continue
                if t == "USER_INPUT":
                    kept.append(json.dumps({"role": "user", "content": content.strip(), "timestamp": ts}, ensure_ascii=False))
                elif t == "PLANNER_RESPONSE":
                    kept.append(json.dumps({"role": "assistant", "content": content.strip(), "timestamp": ts}, ensure_ascii=False))
    except OSError:
        return None
    if len(kept) < 1:
        return None
    return "\n".join(kept)


def _read_vscode_vscdb(db_path, mtime_iso):
    """只读提取 TRAE / TRAE CN / Cursor state.vscdb 中的明文提问历史"""
    lines = []
    conn = None
    try:
        conn = _open_sqlite_ro(db_path)
        cur = conn.cursor()
        rows = cur.execute(
            "SELECT key, value FROM ItemTable WHERE key IN "
            "('icube-ai-agent-storage-input-history', 'aiService.prompts')"
        ).fetchall()
        for key, raw in rows:
            if not raw:
                continue
            try:
                obj = json.loads(raw)
            except ValueError:
                continue
            if key == "icube-ai-agent-storage-input-history" and isinstance(obj, list):
                for item in obj:
                    if isinstance(item, dict):
                        txt = str(item.get("inputText") or "").strip()
                        if txt:
                            lines.append(json.dumps({"role": "user", "content": txt, "timestamp": mtime_iso}, ensure_ascii=False))
            elif key == "aiService.prompts" and isinstance(obj, list):
                for item in obj:
                    if isinstance(item, dict):
                        txt = str(item.get("text") or "").strip()
                        if txt:
                            lines.append(json.dumps({"role": "user", "content": txt, "timestamp": mtime_iso}, ensure_ascii=False))
    except Exception:
        return None
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass
    if not lines:
        return None
    return "\n".join(lines)


def _read_ollama_sqlite(db_path):
    """只读提取 Ollama macOS db.sqlite 中近 7 天聊天记录"""
    lines = []
    conn = None
    try:
        conn = _open_sqlite_ro(db_path)
        rows = conn.execute(
            "SELECT role, content, created_at FROM messages ORDER BY id ASC"
        ).fetchall()
        for role, content, created_at in rows:
            if not content or not str(content).strip():
                continue
            if not _is_recent_iso(created_at, MAX_FILE_AGE_DAYS):
                continue
            r = "user" if str(role).lower() == "user" else "assistant"
            lines.append(json.dumps({"role": r, "content": str(content).strip(), "timestamp": created_at}, ensure_ascii=False))
    except Exception:
        return None
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass
    if not lines:
        return None
    return "\n".join(lines)


def _read_marvis_sqlite(db_path, mtime_iso):
    """只读提取 Marvis data.db 中近 7 天对话消息"""
    lines = []
    conn = None
    try:
        conn = _open_sqlite_ro(db_path)
        rows = conn.execute("SELECT role, content FROM messages ORDER BY rowid ASC").fetchall()
        for role, content in rows:
            if not content or not str(content).strip():
                continue
            r = "user" if str(role).lower() == "user" else "assistant"
            lines.append(json.dumps({"role": r, "content": str(content).strip(), "timestamp": mtime_iso}, ensure_ascii=False))
    except Exception:
        return None
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass
    if not lines:
        return None
    return "\n".join(lines)


def _list_adapter_sources():
    """枚举专项适配器命中的近 7 天源文件（仅 os.stat，不读内容）"""
    now = time.time()
    sources = []

    def add_glob(platform, kind, pattern):
        for p in glob.glob(pattern, recursive=True):
            if not os.path.isfile(p):
                continue
            try:
                st = os.stat(p)
            except OSError:
                continue
            if (now - st.st_mtime) / 86400 > MAX_FILE_AGE_DAYS:
                continue
            if st.st_size <= 0:
                continue
            sources.append((platform, kind, p, st))

    add_glob("Antigravity", "ag_transcript", ANTIGRAVITY_TRANSCRIPT_GLOB)
    add_glob("TRAE CN", "vscdb", TRAE_CN_VSCDB_GLOB)
    add_glob("TRAE", "vscdb", TRAE_VSCDB_GLOB)
    add_glob("Cursor", "vscdb", CURSOR_VSCDB_GLOB)
    add_glob("Ollama", "ollama_db", OLLAMA_DB_PATH)
    add_glob("Marvis", "marvis_db", MARVIS_DB_GLOB)
    return sources


def scan_adapters(files_found, agent_counts, seen_files, allowed=None):
    """运行专项只读适配器（仅扫描已勾选平台）"""
    for platform, kind, fpath, st in _list_adapter_sources():
        if allowed is not None and platform not in allowed:
            continue
        real = os.path.realpath(fpath)
        if real in seen_files:
            continue
        mtime_iso = datetime.fromtimestamp(st.st_mtime).isoformat()
        text = None
        if kind == "ag_transcript":
            text = _read_antigravity_transcript(fpath)
        elif kind == "vscdb":
            text = _read_vscode_vscdb(fpath, mtime_iso)
        elif kind == "ollama_db":
            text = _read_ollama_sqlite(fpath)
        elif kind == "marvis_db":
            text = _read_marvis_sqlite(fpath, mtime_iso)
        if not text or len(text.strip()) < 10:
            continue
        seen_files.add(real)
        file_date = extract_date_from_text(text) or datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d")
        files_found.append({
            "platform": platform,
            "path": fpath,
            "mtime": mtime_iso,
            "size": len(text.encode("utf-8")),
            "date": file_date,
            "text": text,
        })
        agent_counts[platform] = agent_counts.get(platform, 0) + 1


def discover_agents():
    """轻量探测：统计本机各 Agent 近 7 天候选文件数（含专项 SQLite/转录适配器，绝不读取聊天正文）"""
    now = time.time()
    installed_order = []
    installed_set = set()
    counts = {}
    seen_files = set()

    for platform, path in _get_dedup_dirs(quiet=True):
        if platform not in installed_set:
            installed_set.add(platform)
            installed_order.append(platform)
            counts.setdefault(platform, 0)
        try:
            for root, dirs, files in os.walk(path):
                dirs[:] = [
                    d for d in dirs
                    if d not in SKIP_DIR_NAMES and d.lower() not in SKIP_DIR_NAMES and not d.startswith(".")
                ]
                for fname in files:
                    fpath = os.path.join(root, fname)
                    real = os.path.realpath(fpath)
                    if real in seen_files:
                        continue
                    try:
                        st = os.stat(fpath)
                    except OSError:
                        continue
                    age_days = (now - st.st_mtime) / 86400
                    if not should_include_file(fpath, age_days, st.st_size, path):
                        continue
                    seen_files.add(real)
                    counts[platform] = counts.get(platform, 0) + 1
        except OSError:
            continue

    # 加上专项只读适配器命中（Antigravity transcript / TRAE CN & Cursor vscdb / Ollama / Marvis）
    for platform, kind, fpath, st in _list_adapter_sources():
        real = os.path.realpath(fpath)
        if real in seen_files:
            continue
        if platform not in installed_set:
            installed_set.add(platform)
            installed_order.append(platform)
            counts.setdefault(platform, 0)
        seen_files.add(real)
        counts[platform] = counts.get(platform, 0) + 1

    agents = [
        {"name": p, "installed": True, "fileCount": counts.get(p, 0)}
        for p in installed_order
    ]
    agents.sort(key=lambda a: (-a["fileCount"], a["name"]))
    private_apps = detect_private_apps()
    return {
        "agents": agents,
        "totalFiles": sum(a["fileCount"] for a in agents),
        "privateApps": private_apps,
    }


def run_scan(quiet=False, platforms=None):
    """执行只读扫描并返回 (export, files_found, agent_counts)；支持按平台白名单过滤（未勾选绝不读取文件）"""
    if platforms is not None and not platforms:
        return build_export([], {}), [], {}

    allowed = {p.strip() for p in platforms if p and p.strip()} if platforms is not None else None
    dedup_dirs = _get_dedup_dirs(quiet=quiet, platforms=platforms)

    files_found = []
    agent_counts = {}
    seen_files = set()
    for platform, path in dedup_dirs:
        try:
            scan_one_dir(platform, path, files_found, agent_counts, seen_files)
        except Exception as e:
            if not quiet:
                log(f"扫描 {path} 时出错：{e}")

    # 专项只读适配器（Antigravity / TRAE CN vscdb / Ollama / Marvis）
    scan_adapters(files_found, agent_counts, seen_files, allowed=allowed)

    # 导出总量保护：按修改时间倒序保留最新文件至 MAX_TOTAL_EXPORT_BYTES
    files_found.sort(key=lambda x: x["mtime"], reverse=True)
    kept = []
    total_size = 0
    for f in files_found:
        if kept and total_size + f["size"] > MAX_TOTAL_EXPORT_BYTES:
            continue
        kept.append(f)
        total_size += f["size"]
    if len(kept) < len(files_found):
        if not quiet:
            log(f"命中总量超过 {MAX_TOTAL_EXPORT_BYTES // (1024 * 1024)}MB，已保留最新 {len(kept)}/{len(files_found)} 个文件")
        files_found = kept
        agent_counts = {}
        for f in files_found:
            agent_counts[f["platform"]] = agent_counts.get(f["platform"], 0) + 1

    export = build_export(files_found, agent_counts)
    return export, files_found, agent_counts


def main():
    import argparse
    parser = argparse.ArgumentParser(description="AI 对话雷达 · 本地 AI Agent 自动扫描服务")
    parser.add_argument("--serve-only", action="store_true", help="只启动本地扫描服务，不自动打开浏览器")
    parser.add_argument("--port", type=int, default=0, help="指定监听端口（默认自动寻找 8765+ 空闲端口）")
    args = parser.parse_args()

    out_dir = os.path.dirname(os.path.abspath(__file__))
    out_path = os.path.join(out_dir, OUTPUT_JSON)

    if not args.serve_only:
        log("开始扫描本机 AI Agent 目录…")
        export, files_found, agent_counts = run_scan(quiet=False)
        if not files_found:
            log("未找到近 7 天内修改的对话记录文件")
            log("请确认你的 Agent（TRAE / Claude Code / Codex / Antigravity 等）在本机有日志输出")
            sys.exit(1)

        log(f"命中 {len(files_found)} 个文件：")
        for plat, cnt in sorted(agent_counts.items()):
            log(f"  · [{plat}] {cnt} 个")
        write_json(export, out_path)
        log(f"已生成 {OUTPUT_JSON}（{os.path.getsize(out_path) / 1024:.1f} KB）")

    # 启动本地静态服务器（附带同源只读 /api/health 与 /api/scan，免手动选目录）
    port = args.port if args.port > 0 else find_free_port()
    host = "127.0.0.1"
    os.chdir(out_dir)

    allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    allowed_origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass  # 静默访问日志

        def end_headers(self):
            # 防止本地开发/演示时浏览器缓存旧版 CSS/JS
            self.send_header("Cache-Control", "no-store, must-revalidate")
            super().end_headers()

        def _is_same_origin(self):
            req_host = (self.headers.get("Host") or "").lower()
            if req_host not in allowed_hosts:
                return False
            origin = self.headers.get("Origin")
            if origin and origin.lower() not in allowed_origins:
                return False
            fetch_site = (self.headers.get("Sec-Fetch-Site") or "").lower()
            if fetch_site and fetch_site not in ("same-origin", "none"):
                return False
            return True

        def _send_json(self, status, payload):
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            parsed = urlparse(self.path)
            route = parsed.path
            if route == "/api/health":
                if not self._is_same_origin():
                    self._send_json(403, {"error": "forbidden"})
                    return
                self._send_json(200, {"ok": True, "scanner": "local"})
                return
            if route == "/api/agents":
                if not self._is_same_origin() or self.headers.get("X-Radar-Local") != "1":
                    self._send_json(403, {"error": "forbidden"})
                    return
                try:
                    self._send_json(200, discover_agents())
                except Exception as e:
                    self._send_json(500, {"error": str(e)})
                return
            if route == "/api/scan":
                if not self._is_same_origin() or self.headers.get("X-Radar-Local") != "1":
                    self._send_json(403, {"error": "forbidden"})
                    return
                try:
                    qs = parse_qs(parsed.query, keep_blank_values=True)
                    platforms = None
                    if "platforms" in qs:
                        raw_p = qs["platforms"][0]
                        platforms = [x.strip() for x in raw_p.split(",") if x.strip()]
                    export, files_found, _ = run_scan(quiet=True, platforms=platforms)
                    if files_found:
                        write_json(export, out_path)
                    self._send_json(200, export)
                except Exception as e:
                    self._send_json(500, {"error": str(e)})
                return
            return super().do_GET()

    class ReusableTCPServer(socketserver.TCPServer):
        allow_reuse_address = True

    with ReusableTCPServer((host, port), QuietHandler) as httpd:
        url = (
            f"http://{host}:{port}/index.html"
            if args.serve_only
            else f"http://{host}:{port}/index.html?autoload={quote(OUTPUT_JSON)}"
        )
        log(f"本地自动扫描服务已启动：http://{host}:{port}/")
        if not args.serve_only:
            log(f"正在打开浏览器：{url}")
            try:
                webbrowser.open(url)
            except Exception as e:
                log(f"自动打开浏览器失败：{e}")
                log(f"请手动访问：{url}")

        log("按 Ctrl+C 停止服务器")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            log("已停止")


if __name__ == "__main__":
    main()
