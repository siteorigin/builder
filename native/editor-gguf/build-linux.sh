#!/usr/bin/env bash
# Build in a scratch directory containing the pinned tarball. Export only engine/.
set -euo pipefail
test "$(uname -sm)" = "Linux x86_64"
export CFLAGS="${CFLAGS:-} -ffile-prefix-map=$PWD=/studio"
export CXXFLAGS="${CXXFLAGS:-} -ffile-prefix-map=$PWD=/studio"
printf '%s  llama.cpp.tar.gz\n' 6b58785f0a82898f4c3442417ff962e2d4b231b1bee5d033902ad90b27901e14 | sha256sum -c -
mkdir src engine
tar -xzf llama.cpp.tar.gz --strip-components=1 -C src
# llama.cpp builds every known host variant with ALL_VARIANTS. Omit the unused
# variants in this scratch tree. Keep baseline x64 for machines without AVX2.
sed -i -E '/^ +ggml_add_cpu_backend_variant\(/ { /variant\((x64\)|haswell )/!d; }' src/ggml/src/CMakeLists.txt
cmake -S src -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=ON \
   -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON '-DCMAKE_INSTALL_RPATH=$ORIGIN' \
   -DGGML_NATIVE=OFF -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON -DGGML_OPENMP=OFF \
   -DGGML_BLAS=OFF -DGGML_CUDA=OFF -DGGML_VULKAN=OFF -DGGML_CCACHE=OFF \
   -DLLAMA_BUILD_COMMON=OFF -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_UI=OFF \
   -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_TESTS=OFF
cmake --build build --target llama --parallel "${JOBS:-3}"
c++ -O3 -std=c++17 -DNDEBUG -Isrc/include -Isrc/ggml/include -Isrc/vendor \
   "$(dirname "$0")/runner.cpp" -Lbuild/bin -Wl,-rpath,'$ORIGIN' -Wl,-rpath-link,build/bin \
   -lllama -lggml -lggml-base -pthread -o engine/studio-gguf
cp -L build/bin/{libllama.so.0,libggml.so.0,libggml-base.so.0,libggml-cpu-haswell.so,libggml-cpu-x64.so} engine/
strip --strip-unneeded engine/*
ldd engine/studio-gguf
test -z "$(ldd engine/studio-gguf | grep 'not found' || true)"
