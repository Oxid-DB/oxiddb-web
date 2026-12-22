#!/usr/bin/env bash
# Inspect a packed @oxiddb/web tarball before it can be published.
#
#   check-pack.sh <tarball> <expected-version>
#
# `files` in package.json is an allowlist, but it is maintained upstream and a
# stale/dirty working tree can still leak (a leftover dist/ file, a scratch DB,
# a test-results folder). This is the last gate: every entry must match the
# shape of a browser library build, and the required files must all be present.
set -euo pipefail

tgz="${1:?usage: check-pack.sh <tarball> <expected-version>}"
want="${2:?usage: check-pack.sh <tarball> <expected-version>}"
[ -f "$tgz" ] || { echo "::error::tarball not found: $tgz"; exit 1; }

entries="$(tar -tzf "$tgz" | grep -v '/$')"   # directory entries carry no content
fail=0

# 1. Required files.
for f in package.json README.md LICENSE NOTICE dist/index.js dist/index.d.ts; do
  if ! grep -qxF "package/$f" <<<"$entries"; then
    echo "::error::tarball is missing package/$f"
    fail=1
  fi
done

# 2. Nothing outside the allowlist.
bad="$(grep -vE '^package/(package\.json|README\.md|LICENSE|NOTICE|dist/[A-Za-z0-9_./-]+\.(js|d\.ts|js\.map|d\.ts\.map))$' <<<"$entries" || true)"
if [ -n "$bad" ]; then
  echo "::error::tarball contains files outside the allowlist:"
  printf '  %s\n' "$bad"
  fail=1
fi

# 3. Known leak patterns, named explicitly so a failure says what it was.
leaks="$(grep -iE '(\.pw-scratch|\.db$|kge-models|test-results|playwright|\.env|\.npmrc|\.test\.|\.spec\.|/test/|/scripts/|/examples/|/src/)' <<<"$entries" || true)"
if [ -n "$leaks" ]; then
  echo "::error::tarball contains test/scratch/source files:"
  printf '  %s\n' "$leaks"
  fail=1
fi

# 4. The manifest inside the tarball is the one that gets published.
pj="$(tar -xzOf "$tgz" package/package.json)"
got="$(node -e 'const p=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(String(p.version))' <<<"$pj")"
if [ "$got" != "$want" ]; then
  echo "::error::packed package.json version is $got, expected $want"
  fail=1
fi
priv="$(node -e 'const p=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(String(p.private===true))' <<<"$pj")"
if [ "$priv" = "true" ]; then
  echo "::error::packed package.json has \"private\": true"
  fail=1
fi

# 5. The browser build must not import Node built-ins.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
tar -xzf "$tgz" -C "$tmp"
if grep -rnE --include='*.js' 'from "node:|require\("node:' "$tmp/package/dist"; then
  echo "::error::dist/ imports a Node built-in — this is a browser package"
  fail=1
fi

count="$(wc -l <<<"$entries" | tr -d ' ')"
size="$(wc -c <"$tgz" | tr -d ' ')"
echo "tarball: $tgz  entries=$count  bytes=$size  version=$got"
[ "$fail" = 0 ] || exit 1
echo "pack contents OK"
