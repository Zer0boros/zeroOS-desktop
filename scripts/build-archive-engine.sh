#!/bin/sh
# Offline build: exact pinned source must be supplied explicitly.
set -eu
[ "$#" = 2 ] || { echo 'usage: build-archive-engine.sh source.tar.xz output-directory' >&2; exit 2; }
archive_source=$1
archive_output=$2
archive_repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
[ "$(/usr/bin/uname -m)" = arm64 ] || exit 2
[ "$(/usr/bin/shasum -a 256 "$archive_source" | /usr/bin/cut -d ' ' -f 1)" = 888c934f9d95648ecb9163dc8e23ab80a476ecb81a8f1154704a227b5b676dde ] || exit 2
mkdir -p "$archive_output"
archive_output=$(CDPATH= cd -- "$archive_output" && pwd)
mkdir "$archive_output/source" "$archive_output/build"
/usr/bin/tar -xJf "$archive_source" -C "$archive_output/source"
cd "$archive_output/build"
CC=/usr/bin/clang PKG_CONFIG=/usr/bin/false CFLAGS='-O2 -arch arm64' ../source/libarchive-3.8.9/configure --enable-static --disable-shared --disable-bsdtar --disable-bsdcpio --disable-bsdcat --disable-bsdunzip --disable-rpath --without-bz2lib --without-libb2 --without-lz4 --without-zstd --without-lzma --without-lzo2 --without-cng --without-mbedtls --without-nettle --without-openssl --without-xml2 --without-expat --without-libiconv-prefix > "$archive_output/configure.log" 2>&1
/usr/bin/make -j4 libarchive.la > "$archive_output/build.log" 2>&1
/usr/bin/clang -O2 -arch arm64 -Wall -Wextra -I ../source/libarchive-3.8.9/libarchive "$archive_repo/native/archive-helper/main.c" .libs/libarchive.a -lz -liconv -o "$archive_output/archive-helper"
/usr/bin/clang --version > "$archive_output/compiler.txt"
/usr/bin/xcrun --show-sdk-path > "$archive_output/sdk.txt"
/usr/bin/otool -L "$archive_output/archive-helper" > "$archive_output/dependencies.txt"
/usr/bin/shasum -a 256 .libs/libarchive.a "$archive_output/archive-helper" > "$archive_output/hashes.txt"
