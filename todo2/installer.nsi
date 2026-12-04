; todo2 Windows 安装脚本（NSIS 3），与 nsh package 生成的 todo2.iss 行为对齐。
; 编译：makensis /INPUTCHARSET UTF8 installer.nsi（相对路径以脚本所在目录为准）
Unicode true
ManifestDPIAware true

!include "MUI2.nsh"
!include "StrFunc.nsh"
${UnStrStr}

!define APP_ID "com.todo2.nsh"
!define APP_EXE "todo2.exe"
!define UNINST_EXE "uninstall-todo2.exe"
!define OUT_DIR ".nsh\out"

Name "todo2"
OutFile "${OUT_DIR}\todo2-setup.exe"
; Inno PrivilegesRequired=lowest 时 {autopf} 等价于 %LOCALAPPDATA%\Programs
InstallDir "$LOCALAPPDATA\Programs\todo2"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma

VIProductVersion "0.1.1.0"
VIAddVersionKey "ProductName" "todo2"
VIAddVersionKey "FileDescription" "todo2 installer"
VIAddVersionKey "FileVersion" "0.1.1"
VIAddVersionKey "ProductVersion" "0.1.1"
VIAddVersionKey "LegalCopyright" "todo2"

!define MUI_ICON "${OUT_DIR}\todo2\nsh\icon.ico"
!define MUI_UNICON "${OUT_DIR}\todo2\nsh\icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

LangString LS_DESKICON ${LANG_SIMPCHINESE} "创建桌面快捷方式"
LangString LS_DESKICON ${LANG_ENGLISH} "Create desktop shortcut"

Section "todo2" SEC_MAIN
  SectionIn RO
  SetShellVarContext current

  ; 对应 Inno CloseApplications=force
  nsExec::Exec 'taskkill /IM todo2.exe'
  Pop $0
  Sleep 400
  nsExec::Exec 'taskkill /F /IM todo2.exe'
  Pop $0

  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\nsh"
  File /r "${OUT_DIR}\todo2\*.*"
  WriteUninstaller "$INSTDIR\${UNINST_EXE}"

  CreateShortCut "$SMPROGRAMS\todo2.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  ; 记录本次创建的快捷方式，卸载时只删自己创建的，避免误删旧版同名快捷方式
  WriteRegStr HKCU "Software\${APP_ID}" "StartMenuShortcut" "1"

  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "DisplayName" "todo2"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "DisplayVersion" "0.1.1"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "UninstallString" '"$INSTDIR\${UNINST_EXE}"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "QuietUninstallString" '"$INSTDIR\${UNINST_EXE}" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}" "NoRepair" 1
SectionEnd

Section /o "$(LS_DESKICON)" SEC_DESK
  SetShellVarContext current
  CreateShortCut "$DESKTOP\todo2.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  WriteRegStr HKCU "Software\${APP_ID}" "DesktopShortcut" "1"
SectionEnd

Section "Uninstall"
  SetShellVarContext current

  nsExec::Exec 'taskkill /F /IM todo2.exe'
  Pop $0

  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\${UNINST_EXE}"
  RMDir /r "$INSTDIR\nsh"

  ReadRegStr $0 HKCU "Software\${APP_ID}" "StartMenuShortcut"
  StrCmp $0 "" +2
    Delete "$SMPROGRAMS\todo2.lnk"
  ReadRegStr $0 HKCU "Software\${APP_ID}" "DesktopShortcut"
  StrCmp $0 "" +2
    Delete "$DESKTOP\todo2.lnk"
  DeleteRegKey HKCU "Software\${APP_ID}"

  ; 仅当自启项指向本安装目录时才清理，保留用户指向其他位置的配置
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  ${UnStrStr} $1 $0 "$INSTDIR\${APP_EXE}"
  StrCmp $1 "" skip_run_delete
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  skip_run_delete:

  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"
  RMDir "$INSTDIR"
SectionEnd
