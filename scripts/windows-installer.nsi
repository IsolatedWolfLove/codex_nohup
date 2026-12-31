Unicode True
; Unicode controls output only. Catch a wrong input code page before packaging.
!if "启动" != "${U+542F}${U+52A8}"
 !error "Read windows-installer.nsi with makensis /INPUTCHARSET UTF8"
!endif
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "WinCore.nsh"
!define /ifndef WAIT_TIMEOUT 258
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\IsolatedWolfLoveNohop Codex"
Name "Nohop Codex"
OutFile "..\build\bin\nohop-codex-amd64-installer.exe"
InstallDir "$PROGRAMFILES64\IsolatedWolfLove\Nohop Codex"
InstallDirRegKey HKLM "${UNINSTALL_KEY}" "InstallLocation"
RequestExecutionLevel admin
ManifestDPIAware True
!define MUI_UNICON "..\build\windows\icon.ico"
!define MUI_ICON "..\build\windows\icon.ico"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\nohop-codex.exe"
!define MUI_FINISHPAGE_RUN_TEXT "启动 Nohop Codex"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchClient
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
 SetRegView 64
 ; Wails 2 stored the uninstall command but no InstallLocation.
 ReadRegStr $0 HKLM "${UNINSTALL_KEY}" "InstallLocation"
 ${If} $0 != ""
  StrCpy $INSTDIR $0
 ${Else}
  ReadRegStr $0 HKLM "${UNINSTALL_KEY}" "UninstallString"
  ${If} $0 != ""
   StrCpy $1 $0 1
   ${If} $1 == '$\"'
    StrCpy $0 $0 -1 1
   ${EndIf}
   ${GetParent} "$0" $INSTDIR
  ${EndIf}
 ${EndIf}
FunctionEnd

Function LaunchClient
 ; Let the desktop shell launch the app with the interactive user's rights.
 ClearErrors
 Exec '"$WINDIR\explorer.exe" "$INSTDIR\nohop-codex.exe"'
 IfErrors 0 +2
  MessageBox MB_ICONEXCLAMATION "无法自动启动 Nohop Codex，请从开始菜单打开。"
FunctionEnd

; $3 is the verified PID and $5 its open process handle. Retain the handle
; across confirmation and shutdown so a reused PID cannot be terminated.
Function CloseClient
 StrCpy $7 0
 ${Do}
  System::Call 'user32::FindWindowExW(p 0, p r7, p 0, p 0) p.r7'
  ${IfThen} $7 P= 0 ${|} ${ExitDo} ${|}
  System::Call 'user32::GetWindowThreadProcessId(p r7, *i .r8) i.r9'
  ${If} $9 <> 0
  ${AndIf} $8 = $3
   System::Call 'user32::PostMessageW(p r7, i ${WM_CLOSE}, p 0, p 0)'
  ${EndIf}
 ${Loop}
 System::Call 'kernel32::WaitForSingleObject(p r5, i 5000) i.r9'
 ${If} $9 = ${WAIT_TIMEOUT}
  System::Call 'kernel32::TerminateProcess(p r5, i 0)'
  System::Call 'kernel32::WaitForSingleObject(p r5, i 5000) i.r9'
 ${EndIf}
FunctionEnd

; PROCESSENTRY32W uses the installer's pointer width, even for a 64-bit app.
!if ${NSIS_PTR_SIZE} == 4
 !define ENTRY_SIZE 556
 !define ENTRY_FIELDS "i, i, i .r3, p, i, i, i, i, i, &w260 .r4"
!else
 !define ENTRY_SIZE 568
 !define ENTRY_FIELDS "i, i, i .r3, i, p, i, i, i, i, i, &w260 .r4"
!endif

Function PrepareUpgrade
 StrCpy $R0 0 ; permission applies only to this snapshot of the chosen installation
 System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.r0'
 ${IfThen} $0 P= -1 ${|} Return ${|}
 System::Alloc ${ENTRY_SIZE}
 Pop $1
 ${If} $1 P= 0
  System::Call 'kernel32::CloseHandle(p r0)'
  Return
 ${EndIf}
 System::Call '*$1(i ${ENTRY_SIZE})'
 System::Call 'kernel32::Process32FirstW(p r0, p r1) i.r2'
 ${While} $2 <> 0
  System::Call '*$1(${ENTRY_FIELDS})'
  ${If} $4 == "nohop-codex.exe"
   ; PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE | PROCESS_TERMINATE
   System::Call 'kernel32::OpenProcess(i 0x101001, i 0, i r3) p.r5'
   ${If} $5 P<> 0
    System::Call 'kernel32::QueryFullProcessImageNameW(p r5, i 0, w .r4, *i ${NSIS_MAX_STRLEN}) i.r2'
    ${If} $2 <> 0
    ${AndIf} $4 == $6
     ${If} $R0 = 0
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Nohop Codex 正在运行。是否关闭此安装目录下的所有实例并继续安装？$\r$\n$6$\r$\n$\r$\n本机连接会断开，未保存的输入可能丢失。5 秒后仍未退出的进程将被强制关闭。$\r$\n选择「否」将取消安装。" /SD IDNO IDYES approved
      System::Call 'kernel32::CloseHandle(p r5)'
      StrCpy $R0 1
      ${ExitWhile}
      approved:
      StrCpy $R0 2
     ${EndIf}
     Call CloseClient
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r5)'
   ${EndIf}
  ${EndIf}
  System::Call 'kernel32::Process32NextW(p r0, p r1) i.r2'
 ${EndWhile}
 System::Free $1
 System::Call 'kernel32::CloseHandle(p r0)'
FunctionEnd

Var StagedClient
Section "Nohop Codex"
 SetShellVarContext all
 SetRegView 64
 ClearErrors
 SetOutPath "$INSTDIR"
 IfErrors failed
 ; Stage first so a refusal, a locked file or a failed extraction leaves
 ; the installed executable and shortcuts untouched.
 GetTempFileName $StagedClient "$INSTDIR"
 IfErrors failed
 AllowSkipFiles off
 DetailPrint "正在准备 Nohop Codex…"
 SetDetailsPrint listonly
 File "/oname=$StagedClient" "..\build\bin\nohop-codex.exe"
 SetDetailsPrint both
 IfErrors failed
 StrCpy $6 "$INSTDIR\nohop-codex.exe"
 retry:
 IfFileExists "$6" 0 replace
 DetailPrint "正在检查 Nohop Codex 是否运行…"
 Call PrepareUpgrade
 StrCmp $R0 1 cancelled
 replace:
 System::Call 'kernel32::MoveFileExW(w "$StagedClient", w r6, i 1) i.r9'
 StrCmp $9 1 installed
 MessageBox MB_RETRYCANCEL|MB_ICONSTOP "无法替换 Nohop Codex。请检查程序是否已退出、文件是否被占用以及安装目录的写入权限。" /SD IDCANCEL IDRETRY retry
 Goto cancelled
 failed:
 MessageBox MB_ICONSTOP "无法准备安装文件，请检查磁盘空间和安装目录的写入权限。" /SD IDOK
 cancelled:
 Delete "$StagedClient"
 SetErrorLevel 1
 Quit
 installed:
 WriteUninstaller "$INSTDIR\uninstall.exe"
 CreateShortcut "$SMPROGRAMS\Nohop Codex.lnk" "$INSTDIR\nohop-codex.exe"
 CreateShortcut "$DESKTOP\Nohop Codex.lnk" "$INSTDIR\nohop-codex.exe"
 ; Replace the current user's shortcuts left by releases 3.1.0–3.1.2.
 SetShellVarContext current
 CreateShortcut "$SMPROGRAMS\Nohop Codex.lnk" "$INSTDIR\nohop-codex.exe"
 IfFileExists "$DESKTOP\Nohop Codex.lnk" 0 +2
  CreateShortcut "$DESKTOP\Nohop Codex.lnk" "$INSTDIR\nohop-codex.exe"
 SetShellVarContext all
 WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayName" "Nohop Codex"
 WriteRegStr HKLM "${UNINSTALL_KEY}" "Publisher" "IsolatedWolfLove"
 WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
 WriteRegStr HKLM "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
 WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\nohop-codex.exe"
 WriteRegStr HKLM "${UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\uninstall.exe$\"'
SectionEnd
Section "Uninstall"
 SetShellVarContext all
 SetRegView 64
 Delete "$SMPROGRAMS\Nohop Codex.lnk"
 Delete "$DESKTOP\Nohop Codex.lnk"
 Delete "$INSTDIR\nohop-codex.exe"
 Delete "$INSTDIR\uninstall.exe"
 RMDir "$INSTDIR"
 DeleteRegKey HKLM "${UNINSTALL_KEY}"
SectionEnd
