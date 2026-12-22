@echo off
cd /d "%~dp0"
python -c "import flask,PIL" || python -m pip install -r requirements.txt
if errorlevel 1 goto done
start "" /b powershell -NoProfile -Command "Start-Sleep 2; Start-Process http://127.0.0.1:5080"
python app.py
:done
pause
