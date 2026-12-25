@echo off
chcp 65001 >nul
title 胡家食堂后端服务
cd /d "%~dp0server"

rem 优先使用系统 PATH 里的 Node.js（要求 22.5 或更高版本）。
set "NODE_EXE="
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node"

rem 如果系统没有安装 Node.js，则尝试本机 DeepSeek Harness 自带的 Node 运行时。
if not defined NODE_EXE (
  if exist "%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" (
    set "NODE_EXE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
  )
)

if not defined NODE_EXE (
  echo 未找到 Node.js 22.5 或更高版本。
  echo 请先安装 Node.js 24 LTS：https://nodejs.org/zh-cn/download
  echo 安装完成后重新双击本脚本即可。
  pause
  exit /b 1
)

echo 正在启动胡家食堂后端...
echo 服务默认监听 0.0.0.0:3100，启动后请保持本窗口不要关闭。
echo 按 Ctrl+C 可以停止服务。
echo.
"%NODE_EXE%" src\index.js
if errorlevel 1 pause
