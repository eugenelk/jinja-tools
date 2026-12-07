# Source File Management
- Place all source files into the ${workspaceFolder}/src directory.
- Fully document all APIs
- create tests for all APIs and place them into the ${workspaceFolder}/tests directory.
- create packaged VSIX in the ${workspaceFolder}/_release directory.
- use 3 spaces tab stops and always replace tabs with spaces.

# Python
* always create virtual environment in ${workspaceFolder}/_build/.venv
* place requirements.txt file into ${workspaceFolder}
* use Python that is defined by PYTHON environment variable from %HOMEDRIVE%%HOMEPATH%\environment.bat
* do not use py, use the Python interpreter defined by the PYTHON environment variable.

# VSIX
- do not create packages during development, only create packages for release upon request

# README
- do not update readme.md unless explicitly requested


