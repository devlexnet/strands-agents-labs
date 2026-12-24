#!/usr/bin/env bash
# Builds deploy/build/: the agent and its packages for arm64 Linux with Python 3.13.
# Both hosts are made from this one folder: CDK zips it for Lambda, and puts the same zip in S3 for AgentCore.
# Run it again after you change the code.
set -euo pipefail
cd "$(dirname "$0")"

rm -rf build
mkdir build
pip install --quiet --target build --platform manylinux2014_aarch64 --implementation cp --python-version 3.13 \
  --only-binary=:all: -r ../requirements.txt

cp ../agent.py ../trip.py ../trip_tools.py ../lambda_handler.py ../agentcore_app.py build/
du -sh build
