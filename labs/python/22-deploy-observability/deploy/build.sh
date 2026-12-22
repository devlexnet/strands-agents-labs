#!/usr/bin/env bash
# Builds deploy/build/: the code and its packages for Lambda on arm64 with Python 3.13.
# CDK zips that folder for both functions. Run it again after you change the code.
set -euo pipefail
cd "$(dirname "$0")"

rm -rf build
mkdir build
pip install --quiet --target build --platform manylinux2014_aarch64 --implementation cp --python-version 3.13 \
  --only-binary=:all: -r ../requirements.txt

# The team, its tools and skills from lab 17, the tracing, and the two handlers.
cp ../team.py ../trip_tools.py ../travel_server.py ../costs.py ../trace_tree.py build/
cp -R ../skills build/
cp api.py worker.py make_document.py build/
du -sh build
