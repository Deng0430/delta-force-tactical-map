; Upgrade only an explicitly registered legacy application. Run its own uninstaller,
; never delete an inferred installation folder or the roaming user profile ourselves.
!macro NSIS_HOOK_PREINSTALL
  FindWindow $R0 "" "三角洲行动 · 全面战场攻防战术地图"
  ${If} $R0 != 0
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "请先关闭旧版三角洲战术地图，再继续安装。旧版战术存档会保留。" IDOK +2
    Abort
  ${EndIf}
  StrCpy $R1 0
  legacy_scan:
    EnumRegKey $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall" $R1
    StrCmp $R0 "" legacy_done
    IntOp $R1 $R1 + 1
    ReadRegStr $R2 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\$R0" "DisplayName"
    ; electron-builder may append the version to DisplayName.
    StrCpy $R3 $R2 7
    StrCmp $R3 "三角洲战术地图" 0 legacy_scan
    ReadRegStr $R2 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\$R0" "InstallLocation"
    StrCmp $R2 "" legacy_scan
    IfFileExists "$R2\Uninstall 三角洲战术地图.exe" 0 legacy_scan
    MessageBox MB_YESNO|MB_ICONQUESTION "检测到旧 Electron 版本。是否先卸载旧程序再安装新版？战术存档与地图配置将保留，首次启动时可导入。" IDYES legacy_uninstall
    Abort
  legacy_uninstall:
    nsExec::ExecToStack '"$R2\Uninstall 三角洲战术地图.exe" /S /KEEP_APP_DATA _?=$R2'
    Pop $R3
    Pop $R4
    StrCmp $R3 "0" legacy_done
    StrCmp $R3 "3010" legacy_done
    MessageBox MB_OK|MB_ICONEXCLAMATION "旧版卸载未完成（$R3）。请先关闭旧版并重试；新安装尚未覆盖旧存档。"
    Abort
  legacy_done:
!macroend
