#!/bin/bash
cd "$(dirname "$0")" || exit 1
echo "正在启动 AI 对话雷达 · 一键自动扫描本机 AI Agent 对话记录…"
python3 scan_agents.py
