# Pick a lab with LAB=<folder name>, e.g. `make run-python LAB=02-weather-tool`
LAB ?= 01-hello-agent
PY_LAB := labs/python/$(LAB)
TS_LAB := labs/typescript/$(LAB)

# Create the venv and install Python dependencies
setup-python:
	python3 -m venv $(PY_LAB)/.venv
	$(PY_LAB)/.venv/bin/pip install -r $(PY_LAB)/requirements.txt

# Install TypeScript dependencies
setup-typescript:
	cd $(TS_LAB) && npm install

# Run the selected lab
run-python: setup-python
	$(PY_LAB)/.venv/bin/python $(PY_LAB)/main.py

run-typescript: setup-typescript
	cd $(TS_LAB) && npm start

.PHONY: setup-python setup-typescript run-python run-typescript
