@echo off
::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
:: Batch file to package extension.
::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
:: Package from the script directory, independent of the caller's cwd.
:: Keep environment changes local and restore cwd on every exit path.
setlocal
pushd "%~dp0"
if errorlevel 1 exit /b 1

where node.exe >nul 2>&1
if errorlevel 1 goto install_node
where npm.cmd >nul 2>&1
if errorlevel 1 goto install_node
goto check_npx

:install_node
:: Node.js LTS supplies npm and npx. Installation failures must stop packaging.
:: Refresh common install paths for tools added during this cmd.exe session.
where winget.exe >nul 2>&1
if errorlevel 1 (
    echo ERROR: Install Node.js LTS with npm, then run this script again.
    goto failed
)
echo Installing Node.js LTS with npm and npx...
winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --accept-source-agreements --accept-package-agreements
if errorlevel 1 goto failed
set "PATH=%ProgramFiles%\nodejs;%LOCALAPPDATA%\Programs\nodejs;%APPDATA%\npm;%PATH%"
where node.exe >nul 2>&1
if errorlevel 1 goto restart_required
where npm.cmd >nul 2>&1
if errorlevel 1 goto restart_required

:check_npx
:: npm@latest is a no-op when the installed version is already current.
echo Checking for npm updates...
call npm.cmd install --global npm@latest
if errorlevel 1 goto failed
set "PATH=%APPDATA%\npm;%PATH%"
:: npm includes npx; require it to be available after updating npm.
where npx.cmd >nul 2>&1
if not errorlevel 1 goto package
goto restart_required

:package
:: Install all dependencies: packaging compiles the sources with TypeScript and runs the local vsce.
call npm.cmd ci
if errorlevel 1 goto failed
:: scripts\package.js compiles the sources, stages the extension in _build\package,
:: lists every file that goes into the VSIX and writes _release\jinja-tools.vsix.
call npm.cmd run package
if errorlevel 1 goto failed
echo Extension packaged successfully in "%CD%\_release".
popd
exit /b 0

:restart_required
echo ERROR: Tooling is not on PATH. Restart your terminal or VS Code and retry.
goto failed

:failed
echo ERROR: Extension packaging failed.
popd
exit /b 1

::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
:: EOF
::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
