#!/usr/bin/env bash
# Derive a public SMS Retriever hash from a verified, singly signed lab APK.
set -euo pipefail
if [[ $# -ne 1 || ! -f "$1" ]]; then
  echo 'Usage: ./app-hash.sh path/to/signed.apk' >&2
  exit 2
fi
tools="${ANDROID_HOME:?Set ANDROID_HOME to your Android SDK}/build-tools/${BUILD_TOOLS_VERSION:-36.0.0}"
apk=$1
package=$("$tools/aapt" dump permissions "$apk" | awk '/^package: / { print $2 }')
if [[ "$package" != "dev.relay.qa.receiver" ]]; then
  echo 'Expected a Relay QA Receiver APK.' >&2
  exit 1
fi
certs=$("$tools/apksigner" verify --print-certs-pem "$apk")
if [[ $(grep -c '^-----BEGIN CERTIFICATE-----' <<< "$certs") != 1 ]]; then
  echo 'Expected one signing certificate.' >&2
  exit 1
fi
der_hex=$(openssl x509 -outform DER <<< "$certs" | xxd -p | tr -d '\n')
digest=$(printf '%s %s' "$package" "$der_hex" | openssl dgst -sha256 -binary | openssl base64 -A)
printf '%s\n' "${digest:0:11}"
