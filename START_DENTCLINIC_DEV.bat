@echo off
rem دنت‌کلینیک — اجرای توسعه‌ای دسکتاپ با یک دابل‌کلیک
rem نیازمند یک‌بار npm install در ریشهٔ پروژه (Node باید نصب باشد).
cd /d "%~dp0"
if not exist node_modules\electron (
  echo Installing desktop dependencies ^(one time^)...
  call npm install --no-audit --no-fund
)
if not exist frontend\dist\index.html (
  echo Building frontend ^(one time^)...
  cd frontend && call npm install --no-audit --no-fund && call npm run build && cd ..
)
echo Starting DentClinic desktop ^(dev^)...
call npm run desktop:dev
