!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Do you also want to delete DevHub local data? This removes settings, task queues, skills, logs, diagnostics, backups, and recovery files stored under:$\r$\n$\r$\n$APPDATA\DevHub$\r$\n$LOCALAPPDATA\DevHub$\r$\n$\r$\nChoose No to keep all local data." IDNO devhub_keep_local_data
    RMDir /r "$APPDATA\DevHub"
    RMDir /r "$LOCALAPPDATA\DevHub"
    devhub_keep_local_data:
  ${endIf}
!macroend
