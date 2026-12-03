PYTHON ?= python3.15
VENV ?= .venv
PORT ?= 8010

.PHONY: setup run test check-venv

CHECK_PYTHON := import sys; sys.exit(0 if sys.version_info[:2] == (3, 15) else "D&D Hub requires Python 3.15")

setup:
	"$(PYTHON)" -c '$(CHECK_PYTHON)'
	$(PYTHON) -m venv "$(VENV)"
	$(MAKE) check-venv
	"$(VENV)/bin/python" -m pip install --upgrade -r requirements-dev.txt

check-venv:
	"$(VENV)/bin/python" -c '$(CHECK_PYTHON)'

run: check-venv
	"$(VENV)/bin/granian" --interface asgi --host 127.0.0.1 --port "$(PORT)" app:app

test: check-venv
	"$(VENV)/bin/python" -m unittest discover -s tests -v
