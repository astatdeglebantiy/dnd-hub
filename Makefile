PYTHON ?= python3
VENV ?= .venv
PORT ?= 8010

.PHONY: setup run test

setup:
	$(PYTHON) -m venv "$(VENV)"
	"$(VENV)/bin/python" -m pip install -r requirements-dev.txt

run:
	"$(VENV)/bin/granian" --interface asgi --host 127.0.0.1 --port "$(PORT)" app:app

test:
	"$(VENV)/bin/python" -m unittest discover -s tests -v
