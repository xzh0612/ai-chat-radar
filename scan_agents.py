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
import mimetypes
import http.server
import socketserver
import threading
import webbrowser
from pathlib import Path
from datetime import datetime, timedelta
from urllib.parse import urlencode, quote

# ============ 常见 Agent 目录候选列表 ============
AGENT_DIR_CANDIDATES = [
    # TRAE
    ("TRAE", os.path.expanduser("~/.trae")),
    ("TRAE", os.path.expanduser("~/Library/Application Support/Trae")),
    ("TRAE", os.path.expanduser("~/Library/Application Support/trae")),
    ("TRAE", os.path.expanduser("~/Library/Preferences/Trae")),
    # Claude Code
    ("Claude Code", os.path.expanduser("~/.claude")),
    ("Claude Code", os.path.expanduser("~/Library/Application Support/Claude")),
    ("Claude Code", os.path.expanduser("~/Library/Application Support/Claude Code")),
    # OpenAI Codex
    ("Codex", os.path.expanduser("~/.codex")),
    ("Codex", os.path.expanduser("~/Library/Application Support/Codex")),
    # Google Gemini / AI Studio
    ("Gemini", os.path.expanduser("~/.gemini")),
    ("Gemini", os.path.expanduser("~/Library/Application Support/Google/Gemini")),
    # Cursor
    ("Cursor", os.path.expanduser("~/.cursor")),
    ("Cursor", os.path.expanduser("~/Library/Application Support/Cursor")),
    ("Cursor", os.path.expanduser("~/Library/Application Support/Cursor/User")),
    # 其他本地 Agent
    ("本地 Agent", os.path.expanduser("~/.ai")),
    ("本地 Agent", os.path.expanduser("~/.agents")),
    ("本地 Agent", os.path.expanduser("~/Library/Application Support")),
]

# ============ 扫描配置 ============
MAX_FILE_AGE_DAYS = 7
MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024  # 5 MB
ALLOWED_EXTENSIONS = {".jsonl", ".json", ".md", ".txt"}
SKIP_DIR_NAMES = {"node_modules", ".git", ".hg", ".svn", "__pycache__", ".cache", ".npm", ".pnpm"}
# 文件名/路径里明显是 Agent 日志的模式
AGENT_PATH_PATTERNS = [
    "conversation", "dialog", "chat", "message", "session", "history",
    "对话", "会话", "聊天", "记录", "thread",
    "api", "request", "response",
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


def is_in_skip_dir(file_path):
    """检查文件路径中是否包含要跳过的目录名"""
    parts = Path(file_path).parts
    for p in parts:
        if p in SKIP_DIR_NAMES:
            return True
        if p.startswith(".") and p not in (".", ".."):
            # 跳过以 . 开头的隐藏目录（但保留文件自身可能的 . 后缀）
            pass
    return False


def should_include_file(file_path, age_days, size_bytes):
    """判断文件是否符合扫描条件"""
    ext = Path(file_path).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        return False
    if is_in_skip_dir(file_path):
        return False
    if age_days > MAX_FILE_AGE_DAYS:
        return False
    if size_bytes > MAX_FILE_SIZE_BYTES:
        return False
    # 对 Application Support 这类宽目录，额外做路径关键词过滤
    lowered = file_path.lower()
    if any(name in lowered for name in AGENT_PATH_PATTERNS):
        return True
    # 如果是常见 Agent 根目录的直接子文件，也收下
    return False


def extract_date_from_text(text):
    """从文件内容中尝试提取一个 ISO 日期（YYYY-MM-DD）"""
    import re
    m = re.search(r'(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})', text)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        try:
            dt = datetime(y, mo, d)
            return dt.strftime("%Y-%m-%d")
        except ValueError:
            return None
    return None


def read_file_text(file_path):
    """尝试用 UTF-8 / GBK / Latin-1 读取文件，返回文本"""
    for enc in ("utf-8", "utf-8-sig", "gbk", "gb18030", "latin-1"):
        try:
            with open(file_path, "r", encoding=enc) as f:
                return f.read()
        except (UnicodeDecodeError, LookupError):
            continue
    return None


def scan_one_dir(platform, dir_path, files_found, agent_counts):
    """递归扫描单个目录，把符合条件的文件添加到 files_found 列表"""
    now = time.time()
    for root, dirs, files in os.walk(dir_path):
        # 原地修改 dirs 让 os.walk 跳过不需要的子目录
        dirs[:] = [d for d in dirs if d not in SKIP_DIR_NAMES and not d.startswith(".")]
        for fname in files:
            fpath = os.path.join(root, fname)
            try:
                st = os.stat(fpath)
            except OSError:
                continue
            age_days = (now - st.st_mtime) / 86400
            size_bytes = st.st_size
            if not should_include_file(fpath, age_days, size_bytes):
                continue

            text = read_file_text(fpath)
            if text is None:
                continue
            # 太短的文件（< 20 字符）大概率没内容，跳过
            if len(text.strip()) < 20:
                continue

            # 日期：优先从文件内容提取，否则用 mtime
            file_date = extract_date_from_text(text)
            if not file_date:
                file_date = datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d")

            entry = {
                "platform": platform,
                "path": fpath,
                "mtime": datetime.fromtimestamp(st.st_mtime).isoformat(),
                "size": size_bytes,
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


def main():
    log("开始扫描本机 AI Agent 目录…")

    dirs = collect_dirs()
    if not dirs:
        log("未找到任何已知 Agent 目录，无法扫描")
        sys.exit(1)

    log(f"共发现 {len(dirs)} 个有效目录：")
    for platform, path in dirs:
        log(f"  · [{platform}] {path}")

    files_found = []
    agent_counts = {}
    for platform, path in dirs:
        try:
            scan_one_dir(platform, path, files_found, agent_counts)
        except Exception as e:
            log(f"扫描 {path} 时出错：{e}")

    if not files_found:
        log("未找到近 7 天内修改的对话记录文件")
        log("请确认你的 Agent（TRAE / Claude Code / Cursor 等）在本机确实有日志输出")
        sys.exit(1)

    log(f"命中 {len(files_found)} 个文件：")
    for plat, cnt in sorted(agent_counts.items()):
        log(f"  · [{plat}] {cnt} 个")

    export = build_export(files_found, agent_counts)
    out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), OUTPUT_JSON)
    write_json(export, out_path)
    log(f"已生成 {OUTPUT_JSON}（{os.path.getsize(out_path) / 1024:.1f} KB）")

    # 启动本地静态服务器
    port = find_free_port()
    host = "127.0.0.1"
    os.chdir(os.path.dirname(os.path.abspath(__file__)))

    handler = http.server.SimpleHTTPRequestHandler

    class QuietHandler(handler):
        def log_message(self, fmt, *args):
            pass  # 静默访问日志

    with socketserver.TCPServer((host, port), QuietHandler) as httpd:
        url = f"http://{host}:{port}/index.html?autoload={quote(OUTPUT_JSON)}"
        log(f"静态服务器已启动：http://{host}:{port}/")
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
