# Use the x64 Visual Studio Developer Command Prompt. Run in a scratch directory.
# Both archives must be present in the working directory. See native/README.md.
$ErrorActionPreference = 'Stop'
if ((Get-FileHash llama.cpp.tar.gz).Hash -ne '6b58785f0a82898f4c3442417ff962e2d4b231b1bee5d033902ad90b27901e14' -or
    (Get-FileHash win-vk.zip).Hash -ne '1bfe78ad9168b79fa02bf67f6af9f5e17a966d824d77238517f7bef12ac73b36') {
    throw 'Expected llama.cpp b11429 sources and the matching Windows Vulkan release.'
}
$build = Join-Path $PWD 'editor-build'
New-Item -ItemType Directory -Path $build | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'runner.cpp') $build
Push-Location $build
try {
    New-Item -ItemType Directory -Path 'llama','engine' | Out-Null
    tar.exe -xzf ../llama.cpp.tar.gz --strip-components=1 -C llama
    if ($LASTEXITCODE -ne 0) { throw 'Source extraction failed' }
    Expand-Archive -LiteralPath ../win-vk.zip -DestinationPath vk
    # The official release includes DLLs without MSVC import libraries.
    foreach ($module in 'llama','ggml','ggml-base') {
        $exports = dumpbin.exe /nologo /exports "vk\$module.dll" | ForEach-Object {
            if ($_ -match '^\s*\d+\s+\w+\s+\w+\s+((?:llama|ggml)_\w+)\s*') { $Matches[1] }
        }
        if ($LASTEXITCODE -ne 0 -or !$exports) { throw "Missing exports from $module" }
        @("LIBRARY $module.dll","EXPORTS") + $exports | Set-Content -Encoding ascii -LiteralPath "$module.def"
        lib.exe /nologo "/def:$module.def" /machine:x64 "/out:$module.lib"
        if ($LASTEXITCODE -ne 0) { throw "Import library failed for $module" }
    }
    cl.exe /nologo /std:c++17 /EHsc /O2 /MT /DNDEBUG /utf-8 /Illama\include /Illama\ggml\include /Illama\vendor runner.cpp /Fe:engine\studio-gguf.exe /link llama.lib ggml.lib ggml-base.lib /DYNAMICBASE /NXCOMPAT /HIGHENTROPYVA /Brepro
    if ($LASTEXITCODE -ne 0) { throw 'Compiling the Windows engine failed' }
    foreach ($module in 'llama','ggml','ggml-base','ggml-cpu-haswell','ggml-cpu-x64','ggml-vulkan','libomp') {
        Copy-Item "vk\$module.dll" engine
    }
    Get-ChildItem engine | Select-Object Name,Length
} finally {
    Pop-Location
}
