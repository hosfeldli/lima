#!/bin/bash
# Phase 1 of docs/architecture/source-pipeline.md: one hand-run engine build
# on a single-use VM, to measure time, disk and memory. Runs as the VM's
# startup script (root). The VM has no service account: its only way to
# write anything is signed PUT URLs in its metadata (phase1-log-url,
# phase1-app-url and, to also build the WebDriver test twin, phase1-twin-url), each good for one object under gs://<bucket>/phase1/ for a
# few hours. Progress goes to the serial console.
#
# Metadata: lima-commit (40 hex, on hosfeldli/lima-gecko lima/release),
# phase1-log-url, phase1-app-url, optional phase1-twin-url.
set -uo pipefail
exec > >(tee -a /var/log/phase1.log /dev/ttyS0) 2>&1
md() { curl -fsS -H 'Metadata-Flavor: Google' "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"; }
COMMIT="$(md lima-commit)"
LOG_URL="$(md phase1-log-url)"
APP_URL="$(md phase1-app-url)"
TWIN_URL="$(md phase1-twin-url 2>/dev/null || true)"
M=/var/log/phase1-measure.log
START=$(date +%s)
mark() { echo "PHASE1 $(date -u +%FT%TZ) +$(( $(date +%s) - START ))s $*" | tee -a "$M"; }
upload_log() {
  {
    echo "--- samples (time, disk used GB, memory used GB, swap used GB) peak:"
    sort -t, -k2 -n /var/log/phase1-samples.csv | tail -1
    sort -t, -k3 -n /var/log/phase1-samples.csv | tail -1
    echo "--- last 200 lines of the build log"
    tail -200 /var/log/phase1.log
  } >> "$M"
  curl -fsS -X PUT --upload-file "$M" "$LOG_URL" && echo "PHASE1 log uploaded"
}
trap 'mark "exit $?"; upload_log; echo PHASE1-DONE' EXIT

[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { mark "bad commit"; exit 1; }
mark "start commit=$COMMIT nproc=$(nproc) mem=$(free -g | awk '/Mem/{print $2}')G"

# Peak disk and memory: sample every 20 s.
( while true; do
    echo "$(date +%s),$(df -BG --output=used / | tail -1 | tr -dc 0-9),$(free -g | awk '/Mem/{print $3}'),$(free -g | awk '/Swap/{print $3}')"
    sleep 20
  done >> /var/log/phase1-samples.csv ) &

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -qy --no-install-recommends git curl ca-certificates python3 python3-pip python3-venv \
  build-essential m4 unzip zstd xz-utils yasm nasm libpython3-dev uuid >/dev/null
mark "packages"

useradd -m -s /bin/bash builder
cat > /home/builder/build.sh <<'EOS'
#!/bin/bash
set -euo pipefail
M=/var/log/phase1-measure.log
mark() { echo "PHASE1 $(date -u +%FT%TZ) $*" | tee -a "$M"; }
cd ~
curl -fsSLo rustup-init https://static.rust-lang.org/rustup/archive/1.28.2/x86_64-unknown-linux-gnu/rustup-init
echo "20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c  rustup-init" | sha256sum -c -
chmod +x rustup-init
./rustup-init -y --no-modify-path --profile minimal --default-toolchain 1.95.0 -t aarch64-apple-darwin >/dev/null
. ~/.cargo/env
mark "rust $(rustc --version)"
git init -q src && cd src
git remote add origin https://github.com/hosfeldli/lima-gecko
git fetch -q --depth 1 origin "$COMMIT"
git checkout -q FETCH_HEAD
mark "source $(git rev-parse HEAD) $(du -sh . | cut -f1)"
export MOZCONFIG="$PWD/browser/config/mozconfigs/lima/macosx-aarch64-cross"
./mach --no-interactive bootstrap --application-choice browser >/dev/null
mark "bootstrap"
mkdir -p ~/mac-cross && cd ~/mac-cross
~/src/mach artifact toolchain --from-build linux64-cctools-port linux64-libdmg linux64-hfsplus >/dev/null
mv cctools dmg hfsplus ~/mac-cross/ 2>/dev/null || true
ls ~/mac-cross
mark "mac-cross toolchains"
cd ~/src
# variant <objdir name> <archive>: build, package and archive one engine.
variant() {
export MOZ_OBJDIR="$PWD/obj-$1"
./mach build 2>&1 | tee ~/build-$1.log
mark "build $1"
{
  echo "--- configure: what was built"
  grep -E "^(MOZ_LTO|MOZ_PGO|MOZ_OPTIMIZE|MOZ_DEBUG|ENABLE_TESTS|MOZ_WEBDRIVER|MOZ_APP_NAME|MOZ_APP_DISPLAYNAME|MOZ_MACBUNDLE_NAME|MOZ_BRANDING_DIRECTORY|RELEASE_OR_BETA|MOZILLA_OFFICIAL|LD|CC_TYPE|RUSTC_VERSION) *=" "$MOZ_OBJDIR/config/autoconf.mk" 2>/dev/null
  grep -iE "Overall system resources|^ *[0-9:.]+ *(warning count|Your build was successful)|sccache|thin|lld|ld64" ~/build-$1.log | tail -15
  ls ~/mac-cross 2>&1
} >> "$M"
./mach package
mark "package $1"
app="$(find "$MOZ_OBJDIR/dist/lima" -maxdepth 1 -name '*.app' -print -quit)"
du -sh "$app" | tee -a "$M"
ls "$app/Contents/MacOS" | tee -a "$M"
tar -C "$(dirname "$app")" -cJf ~/"$2" --transform "s,^$(basename "$app"),Lima.app," "$(basename "$app")"
mark "archive $2 $(du -h ~/"$2" | cut -f1) sha256 $(sha256sum ~/"$2" | cut -d' ' -f1)"
}
variant release Lima-engine.tar.xz
if [ -n "$TWIN" ]; then
  LIMA_WEBDRIVER=1 variant webdriver Lima-engine-webdriver.tar.xz
fi
du -sh ~/src ~/src/obj-* ~/.mozbuild ~/.cargo 2>/dev/null | tee -a "$M"
EOS
chmod +x /home/builder/build.sh
touch "$M" && chmod 666 "$M"
if sudo -u builder COMMIT="$COMMIT" TWIN="${TWIN_URL:+1}" bash -lc '/home/builder/build.sh'; then
  mark "build ok"
  curl -fsS -X PUT --upload-file /home/builder/Lima-engine.tar.xz "$APP_URL" \
    && mark "app uploaded"
  if [ -n "$TWIN_URL" ]; then
    curl -fsS -X PUT --upload-file /home/builder/Lima-engine-webdriver.tar.xz "$TWIN_URL" && mark "twin uploaded"
  fi
else
  mark "build FAILED"
fi
# Done either way: power off (the operator deletes the VM).
( sleep 60; shutdown -h now ) &
