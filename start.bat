@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "PY=.venv\Scripts\python.exe"
if not exist "%PY%" (
  echo [1/3] 正在创建本地虚拟环境 .venv ...
  python -m venv .venv
  if errorlevel 1 goto fail
)

echo [2/3] 检查运行依赖 ...
"%PY%" -c "import flask,PIL,numpy,cv2" >nul 2>&1
if errorlevel 1 (
  "%PY%" -m pip install -r requirements.txt
  if errorlevel 1 goto fail
)

echo [3/3] 启动井下违规隐患智能派单调度台: http://127.0.0.1:5080
echo 按 Ctrl+C 或关闭本窗口可停止服务。
start "" /b powershell -NoProfile -Command "Start-Sleep 2; Start-Process http://127.0.0.1:5080"
"%PY%" app.py
goto done

:fail
echo 启动失败，请检查上方错误信息。

:done
pause
