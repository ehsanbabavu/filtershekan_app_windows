// scripts/patch-nsis-templates.js — وصله‌های قالب NSIS برای ساخت بدون Wine.
// electron-builder برای نصب‌کننده NSIS معمولاً مرحله‌ای زیر Wine اجرا می‌کند
// تا فایل حذف‌کننده را بسازد؛ روی لینوکس بدون Wine آن مرحله ناموفق است.
// پس از اسکریپت NSIS سفارشی (build/installer.nsi) استفاده می‌کنیم که بخش
// نصب و حذف را در یک بار کامپایل می‌سازد. قالب‌های electron-builder برای
// دو بار کامپایل جداگانه نوشته شده‌اند، پس سه وصله لازم است:
//  1. include/installer.nsh: خط File برای UNINSTALLER_OUT_FILE خالی رد شود
//     (حذف‌کننده موقع نصب با WriteUninstaller نوشته می‌شود).
//  2. include/allowOnlyOneInstallerInstance.nsh: متغیرهای CmdPath و
//     PowerShellPath و IsPowerShellAvailable فقط یک بار تعریف شوند
//     (ماکرو در هر دو بخش نصب و حذف درج می‌شود).
//  3. uninstaller.nsh: تابع un.checkAppRunning به‌جای CHECK_APP_RUNNING
//     (که تابع بخش نصب را صدا می‌زند) مستقیم از پلاگین nsProcess
//     استفاده کند.
// این اسکریپت idempotent است و در predist اجرا می‌شود، پس کلون تازه هم
// بدون دست‌کاری node_modules ساخته می‌شود.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis');

function patch(rel, oldText, newText, label) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) { console.log(`[nsis-patch] skip (missing): ${rel}`); return; }
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes(newText)) { console.log(`[nsis-patch] already applied: ${label}`); return; }
  if (!text.includes(oldText)) { console.log(`[nsis-patch] WARNING: pattern not found: ${label}`); return; }
  fs.writeFileSync(file, text.replace(oldText, newText));
  console.log(`[nsis-patch] applied: ${label}`);
}

patch('include/installer.nsh',
  '  File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"\n!macroend',
  '  ; Custom-script builds (no Wine on Linux) leave UNINSTALLER_OUT_FILE\n  ; empty: the uninstaller is written at install time by WriteUninstaller\n  ; in the customInstall macro instead of being embedded here.\n  !if "${UNINSTALLER_OUT_FILE}" != ""\n    File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"\n  !endif\n!macroend',
  'installer.nsh File guard');

patch('include/allowOnlyOneInstallerInstance.nsh',
  '!macro CHECK_APP_RUNNING\n  Var /GLOBAL CmdPath\n  Var /GLOBAL PowerShellPath',
  '!macro CHECK_APP_RUNNING\n  ; Guard: this macro is inserted in both the install and the uninstall\n  ; section; a custom NSIS script compiles both in one run, so the\n  ; variables must be declared only once.\n  !ifndef CHECK_APP_RUNNING_VARS\n    !define CHECK_APP_RUNNING_VARS\n    Var /GLOBAL CmdPath\n    Var /GLOBAL PowerShellPath\n  !endif',
  'CHECK_APP_RUNNING Var guard');

patch('include/allowOnlyOneInstallerInstance.nsh',
  '!macro IS_POWERSHELL_AVAILABLE\n  Var /GLOBAL IsPowerShellAvailable ; 0 = available, 1 = not available',
  '!macro IS_POWERSHELL_AVAILABLE\n  !ifndef IS_POWERSHELL_AVAILABLE_VAR\n    !define IS_POWERSHELL_AVAILABLE_VAR\n    Var /GLOBAL IsPowerShellAvailable ; 0 = available, 1 = not available\n  !endif',
  'IS_POWERSHELL_AVAILABLE Var guard');

patch('uninstaller.nsh',
  'Function un.checkAppRunning\n  !insertmacro CHECK_APP_RUNNING\nFunctionEnd',
  'Function un.checkAppRunning\n  ; Custom-script builds compile install and uninstall in one run, so\n  ; CHECK_APP_RUNNING cannot be used here: its GetProcessInfo macro\n  ; calls the install-section function, which NSIS forbids from the\n  ; uninstall section. Use the nsProcess plugin directly instead.\n  ; Call the plugin exports directly: the nsProcess::FindProcess\n  ; define/macro form is not expanded here.\n  nsProcess::_FindProcess /NOUNLOAD "${APP_EXECUTABLE_FILENAME}"\n  Pop $R0\n  ${If} $R0 == 0\n    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2\n    Quit\n    nsProcess::_KillProcess /NOUNLOAD "${APP_EXECUTABLE_FILENAME}"\n    Pop $R0\n    Sleep 300\n  ${EndIf}\nFunctionEnd',
  'un.checkAppRunning nsProcess');

console.log('[nsis-patch] done');
