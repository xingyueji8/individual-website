#!/usr/bin/env bash
set -euo pipefail
endpoint=https://xingyueji.com.cn/api/android/release-worker
audience=$(jq -nr --arg endpoint "$endpoint" '$endpoint|@uri')
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

identity() {
    local token
    token=$(curl -fsS --max-time 25 -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
        "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=$audience" | jq -er .value)
    echo "::add-mask::$token" >&2
    printf %s "$token"
}
token=$(identity)
# On a push, the live Worker may still be deploying. Retry the read before leaving the queue untouched.
job=$(curl -fsS --retry 5 --retry-all-errors --retry-delay 6 --max-time 30 -H "Authorization: Bearer $token" "$endpoint")
id=$(jq -r '.pending.id // ""' <<< "$job")
[[ -n $id ]] || exit 0
[[ $id =~ ^[a-f0-9-]{36}$ ]]
size=$(jq -er '.pending.bytes' <<< "$job")
minimum=$(jq -er '.latestCode' <<< "$job")
jq -r '.pending.notes' <<< "$job" > "$scratch/notes"
apk="$scratch/Xingyueji-Android.apk"
curl -fsS --max-time 180 -H "Authorization: Bearer $token" -o "$apk" "$endpoint/$id/apk"

result() {
    token=$(identity)
    curl -fsS --max-time 30 -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
        --data-binary "$1" "$endpoint/$id/result"
}
reject() {
    result "$(jq -cn --arg error "$1" '{status:"rejected",error:$error}')"
    exit 0
}

tools="$ANDROID_HOME/build-tools/35.0.0"
if [[ ! -x $tools/apksigner ]]; then sdkmanager "build-tools;35.0.0" >/dev/null; fi
[[ $(stat -c %s "$apk") == "$size" ]] || reject "安装包大小校验失败"
signature=$("$tools/apksigner" verify --min-sdk-version 26 --print-certs "$apk") || reject "APK 签名验证失败"
cert=$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' <<< "$signature")
[[ $(grep -c '^Signer #[0-9]* certificate SHA-256 digest:' <<< "$signature") == 1 &&
   $cert == 9a838b250fda55280e58b5b0fb9cbef8151fa0c88623b4d9ad8402709f7f57ce ]] \
    || reject "APK 签名证书与星月集现有版本不同"
info=$("$tools/aapt2" dump badging "$apk") || reject "无法读取 APK 版本信息"
package=$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<< "$info")
code=$(sed -n "s/^package: .*versionCode='\([^']*\)'.*/\1/p" <<< "$info")
name=$(sed -n "s/^package: .*versionName='\([^']*\)'.*/\1/p" <<< "$info")
[[ $package == cn.com.xingyueji.offline ]] || reject "APK 包名不是星月集"
[[ $code =~ ^[1-9][0-9]{0,9}$ && $code -gt $minimum && $code -le 2100000000 ]] || reject "APK 内部版本号必须高于上次发布的版本"
[[ $name =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$ ]] || reject "APK 版本名称无效"
sha=$(sha256sum "$apk" | cut -d' ' -f1)
tag="android-v$code"
if ! gh release view "$tag" --json isDraft,assets > "$scratch/release"; then
    gh release create "$tag" --draft --title "星月集 Android $name" --notes-file "$scratch/notes" --latest=false
    gh release view "$tag" --json isDraft,assets > "$scratch/release"
fi
if ! jq -e '.assets[] | select(.name == "Xingyueji-Android.apk")' "$scratch/release" >/dev/null; then
    jq -e .isDraft "$scratch/release" >/dev/null || reject "GitHub 已存在同版本号的发布"
    gh release upload "$tag" "$apk"
fi
gh release download "$tag" --pattern 'Xingyueji-Android.apk' --output "$scratch/mirror.apk"
[[ $(sha256sum "$scratch/mirror.apk" | cut -d' ' -f1) == "$sha" ]] || reject "GitHub 已存在同版本号的不同安装包"
if jq -e .isDraft "$scratch/release" >/dev/null; then gh release edit "$tag" --draft=false --latest=false; fi
result "$(jq -cn --argjson code "$code" --arg name "$name" --arg sha "$sha" --argjson size "$size" \
    '{status:"published",versionCode:$code,versionName:$name,sha256:$sha,bytes:$size}')"
