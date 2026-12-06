#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
case "${1-}" in
  ""|--check) ;;
  *) echo "Usage: $0 [--check]" >&2; exit 1 ;;
esac
for agent in .claude .opencode; do
  if [ -L "$agent/skills" ] && [ "$(readlink "$agent/skills")" = ../.agents/skills ]; then
    continue
  fi
  if [ "${1-}" = --check ]; then
    echo "Missing or incorrect link: $agent/skills" >&2
    exit 1
  fi
  if [ -e "$agent/skills" ] || [ -L "$agent/skills" ]; then
    echo "Refusing to replace existing path: $agent/skills" >&2
    exit 1
  fi
  mkdir -p "$agent"
  ln -s ../.agents/skills "$agent/skills"
done
