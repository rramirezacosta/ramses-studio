.PHONY: clean dev linux windows packages

# Bundles are host-specific: NSIS can only be produced on Windows.
ifeq ($(OS),Windows_NT)
HOST_IS_WINDOWS := yes
else
HOST_IS_WINDOWS := $(filter MINGW% MSYS% CYGWIN%,$(shell uname -s 2>/dev/null))
endif

clean:
	rm -rf dist src-tauri/target

dev:
	npm run dev

linux:
	npm run package:linux

windows:
ifeq ($(HOST_IS_WINDOWS),)
	@echo "NSIS installers can only be built on a Windows host." >&2
	@echo "Run this target on Windows, or push a v* tag to let CI build the Windows release." >&2
	@exit 1
else
	npm run package:windows
endif

packages: linux
