// Private stdin/stdout, one token array per line. Never expose an HTTP service or a path from a chat.
#include "ggml-backend.h"
#include <filesystem>
#include <thread>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#endif
#include "llama.h"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
using json = nlohmann::json;
constexpr int window = 24576, max_new = 1024, batch = 512;
const int threads = static_cast<int>(std::clamp(std::thread::hardware_concurrency() / 2, 1u, 6u));
constexpr llama_token eos = 248046, pad = 248044;
using Model = std::unique_ptr<llama_model, decltype(&llama_model_free)>;
using Context = std::unique_ptr<llama_context, decltype(&llama_free)>;

// The two compact models share a layer count. The larger model has
// additional blocks. Check the width together with the depth.
constexpr bool supported_shape(int layers, int width) {
    return (layers == 24 && (width == 1024 || width == 2048)) || (layers == 32 && width == 2560);
}
static_assert(supported_shape(24, 1024) && supported_shape(24, 2048) && supported_shape(32, 2560));
static_assert(!supported_shape(24, 2560) && !supported_shape(32, 2048) && !supported_shape(28, 2560));

void check(bool good, const char *what) {
    if (!good)
        throw std::runtime_error(what);
}
int number(const json &v, int low, int high) {
    check(v.is_number_integer() && v >= low && v <= high, "integer out of bounds");
    return v.get<int>();
}
Context open_context(llama_model *m, bool gpu, int micro_batch) {
    auto opts = llama_context_default_params();
    opts.n_ctx = window;
    opts.n_batch = batch;
    // Only the physical prompt batch changes. Keep the full KV window.
    opts.n_ubatch = micro_batch;
    opts.n_seq_max = 1;
    opts.n_threads = opts.n_threads_batch = threads;
    opts.offload_kqv = gpu;
    opts.op_offload = gpu;
    Context ctx(llama_init_from_model(m, opts), llama_free);
    check(ctx && llama_n_ctx(ctx.get()) == window, "context initialization failed");
    llama_set_n_threads(ctx.get(), threads, threads);
    return ctx;
}
// Same ceiling for identical repeated blocks as the native MLX evaluation.
bool looping(const std::vector<llama_token> &tokens) {
    auto end = tokens.cend();
    return tokens.size() >= 384 && tokens.size() % 128 == 0 && std::equal(end - 128, end, end - 256) &&
           std::equal(end - 128, end, end - 384);
}
json generate(const json &request, llama_context *ctx, int vocabulary) {
    check(request.is_object() && request.size() == 3, "expected id, prompt and limit");
    const auto id = number(request.at("id"), 0, 2147483647);
    const auto limit = number(request.at("limit"), 1, max_new);
    const auto &prompt = request.at("prompt");
    check(prompt.is_array() && !prompt.empty() && prompt.size() + limit <= window, "prompt exceeds context");
    std::vector<llama_token> tokens;
    tokens.reserve(prompt.size());
    for (const auto &v : prompt)
        tokens.push_back(number(v, 0, 248069));
    for (size_t i = 0; i < tokens.size(); i += batch) {
        auto n = static_cast<int>(std::min<size_t>(batch, tokens.size() - i));
        check(llama_decode(ctx, llama_batch_get_one(tokens.data() + i, n)) == 0, "prompt evaluation failed");
    }
    std::vector<llama_token> out;
    out.reserve(limit);
    const char *stop = "limit";
    for (int i = 0; i < limit; ++i) {
        const float *logits = llama_get_logits_ith(ctx, -1);
        check(logits != nullptr, "no next token");
        const auto best = std::max_element(logits, logits + vocabulary);
        check(std::isfinite(*best), "non-finite model output");
        llama_token candidate = static_cast<llama_token>(best - logits);
        if (candidate == eos || candidate == pad) {
            stop = "eos";
            break;
        }
        check(candidate <= 248069, "invalid token");
        out.push_back(candidate);
        if (looping(out)) {
            stop = "repeat";
            break;
        }
        if (i + 1 < limit)
            check(llama_decode(ctx, llama_batch_get_one(&candidate, 1)) == 0, "generation failed");
    }
    return json{{"id", id}, {"tokens", out}, {"stop", stop}};
}
// Use just one discrete card. Keep some memory free for the display and other apps.
// On a machine with no compatible GPU, all inference stays on the CPU.
ggml_backend_dev_t choose_gpu(const std::filesystem::path &path) {
    auto required = std::filesystem::file_size(path) + 1024ull * 1024 * 1024;
    ggml_backend_dev_t best = nullptr;
    size_t maximum = 0;
    for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
        auto device = ggml_backend_dev_get(i);
        if (ggml_backend_dev_type(device) != GGML_BACKEND_DEVICE_TYPE_GPU)
            continue;
        size_t available = 0, total = 0;
        ggml_backend_dev_memory(device, &available, &total);
        if (available >= required && available > maximum) {
            best = device;
            maximum = available;
        }
    }
    return best;
}
void serve(const std::filesystem::path &path, bool cpu, int micro_batch) {
    auto gpu = cpu ? nullptr : choose_gpu(path);
    ggml_backend_dev_t devices[] = {gpu, nullptr};
    auto mp = llama_model_default_params();
    mp.n_gpu_layers = gpu ? 99 : 0;
    mp.devices = devices;
    mp.split_mode = LLAMA_SPLIT_MODE_NONE;
    mp.main_gpu = 0;
    Model model(llama_model_load_from_file(path.u8string().c_str(), mp), llama_model_free);
    check(model != nullptr, "model load failed");
    const auto *vocab = llama_model_get_vocab(model.get());
    char architecture[32] = {};
    check(llama_model_meta_val_str(model.get(), "general.architecture", architecture, sizeof(architecture)) >
                  0 &&
              std::string(architecture) == "qwen35" &&
              supported_shape(llama_model_n_layer(model.get()), llama_model_n_embd(model.get())) &&
              llama_model_n_ctx_train(model.get()) >= window,
          "wrong architecture");
    check(vocab && llama_vocab_n_tokens(vocab) == 248320 && llama_vocab_eos(vocab) == eos &&
              llama_vocab_pad(vocab) == pad,
          "wrong vocabulary");
    auto ctx = open_context(model.get(), gpu != nullptr, micro_batch);
    std::cout << json{{"ready", true}, {"context", window}, {"backend", gpu ? "vulkan" : "cpu"}}.dump()
              << std::endl;
    std::string line;
    // Reject damaged or oversized input. Do not replay the last request or log its contents.
    while (std::getline(std::cin, line)) {
        check(!line.empty() && line.size() <= 1048576, "invalid frame");
        if (!ctx)
            ctx = open_context(model.get(), gpu != nullptr, micro_batch);
        auto reply = generate(json::parse(line), ctx.get(), llama_vocab_n_tokens(vocab));
        // Drop the entire context, including the recurrent state, between requests.
        ctx.reset();
        std::cout << reply.dump() << std::endl;
        check(std::cout.good(), "pipe closed");
    }
}
} // namespace
#ifdef _WIN32
int wmain(int argc, wchar_t **argv) {
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
#else
int main(int argc, char **argv) {
#endif
    if (argc < 2 || argc > 4)
        return 2;
    bool cpu = false;
    int micro_batch = 256;
    for (int i = 2; i < argc; ++i) {
        const std::filesystem::path flag(argv[i]);
        if (flag == "--cpu" && !cpu)
            cpu = true;
        else if (flag == "--compact" && micro_batch == 256)
            micro_batch = 128;
        else if (flag == "--fast" && micro_batch == 256)
            micro_batch = batch;
        else
            return 2;
    }
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    llama_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
#if defined(_WIN32) || defined(__linux__)
    // Load only pinned libraries in this helper's verified directory. The ggml
    // loader checks the CPU score before calling the optimized entry point.
    const auto directory = std::filesystem::absolute(argv[0]).parent_path();
    auto load = [&](const char *file) { return ggml_backend_load((directory / file).u8string().c_str()); };
#ifdef _WIN32
    if (!load("ggml-cpu-haswell.dll") && !load("ggml-cpu-x64.dll"))
        return 5;
    if (!cpu)
        load("ggml-vulkan.dll");
#else
    if (!load("libggml-cpu-haswell.so") && !load("libggml-cpu-x64.so"))
        return 5;
#endif
#endif
    llama_backend_init();
    int status = 0;
    try {
        serve(argv[1], cpu, micro_batch);
    } catch (const json::exception &) {
        std::cerr << "invalid input frame\n";
        status = 2;
    } catch (const std::exception &) {
        std::cerr << "inference failed\n";
        status = 3;
    } catch (...) {
        std::cerr << "runner failed\n";
        status = 4;
    }
    llama_backend_free();
    return status;
}
