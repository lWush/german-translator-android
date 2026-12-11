@echo off
set APP_HTML=%~dp0assets\index.html
echo ========================================================
echo   Launching German Translator - Mobile Test Simulator
echo ========================================================
echo Opening phone-sized viewport (412x880)...
start "" msedge.exe --app="file:///%APP_HTML:\=/%" --window-size=412,880 --user-data-dir="%TEMP%\GermanTranslatorMobileSim" --allow-file-access-from-files
