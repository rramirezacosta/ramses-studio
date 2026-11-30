.PHONY: clean dev linux windows packages

clean:
	rm -rf dist src-tauri/target

dev:
	npm run dev

# Tauri builds are native to the host: run `make windows` on Windows.
linux:
	npm run package:linux

windows:
	npm run package:windows

packages: linux
