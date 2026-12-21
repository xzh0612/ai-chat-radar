@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 AI 对话雷达 · 一键自动扫描本机 AI Agent 对话记录…
python scan_agents.py
if errorlevel 1 python3 scan_agents.py
pause
