// Private stdin/stdout, one token array per line. Never expose an HTTP service or a path from a chat.
#include "ggml-backend.h"
#include <filesystem>
#include <thread>
#include <utility>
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
constexpr llama_token eos = 248046, pad = 248044, tool_start = 248058, tool_end = 248059;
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
// A single direct tool call can be followed immediately by its receipt.
// Keep only this exact prefix, in RAM, until the next frame or shutdown.
struct Turn {
    Context context;
    std::vector<llama_token> prefix;
};
json generate(const json &request, Turn &turn, llama_model *model, bool gpu, int micro_batch, int vocabulary) {
    const bool tool = request.contains("toolContext");
    check(request.is_object() && request.size() == (tool ? 4 : 3), "unexpected frame");
    const bool follow = tool && request.at("toolContext") == "continue";
    check(!tool || (!gpu && (follow || request.at("toolContext") == "start")), "invalid continuation");
    const auto id = number(request.at("id"), 0, 2147483647);
    const auto limit = number(request.at("limit"), 1, max_new);
    const auto &prompt = request.at("prompt");
    check(prompt.is_array() && !prompt.empty() && prompt.size() + limit <= window, "prompt exceeds context");
    std::vector<llama_token> tokens;
    tokens.reserve(prompt.size());
    for (const auto &v : prompt)
        tokens.push_back(number(v, 0, 248069));
    // A changed tool list, prompt, or even one different token requires a
    // fresh recurrent state. No approximate matching or rewinding.
    auto &prefix = turn.prefix;
    const auto n_prefix = prefix.size();
    const bool reuse = n_prefix && follow && tokens.size() > n_prefix && tokens[n_prefix] == eos &&
                       std::equal(prefix.begin(), prefix.end(), tokens.begin()) &&
                       llama_memory_seq_pos_max(llama_get_memory(turn.context.get()), 0) ==
                           static_cast<llama_pos>(n_prefix - 1);
    if (n_prefix && !reuse)
        turn.context.reset();
    prefix.clear();
    if (!turn.context)
        turn.context = open_context(model, gpu, micro_batch);
    auto ctx = turn.context.get();
    for (size_t i = reuse ? n_prefix : 0; i < tokens.size(); i += batch) {
        auto n = static_cast<int>(std::min<size_t>(batch, tokens.size() - i));
        check(llama_decode(ctx, llama_batch_get_one(tokens.data() + i, n)) == 0, "prompt evaluation failed");
    }
    std::vector<llama_token> out;
    out.reserve(limit);
    bool complete = false;
    const char *stop = "limit";
    for (int i = 0; i < limit; ++i) {
        const float *logits = llama_get_logits_ith(ctx, -1);
        check(logits != nullptr, "no next token");
        const auto best = std::max_element(logits, logits + vocabulary);
        check(std::isfinite(*best), "non-finite model output");
        llama_token candidate = static_cast<llama_token>(best - logits);
        if (candidate == eos || candidate == pad) {
            complete = candidate == eos;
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
    if (tool && complete && !out.empty() && out.front() == tool_start && out.back() == tool_end) {
        tokens.insert(tokens.end(), out.begin(), out.end());
        prefix = std::move(tokens);
    } else {
        turn.context.reset();
    }
    return json{{"id", id}, {"tokens", out}, {"stop", stop}};
}
// Keep a GiB available for inference buffers and the desktop. If the
// whole model won't fit, share the work with the CPU. The smallest
// supported network has 24 blocks, so this is conservative for 4B.
constexpr int gpu_layers(uint64_t bytes, uint64_t available) {
    constexpr uint64_t reserve = 1024ull * 1024 * 1024;
    if (!bytes || available <= reserve)
        return 0;
    const auto budget = available - reserve;
    if (bytes <= budget)
        return 99;
    // Require space for at least half the weights after reserving the buffers.
    if (budget < bytes - budget)
        return 0;
    const auto per_layer = bytes / 24 + (bytes % 24 != 0);
    return static_cast<int>(budget / per_layer);
}

static_assert(gpu_layers(4482402752ull, 5403312128ull) == 23);
static_assert(gpu_layers(3464055232ull, 5403312128ull) == 99);
static_assert(gpu_layers(4482402752ull, 3072ull << 20) == 0);
static_assert(gpu_layers(4482402752ull, 512ull << 20) == 0);

struct Offload {
    ggml_backend_dev_t device = nullptr;
    int layers = 0;
};
Offload choose_gpu(const std::filesystem::path &path) {
    const auto bytes = std::filesystem::file_size(path);
    Offload best;
    size_t maximum = 0;
    for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
        auto device = ggml_backend_dev_get(i);
        if (ggml_backend_dev_type(device) != GGML_BACKEND_DEVICE_TYPE_GPU)
            continue;
        size_t available = 0, total = 0;
        ggml_backend_dev_memory(device, &available, &total);
        const int layers = gpu_layers(bytes, available);
        if (layers && available > maximum) {
            best = {device, layers};
            maximum = available;
        }
    }
    return best;
}
void serve(const std::filesystem::path &path, bool cpu, int micro_batch) {
    const auto offload = cpu ? Offload{} : choose_gpu(path);
    auto gpu = offload.device;
    ggml_backend_dev_t devices[] = {gpu, nullptr};
    auto mp = llama_model_default_params();
    mp.n_gpu_layers = offload.layers;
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
    Turn turn{open_context(model.get(), gpu != nullptr, micro_batch), {}};
    std::cout << json{{"ready", true}, {"context", window}, {"backend", gpu ? "vulkan" : "cpu"}}.dump()
              << std::endl;
    std::string line;
    // Reject damaged or oversized input. Do not replay the last request or log its contents.
    while (std::getline(std::cin, line)) {
        check(!line.empty() && line.size() <= 1048576, "invalid frame");
        auto reply = generate(json::parse(line), turn, model.get(), gpu != nullptr, micro_batch,
                              llama_vocab_n_tokens(vocab));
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
