!macro customInstall
  ; --- Uninstaller: written at install time (custom NSIS script, no Wine) ---
  ; The uninstall section is compiled into this installer, so
  ; WriteUninstaller extracts it to $INSTDIR. The registry
  ; UninstallString already points at this exact file name.
  WriteUninstaller "$INSTDIR\${UNINSTALL_FILENAME}"
  ; --- Prerequisites: Visual C++ Redistributable (bundled) ---
  ; sing-box / Electron on a clean Windows may need the VC++ runtime.
  ; The file is bundled as a resource next to the app; run it silently
  ; only if it exists. A failure here must not block the app install.
  IfFileExists "$INSTDIR\resources\vc_redist.x64.exe" 0 +3
    ExecWait '"$INSTDIR\resources\vc_redist.x64.exe" /install /quiet /norestart' $0
    DetailPrint "VC++ Redistributable install exit: $0"
  ; --- Wintun driver file (bundled for future TUN mode) ---
  ; wintun.dll sits next to sing-box.exe so sing-box can load it when
  ; TUN is used. No driver is installed by this version yet: the app
  ; still uses the Windows system proxy, exactly like the mobile UI.
  DetailPrint "Ariya Connect prerequisites installed."
!macroend

!macro customUnInstall
  ; Turn the Windows system proxy off on uninstall, so a removed app
  ; never leaves the proxy pointing at a dead local port.
  ; (WriteRegDWORD directly — no shell quoting needed.)
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Internet Settings" "ProxyEnable" 0
!macroend
