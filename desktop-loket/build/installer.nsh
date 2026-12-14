!macro customCheckAppRunning
  ; Tanpa /T: installer baru adalah proses anak aplikasi lama. /T ikut mematikan installer.
  Push $R7
  Push $R8
  StrCpy $R7 0
  mentariCloseRunningApp:
    nsExec::ExecToLog `"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"`
    Pop $R8
    StrCmp $R8 "0" 0 mentariRunningAppClosed
    IntOp $R7 $R7 + 1
    IntCmp $R7 20 mentariRunningAppClosed mentariKeepClosingApp mentariRunningAppClosed
  mentariKeepClosingApp:
    Sleep 400
    Goto mentariCloseRunningApp
  mentariRunningAppClosed:
    nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "Get-WmiObject Win32_Process | Where-Object { $$_.CommandLine -like '*raw-spool*' } | ForEach-Object { $$_.Terminate() | Out-Null }"`
    Pop $R8
    Sleep 800
    ClearErrors
    Pop $R8
    Pop $R7
!macroend

!macro customInstall
  StrCpy $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  StrCpy $1 "$0"
  !ifdef MUI_ICON
    ClearErrors
    SetOutPath "$INSTDIR"
    File "/oname=$INSTDIR\mentari.ico" "${MUI_ICON}"
    ${IfNot} ${Errors}
      StrCpy $1 "$INSTDIR\mentari.ico"
    ${EndIf}
    ClearErrors
  !endif

  ${If} ${FileExists} "$0"
    ${If} $oldDesktopLink != ""
    ${AndIf} $oldDesktopLink != $newDesktopLink
      Delete "$oldDesktopLink"
    ${EndIf}
    ${If} $oldStartMenuLink != ""
    ${AndIf} $oldStartMenuLink != $newStartMenuLink
      Delete "$oldStartMenuLink"
    ${EndIf}
    Delete "$newDesktopLink"
    Delete "$newStartMenuLink"
    CreateShortCut "$newDesktopLink" "$0" "" "$1" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ClearErrors
    CreateShortCut "$newStartMenuLink" "$0" "" "$1" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ClearErrors

    ; SHCNE_UPDATEITEM + SHCNF_PATH|SHCNF_FLUSH, lalu SHCNE_ASSOCCHANGED + SHCNF_FLUSH
    System::Call 'Shell32::SHChangeNotify(i 0x00002000, i 0x1005, t "$newDesktopLink", i 0)'
    System::Call 'Shell32::SHChangeNotify(i 0x00002000, i 0x1005, t "$newStartMenuLink", i 0)'
    System::Call 'Shell32::SHChangeNotify(i 0x00001000, i 0x1005, t "$DESKTOP", i 0)'
    System::Call 'Shell32::SHChangeNotify(i 0x00001000, i 0x1005, t "$SMPROGRAMS", i 0)'
    System::Call 'Shell32::SHChangeNotify(i 0x00002000, i 0x1005, t "$1", i 0)'
    System::Call 'Shell32::SHChangeNotify(i 0x08000000, i 0x1000, i 0, i 0)'

    ${If} ${AtLeastWin8}
      ${If} ${FileExists} "$SYSDIR\ie4uinit.exe"
        nsExec::ExecToLog `"$SYSDIR\ie4uinit.exe" -show`
        Pop $R8
      ${Else}
        System::Call 'kernel32::Wow64EnableWow64FsRedirection(i 0)'
        nsExec::ExecToLog `"$WINDIR\System32\ie4uinit.exe" -show`
        Pop $R8
        System::Call 'kernel32::Wow64EnableWow64FsRedirection(i 1)'
      ${EndIf}
    ${Else}
      nsExec::ExecToLog `"$SYSDIR\cmd.exe" /c del /f /a /q "%LOCALAPPDATA%\IconCache.db"`
      Pop $R8
      System::Call 'Shell32::SHChangeNotify(i 0x08000000, i 0x1000, i 0, i 0)'
    ${EndIf}
    ClearErrors
    StrCpy $launchLink "$0"
    ${If} ${Silent}
      Exec '"$0"'
    ${EndIf}
  ${EndIf}
!macroend
