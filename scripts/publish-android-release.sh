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

expected_package=cn.com.xingyueji.reader
expected_cert=960032de5e64bd63197ef49af76d617b5e6b1e7f8cfb190f962c9e81608f70f5
apk="$scratch/Xingyueji-Android.apk"
manifest=releases/android/latest.json
token=$(identity)
# A main branch push can start the job before the site deploy has completed.
for attempt in {1..15}; do
    if job=$(curl -fsS --max-time 20 -H "Authorization: Bearer $token" "$endpoint") &&
        jq -e --arg pkg "$expected_package" '.packageName == $pkg' <<< "$job" >/dev/null; then
        break
    fi
    if [[ $attempt == 15 ]]; then echo "发布服务尚未就绪" >&2; exit 1; fi
    sleep 6
    token=$(identity)
done

minimum=$(jq -er '.latestCode' <<< "$job")
[[ $minimum =~ ^[1-9][0-9]{0,9}$ ]]
id=$(jq -r '.pending.id // ""' <<< "$job")
if [[ -n $id ]]; then
    # Studio uploads take precedence. Interrupted GitHub releases also resume here.
    [[ $id =~ ^[a-f0-9-]{36}$ ]]
    size=$(jq -er '.pending.bytes' <<< "$job")
    jq -r '.pending.notes' <<< "$job" > "$scratch/notes"
    curl -fsS --max-time 180 -H "Authorization: Bearer $token" -o "$apk" "$endpoint/$id/apk"
else
    candidate=$(jq -er '.versionCode' "$manifest")
    [[ $candidate =~ ^[1-9][0-9]{0,9}$ ]]
    if (( candidate <= minimum )); then exit 0; fi
    blob=$(jq -er '.blob' "$manifest")
    size=$(jq -er '.bytes' "$manifest")
    [[ $blob =~ ^[a-f0-9]{40}$ && $size =~ ^[1-9][0-9]{0,7}$ && $size -le 67108864 ]]
    gh api "repos/$GH_REPO/git/blobs/$blob" --jq '.content' | base64 --decode > "$apk"
fi

result() {
    token=$(identity)
    curl -fsS --max-time 30 -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
        --data-binary "$1" "$endpoint/$id/result"
}
reject() {
    if [[ -z $id ]]; then echo "$1" >&2; exit 1; fi
    result "$(jq -cn --arg error "$1" '{status:"rejected",error:$error}')"
    exit 0
}

tools="$ANDROID_HOME/build-tools/35.0.0"
if [[ ! -x $tools/apksigner ]]; then sdkmanager "build-tools;35.0.0" >/dev/null; fi
[[ $(stat -c %s "$apk") == "$size" ]] || reject "安装包大小校验失败"
signature=$("$tools/apksigner" verify --min-sdk-version 26 --print-certs "$apk") || reject "APK 签名验证失败"
cert=$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' <<< "$signature")
[[ $(grep -c '^Signer #[0-9]* certificate SHA-256 digest:' <<< "$signature") == 1 &&
   $cert == "$expected_cert" ]] \
    || reject "APK 签名证书与星月集现有版本不同"
info=$("$tools/aapt2" dump badging "$apk") || reject "无法读取 APK 版本信息"
package=$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<< "$info")
code=$(sed -n "s/^package: .*versionCode='\([^']*\)'.*/\1/p" <<< "$info")
name=$(sed -n "s/^package: .*versionName='\([^']*\)'.*/\1/p" <<< "$info")
[[ $package == "$expected_package" ]] || reject "请上传星月集 1.5.2 之后的新版安装包"
[[ $code =~ ^[1-9][0-9]{0,9}$ && $code -gt $minimum && $code -le 2100000000 ]] || reject "APK 内部版本号必须高于上次发布的版本"
[[ $name =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$ ]] || reject "APK 版本名称无效"
sha=$(sha256sum "$apk" | cut -d' ' -f1)
if [[ -z $id ]]; then
    [[ $code == "$candidate" && $name == "$(jq -er '.versionName' "$manifest")" &&
        $sha == "$(jq -er '.sha256' "$manifest")" ]] || reject "APK 与发布清单不符"
    sed -n 's/^- /• /p' "releases/android/Xingyueji-Android-$name.md" > "$scratch/notes"
    [[ -s $scratch/notes ]]
    notes=$(jq -sRr '@uri' "$scratch/notes")
    token=$(identity)
    id=$(curl -fsS --max-time 180 -H "Authorization: Bearer $token" \
        -H 'Content-Type: application/vnd.android.package-archive' -H "X-Release-Notes: $notes" \
        --data-binary "@$apk" "$endpoint" | jq -er '.id')
    [[ $id =~ ^[a-f0-9-]{36}$ ]]
    token=$(identity)
    curl -fsS --max-time 180 -H "Authorization: Bearer $token" -o "$scratch/stored.apk" "$endpoint/$id/apk"
    cmp "$apk" "$scratch/stored.apk" || reject "网站存储的安装包与原文件不一致"
fi
tag="android-v$code"
if ! gh release view "$tag" --json isDraft,assets > "$scratch/release"; then
    gh release create "$tag" --target "$GITHUB_SHA" --draft --title "星月集 Android $name" --notes-file "$scratch/notes" --latest=false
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
    --arg package "$package" --arg cert "$cert" \
    '{status:"published",packageName:$package,certSha256:$cert,versionCode:$code,versionName:$name,sha256:$sha,bytes:$size}')" > "$scratch/response"
jq -e --arg sha "$sha" '.release.sha256 == $sha' "$scratch/response" >/dev/null

# Exercise the same public manifest and APK download used by installed clients.
curl -fsS --retry 3 --max-time 30 https://xingyueji.com.cn/api/android/update > "$scratch/public"
path=$(jq -er --arg sha "$sha" --argjson code "$code" \
    '.release | select(.sha256 == $sha and .versionCode == $code) | .downloadUrl' "$scratch/public")
[[ $path == "/api/android/releases/$id/apk" ]]
curl -fsS --retry 3 --max-time 180 -o "$scratch/public.apk" "https://xingyueji.com.cn$path"
cmp "$apk" "$scratch/public.apk"
echo "已验证公开更新接口和安装包 $name ($code) SHA-256 $sha"
