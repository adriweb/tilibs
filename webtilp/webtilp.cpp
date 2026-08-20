#include <array>
#include <cstdint>
#include <cstring>
#include <set>
#include <string>
#include <utility>
#include <vector>

namespace {
struct TiBackupVatEntry {
    uint8_t type;
    std::array<char, 9> name{};
    uint16_t address;
    uint16_t size;
};

uint16_t word(const std::vector<uint8_t>& data, size_t offset) {
    return data[offset] | (uint16_t(data[offset + 1]) << 8);
}

size_t variable_size(const std::vector<uint8_t>& data, size_t offset, int model, uint8_t type) {
    if (offset >= data.size() || data.size() - offset < 2) return 0;
    if (model == 82) {
        switch (type) {
        case 0: return 9;
        case 1: return 2 + 9u * word(data, offset);
        case 2:
            return 2 + 9u * data[offset] * data[offset + 1];
        case 3: case 5: case 6: case 7: case 8:
            return 2u + word(data, offset);
        default: return 0;
        }
    }
    switch (type) {
    case 0: case 8: return 10;
    case 1: case 9: return 20;
    case 2: case 3: case 6: case 7:
        return 2 + (type & 1 ? 20u : 10u) * data[offset] * data[offset + 1];
    case 4: case 5:
        return 2 + (type & 1 ? 20u : 10u) * word(data, offset);
    case 10: case 12: case 13: case 14: case 15: case 16: case 17: case 18:
        return 2u + word(data, offset);
    default: return 0;
    }
}

// Parse a complete .82b/.85b file; model is 82 or 85, not a CalcModel enum.
// On failure, entries is empty and error describes the invalid data.
bool parse_ti_backup_vat(const std::vector<uint8_t>& file, int model,
                         std::vector<TiBackupVatEntry>& entries, std::string& error) {
    entries.clear();
    error.clear();
    std::vector<TiBackupVatEntry> parsed;
#define REQUIRE(condition, reason) do { if (!(condition)) { error = reason; return false; } } while (0)
    // TI Link Protocol & File Format Guide: three length-prefixed blocks,
    // system data / user data / backwards VAT. The header supplies the user
    // data's RAM base; do not assume a ROM-version-specific fixed address.
    REQUIRE(model == 82 || model == 85, "Unsupported backup model");
    REQUIRE(file.size() >= 74 && file.size() < 65536, "Invalid backup size");
    REQUIRE(std::memcmp(file.data(), model == 82 ? "**TI82**" : "**TI85**", 8) == 0,
            "Backup model does not match calculator");
    REQUIRE(file[8] == 0x1a && file[9] == (model == 85 ? 0x0c : 0x0a) && file[10] == 0,
            "Invalid backup signature");
    REQUIRE(word(file, 53) == file.size() - 57, "Invalid backup payload length");
    REQUIRE(word(file, 55) == 9, "Unsupported backup header");
    REQUIRE(file[59] == (model == 82 ? 0x0f : 0x1d), "Not a native backup");
    uint16_t checksum = 0;
    for (size_t i = 55; i < file.size() - 2; ++i) checksum += file[i];
    REQUIRE(checksum == word(file, file.size() - 2), "Backup checksum mismatch");

    const size_t lengths[] = {word(file, 57), word(file, 60), word(file, 62)};
    std::vector<uint8_t> parts[3];
    size_t offset = 66;
    for (size_t i = 0; i < 3; ++i) {
        REQUIRE(offset <= file.size() - 4, "Truncated backup block length");
        REQUIRE(word(file, offset) == lengths[i], "Backup block length mismatch");
        offset += 2;
        REQUIRE(offset <= file.size() - 2 && lengths[i] <= file.size() - 2 - offset,
                "Truncated backup block");
        parts[i].assign(file.begin() + offset, file.begin() + offset + lengths[i]);
        offset += lengths[i];
    }
    REQUIRE(offset == file.size() - 2, "Trailing backup data");
    const size_t base = word(file, 64);
    REQUIRE(base >= 0x8000 && base + parts[1].size() <= 0x10000,
            "Invalid backup user memory range");

    // TI-82: type/address + three token bytes, or length/name for programs.
    // TI-85: type/address + length/name for every entry. Read all fields from
    // the end backwards (including the little-endian RAM address).
    size_t cursor = parts[2].size();
    const auto byte = [&]() {
        return parts[2][--cursor];
    };
    while (cursor) {
        REQUIRE(cursor >= 4, "Truncated VAT entry");
        TiBackupVatEntry entry{};
        entry.type = byte() & (model == 82 ? 0x0f : 0x1f);
        entry.address = byte();
        entry.address |= uint16_t(byte()) << 8;
        const bool named = model == 85 || entry.type == 5 || entry.type == 6;
        const size_t name_length = named ? byte() : 3;
        REQUIRE(name_length > 0 && name_length <= 8, "Invalid VAT name length");
        REQUIRE(cursor >= name_length, "Truncated VAT name");
        for (size_t i = 0; i < name_length; ++i) entry.name[i] = char(byte());
        REQUIRE(entry.name[0] != 0, "Empty VAT name");
        REQUIRE(entry.address >= base, "VAT address below backup user data");
        const size_t position = entry.address - base;
        const size_t size = variable_size(parts[1], position, model, entry.type);
        REQUIRE(size && position < parts[1].size() && size <= parts[1].size() - position, "Variable extends beyond backup user data");
        entry.size = uint16_t(size);
        parsed.push_back(entry);
    }
    entries = std::move(parsed);
    return true;
#undef REQUIRE
}

} // namespace

// Native parser tests include this file with the backend excluded, so they
// exercise the production implementation without Emscripten or USB libraries.
#ifndef WEBTILP_BACKUP_VAT_TEST

#include <unistd.h>
#include <stdio.h>
#include <string.h>
#include <emscripten.h>
#include <libusb.h>
#include <glib.h>
#include <glib/gstdio.h>
#include <archive.h>
#include <archive_entry.h>

#include <ticables.h>
#include <ticalcs.h>
#include <tifiles.h>
#include <ticonv.h>
#include <nsp_cmd.h>
#include <dusb_cmd.h>


#ifndef __EMSCRIPTEN__
#define gssize ssize_t
#endif

extern "C" int hp_prime_library_init(void);
extern "C" int hp_prime_library_exit(void);
extern "C" int casio_library_init(void);
extern "C" int casio_library_exit(void);
// Internal decoders used by libticables when a logging session closes.
int dbus_decomp(const char* filename, int resync);
int dusb_decomp(const char* filename);

extern "C" {


enum {
    TICALCS_ERR_ABORT = 256,
    TICALCS_ERR_NOT_READY = 257,
    TICALCS_ERR_BUSY = 269,
    TICALCS_ERR_UNSUPPORTED = 271,
    TICALCS_ERR_EVO = 510,
    TICABLES_ERR_READ_ERROR = 3,
    TICABLES_ERR_READ_TIMEOUT = 4,
    TICABLES_ERR_WRITE_ERROR = 5,
    TICABLES_ERR_WRITE_TIMEOUT = 6,
    ERR_WEB_INVALID_ARGUMENT = -1001,
    ERR_WEB_NOT_TI_FILE = -1002,
    ERR_WEB_INVALID_ENTRY_INDEX = -1003,
    ERR_WEB_OUT_OF_MEMORY = -1004
};

enum{
    LOC_RAM = 1,
    LOC_ARCHIVE = 2
};

enum {
    WEBTILP_EVO_TYPE_PICTURE = 4,
    WEBTILP_EVO_TYPE_IMAGE = 5,
    WEBTILP_EVO_TYPE_GROUP = 9,
    WEBTILP_EVO_TYPE_FLASH_APP = 11,
    WEBTILP_EVO_TYPE_RCL_WINDOW = 13,
    WEBTILP_EVO_TYPE_PYTHON_SCRIPT = 15,
    WEBTILP_EVO_TYPE_PYTHON_MODULE = 18
};

// Zero means unknown: leave the file alone and let the DP fallback decide.
static inline unsigned int evo_python_type_for_os(const char *version)
{
    if (!version) return 0;
    unsigned int parts[4] = {};
    for (unsigned int i = 0; i < 4; i++) {
        if (*version < '0' || *version > '9') return 0;
        while (*version >= '0' && *version <= '9') {
            parts[i] = parts[i] * 10 + (*version++ - '0');
            if (parts[i] > 65535) return 0;
        }
        if (i < 3 && *version++ != '.') return 0;
    }
    if (*version || parts[0] < 7) return 0;
    return parts[0] == 7 && parts[1] == 0 ? WEBTILP_EVO_TYPE_PYTHON_SCRIPT : WEBTILP_EVO_TYPE_PYTHON_MODULE;
}

static CableModel g_cable_model = CABLE_USB;
static CalcModel g_calc_model;
static CalcHandle* g_calc_handle = nullptr;
static int g_calc_attached = 0;
static NspPresenterFrame g_nspire_live_frame;
static int g_calc_ready = 0;
static unsigned int g_evo_python_type = 0;
static CableHandle* g_cable_handle = nullptr;
static int g_force_cable = 0;
static int g_force_calc = 0;
static int g_cable_timeout = 50;
static int g_cable_delay = 10;
static int g_cable_reopen_needed = 0;
static CalcModel g_last_model_from = CALC_NONE;
static CalcModel g_last_model_to = CALC_NONE;
static int g_model_update_pending = 0;

// Remember the protocol in MEMFS as well as native state: retirement can read
// the completed trace even when Asyncify no longer permits native calls.
static std::string g_debug_log_path;
static void select_debug_log_path(CableHandle* handle) {
    const std::string directory = std::string(g_get_home_dir()) + "/.ticables/";
    const char* name = handle->model != CABLE_USB ? "ticables-dbus.pkt"
        : ticalcs_model_supports_dusb(g_calc_model) ? "ticables-dusb.pkt"
        : "ticables-log.hex"; // Other USB protocols must not be decoded as DUSB.
    g_debug_log_path = directory + name;
    g_file_set_contents((directory + "debug-log-path").c_str(), g_debug_log_path.c_str(), -1, nullptr);
}

EMSCRIPTEN_KEEPALIVE
const char* get_debug_log_path() {
    const std::string directory = std::string(g_get_home_dir()) + "/.ticables/";
    if (g_cable_handle) {
        select_debug_log_path(g_cable_handle);
        // Snapshot only after the frontend has acquired the native call slot.
        // Flush the active logger without closing the cable or restarting it.
        if (fflush(nullptr) != 0) return "";
        const std::string base = directory + "ticables-log";
        if (g_file_test((base + ".hex").c_str(), G_FILE_TEST_IS_REGULAR)
            && g_debug_log_path != base + ".hex") {
            // A failed/partial transfer can still produce a useful trace.
            const int result = g_cable_handle->model == CABLE_USB
                ? dusb_decomp(base.c_str()) : dbus_decomp(base.c_str(), 0);
            // The DBUS decoder can report incomplete input while still writing
            // a useful trace. Only fail if no output was produced.
            if (result && !g_file_test((base + ".pkt").c_str(), G_FILE_TEST_IS_REGULAR)) return "";
            if (g_rename((base + ".pkt").c_str(), g_debug_log_path.c_str()) != 0) return "";
        }
    }
    return !g_debug_log_path.empty() && g_file_test(g_debug_log_path.c_str(), G_FILE_TEST_IS_REGULAR)
        ? g_debug_log_path.c_str() : "";
}

static CalcUpdate g_update;
static int g_update_ready = 0;
static volatile uint32_t g_progress_tick = 0;
static char g_native_warnings[2048];
static int g_log_handlers_installed = 0;

static void append_native_warning(const char* domain, const char* message)
{
    (void)domain;
    if (!message || !*message) {
        return;
    }

    char line[512];
    snprintf(line, sizeof(line), "%s", message);

    if (strstr(g_native_warnings, line) != nullptr) {
        return;
    }

    const size_t used = strlen(g_native_warnings);
    const size_t avail = sizeof(g_native_warnings) - used;
    if (avail <= 1) {
        return;
    }
    snprintf(g_native_warnings + used, avail, "%s%s", used ? "\n" : "", line);
}

static void webtilp_log_handler(const gchar* log_domain, GLogLevelFlags log_level, const gchar* message, gpointer user_data)
{
    if ((log_level & G_LOG_LEVEL_WARNING) != 0) {
        append_native_warning(log_domain, message);
    }
    g_log_default_handler(log_domain, log_level, message, user_data);
}

static void install_log_handlers(void)
{
    if (g_log_handlers_installed) {
        return;
    }
    g_log_set_handler("ticables", G_LOG_LEVEL_WARNING, webtilp_log_handler, nullptr);
    g_log_set_handler("ticalcs", G_LOG_LEVEL_WARNING, webtilp_log_handler, nullptr);
    g_log_set_handler("tifiles", G_LOG_LEVEL_WARNING, webtilp_log_handler, nullptr);
    g_log_handlers_installed = 1;
}

static int model_supports_rclwindw_leave_exam(CalcModel model)
{
    return model == CALC_TI84PCE_USB
        || model == CALC_TI83PCE_USB
        || model == CALC_TI84PT_USB
        || model == CALC_TI82A_USB
        || model == CALC_TI82AEP_USB
        || ticonv_model_is_tievo(model);
}

static uint8_t rclwindw_type_for_model(CalcModel model)
{
    return ticonv_model_is_tievo(model) ? WEBTILP_EVO_TYPE_RCL_WINDOW : TI84p_ZSTO;
}

static void reset_calc_handle_state(void)
{
    g_evo_python_type = 0;
    if (g_calc_handle) {
        if (g_calc_attached) {
            ticalcs_cable_detach(g_calc_handle);
        }
        ticalcs_handle_del(g_calc_handle);
    }
    g_calc_handle = nullptr;
    g_calc_attached = 0;
    g_calc_ready = 0;
}

static void update_calc_model_from_infos(const CalcInfos* infos)
{
    if (!infos || g_force_calc) {
        return;
    }
    CalcModel desired_model = infos->model;
    if (g_cable_model == CABLE_USB) {
        desired_model = ticalcs_remap_model_to_usb(g_cable_model, desired_model);
    } else {
        desired_model = ticalcs_remap_model_from_usb(g_cable_model, desired_model);
    }
    if (desired_model == CALC_NONE || desired_model == g_calc_model) {
        return;
    }
    printf("Updating calculator model from %s to %s based on device info\n",
           ticalcs_model_to_string(g_calc_model),
           ticalcs_model_to_string(desired_model));
    g_last_model_from = g_calc_model;
    g_last_model_to = desired_model;
    g_model_update_pending = 1;
    g_calc_model = desired_model;
    if (g_cable_model == CABLE_USB && !ticonv_model_is_tinspire(desired_model)) {
        const int was_attached = g_calc_attached;
        reset_calc_handle_state();
        if (was_attached) {
            g_cable_reopen_needed = 1;
        }
    }
}

static void update_progress_tick(void)
{
    __atomic_fetch_add(&g_progress_tick, 1, __ATOMIC_RELAXED);
    EM_ASM({
        if (Module.__progressTick) {
            Module.__progressTick();
        }
    });
}

static void ensure_update_callbacks(void)
{
    if (g_update_ready) {
        return;
    }
    memset(&g_update, 0, sizeof(g_update));
    g_update.start = update_progress_tick;
    g_update.stop = update_progress_tick;
    g_update.refresh = update_progress_tick;
    g_update.pbar = update_progress_tick;
    g_update.label = update_progress_tick;
    g_update_ready = 1;
}

EMSCRIPTEN_KEEPALIVE
uint32_t* get_progress_tick_ptr(void)
{
    return (uint32_t*)&g_progress_tick;
}

EMSCRIPTEN_KEEPALIVE
uint32_t get_progress_tick_value(void)
{
    return g_progress_tick;
}

EMSCRIPTEN_KEEPALIVE
void reset_progress_info(void)
{
    ensure_update_callbacks();
    g_update.text[0] = '\0';
    g_update.rate = 0.0f;
    g_update.cnt1 = 0;
    g_update.max1 = 0;
    g_update.cnt2 = 0;
    g_update.max2 = 0;
    g_update.cnt3 = 0;
    g_update.max3 = 0;
    if (g_calc_handle && g_calc_handle->cable) {
        ticables_progress_reset(g_calc_handle->cable);
    }
}

EMSCRIPTEN_KEEPALIVE
const char* get_progress_info_json(void)
{
    static char buf[256];
    if (!g_calc_handle || !g_calc_handle->updat) {
        return "";
    }

    const CalcUpdate* up = g_calc_handle->updat;
    int cnt = 0;
    int max = 0;
    if (up->max3 > 0) {
        cnt = up->cnt3;
        max = up->max3;
    } else if (up->max2 > 0) {
        cnt = up->cnt2;
        max = up->max2;
    } else if (up->max1 > 0) {
        cnt = up->cnt1;
        max = up->max1;
    }

    char text[128];
    size_t i = 0;
    for (; i < sizeof(text) - 1 && up->text[i]; i++) {
        char c = up->text[i];
        if (c == '\"') {
            c = '\'';
        } else if (c == '\n' || c == '\r') {
            c = ' ';
        }
        text[i] = c;
    }
    text[i] = '\0';

    snprintf(buf, sizeof(buf),
             R"({"cnt":%d,"max":%d,"rate":%.6f,"text":"%s"})",
             cnt, max, (double)up->rate, text);
    return buf;
}
static int found_port(const int *ports)
{
    for(int i = PORT_1; i <= PORT_4; i++)
        if(ports[i])
            return i;

    return 0;
}

static CablePort find_silverlink_port()
{
    int *list = nullptr;
    int len = 0;
    CablePort port = (CablePort)0;

    if (ticables_get_usb_devices(&list, &len) != 0 || !list) {
        return (CablePort)0;
    }

    for (int i = 0; i < len; i++) {
        if (list[i] == PID_TIGLUSB) {
            port = (CablePort)(i + 1);
            break;
        }
    }

    ticables_free_usb_devices(list);
    return port;
}

/* Scan for USB devices only (fast, returns the first device found) */
int tilp_device_probe_usb(CalcModel* calc_model, int probe_calc)
{
    int ret = -1;
    int **cables = nullptr;
    CableHandle* handle;
    CablePort port = (CablePort)0;

    printf("Searching for link cables...");
    const CablePort slv_port = find_silverlink_port();
    if (slv_port) {
        printf("Detected SilverLink on #%d\n", slv_port);
        g_cable_model = CABLE_SLV;
        if (!probe_calc) {
            return 0;
        }
        printf("SilverLink detected; manual calculator model selection required\n");
        return -1;
    }

    int err = ticables_probing_do(&cables, 5, (ProbingMethod)(PROBE_USB | PROBE_FIRST));
    if(err)
    {
        printf("error ticables_probing_do...\n");
        ticables_probing_finish(&cables);
        return -1;
    }

    port = (CablePort)found_port(cables[CABLE_USB]);
    if (port) {
        printf("Searching for handhelds on DirectLink...\n");
        g_cable_model = CABLE_USB;

        if (!probe_calc) {
            ret = 0;
            goto step3;
        }

        handle = ticables_handle_new(CABLE_USB, port);
        ticables_options_set_timeout(handle, 10);

        err = ticables_cable_open(handle);
        if (err) {
            printf("error ticables_cable_open...\n");
            ticables_handle_del(handle);
            goto step2;
        }

        err = ticalcs_probe_usb_calc(handle, calc_model);
        if (err) {
            printf("error ticalcs_probe_usb_calc...\n");
            ticables_cable_close(handle);
            ticables_handle_del(handle);
            goto step2;
        }

        ticables_cable_close(handle);
        ticables_handle_del(handle);

        ret = 0;
        goto step3;
    }

step2:
    port = (CablePort)found_port(cables[CABLE_SLV]);
    if (port) {
        printf("Searching for handhelds on SilverLink...\n");
        g_cable_model = CABLE_SLV;
        if (!probe_calc) {
            ret = 0;
            goto step3;
        }
        printf("SilverLink detected; manual calculator model selection required\n");
        ret = -1;
        goto step3;
    }

step3:
    ticables_probing_finish(&cables);
    return ret;
}

static int ensure_calc_handle_attached(CableHandle* cable_handle)
{
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }

    if (g_force_calc && g_calc_model == CALC_NONE) {
        printf("ERROR: Forced calc model is not set\n");
        return -2;
    }

    if (g_calc_model == CALC_NONE && !g_force_calc) {
        if (g_force_cable && (g_cable_model == CABLE_SLV || g_cable_model == CABLE_GRY)) {
            printf("ERROR: %s requires manual calculator model selection\n",
                   g_cable_model == CABLE_GRY ? "GrayLink" : "SilverLink");
            return -2;
        }
        printf("Calculator model unknown, probing...\n");
        if (g_force_cable) {
            const int err = ticalcs_probe_usb_calc(cable_handle, &g_calc_model);
            if (err || g_calc_model == CALC_NONE) {
                printf("ERROR: Failed to probe calculator model\n");
                return -2;
            }
        } else {
            if (tilp_device_probe_usb(&g_calc_model, 1) != 0 || g_calc_model == CALC_NONE) {
                printf("ERROR: Failed to probe calculator model\n");
                return -2;
            }
        }
    }

    if (!g_calc_handle) {
        g_calc_handle = ticalcs_handle_new(g_calc_model);
        if (!g_calc_handle) {
            printf("ERROR: Failed to create calc handle\n");
            return -3;
        }
        ensure_update_callbacks();
        ticalcs_update_set(g_calc_handle, &g_update);
    }

    if (!g_calc_attached) {
        ticables_cable_close(cable_handle);
        const int attach_result = ticalcs_cable_attach(g_calc_handle, cable_handle);
        if (attach_result != 0) {
            printf("ERROR: Failed to attach cable (error %d)\n", attach_result);
            return attach_result;
        }
        g_calc_attached = 1;
        g_calc_ready = 0;
    }

    return 0;
}

static int ensure_calc_ready(CableHandle* cable_handle, int force)
{
    const int attach_result = ensure_calc_handle_attached(cable_handle);
    if (attach_result != 0) {
        return attach_result;
    }

    if (!g_calc_ready || force) {
        usleep(100000);
        int ready_result = ticalcs_calc_isready(g_calc_handle);
        int retries = 0;
        while ((ready_result == TICALCS_ERR_BUSY
            || ready_result == TICALCS_ERR_NOT_READY
            || ready_result == TICABLES_ERR_READ_ERROR
            || ready_result == TICABLES_ERR_READ_TIMEOUT
            || ready_result == TICABLES_ERR_WRITE_ERROR
            || ready_result == TICABLES_ERR_WRITE_TIMEOUT) && retries < 4) {
            printf("Calculator busy or link error, retrying...\n");
            usleep(100000);
            emscripten_sleep(100);
            ready_result = ticalcs_calc_isready(g_calc_handle);
            retries++;
        }
        if (ready_result != 0) {
            printf("ERROR: Calculator not ready (error %d)\n", ready_result);
            g_calc_ready = 0;
            return ready_result;
        }
        usleep(100000);
        g_calc_ready = 1;
    }

    return 0;
}

static size_t safe_strnlen(const char* text, size_t maxlen)
{
    size_t len = 0;
    while (len < maxlen && text[len]) {
        len++;
    }
    return len;
}

static void json_append_escaped(GString* out, const char* text)
{
    if (!text) {
        return;
    }
    const size_t len = safe_strnlen(text, 4096);
    for (size_t i = 0; i < len; i++) {
        const unsigned char c = (unsigned char)text[i];
        switch (c) {
            case '\"': g_string_append(out, "\\\""); break;
            case '\\': g_string_append(out, "\\\\"); break;
            case '\n': g_string_append(out, "\\n"); break;
            case '\r': g_string_append(out, "\\r"); break;
            case '\t': g_string_append(out, "\\t"); break;
            default:
                if (c < 0x20) {
                    g_string_append_printf(out, "\\u%04x", (unsigned int)c);
                } else {
                    g_string_append_c(out, (char)c);
                }
        }
    }
}

static void json_escape_bytes(FILE* fp, const char* text, size_t maxlen)
{
    const size_t len = safe_strnlen(text, maxlen);
    for (size_t i = 0; i < len; i++) {
        const unsigned char c = (unsigned char)text[i];
        switch (c) {
            case '\"': fputs("\\\"", fp); break;
            case '\\': fputs("\\\\", fp); break;
            case '\n': fputs("\\n", fp); break;
            case '\r': fputs("\\r", fp); break;
            case '\t': fputs("\\t", fp); break;
            default:
                if (c < 0x20) {
                    fprintf(fp, "\\u%04x", (unsigned int)c);
                } else {
                    fputc(c, fp);
                }
        }
    }
}

static void write_var_entry_json(FILE* fp, const VarEntry* ve, const char* kind)
{
    char name_buf[VARNAME_MAX * 4];
    char folder_buf[FLDNAME_MAX * 4];
    char raw_name[VARNAME_MAX + 1];
    char raw_folder[FLDNAME_MAX + 1];
    const size_t name_len = safe_strnlen(ve->name, sizeof(ve->name));
    const size_t folder_len = safe_strnlen(ve->folder, sizeof(ve->folder));

    memcpy(raw_name, ve->name, name_len);
    raw_name[name_len] = '\0';
    memcpy(raw_folder, ve->folder, folder_len);
    raw_folder[folder_len] = '\0';

    name_buf[0] = '\0';
    folder_buf[0] = '\0';

    if (ticonv_varname_to_utf8_sn(g_calc_model, raw_name, name_buf, sizeof(name_buf), ve->type) == nullptr) {
        strncpy(name_buf, raw_name, sizeof(name_buf) - 1);
        name_buf[sizeof(name_buf) - 1] = '\0';
    }

    if (raw_folder[0]) {
        if (ticonv_varname_to_utf8_sn(g_calc_model, raw_folder, folder_buf, sizeof(folder_buf), ve->type) == nullptr) {
            strncpy(folder_buf, raw_folder, sizeof(folder_buf) - 1);
            folder_buf[sizeof(folder_buf) - 1] = '\0';
        }
    }

    const char* type_name = tifiles_vartype2type(g_calc_model, ve->type);
    const int folder_type = tifiles_folder_type(g_calc_model);
    const int is_folder = (folder_type != 0 && ve->type == folder_type);

    fprintf(fp, R"({"name":")");
    json_escape_bytes(fp, name_buf, sizeof(name_buf));
    fprintf(fp, R"(","folder":")");
    json_escape_bytes(fp, folder_buf, sizeof(folder_buf));
    // Display names are UTF-8; transfers need the original calculator bytes.
    fprintf(fp, R"(","name_hex":")");
    const char* wire_name = tifiles_calc_is_tinspire(g_calc_model) && ve->filename[0]
        ? ve->filename : raw_name;
    const size_t wire_name_len = safe_strnlen(wire_name, VARNAME_MAX);
    for (size_t i = 0; i < wire_name_len; ++i) {
        fprintf(fp, "%02x", (unsigned char)wire_name[i]);
    }
    fprintf(fp, R"(","folder_hex":")");
    for (size_t i = 0; i < folder_len; ++i) {
        fprintf(fp, "%02x", (unsigned char)raw_folder[i]);
    }
    if (tifiles_calc_is_tinspire(g_calc_model) && ve->filename[0]) {
        char filename_buf[VARNAME_MAX * 4] = {};
        ticonv_varname_to_utf8_sn(g_calc_model, ve->filename, filename_buf, sizeof(filename_buf), ve->type);
        fprintf(fp, R"(","filename":")");
        json_escape_bytes(fp, filename_buf, sizeof(filename_buf));
    }
    fprintf(fp, R"(","type":%u,"type_name":")", ve->type);
    if (type_name && *type_name) {
        json_escape_bytes(fp, type_name, strlen(type_name));
    }
    fprintf(fp, R"(","size":%u,"attr":%u,"kind":"%s","is_folder":%d})",
            (unsigned int)ve->size, ve->attr, kind, is_folder ? 1 : 0);
}

EM_JS(void, nspire_dirlist_update_js, (const char* entry, const char* reset_folder), {
    if (Module.__nspireDirlistUpdate) {
        Module.__nspireDirlistUpdate(entry ? UTF8ToString(entry) : null,
            reset_folder ? UTF8ToString(reset_folder) : null);
    }
});

static void publish_nspire_dirlist_event(const CalcEventData* event)
{
    if (event->type == CALC_EVENT_TYPE_DIRLIST_FOLDER_RESET) {
        nspire_dirlist_update_js(nullptr, event->data.dirlist_folder);
    } else if (event->type == CALC_EVENT_TYPE_DIRLIST_ENTRY && event->data.dirlist_entry->name[0]) {
        char* json = nullptr;
        size_t size = 0;
        FILE* fp = open_memstream(&json, &size);
        if (fp) {
            write_var_entry_json(fp, event->data.dirlist_entry, "var");
            const bool written = !ferror(fp);
            if (fclose(fp) == 0 && written) {
                nspire_dirlist_update_js(json, nullptr);
            }
            free(json);
        }
    }
}

static void write_dirlist_json(FILE* fp, const GNode* node, const char* kind, int* first)
{
    if (!node) {
        return;
    }
    if (node->parent == nullptr) {
        const GNode* child = node->children;
        while (child) {
            write_dirlist_json(fp, child, kind, first);
            child = child->next;
        }
        return;
    }
    const VarEntry* ve = (VarEntry*)node->data;
    if (ve) {
        if (!ve->name[0]) {
            goto next_node;
        }
        if (!*first) {
            fputc(',', fp);
        }
        *first = 0;
        write_var_entry_json(fp, ve, kind);
    }
    next_node:
        const GNode* child = node->children;
        while (child) {
            write_dirlist_json(fp, child, kind, first);
            child = child->next;
        }
}

static int write_last_path(const char* path)
{
    const char* out_path = "/last_recv_path.txt";
    FILE* fp = fopen(out_path, "wb");
    if (!fp) {
        return -1;
    }
    fwrite(path, 1, strlen(path), fp);
    fclose(fp);
    return 0;
}

EMSCRIPTEN_KEEPALIVE
int init() {
    printf("Initializing tilibs...\n");
    install_log_handlers();
    int result = ticables_library_init();
    printf("ticables_library_init: %d\n", result);
    result = tifiles_library_init();
    printf("tifiles_library_init: %d\n", result);
    result = ticalcs_library_init();
    printf("ticalcs_library_init: %d\n", result);
    const int hp_result = hp_prime_library_init();
    printf("hp_prime_library_init: %d\n", hp_result);
    if (hp_result != 0) {
        fprintf(stderr, "HP Prime support initialization failed (%d); continuing with TI support.\n",
                hp_result);
    }
    const int casio_result = casio_library_init();
    printf("casio_library_init: %d\n", casio_result);
    if (casio_result != 0) {
        fprintf(stderr, "Casio support initialization failed (%d); continuing with other families.\n",
                casio_result);
    }

    printf("tilibs init done!\n");

    return result;
}

EMSCRIPTEN_KEEPALIVE
void clear_native_warnings(void)
{
    g_native_warnings[0] = '\0';
}

EMSCRIPTEN_KEEPALIVE
const char* get_native_warnings(void)
{
    return g_native_warnings;
}

EMSCRIPTEN_KEEPALIVE
const char* get_version() {
    printf("ticables_version_get()...\n");
    const char* version = ticables_version_get();
    printf("Version: %s\n", version);
    return version;
}

EMSCRIPTEN_KEEPALIVE
void set_cable_model(int model) {
    g_cable_model = (CableModel)model;
    reset_calc_handle_state();
}

EMSCRIPTEN_KEEPALIVE
void set_calc_model(int model) {
    g_calc_model = (CalcModel)model;
    reset_calc_handle_state();
}

EMSCRIPTEN_KEEPALIVE
const char* get_flash_os_ext(int model) {
    const CalcModel calc = model ? (CalcModel)model : g_calc_model;
    if (calc == CALC_NONE) {
        return nullptr;
    }
    return tifiles_fext_of_flash_os(calc);
}

EMSCRIPTEN_KEEPALIVE
const char* get_calc_model_string(void) {
    return ticalcs_model_to_string(g_calc_model);
}

EMSCRIPTEN_KEEPALIVE
int get_calc_model_id(void) {
    return (int)g_calc_model;
}

// File-picker hints only: the transfer path still validates the actual file.
EMSCRIPTEN_KEEPALIVE
const char* get_file_extensions(int model) {
    static std::string result;
    result.clear();
    const CalcModel calc = model ? (CalcModel)model : g_calc_model;
    const bool z80 = tifiles_calc_is_ti8x(calc) && calc != CALC_TI80;
    const bool m68k = tifiles_calc_is_ti9x(calc);
    const bool nspire = tifiles_calc_is_tinspire(calc);
    const bool evo = ticonv_model_is_tievo(calc);
    const bool cbl2 = calc == CALC_CBL2 || calc == CALC_LABPRO || calc == CALC_LABPRO_USB;
    const bool presenter = calc == CALC_TIPRESENTER;
    if (!z80 && !m68k && !nspire && !evo && !cbl2 && !presenter) return result.c_str();

    std::set<std::string> extensions;
    auto add = [&](const char* ext) {
        if (!ext || !*ext) return;
        std::string normalized;
        for (const char* p = ext; *p; ++p) {
            if (!g_ascii_isalnum(*p)) return; // Ignore unknown-type placeholders.
            normalized += g_ascii_tolower(*p);
        }
        extensions.insert(normalized);
    };
    for (int type = 0; type < 256; ++type) {
        add(tifiles_vartype2fext(calc, (uint8_t)type));
    }
    add(tifiles_fext_of_group(calc));
    add(tifiles_fext_of_backup(calc));
    add(tifiles_fext_of_flash_os(calc));
    add(tifiles_fext_of_flash_app(calc));
    if (z80 || m68k) add("tig");

    // Import aliases do not change the suffixes returned by the type tables.
    if (calc == CALC_TI85) {
        for (const char* ext : {"85w", "85y", "85z"}) add(ext); // Older TiLP files.
    }
    if (calc == CALC_TI86) add("86e"); // TI Graph Link and TI Connect for Mac equations.
    if (cbl2) add("42u");
    if (presenter) add("hex");
    if (extensions.count("8xe")) add("8xy");
    if (extensions.count("8ci")) add("8cg");
    if (m68k) {
        // Regular variables can be transferred across the 68k family.
        for (CalcModel source : {CALC_TI89, CALC_TI92, CALC_TI92P, CALC_V200}) {
            for (int type = 0; type < 256; ++type) {
                if (type == 29 || type == 35 || type == 36 || type == 37) continue;
                add(tifiles_vartype2fext(source, (uint8_t)type));
            }
            add(tifiles_fext_of_group(source));
        }
        // TI Connect for Mac uses an alternate suffix for 68k expressions.
        for (const char* ext : {"89n", "92n", "9xn", "v2n"}) add(ext);
        // TI's Lab Report files use ordinary multi-entry 68k containers, but
        // their historical aliases are not represented by a distinct vartype.
        for (const char* ext : {"89r", "92r", "9xr", "v2r"}) add(ext);
        if (tifiles_fext_of_flash_os(calc)) add("tib");
    }
    if (evo) {
        switch (calc) {
        case CALC_TI83EVO_USB: add("83pk2"); break;
        case CALC_TI84EVOT_USB: add("84tpk2"); break;
        default: add("84pk2"); break;
        }
    }
    for (const auto& ext : extensions) {
        if (!result.empty()) result += ',';
        result += ext;
    }
    return result.c_str();
}

EMSCRIPTEN_KEEPALIVE
const char* get_backup_ext(void) {
    if (!g_calc_handle) {
        return nullptr;
    }
    // Match the native-backup / grouped-variables choice in recv_backup2.
    return (ticalcs_calc_features(g_calc_handle) & FTS_BACKUP)
        ? tifiles_fext_of_backup(g_calc_handle->model)
        : tifiles_fext_of_group(g_calc_handle->model);
}

EMSCRIPTEN_KEEPALIVE
int consume_cable_reopen_flag(void) {
    const int value = g_cable_reopen_needed;
    g_cable_reopen_needed = 0;
    return value;
}

EMSCRIPTEN_KEEPALIVE
const char* consume_model_update_info(void) {
    static char buf[160];
    if (!g_model_update_pending) {
        return "";
    }
    g_model_update_pending = 0;
    snprintf(buf, sizeof(buf),
             R"({"from":%d,"to":%d,"fromName":"%s","toName":"%s"})",
             g_last_model_from,
             g_last_model_to,
             ticalcs_model_to_string(g_last_model_from),
             ticalcs_model_to_string(g_last_model_to));
    return buf;
}

EMSCRIPTEN_KEEPALIVE
void notify_usb_disconnect(void) {
    reset_calc_handle_state();
    if (g_cable_handle) {
        ticables_cable_close(g_cable_handle);
        ticables_handle_del(g_cable_handle);
        g_cable_handle = nullptr;
    }
    g_cable_reopen_needed = 0;
}

EMSCRIPTEN_KEEPALIVE
const char* get_error_message(int code) {
    static char buf[256];
    char* message = nullptr;
    enum class ErrorSource {
        NONE,
        TICALCS,
        TICABLES,
        TIFILES
    } source = ErrorSource::NONE;

    int ret = ticalcs_error_get(code, &message);
    if (ret == 0 && message != nullptr) {
        source = ErrorSource::TICALCS;
    }
    if (ret != 0 || message == nullptr) {
        message = nullptr;
        ret = ticables_error_get(code, &message);
        if (ret == 0 && message != nullptr) {
            source = ErrorSource::TICABLES;
        }
    }
    if (ret != 0 || message == nullptr) {
        message = nullptr;
        ret = tifiles_error_get(code, &message);
        if (ret == 0 && message != nullptr) {
            source = ErrorSource::TIFILES;
        }
    }
    if (ret != 0 || message == nullptr) {
        switch (code) {
            case ERR_WEB_INVALID_ARGUMENT:
                return "invalid or missing argument";
            case ERR_WEB_NOT_TI_FILE:
                return "not a recognized TI file";
            case ERR_WEB_INVALID_ENTRY_INDEX:
                return "invalid entry selection/index";
            case ERR_WEB_OUT_OF_MEMORY:
                return "out of memory";
            default:
                return "";
        }
    }
    strncpy(buf, message, sizeof(buf) - 1);
    buf[sizeof(buf) - 1] = '\0';
    switch (source) {
        case ErrorSource::TICALCS:
            ticalcs_error_free(message);
            break;
        case ErrorSource::TICABLES:
            ticables_error_free(message);
            break;
        case ErrorSource::TIFILES:
            tifiles_error_free(message);
            break;
        default:
            break;
    }
    return buf;
}

EMSCRIPTEN_KEEPALIVE
uint16_t get_raw_protocol_code(int number) {
    uint16_t raw = 0;
    if (ticalcs_error_get_raw_protocol_code(number, &raw) != 0) {
        return 0;
    }
    return raw;
}

EMSCRIPTEN_KEEPALIVE
void set_force_cable(int force) {
    g_force_cable = force ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
void set_force_calc(int force) {
    g_force_calc = force ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
void set_cable_timeout(int timeout) {
    if (timeout > 0) {
        g_cable_timeout = timeout;
        // Synchronize browser deadlines for raw ccall users and temporary timeouts.
        EM_ASM({ Module.__configuredCableTimeoutMs = Module.__cableTimeoutMs = $0; }, timeout * 100);
        if (g_cable_handle) {
            ticables_options_set_timeout(g_cable_handle, g_cable_timeout);
        }
    }
}

EMSCRIPTEN_KEEPALIVE
void set_cable_delay(int delay) {
    if (delay >= 0) {
        g_cable_delay = delay;
        if (g_cable_handle) {
            ticables_options_set_delay(g_cable_handle, g_cable_delay);
        }
    }
}

EMSCRIPTEN_KEEPALIVE
int check_webusb_support() {
    printf("cable support for CABLE_USB (WebUSB backend)...\n");
    const uint64_t supported = ticables_supported_cables();
    const int usb_supported = (supported & (1ULL << CABLE_USB)) != 0;
    printf("USB supported: %d\n", usb_supported);
    return usb_supported;
}

EMSCRIPTEN_KEEPALIVE
CableHandle* create_handle() {
    printf("ticables_handle_new()...\n");
    if (g_cable_handle) {
        ticables_options_set_timeout(g_cable_handle, g_cable_timeout);
        ticables_options_set_delay(g_cable_handle, g_cable_delay);
        printf("Reusing existing cable handle: %p\n", (void*)g_cable_handle);
        return g_cable_handle;
    }
    if (!g_force_cable) {
        tilp_device_probe_usb(nullptr, 0);
    }
    if (g_calc_model == CALC_NONE && !g_force_calc) {
        tilp_device_probe_usb(&g_calc_model, 1);
    }
    g_cable_handle = ticables_handle_new(g_cable_model, PORT_1);
    printf("Handle created: %p\n", (void*)g_cable_handle);

    ticables_options_set_timeout(g_cable_handle, g_cable_timeout);
    ticables_options_set_delay(g_cable_handle, g_cable_delay);
    ticables_handle_show(g_cable_handle);

    return g_cable_handle;
}

EMSCRIPTEN_KEEPALIVE
int open_cable(CableHandle* handle) {
    if (!handle) {
        printf("ERROR: NULL handle provided\n");
        return -1;
    }
    printf("ticables_cable_open()...\n");

    // First, try to enumerate libusb devices to see what we have
    printf("DEBUG: Enumerating libusb devices...\n");
    libusb_context *ctx = nullptr;
    libusb_device **devs;
    const ssize_t cnt = libusb_get_device_list(ctx, &devs);
    printf("DEBUG: Found %d libusb devices\n", (int)cnt);
    if (cnt > 0) {
        for (int i = 0; i < cnt; i++) {
            libusb_device_descriptor desc{};
            const int r = libusb_get_device_descriptor(devs[i], &desc);
            if (r == 0) {
                printf("DEBUG: Device %d: VID=%04x PID=%04x\n", i, desc.idVendor, desc.idProduct);
            }
        }
        libusb_free_device_list(devs, 1);
    }

    // GrayLink needs the browser's bound serial port. Attach while opening
    // so the first calculator operation does not close and discard that port.
    const int result = ticables_get_model(handle) == CABLE_GRY
        ? ensure_calc_handle_attached(handle) : ticables_cable_open(handle);
    if (result == 0) select_debug_log_path(handle);
    printf("Open result: %d\n", result);
    return result;
}

EMSCRIPTEN_KEEPALIVE
int check_cable(CableHandle* handle) {
    if (!handle) {
        printf("ERROR: NULL handle provided\n");
        return -1;
    }
    printf("ticables_cable_check()...\n");
    CableStatus status;
    const int result = ticables_cable_check(handle, &status);
    printf("Check result: %d, status: %d\n", result, status);
    return result;
}

EMSCRIPTEN_KEEPALIVE
int is_ready(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }

    printf("=== Testing Calculator IsReady ===\n");
    printf("is_ready()...\n");
    const int ready_result = ensure_calc_ready(cable_handle, 1);
    printf("Send result: %d\n", ready_result);
    return ready_result;
}

EMSCRIPTEN_KEEPALIVE
int send_probe(CableHandle* handle) {
    if (!handle) {
        printf("ERROR: NULL handle provided\n");
        return -1;
    }
    printf("ticables_cable_send()...\n");
    uint8_t probe_data[] = {0x08, 0x68, 0x00, 0x00};
    const int result = ticables_cable_send(handle, probe_data, sizeof(probe_data));
    printf("Send result: %d\n", result);
    return result;
}

EMSCRIPTEN_KEEPALIVE
int receive_data(CableHandle* handle) {
    if (!handle) {
        printf("ERROR: NULL handle provided\n");
        return -1;
    }
    printf("ticables_cable_recv()...\n");
    uint8_t buffer[256];
    const int result = ticables_cable_recv(handle, buffer, sizeof(buffer));
    printf("Recv result: %d\n", result);
    if (result > 0) {
        printf("Received %d bytes\n", result);
    }
    return result;
}

EMSCRIPTEN_KEEPALIVE
int close_cable(CableHandle* handle) {
    g_evo_python_type = 0;
    if (!handle) {
        printf("ERROR: NULL handle provided\n");
        return -1;
    }
    printf("ticables_cable_close()...\n");
    if (g_calc_handle && g_calc_attached) {
        ticalcs_cable_detach(g_calc_handle);
        g_calc_attached = 0;
        g_calc_ready = 0;
    }
    const int result = ticables_cable_close(handle);
    printf("Close result: %d\n", result);
    return result;
}

EMSCRIPTEN_KEEPALIVE
int cleanup() {
    g_evo_python_type = 0;
    printf("library exits...\n");
    const int result_casio = casio_library_exit();
    const int result_hp = hp_prime_library_exit();
    if (g_calc_handle) {
        if (g_calc_attached) {
            ticalcs_cable_detach(g_calc_handle);
            g_calc_attached = 0;
            g_calc_ready = 0;
        }
        ticalcs_handle_del(g_calc_handle);
        g_calc_handle = nullptr;
    }
    if (g_cable_handle) {
        ticables_handle_del(g_cable_handle);
        g_cable_handle = nullptr;
    }
    g_calc_model = CALC_NONE;
    g_cable_model = CABLE_USB;
    g_force_cable = 0;
    g_force_calc = 0;
    const int result_tifiles = tifiles_library_exit();
    const int result_ticalcs = ticalcs_library_exit();
    const int result_ticables = ticables_library_exit();
    printf("tifiles_library_exit: %d\n", result_tifiles);
    printf("ticalcs_library_exit: %d\n", result_ticalcs);
    printf("ticables_library_exit: %d\n", result_ticables);
    printf("hp_prime_library_exit: %d\n", result_hp);
    printf("casio_library_exit: %d\n", result_casio);
    if (result_casio != 0) {
        return result_casio;
    }
    if (result_hp != 0) {
        return result_hp;
    }
    if (result_ticables != 0) {
        return result_ticables;
    }
    if (result_ticalcs != 0) {
        return result_ticalcs;
    }
    return result_tifiles;
}

EMSCRIPTEN_KEEPALIVE
int get_device_info(CableHandle* handle) {
    if (!handle) {
        printf("ERROR: NULL handle provided\n");
        return -1;
    }
    printf("ticables_cable_get_device_info()...\n");
    CableDeviceInfo info;
    const int result = ticables_cable_get_device_info(handle, &info);
    if (result == 0) {
        printf("Device info: family=%d, variant=%d\n", info.family, info.variant);
    }
    return result;
}

// Helper function to traverse and print directory tree
static void print_dirlist_node(const GNode* node, int depth) {
    if (!node) return;

    VarEntry* ve = (VarEntry*)node->data;
    if (ve) {
        // Print indentation
        for (int i = 0; i < depth; i++) printf("  ");
        printf("%s (type=%02x, size=%u bytes)\n", ve->name, ve->type, ve->size);
    }

    // Recursively print children
    const GNode* child = node->children;
    while (child) {
        print_dirlist_node(child, depth + 1);
        child = child->next;
    }
}

EMSCRIPTEN_KEEPALIVE
int calc_screenshot(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }

    printf("=== Testing Calculator Screenshot ===\n");
    // Like TiLP's screen_capture(), only Nspire screenshots require a
    // readiness check; other models may capture screens while reporting busy.
    int ready_result = ensure_calc_handle_attached(cable_handle);
    if (ready_result == 0 && ticonv_model_is_tinspire(g_calc_model)) {
        ready_result = ensure_calc_ready(cable_handle, 0);
    }
    if (ready_result != 0) {
        return ready_result;
    }

    CalcScreenCoord sc = { SCREEN_FULL, 0, 0, 0, 0, CALC_PIXFMT_MONO };
    uint8_t* bitmap = nullptr;

    printf("Receiving screenshot from calculator...\n");
    const int result = ticalcs_calc_recv_screen_rgb888(g_calc_handle, &sc, &bitmap);

    if (result == 0 && bitmap) {
        printf("Screenshot received successfully!\n");
        printf("  Format: RGB888\n");
        printf("  Width: %u\n", sc.width);
        printf("  Height: %u\n", sc.height);
        printf("  Clipped width: %u\n", sc.clipped_width);
        printf("  Clipped height: %u\n", sc.clipped_height);
        printf("  Pixel format: %d\n", sc.pixel_format);

        unsigned int out_width = sc.width;
        unsigned int out_height = sc.height;
        const uint8_t* out_bitmap = bitmap;

        if (sc.clipped_width && sc.clipped_height &&
            (sc.clipped_width < sc.width || sc.clipped_height < sc.height)) {
            out_width = sc.clipped_width;
            out_height = sc.clipped_height;
            for (unsigned int row = 0; row < out_height; row++) {
                memmove(bitmap + row * out_width * 3,
                        bitmap + row * sc.width * 3,
                        out_width * 3);
            }
            printf("  Output width: %u\n", out_width);
            printf("  Output height: %u\n", out_height);
        }

        printf("  Total size: %u bytes\n", (unsigned int)((size_t)out_width * out_height * 3));

        // Persist screenshot to a shared file for the JS side to render
        const size_t total_size = (size_t)out_width * out_height * 3;
        const char* path = "/screenshot.bin";
        FILE* fp = fopen(path, "wb");
        if (fp) {
            const uint32_t width_le = out_width;
            const uint32_t height_le = out_height;

            if (fwrite(&width_le, sizeof(uint32_t), 1, fp) != 1 ||
                fwrite(&height_le, sizeof(uint32_t), 1, fp) != 1 ||
                fwrite(out_bitmap, 1, total_size, fp) != total_size) {
                printf("ERROR: Failed to write complete screenshot file\n");
            } else {
                printf("Screenshot written to %s (%zu bytes)\n", path, total_size + 8);
            }
            fclose(fp);
        } else {
            printf("ERROR: Failed to open screenshot file for writing\n");
        }

        // Free the bitmap
        ticalcs_free_screen(bitmap);
    } else {
        printf("ERROR: Failed to receive screenshot (error %d)\n", result);
    }

    return result;
}

EMSCRIPTEN_KEEPALIVE
int nspire_live_screen_start(CableHandle* cable_handle) {
    int ret = ensure_calc_handle_attached(cable_handle);
    if (ret == 0 && !ticonv_model_is_tinspire(g_calc_model)) {
        return TICALCS_ERR_UNSUPPORTED;
    }
    if (ret == 0) ret = ensure_calc_ready(cable_handle, 0);
    return ret ? ret : nsp_presenter_start(g_calc_handle, &g_nspire_live_frame);
}

EMSCRIPTEN_KEEPALIVE
int nspire_live_screen_next(CableHandle* cable_handle) {
    if (cable_handle != g_cable_handle || !g_calc_attached) {
        return TICALCS_ERR_NOT_READY;
    }
    return nsp_presenter_next(g_calc_handle, &g_nspire_live_frame);
}

EMSCRIPTEN_KEEPALIVE
const uint8_t* nspire_live_screen_bitmap() {
    return g_nspire_live_frame.changed ? g_nspire_live_frame.bitmap : nullptr;
}

EMSCRIPTEN_KEEPALIVE
int nspire_live_screen_stop(CableHandle* cable_handle) {
    if (cable_handle == g_cable_handle && g_calc_attached) {
        return nsp_presenter_stop(g_calc_handle);
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE
uint32_t calc_features(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return 0;
    }
    const int attach_result = ensure_calc_handle_attached(cable_handle);
    if (attach_result != 0) {
        return 0;
    }
    return (uint32_t)ticalcs_calc_features(g_calc_handle);
}

EMSCRIPTEN_KEEPALIVE
int calc_send_key(CableHandle* cable_handle, uint32_t key) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }
    return ticalcs_calc_send_key(g_calc_handle, key);
}

EMSCRIPTEN_KEEPALIVE
const char* calc_get_info_string(CableHandle* cable_handle) {
    g_evo_python_type = 0;
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return "";
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return "";
    }

    static char info_buf[4096];
    CalcInfos infos{};

    const int result = ticalcs_calc_get_version(g_calc_handle, &infos);
    if (result != 0) {
        printf("ERROR: Failed to get calc infos (error %d)\n", result);
        if (g_cable_model == CABLE_SLV || g_cable_model == CABLE_GRY) {
            printf("Resetting legacy cable session after failed optional device info query\n");
            reset_calc_handle_state();
            g_cable_reopen_needed = 1;
        }
        return "";
    }

    if (ticalcs_infos_to_string(&infos, info_buf, sizeof(info_buf)) != 0) {
        return "";
    }

    update_calc_model_from_infos(&infos);
    if (ticonv_model_is_tievo(g_calc_model) && (infos.mask & INFOS_OS_VERSION)) {
        g_evo_python_type = evo_python_type_for_os(infos.os_version);
    }
    return info_buf;
}

static int tilp_calc_check_version(const char *ti9x_ver)
{
    if (tifiles_is_flash(g_calc_model) && ticonv_model_is_ti68k(g_calc_model))
    {
        CalcInfos infos;
        usleep(100000);
        if (ticalcs_calc_get_version(g_calc_handle, &infos) != 0)
        {
            return -1;
        }

        usleep(100000);

        if (strcmp(infos.os_version, ti9x_ver) < 0)
        {
            printf("You need AMS >=%s mini for this operation.", ti9x_ver);
            return -1;
        }
    }

    return 0;
}

EMSCRIPTEN_KEEPALIVE
const char* calc_get_clock_json(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return "";
    }

    if (ensure_calc_ready(cable_handle, 0) != 0) {
        return "";
    }

    if (tilp_calc_check_version("2.06") < 0)
    {
        return "";
    }

    static char clock_buf[320];
    CalcClock clock{};

    const int result = ticalcs_calc_get_clock(g_calc_handle, &clock);
    if (result != 0) {
        printf("ERROR: Failed to get clock (error %d)\n", result);
        return "";
    }

    char timezone_json[16] = "null";
    if (clock.timezone_valid) snprintf(timezone_json, sizeof(timezone_json), "%d", clock.timezone_minutes);
    snprintf(clock_buf, sizeof(clock_buf),
             "{\"year\":%u,\"month\":%u,\"day\":%u,\"hours\":%u,\"minutes\":%u,\"seconds\":%u,"
             "\"time_format\":%u,\"date_format\":%u,\"state\":%d,\"timezone_minutes\":%s}",
             (unsigned int)clock.year, (unsigned int)clock.month, (unsigned int)clock.day,
             (unsigned int)clock.hours, (unsigned int)clock.minutes, (unsigned int)clock.seconds,
             (unsigned int)clock.time_format, (unsigned int)clock.date_format, clock.state, timezone_json);
    return clock_buf;
}

EMSCRIPTEN_KEEPALIVE
int calc_set_clock(CableHandle* cable_handle, int year, int month, int day, int hours, int minutes, int seconds,
    int time_format, int date_format, int state) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    CalcClock clock{};
    clock.year = (uint16_t)year;
    clock.month = (uint8_t)month;
    clock.day = (uint8_t)day;
    clock.hours = (uint8_t)hours;
    clock.minutes = (uint8_t)minutes;
    clock.seconds = (uint8_t)seconds;
    clock.time_format = (uint8_t)time_format;
    clock.date_format = (uint8_t)date_format;
    clock.state = state;

    return ticalcs_calc_set_clock(g_calc_handle, &clock);
}

EMSCRIPTEN_KEEPALIVE
int calc_sync_clock(CableHandle* cable_handle, int offset_minutes)
{
    if (!cable_handle || offset_minutes < -120 || offset_minutes > 120) {
        return ERR_WEB_INVALID_ARGUMENT;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result) return ready_result;
    if (tilp_calc_check_version("2.06") < 0) return -1;
    return ticalcs_calc_sync_clock(g_calc_handle, offset_minutes * 60);
}

EMSCRIPTEN_KEEPALIVE
int calc_dirlist_json(CableHandle* cable_handle, const char* path, int stream_entries) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }

    const char* out_path = (path && *path) ? path : "/dirlist.json";
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    struct DirlistEventState {
        ticalcs_event_hook_type previous_hook;
        void* previous_user;
    } event_state{ticalcs_calc_get_event_hook(g_calc_handle),
        ticalcs_calc_get_event_user_pointer(g_calc_handle)};
    const bool stream_nspire = stream_entries && ticonv_model_is_tinspire(g_calc_model);
    if (stream_nspire) {
        ticalcs_calc_set_event_user_pointer(g_calc_handle, &event_state);
        ticalcs_calc_set_event_hook(g_calc_handle,
            [](CalcHandle* handle, uint32_t count, const CalcEventData* event, void* user) {
                publish_nspire_dirlist_event(event);
                auto* state = static_cast<DirlistEventState*>(user);
                return state->previous_hook
                    ? state->previous_hook(handle, count, event, state->previous_user) : event->retval;
            });
    }
    GNode* vars = nullptr;
    GNode* apps = nullptr;
    const int result = ticalcs_calc_get_dirlist(g_calc_handle, &vars, &apps);
    if (stream_nspire) {
        ticalcs_calc_set_event_hook(g_calc_handle, event_state.previous_hook);
        ticalcs_calc_set_event_user_pointer(g_calc_handle, event_state.previous_user);
    }
    if (result != 0) {
        ticalcs_dirlist_destroy(&vars);
        ticalcs_dirlist_destroy(&apps);
        return result;
    }

    int mem_ok = 0;
    uint32_t ram_free = 0, flash_free = 0;
    if(ticalcs_calc_features(g_calc_handle) & FTS_MEMFREE) {
        usleep(150000);
        mem_ok = (ticalcs_calc_get_memfree(g_calc_handle, &ram_free, &flash_free) == 0);
    }

    FILE* fp = fopen(out_path, "wb");
    if (!fp) {
        ticalcs_dirlist_destroy(&vars);
        ticalcs_dirlist_destroy(&apps);
        return -2;
    }

    fprintf(fp, R"({"memory":{"ram_free":%u,"flash_free":%u,"ok":%d},"vars":[)",
            (unsigned int)ram_free, (unsigned int)flash_free, mem_ok);
    int first = 1;
    write_dirlist_json(fp, vars, "var", &first);
    fprintf(fp, "],\"apps\":[");
    first = 1;
    write_dirlist_json(fp, apps, "app", &first);
    fprintf(fp, "]}");
    fclose(fp);

    ticalcs_dirlist_destroy(&vars);
    ticalcs_dirlist_destroy(&apps);

    return 0;
}

EMSCRIPTEN_KEEPALIVE
int calc_backup_dirlist_json(const char* backup_path, const char* output_path) {
    if (!backup_path || !output_path || !*output_path) return -1;
    const int model = g_calc_model == CALC_TI82 ? 82 : g_calc_model == CALC_TI85 ? 85 : 0;
    if (!model) return -2;
    gchar* contents = nullptr;
    gsize length = 0;
    if (!g_file_get_contents(backup_path, &contents, &length, nullptr)) return -3;
    if (length >= 65536) { g_free(contents); return -4; }
    const std::vector<uint8_t> file(contents, contents + length);
    g_free(contents);
    std::vector<TiBackupVatEntry> entries;
    std::string error;
    if (!parse_ti_backup_vat(file, model, entries, error)) {
        printf("Backup listing failed: %s\n", error.c_str());
        return -4;
    }
    FILE* fp = fopen(output_path, "w");
    if (!fp) return -5;
    fprintf(fp, "{\"vars\":[");
    bool first = true;
    for (const auto& entry : entries) {
        VarEntry ve{};
        ve.type = entry.type;
        ve.size = entry.size;
        memcpy(ve.name, entry.name.data(), entry.name.size());
        if (!first) fputc(',', fp);
        first = false;
        write_var_entry_json(fp, &ve, "backup-var");
    }
    fprintf(fp, "],\"apps\":[]}");
    const bool failed = ferror(fp) != 0;
    const int close_result = fclose(fp);
    return failed || close_result != 0 ? -5 : 0;
}

EMSCRIPTEN_KEEPALIVE
int calc_recv_backup(CableHandle* cable_handle, const char* path) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!path || !*path) {
        printf("ERROR: No backup path provided\n");
        return -2;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    // Like TiLP, TI-82/85/86 wait for the user to send a backup. Stop retrying
    // as soon as a packet header arrives, so transfer failures still time out.
    const bool manual = g_calc_handle->model == CALC_TI82
        || g_calc_handle->model == CALC_TI85 || g_calc_handle->model == CALC_TI86;
    struct ReceiveState {
        bool started = false;
        ticalcs_event_hook_type previous_hook;
        void* previous_user;
    } receive_state{false, ticalcs_calc_get_event_hook(g_calc_handle),
        ticalcs_calc_get_event_user_pointer(g_calc_handle)};
    if (manual) {
        // Only the first SilverLink read may wait for a human. Its JS transport
        // restores the packet deadline as soon as any bytes arrive.
        EM_ASM({ Module.__manualBackupWaiting = true; });
        ticalcs_calc_set_event_user_pointer(g_calc_handle, &receive_state);
        ticalcs_calc_set_event_hook(g_calc_handle,
            [](CalcHandle* handle, uint32_t count, const CalcEventData* event, void* user) {
                auto* state = static_cast<ReceiveState*>(user);
                if (event->type == CALC_EVENT_TYPE_AFTER_RECV_DBUS_PKT_HEADER
                    && (event->retval == 0 || event->data.dbus_pkt.id != 0)) {
                    state->started = true;
                }
                return state->previous_hook
                    ? state->previous_hook(handle, count, event, state->previous_user) : event->retval;
            });
    }
    int result;
    do {
        result = ticalcs_calc_recv_backup2(g_calc_handle, path);
        if (!manual || receive_state.started || result != TICABLES_ERR_READ_TIMEOUT) break;
        if (g_update.cancel) { result = TICALCS_ERR_ABORT; break; }
        update_progress_tick();
        emscripten_sleep(100);
    } while (true);
    if (manual) {
        EM_ASM({ Module.__manualBackupWaiting = false; });
        ticalcs_calc_set_event_hook(g_calc_handle, receive_state.previous_hook);
        ticalcs_calc_set_event_user_pointer(g_calc_handle, receive_state.previous_user);
    }
    if (result == 0) {
        write_last_path(path);
    }
    return result;
}

EMSCRIPTEN_KEEPALIVE
int calc_recv_tigroup(CableHandle* cable_handle, const char* path, int mode) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!path || !*path) {
        printf("ERROR: No tigroup path provided\n");
        return -2;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    const int result = ticalcs_calc_recv_tigroup2(g_calc_handle, path, (TigMode)mode);
    if (result == 0) {
        write_last_path(path);
    }
    return result;
}

EMSCRIPTEN_KEEPALIVE
int calc_recv_os(CableHandle* cable_handle, const char* path) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!path || !*path) {
        printf("ERROR: No OS output path provided\n");
        return -2;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    const int result = ticalcs_calc_recv_os2(g_calc_handle, path);
    if (result == 0) {
        write_last_path(path);
    }
    return result;
}

EMSCRIPTEN_KEEPALIVE
int calc_dump_rom_1(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    return ticalcs_calc_dump_rom_1(g_calc_handle);
}

EMSCRIPTEN_KEEPALIVE
int calc_dump_rom_2(CableHandle* cable_handle, int size, const char* path) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!path || !*path) {
        printf("ERROR: No ROM dump path provided\n");
        return -2;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    const int result = ticalcs_calc_dump_rom_2(g_calc_handle, (CalcDumpSize)size, path);
    if (result == 0) {
        write_last_path(path);
    }
    return result;
}

EMSCRIPTEN_KEEPALIVE
int calc_leave_exam_mode(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    if (model_supports_rclwindw_leave_exam(g_calc_model)) {
        VarRequest vr{};
        VarEntry ve{};

        strncpy(vr.name, "RclWindw", sizeof(vr.name));
        vr.type = rclwindw_type_for_model(g_calc_model);
        strncpy(ve.name, vr.name, sizeof(ve.name));
        ve.type = vr.type;

        char* base = tifiles_build_filename(g_calc_model, &ve);
        if (!base) {
            return 512; // ERR_MALLOC
        }
        char* path = g_build_filename("/tmp", base, nullptr);
        tifiles_filename_free(base);
        if (!path) {
            return 512; // ERR_MALLOC
        }

        int ret = ticalcs_calc_recv_var2(g_calc_handle, MODE_NORMAL, path, &vr);
        if (!ret) {
            ret = ticalcs_calc_send_var2(g_calc_handle, MODE_NORMAL, path);
        }
        remove(path);
        g_free(path);
        return ret;
    }
    if (ticonv_model_is_tinspire(g_calc_model)) {
        int ret = 0;
        if (!ret) {
            // Leave PTT packet
            const uint8_t data[9] = { 0x00, 0x00, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00 };
            ret = nsp_cmd_s_generic_data(g_calc_handle, sizeof(data) / sizeof(data[0]), data, NSP_SID_REMOTE_MGMT, 0x00);
            if (!ret || ret == 266 /*ERR_INVALID_PACKET*/) {
                ret = nsp_cmd_r_generic_data(g_calc_handle, nullptr, nullptr);
            }
        }
        if (!ret) {
            // Reset packet
            const uint8_t data[9] = { 0x00, 0x00, 0x06, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00 };
            ret = nsp_cmd_s_generic_data(g_calc_handle, sizeof(data) / sizeof(data[0]), data, NSP_SID_REMOTE_MGMT, 0x00);
            if (!ret || ret == 266 /*ERR_INVALID_PACKET*/) {
                (void)nsp_cmd_r_generic_data(g_calc_handle, nullptr, nullptr);
            }
        }
        return ret;
    }

    printf("ERROR: Leave exam mode is only supported on TI-Nspire, CE or Evo models\n");
    return -2;
}

EMSCRIPTEN_KEEPALIVE
int calc_leave_exam_mode_supported(void) {
    if (ticonv_model_is_tinspire(g_calc_model)) {
        return 1;
    }
    return model_supports_rclwindw_leave_exam(g_calc_model) ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
int string_to_calc_model(const char* value) {
    if (!value || !*value) {
        return -1;
    }
    return ticonv_string_to_model(value);
}

// Listed names must retain their exact bytes: display conversion is not
// necessarily reversible (tokens, legacy charsets, and TI-UTF-8 on DUSB).
// A null hex argument denotes new, user-entered UTF-8 text instead.
static bool copy_calc_name(char* dst, size_t capacity, const char* text,
                           const char* hex, uint8_t type, bool variable) {
    memset(dst, 0, capacity);
    if (hex) {
        const size_t length = strlen(hex);
        if ((length & 1) || length / 2 >= capacity) return false;
        for (size_t i = 0; i < length / 2; ++i) {
            const int hi = g_ascii_xdigit_value(hex[2 * i]);
            const int lo = g_ascii_xdigit_value(hex[2 * i + 1]);
            if (hi < 0 || lo < 0 || (hi == 0 && lo == 0)) return false;
            dst[i] = static_cast<char>((hi << 4) | lo);
        }
        return true;
    }

    const char* utf8 = text ? text : "";
    if (!g_utf8_validate(utf8, -1, nullptr)) return false;
    unsigned short* utf16 = ticonv_utf8_to_utf16(utf8);
    if (!utf16) return false;
    char* ti = ticonv_charset_utf16_to_ti(g_calc_model, utf16);
    ticonv_utf16_free(utf16);
    if (!ti) return false;
    // Do not silently rename to '?' when the model cannot encode a character.
    unsigned short* check_utf16 = ticonv_charset_ti_to_utf16(g_calc_model, ti);
    char* check_utf8 = check_utf16 ? ticonv_utf16_to_utf8(check_utf16) : nullptr;
    ticonv_utf16_free(check_utf16);
    const bool representable = check_utf8 && strcmp(utf8, check_utf8) == 0;
    ticonv_utf8_free(check_utf8);
    if (!representable) {
        ticonv_ti_free(ti);
        return false;
    }
    const bool tokenized = g_calc_model == CALC_TI73 || g_calc_model == CALC_TI82
        || g_calc_model == CALC_TI83 || g_calc_model == CALC_TI83P
        || g_calc_model == CALC_TI84P || g_calc_model == CALC_TI84PC;
    char* name = variable && tokenized ? ticonv_varname_tokenize(g_calc_model, ti, type) : g_strdup(ti);
    ticonv_ti_free(ti);
    if (!name) return false;
    const size_t length = strlen(name);
    const bool valid = length < capacity && (!*utf8 || length != 0);
    if (valid) memcpy(dst, name, length);
    ticonv_varname_free(name);
    return valid;
}

EMSCRIPTEN_KEEPALIVE
int calc_nspire_folder_dirlist_json(CableHandle* cable_handle, const char* folder,
                                   const char* folder_hex) {
    if (!cable_handle) return ERR_WEB_INVALID_ARGUMENT;
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result) return ready_result;

    char path[FLDNAME_MAX];
    if (!copy_calc_name(path, sizeof(path), folder, folder_hex, 0, false)) {
        return ERR_WEB_INVALID_ARGUMENT;
    }

    GNode* vars = nullptr;
    const int result = nsp_get_folder_dirlist(g_calc_handle, path, &vars);
    if (result) return result;

    FILE* fp = fopen("/dirlist.json", "wb");
    if (!fp) {
        ticalcs_dirlist_destroy(&vars);
        return -2;
    }
    int first = 1;
    fputs("{\"vars\":[", fp);
    write_dirlist_json(fp, vars, "var", &first);
    fputs("]}", fp);
    fclose(fp);
    ticalcs_dirlist_destroy(&vars);
    return 0;
}

static bool set_var_request(VarEntry& request, const char* folder, const char* name,
                            uint8_t type, const char* folder_hex, const char* name_hex) {
    request.type = type;
    if (!copy_calc_name(request.folder, sizeof(request.folder), folder, folder_hex, 0, false)
        || !copy_calc_name(request.name, sizeof(request.name), name, name_hex, type, true)
        || !request.name[0]) return false;
    if (tifiles_calc_is_tinspire(g_calc_model) && type == NSP_TNS && name_hex) {
        // Nspire directory JSON carries the complete wire filename in name_hex.
        // Text-only requests keep the historical document-basename convention.
        strcpy(request.filename, request.name);
        const size_t len = strlen(request.name);
        if (len > 4 && !g_ascii_strcasecmp(request.name + len - 4, ".tns")) {
            request.name[len - 4] = '\0';
        }
    }
    return true;
}

EMSCRIPTEN_KEEPALIVE
int calc_recv_var_ns(CableHandle* cable_handle, const char* out_dir) {
    if (!cable_handle || !out_dir || !*out_dir) return ERR_WEB_INVALID_ARGUMENT;

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) return ready_result;
    if (g_calc_model != CALC_TI82 && g_calc_model != CALC_TI85) return ERR_WEB_INVALID_ARGUMENT;

    FileContent* content = tifiles_content_create_regular(g_calc_model);
    if (!content) return ERR_WEB_OUT_OF_MEMORY;

    VarEntry* single = nullptr;
    // SilverLink's first USB read can wait while the user selects variables.
    // The browser restores the ordinary packet deadline once bytes arrive.
    EM_ASM({ Module.__manualLinkWaiting = true; });
    int result = ticalcs_calc_recv_var_ns(g_calc_handle, MODE_NORMAL, content, &single);
    EM_ASM({ Module.__manualLinkWaiting = false; });
    if (result == 0) {
        char* base = single ? tifiles_build_filename(g_calc_model, single)
            : g_strdup_printf("variables.%s", tifiles_fext_of_group(g_calc_model));
        char* path = base ? g_build_filename(out_dir, base, nullptr) : nullptr;
        result = path ? tifiles_file_write_regular(path, content, nullptr) : ERR_WEB_OUT_OF_MEMORY;
        if (result == 0) result = write_last_path(path);
        g_free(path);
        g_free(base);
    }
    if (single) tifiles_ve_delete(single);
    tifiles_content_delete_regular(content);
    return result;
}

EMSCRIPTEN_KEEPALIVE
int calc_recv_var(CableHandle* cable_handle, const char* folder, const char* name, uint8_t type, const char* out_dir,
                  const char* folder_hex = nullptr, const char* name_hex = nullptr) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!name || !*name) {
        printf("ERROR: No variable name provided\n");
        return -2;
    }
    const char* dir = (out_dir && *out_dir) ? out_dir : "/downloads";

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    VarEntry req{};
    if (!set_var_request(req, folder, name, type, folder_hex, name_hex)) return ERR_WEB_INVALID_ARGUMENT;

    char* base = tifiles_build_filename(g_calc_model, &req);
    if (!base) {
        return -3;
    }
    const size_t full_len = strlen(dir) + strlen(base) + 2;
    char* full_path = (char*)malloc(full_len);
    if (!full_path) {
        g_free(base);
        return -4;
    }
    snprintf(full_path, full_len, "%s/%s", dir, base);
    g_free(base);

    const int result = ticalcs_calc_recv_var2(g_calc_handle, MODE_NORMAL, full_path, &req);
    if (result == 0) {
        write_last_path(full_path);
    }
    free(full_path);
    return result;
}

EMSCRIPTEN_KEEPALIVE
int calc_recv_app(CableHandle* cable_handle, const char* name, uint8_t type, const char* out_dir,
                  const char* name_hex = nullptr) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!name || !*name) {
        printf("ERROR: No application name provided\n");
        return -2;
    }
    const char* dir = (out_dir && *out_dir) ? out_dir : "/downloads";

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    VarEntry req{};
    if (!set_var_request(req, "", name, type, "", name_hex)) return ERR_WEB_INVALID_ARGUMENT;

    char* base = tifiles_build_filename(g_calc_model, &req);
    if (!base) {
        return -3;
    }
    const size_t full_len = strlen(dir) + strlen(base) + 2;
    char* full_path = (char*)malloc(full_len);
    if (!full_path) {
        g_free(base);
        return -4;
    }
    snprintf(full_path, full_len, "%s/%s", dir, base);
    g_free(base);

    const int result = ticalcs_calc_recv_app2(g_calc_handle, full_path, &req);
    if (result == 0) {
        write_last_path(full_path);
    }
    free(full_path);
    return result;
}

EMSCRIPTEN_KEEPALIVE
int calc_del_var(CableHandle* cable_handle, const char* folder, const char* name, uint8_t type,
                 const char* folder_hex = nullptr, const char* name_hex = nullptr) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!name || !*name) {
        printf("ERROR: No variable name provided\n");
        return -2;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    VarEntry req{};
    if (!set_var_request(req, folder, name, type, folder_hex, name_hex)) return ERR_WEB_INVALID_ARGUMENT;

    return ticalcs_calc_del_var(g_calc_handle, &req);
}

EMSCRIPTEN_KEEPALIVE
int calc_new_folder(CableHandle* cable_handle, const char* folder_path) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!folder_path || !*folder_path) {
        printf("ERROR: No folder name provided\n");
        return -2;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    VarEntry req{};
    if (!copy_calc_name(req.folder, sizeof(req.folder), folder_path, nullptr, 0, false)) return ERR_WEB_INVALID_ARGUMENT;

    return ticalcs_calc_new_fld(g_calc_handle, &req);
}

EMSCRIPTEN_KEEPALIVE
int calc_del_folder(CableHandle* cable_handle, const char* folder_path, const char* folder_hex = nullptr) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!folder_path || !*folder_path) {
        printf("ERROR: No folder name provided\n");
        return -2;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    VarEntry req{};
    if (!copy_calc_name(req.folder, sizeof(req.folder), folder_path, folder_hex, 0, false)) return ERR_WEB_INVALID_ARGUMENT;

    return ticalcs_calc_del_fld(g_calc_handle, &req);
}

EMSCRIPTEN_KEEPALIVE
int calc_rename_var(CableHandle* cable_handle,
                    const char* old_folder,
                    const char* old_name,
                    uint8_t old_type,
                    const char* new_folder,
                    const char* new_name,
                    uint8_t new_type,
                    const char* old_folder_hex = nullptr,
                    const char* old_name_hex = nullptr) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!old_name || !*old_name || !new_name || !*new_name) {
        printf("ERROR: Invalid rename parameters\n");
        return -2;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    if (tilp_calc_check_version("2.09") < 0) {
        return -3;
    }

    VarEntry old_req{};
    if (!set_var_request(old_req, old_folder, old_name, old_type, old_folder_hex, old_name_hex)) return ERR_WEB_INVALID_ARGUMENT;

    VarEntry new_req{};
    // A move keeps the existing name bytes; a rename keeps the folder bytes.
    const char* new_folder_hex = g_strcmp0(old_folder, new_folder) == 0 ? old_folder_hex : nullptr;
    const char* new_name_hex = old_type == new_type && g_strcmp0(old_name, new_name) == 0 ? old_name_hex : nullptr;
    if (!set_var_request(new_req, new_folder, new_name, new_type, new_folder_hex, new_name_hex)) return ERR_WEB_INVALID_ARGUMENT;

    if (old_req.filename[0] && !new_req.filename[0]) {
        const size_t len = strlen(old_req.filename);
        const char* suffix = len > 4 && !g_ascii_strcasecmp(old_req.filename + len - 4, ".tns")
            ? old_req.filename + len - 4 : "";
        if (strlen(new_req.name) + strlen(suffix) >= sizeof(new_req.filename)) return ERR_WEB_INVALID_ARGUMENT;
        snprintf(new_req.filename, sizeof(new_req.filename), "%s%s", new_req.name, suffix);
    }
    return ticalcs_calc_rename_var(g_calc_handle, &old_req, &new_req);
}

EMSCRIPTEN_KEEPALIVE
int calc_change_attr(CableHandle* cable_handle, const char* folder, const char* name, uint8_t type, int attr,
                     const char* folder_hex = nullptr, const char* name_hex = nullptr) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    if (!name || !*name) {
        printf("ERROR: No variable name provided\n");
        return -2;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    VarEntry req{};
    if (!set_var_request(req, folder, name, type, folder_hex, name_hex)) return ERR_WEB_INVALID_ARGUMENT;

    return ticalcs_calc_change_attr(g_calc_handle, &req, (FileAttr)attr);
}

static unsigned int compute_location_mask_for_entry(const VarEntry* ve) {
    if (!ve) {
        return (LOC_RAM | LOC_ARCHIVE);
    }

    const char* type_id = tifiles_vartype2string(g_calc_model, ve->type);
    // Graphing equation/Y-var records are system variables and cannot be archived.
    if (type_id
        && (  g_ascii_strcasecmp(type_id, "EQU") == 0
           || g_ascii_strcasecmp(type_id, "YVAR") == 0)) {
        return LOC_RAM;
    }

    if (ticonv_model_is_tievo(g_calc_model)) {
        if (tifiles_evo_is_python_module(ve->data, ve->size)) {
            return LOC_ARCHIVE;
        }
        switch (ve->type) {
            case WEBTILP_EVO_TYPE_PICTURE:
            case WEBTILP_EVO_TYPE_IMAGE:
            case WEBTILP_EVO_TYPE_GROUP:
            case WEBTILP_EVO_TYPE_PYTHON_MODULE:
                return LOC_ARCHIVE;
            case WEBTILP_EVO_TYPE_FLASH_APP:
                // The generic type-11 transfer is only a RAM staging path.
                return LOC_RAM;
            default:
                return (LOC_RAM | LOC_ARCHIVE);
        }
    }

    // Color 84+/CE models keep both Pic and Image vars in archive. Monochrome
    // Z80 and 68k Pic vars may live in either RAM or archive.
    const bool archive_only_graphics =
        g_calc_model == CALC_TI84PC
        || g_calc_model == CALC_TI84PC_USB
        || g_calc_model == CALC_TI83PCE_USB
        || g_calc_model == CALC_TI84PCE_USB
        || g_calc_model == CALC_TI82AEP_USB;
    const uint8_t flash_type = tifiles_flash_type(g_calc_model);
    if ((flash_type != G_MAXUINT8 && ve->type == flash_type)
        || (type_id &&
            (  g_ascii_strcasecmp(type_id, "CERT") == 0
            || g_ascii_strcasecmp(type_id, "GRP") == 0
            || (archive_only_graphics
                && (  g_ascii_strcasecmp(type_id, "PIC") == 0
                   || g_ascii_strcasecmp(type_id, "IMAGE") == 0))))) {
        return LOC_ARCHIVE;
    }
    return (LOC_RAM | LOC_ARCHIVE);
}

// TI-68k Other variables end in NUL, a custom type string, NUL, OTH_TAG.
// Read the parsed payload, independently of the container's filename extension.
static std::string ti68k_other_subtype(const VarEntry* ve, CalcModel model) {
    if (!ticonv_model_is_ti68k(model) || ve->type != TI89_OTH || !ve->data || ve->size < 6) {
        return {};
    }
    const size_t end = ve->size - 2;
    if (ve->data[end] != 0 || ve->data[end + 1] != 0xf8) {
        return {};
    }
    size_t start = end;
    // The first two bytes belong to the size word, not the custom type.
    while (start > 2 && ve->data[start - 1] != 0) {
        if (!g_ascii_isprint(ve->data[start - 1])) return {};
        --start;
    }
    if (start <= 2 || start == end) return {};
    return std::string(reinterpret_cast<const char*>(ve->data + start), end - start);
}

static void append_var_entry_json_with_container(GString* out, const VarEntry* ve, CalcModel name_model, const char* container_type, int container_index) {
    if (!out || !ve) {
        return;
    }
    char name_buf[128] = {};
    char folder_buf[128] = {};
    const char* raw_name = ve->name;
    const char* raw_folder = ve->folder;
    // File readers encode names for content->model_dst, which can differ from
    // the connected calculator (e.g. tokenized .8xl names versus USB TI-UTF-8).
    if (raw_name && *raw_name) {
        if (ticonv_varname_to_utf8_sn(name_model, raw_name, name_buf, sizeof(name_buf), ve->type) == nullptr) {
            strncpy(name_buf, raw_name, sizeof(name_buf) - 1);
        }
    }
    if (raw_folder && *raw_folder) {
        if (ticonv_varname_to_utf8_sn(name_model, raw_folder, folder_buf, sizeof(folder_buf), ve->type) == nullptr) {
            strncpy(folder_buf, raw_folder, sizeof(folder_buf) - 1);
        }
    }

    const char* type_name = tifiles_vartype2type(name_model, ve->type);
    const unsigned int location_mask = compute_location_mask_for_entry(ve);

    g_string_append(out, "{\"name\":\"");
    json_append_escaped(out, name_buf);
    g_string_append(out, "\",\"folder\":\"");
    json_append_escaped(out, folder_buf);
    g_string_append(out, "\",\"type\":");
    g_string_append_printf(out, "%u", ve->type);
    g_string_append(out, ",\"type_name\":\"");
    json_append_escaped(out, type_name ? type_name : "");
    g_string_append(out, "\"");
    const std::string subtype = ti68k_other_subtype(ve, name_model);
    if (!subtype.empty()) {
        g_string_append(out, ",\"type_subtype\":\"");
        json_append_escaped(out, subtype.c_str());
        g_string_append(out, "\"");
    }
    g_string_append(out, ",\"attr\":");
    g_string_append_printf(out, "%u", ve->attr);
    g_string_append(out, ",\"location_mask\":");
    g_string_append_printf(out, "%u", location_mask);
    g_string_append(out, ",\"size\":");
    g_string_append_printf(out, "%u", ve->size);
    if (container_type && *container_type) {
        g_string_append(out, ",\"container_type\":\"");
        json_append_escaped(out, container_type);
        g_string_append(out, "\"");
        g_string_append(out, ",\"container_index\":");
        g_string_append_printf(out, "%d", container_index);
    }
    g_string_append(out, "}");
}

static void append_var_entry_json(GString* out, const VarEntry* ve, CalcModel name_model) {
    append_var_entry_json_with_container(out, ve, name_model, nullptr, -1);
}

static uint32_t get_flash_content_size(const FlashContent* content) {
    if (!content) {
        return 0;
    }
    if (content->data_length > 0) {
        return content->data_length;
    }
    if (content->num_pages > 0 && content->pages) {
        uint64_t total = 0;
        for (unsigned int i = 0; i < content->num_pages; i++) {
            const FlashPage* page = content->pages[i];
            if (!page) {
                continue;
            }
            total += page->size;
        }
        if (total > G_MAXUINT32) {
            return G_MAXUINT32;
        }
        return (uint32_t)total;
    }
    return 0;
}

static FileClass get_flash_content_class(const FlashContent* content, FileClass fallback_class) {
    if (!content) {
        return TIFILE_FLASH;
    }
    if (content->data_type == TI83p_AMS) {
        return TIFILE_OS;
    }
    const CalcModel model = content->model != CALC_NONE ? content->model : g_calc_model;
    const uint8_t app_type = tifiles_flash_type(model);
    if (app_type != G_MAXUINT8 && content->data_type == app_type) {
        return TIFILE_APP;
    }
    if (content->data_type == 0 && (fallback_class == TIFILE_OS || fallback_class == TIFILE_APP)) {
        return fallback_class;
    }
    return TIFILE_FLASH;
}

static void append_flash_entry_json(GString* out, const FlashContent* content, const char* container_type, int container_index, FileClass flash_class) {
    if (!out || !content) {
        return;
    }

    const bool is_os = (flash_class == TIFILE_OS);
    const CalcModel model_for_type = (content->model != CALC_NONE) ? content->model : g_calc_model;
    const uint8_t app_type_id = tifiles_flash_type(model_for_type);
    const uint8_t type_id = (content->data_type != 0)
        ? content->data_type
        : (is_os ? TI83p_AMS : app_type_id);

    char name_buf[128] = {};
    const char* raw_name = content->name;
    if (raw_name && *raw_name) {
        strncpy(name_buf, raw_name, sizeof(name_buf) - 1);
        name_buf[sizeof(name_buf) - 1] = '\0';
        if (!is_os && model_for_type != CALC_NONE && type_id != 0) {
            if (ticonv_varname_to_utf8_sn(model_for_type, raw_name, name_buf, sizeof(name_buf), type_id) == nullptr) {
                strncpy(name_buf, raw_name, sizeof(name_buf) - 1);
                name_buf[sizeof(name_buf) - 1] = '\0';
            }
        }
    }

    // Keep type_name empty for OS so JS falls back to the already-detected file class ("os").
    const char* type_name = (!is_os && model_for_type != CALC_NONE && type_id != 0)
        ? tifiles_vartype2type(model_for_type, type_id)
        : "";

    g_string_append(out, "{\"name\":\"");
    json_append_escaped(out, name_buf);
    g_string_append(out, "\",\"folder\":\"\"");
    g_string_append(out, ",\"type\":");
    g_string_append_printf(out, "%u", (unsigned int)type_id);
    g_string_append(out, ",\"type_name\":\"");
    json_append_escaped(out, type_name ? type_name : "");
    g_string_append(out, "\"");
    g_string_append(out, ",\"entry_class\":\"");
    json_append_escaped(out, tifiles_class_to_string(flash_class));
    g_string_append(out, "\"");
    g_string_append(out, ",\"attr\":");
    g_string_append_printf(out, "%u", (unsigned int)ATTRB_ARCHIVED);
    g_string_append(out, ",\"location_mask\":");
    g_string_append_printf(out, "%u", (unsigned int)LOC_ARCHIVE);
    g_string_append(out, ",\"size\":");
    g_string_append_printf(out, "%u", get_flash_content_size(content));
    if (container_type && *container_type) {
        g_string_append(out, ",\"container_type\":\"");
        json_append_escaped(out, container_type);
        g_string_append(out, "\"");
        g_string_append(out, ",\"container_index\":");
        g_string_append_printf(out, "%d", container_index);
    }
    g_string_append(out, "}");
}

static void get_file_metadata_json(const char* filename, const char** class_name_out, GString* entries_json_out) {
    if (class_name_out) {
        *class_name_out = "unknown";
    }
    if (!entries_json_out) {
        return;
    }
    if (!filename || !*filename || !tifiles_file_is_ti(filename)) {
        return;
    }

    const FileClass fclass = tifiles_file_get_class(filename);
    CalcModel parse_model = tifiles_file_get_model(filename);
    if (parse_model == CALC_NONE) {
        parse_model = g_calc_model;
    }
    const char* class_name = tifiles_class_to_string(fclass);
    if (class_name_out) {
        *class_name_out = class_name ? class_name : "unknown";
    }

    if (fclass == TIFILE_TIGROUP) {
        TigContent* content = tifiles_content_create_tigroup(parse_model, 0);
        if (!content) {
            return;
        }
        const int ret = tifiles_file_read_tigroup(filename, content);
        if (ret != 0) {
            tifiles_content_delete_tigroup(content);
            return;
        }

        bool first = true;
        for (unsigned int i = 0; i < content->n_vars; i++) {
            const TigEntry* te = content->var_entries[i];
            if (!te || !te->content.regular || te->content.regular->num_entries == 0 || !te->content.regular->entries[0]) {
                continue;
            }
            if (!first) {
                g_string_append(entries_json_out, ",");
            }
            append_var_entry_json_with_container(entries_json_out, te->content.regular->entries[0], te->content.regular->model_dst, "var", (int)i);
            first = false;
        }
        for (unsigned int i = 0; i < content->n_apps; i++) {
            const TigEntry* te = content->app_entries[i];
            if (!te || !te->content.flash) {
                continue;
            }
            if (!first) {
                g_string_append(entries_json_out, ",");
            }
            append_flash_entry_json(entries_json_out, te->content.flash, "app", (int)i, TIFILE_APP);
            first = false;
        }

        tifiles_content_delete_tigroup(content);
        return;
    }

    if (fclass == TIFILE_FLASH || fclass == TIFILE_APP || fclass == TIFILE_OS) {
        FlashContent* content = tifiles_content_create_flash(parse_model);
        if (!content) {
            return;
        }
        const int ret = tifiles_file_read_flash(filename, content);
        if (ret == 0) {
            bool first = true;
            int member_index = 0;
            for (const FlashContent* member = content; member; member = member->next, member_index++) {
                if (!first) {
                    g_string_append(entries_json_out, ",");
                }
                const FileClass member_class = get_flash_content_class(member, fclass);
                append_flash_entry_json(entries_json_out, member, "flash", member_index, member_class);
                first = false;
            }
            tifiles_content_delete_flash(content);
        }
        // tifiles_file_read_flash owns and frees content on failure.
        return;
    }

    FileContent* content = tifiles_content_create_regular(parse_model);
    if (!content) {
        return;
    }
    const int ret = tifiles_file_read_regular(filename, content);
    if (ret != 0) {
        return;
    }
    // Some historical aliases (notably 68k Lab Reports) are not vartypes,
    // so their extension alone cannot distinguish a single from a group.
    if (class_name_out
        && (fclass == TIFILE_NONE || fclass == TIFILE_SINGLE
            || fclass == TIFILE_GROUP || fclass == TIFILE_REGULAR)) {
        *class_name_out = content->num_entries > 1 ? "group" : "single";
    }

    bool first = true;
    for (unsigned int i = 0; i < content->num_entries; i++) {
        const VarEntry* ve = content->entries[i];
        if (!ve) {
            continue;
        }
        if (!first) {
            g_string_append(entries_json_out, ",");
        }
        append_var_entry_json(entries_json_out, ve, content->model_dst);
        first = false;
    }
    tifiles_content_delete_regular(content);
}

static void apply_var_entry_overrides(VarEntry* ve, const char* folder, int location) {
    if (!ve) {
        return;
    }

    if (folder && *folder) {
        char* raw_folder = ticonv_varname_tokenize(g_calc_model, folder, ve->type);
        if (raw_folder) {
            if (strncmp(ve->folder, raw_folder, sizeof(ve->folder)) != 0) {
                strncpy(ve->folder, raw_folder, sizeof(ve->folder) - 1);
                ve->folder[sizeof(ve->folder) - 1] = '\0';
            }
            ticonv_varname_free(raw_folder);
        }
    }
    if (location == 0) {
        if (ve->attr != ATTRB_NONE) {
            ve->attr = ATTRB_NONE;
        }
    } else if (location == 1) {
        if (ve->attr != ATTRB_ARCHIVED) {
            ve->attr = ATTRB_ARCHIVED;
        }
    } else if (location != -1) {
        printf("WARN: Unknown location override %d\n", location);
    }

    // This is a transient entry loaded for sending, not the user's source file.
    // Use the current connection's device info to avoid a known-bad first send.
    if (ticonv_model_is_tievo(g_calc_model) && g_evo_python_type
        && ve->type != g_evo_python_type && tifiles_evo_is_python_module(ve->data, ve->size)) {
        uint8_t* converted = nullptr;
        uint32_t converted_size = 0;
        if (!tifiles_evo_repack_python_module(ve->data, ve->size, &converted, &converted_size)) {
            printf("Repackaging %s as %s for the connected Evo OS\n", ve->name, g_evo_python_type == 18 ? "8mp2" : "8xpy2");
            tifiles_ve_free_data(ve->data);
            ve->data = converted;
            ve->size = converted_size;
            ve->type = (uint8_t)g_evo_python_type;
            ve->attr = ATTRB_ARCHIVED;
        }
    }
}

static FileContent* create_single_entry_content(const FileContent* source, VarEntry* source_entry) {
    if (!source || !source_entry) {
        return nullptr;
    }

    FileContent* single = tifiles_content_create_regular(source->model);
    if (!single) {
        return nullptr;
    }

    single->model = source->model;
    single->model_dst = source->model_dst;
    single->checksum = source->checksum;
    single->stored_checksum = source->stored_checksum;
    strncpy(single->default_folder, source->default_folder, sizeof(single->default_folder) - 1);
    single->default_folder[sizeof(single->default_folder) - 1] = '\0';
    strncpy(single->comment, source->comment, sizeof(single->comment) - 1);
    single->comment[sizeof(single->comment) - 1] = '\0';
    single->num_entries = 1;
    single->entries = tifiles_ve_create_array(1);
    if (!single->entries) {
        tifiles_content_delete_regular(single);
        return nullptr;
    }
    single->entries[0] = tifiles_ve_dup(source_entry);
    if (!single->entries[0]) {
        tifiles_content_delete_regular(single);
        return nullptr;
    }

    return single;
}

EMSCRIPTEN_KEEPALIVE
const char* file_get_entries_json(const char* filename) {
    static char* json_buf = nullptr;
    static size_t json_len = 0;

    if (!filename || !*filename) {
        return "[]";
    }
    const char* class_name = "unknown";
    GString* entries_json = g_string_new(nullptr);
    get_file_metadata_json(filename, &class_name, entries_json);

    GString* json = g_string_new(nullptr);
    g_string_append(json, "{\"class\":\"");
    json_append_escaped(json, class_name ? class_name : "unknown");
    g_string_append(json, "\",\"entries\":[");
    g_string_append(json, entries_json->str);
    g_string_append(json, "]}");
    g_string_free(entries_json, TRUE);

    if (json_len < json->len + 1) {
        char* new_buf = (char*)realloc(json_buf, json->len + 1);
        if (!new_buf) {
            g_string_free(json, TRUE);
            return "[]";
        }
        json_buf = new_buf;
        json_len = json->len + 1;
    }
    memcpy(json_buf, json->str, json->len + 1);
    g_string_free(json, TRUE);

    return json_buf;
}

EMSCRIPTEN_KEEPALIVE
const char* files_get_entries_json(const char* paths_blob) {
    static char* json_buf = nullptr;
    static size_t json_len = 0;
    gchar** paths = nullptr;
    bool first_file = true;

    GString* json = g_string_new(R"({"files":[)");

    if (!paths_blob || !*paths_blob) {
        g_string_append(json, "]}");
        goto finish;
    }

    paths = g_strsplit(paths_blob, "\n", -1);
    if (!paths) {
        g_string_append(json, "]}");
        goto finish;
    }

    for (gchar** it = paths; it && *it; ++it) {
        const char* filename = *it;
        if (!filename || !*filename) {
            continue;
        }

        char* base = g_path_get_basename(filename);
        if (!base || !*base) {
            g_free(base);
            continue;
        }

        const char* class_name = "unknown";
        GString* entries_json = g_string_new(nullptr);
        get_file_metadata_json(filename, &class_name, entries_json);

        if (!first_file) {
            g_string_append(json, ",");
        }
        g_string_append(json, "{\"name\":\"");
        json_append_escaped(json, base);
        g_string_append(json, "\",\"path\":\"");
        json_append_escaped(json, filename);
        g_string_append(json, "\",\"class\":\"");
        json_append_escaped(json, class_name ? class_name : "unknown");
        g_string_append(json, "\",\"entries\":[");
        g_string_append(json, entries_json->str);
        g_string_append(json, "]");
        g_string_append(json, "}");
        first_file = false;

        g_string_free(entries_json, TRUE);
        g_free(base);
    }

    g_strfreev(paths);
    paths = nullptr;
    g_string_append(json, "]}");

finish:
    if (paths) {
        g_strfreev(paths);
        paths = nullptr;
    }
    if (json_len < json->len + 1) {
        char* new_buf = (char*)realloc(json_buf, json->len + 1);
        if (!new_buf) {
            g_string_free(json, TRUE);
            return R"({"files":[]})";
        }
        json_buf = new_buf;
        json_len = json->len + 1;
    }
    memcpy(json_buf, json->str, json->len + 1);
    g_string_free(json, TRUE);
    return json_buf;
}

EMSCRIPTEN_KEEPALIVE
const char* bundle_extract_json(const char* filename, const char* out_dir) {
    static char* json_buf = nullptr;
    static size_t json_len = 0;
    archive* archive = nullptr;
    archive_entry* entry = nullptr;
    FILE* fp = nullptr;

    if (!out_dir || !*out_dir) {
        return "[]";
    }

    g_mkdir_with_parents(out_dir, 0755);

    GString* json = g_string_new(R"({"dir":")");
    json_append_escaped(json, out_dir);
    g_string_append(json, "\",\"files\":[");

    if (!filename || !*filename) {
        g_string_append(json, "]}");
        goto finish;
    }

    archive = archive_read_new();
    if (!archive) {
        g_string_append(json, "]}");
        goto finish;
    }
    archive_read_support_format_zip(archive);
    archive_read_support_filter_all(archive);

    if (archive_read_open_filename(archive, filename, 10240) != ARCHIVE_OK) {
        fp = fopen(filename, "rb");
        if (fp) {
            if (archive_read_open_FILE(archive, fp) != ARCHIVE_OK) {
                fclose(fp);
                fp = nullptr;
                g_string_append(json, "]}");
                goto finish;
            }
        } else {
            g_string_append(json, "]}");
            goto finish;
        }
    }

    {
        bool first = true;
        while (true) {
            int header_status = archive_read_next_header(archive, &entry);
            if (header_status == ARCHIVE_EOF) {
                break;
            }
            if (header_status != ARCHIVE_OK) {
                break;
            }
            const char* pathname = archive_entry_pathname(entry);
            if (!pathname || !*pathname) {
                archive_read_data_skip(archive);
                continue;
            }
            if (archive_entry_filetype(entry) == AE_IFDIR) {
                archive_read_data_skip(archive);
                continue;
            }
            char* base = g_path_get_basename(pathname);
            if (!base || !*base) {
                g_free(base);
                archive_read_data_skip(archive);
                continue;
            }
            if (g_ascii_strcasecmp(base, "METADATA") == 0 || g_ascii_strcasecmp(base, "_CHECKSUM") == 0) {
                g_free(base);
                archive_read_data_skip(archive);
                continue;
            }

            char* out_path = g_build_filename(out_dir, base, nullptr);
            if (g_file_test(out_path, G_FILE_TEST_EXISTS)) {
                const char* dot = strrchr(base, '.');
                char* stem = nullptr;
                const char* ext = "";
                if (dot && dot != base) {
                    stem = g_strndup(base, (gsize)(dot - base));
                    ext = dot;
                } else {
                    stem = g_strdup(base);
                }

                unsigned int suffix = 1;
                while (g_file_test(out_path, G_FILE_TEST_EXISTS)) {
                    g_free(out_path);
                    char* suffixed = g_strdup_printf("%s_%u%s", stem, suffix, ext);
                    out_path = g_build_filename(out_dir, suffixed, nullptr);
                    g_free(suffixed);
                    suffix++;
                }
                g_free(stem);
            }
            FILE* fp_out = fopen(out_path, "wb");
            if (!fp_out) {
                g_free(out_path);
                g_free(base);
                archive_read_data_skip(archive);
                continue;
            }
            int fd = fileno(fp_out);
            la_ssize_t bytes = archive_read_data_into_fd(archive, fd);
            fclose(fp_out);
            if (bytes < 0) {
                unlink(out_path);
                g_free(out_path);
                g_free(base);
                continue;
            }

            const char* class_name = "unknown";
            GString* entries_json = g_string_new(nullptr);
            get_file_metadata_json(out_path, &class_name, entries_json);
            char* out_base = g_path_get_basename(out_path);
            if (!first) {
                g_string_append(json, ",");
            }
            g_string_append(json, "{\"name\":\"");
            json_append_escaped(json, out_base ? out_base : base);
            g_string_append(json, "\",\"path\":\"");
            json_append_escaped(json, out_path);
            g_string_append(json, "\",\"class\":\"");
            json_append_escaped(json, class_name ? class_name : "unknown");
            g_string_append(json, "\",\"entries\":[");
            g_string_append(json, entries_json->str);
            g_string_append(json, "]");
            g_string_append(json, "}");
            first = false;

            g_string_free(entries_json, TRUE);
            g_free(out_base);
            g_free(out_path);
            g_free(base);
        }
    }

    g_string_append(json, "]}");

finish:
    if (archive) {
        archive_read_close(archive);
        archive_read_free(archive);
    }
    if (fp) {
        fclose(fp);
    }

    if (json_len < json->len + 1) {
        char* new_buf = (char*)realloc(json_buf, json->len + 1);
        if (!new_buf) {
            g_string_free(json, TRUE);
            return "[]";
        }
        json_buf = new_buf;
        json_len = json->len + 1;
    }
    memcpy(json_buf, json->str, json->len + 1);
    g_string_free(json, TRUE);
    return json_buf;
}

static CalcMode var_send_mode(int defer_eot) {
    // TI-82/85 keep receiving until the caller explicitly ends the batch.
    return !defer_eot && (g_calc_model == CALC_TI82 || g_calc_model == CALC_TI85)
        ? MODE_SEND_LAST_VAR : MODE_NORMAL;
}

EMSCRIPTEN_KEEPALIVE
int finish_var_send(CableHandle* cable_handle) {
    if (g_calc_model != CALC_TI82 && g_calc_model != CALC_TI85) {
        return 0;
    }
    if (!g_calc_handle || !g_calc_attached || cable_handle != g_cable_handle) {
        return ERR_WEB_INVALID_ARGUMENT;
    }

    // An empty batch sends only EOT and waits for its ACK, without another VAR.
    FileContent content{};
    content.model = content.model_dst = g_calc_model;
    return ticalcs_calc_send_var_ns(g_calc_handle, MODE_SEND_LAST_VAR, &content);
}

static constexpr uint16_t EVO_RESULT_BUSY = 0x425a; // BZ
static constexpr uint16_t EVO_RESULT_DEFRAG = 0x4452; // DR

static bool evo_result_is(int result, uint16_t raw)
{
    return result == TICALCS_ERR_EVO && get_raw_protocol_code(result) == raw;
}

static int wait_after_defrag(gint64 deadline)
{
    g_calc_ready = 0;
    struct RestoreState {
        unsigned int timeout = ticables_get_timeout(g_calc_handle->cable);
        std::string label = g_update.text;
        ~RestoreState() {
            ticables_options_set_timeout(g_calc_handle->cable, timeout);
            snprintf(g_update.text, sizeof(g_update.text), "%s", label.c_str());
            update_progress_tick();
        }
    } restore;
    // Probe with a short packet timeout while GC owns the link. The caller's
    // transfer timeout is restored before resending the rejected variable.
    ticables_options_set_timeout(g_calc_handle->cable, 10);
    snprintf(g_update.text, sizeof(g_update.text), "Waiting for garbage collection...");
    while (g_get_monotonic_time() < deadline) {
        if (g_update.cancel) return TICALCS_ERR_ABORT;
        update_progress_tick();
        emscripten_sleep(2000);
        if (g_update.cancel) return TICALCS_ERR_ABORT;
        if (g_get_monotonic_time() >= deadline) break;
        const int result = ticalcs_calc_isready(g_calc_handle);
        if (g_update.cancel) return TICALCS_ERR_ABORT;
        if (!result) {
            if (g_get_monotonic_time() >= deadline) break;
            g_calc_ready = 1;
            return 0;
        }
        if (result != TICALCS_ERR_BUSY && result != TICALCS_ERR_NOT_READY
            && result != TICABLES_ERR_READ_TIMEOUT && !evo_result_is(result, EVO_RESULT_BUSY)
            && !evo_result_is(result, EVO_RESULT_DEFRAG)) {
            return result;
        }
    }
    return TICABLES_ERR_READ_TIMEOUT;
}

static int send_vars_with_gc_retry(CalcMode mode, FileContent* content)
{
    if (g_calc_model == CALC_TI82 || g_calc_model == CALC_TI85) {
        struct {
            ticalcs_event_hook_type hook;
            void* user;
            bool waiting_for_var_ack;
        } link{ticalcs_calc_get_event_hook(g_calc_handle),
               ticalcs_calc_get_event_user_pointer(g_calc_handle), false};
        ticalcs_calc_set_event_user_pointer(g_calc_handle, &link);
        ticalcs_calc_set_event_hook(g_calc_handle,
            [](CalcHandle* handle, uint32_t count, const CalcEventData* event, void* user) {
                auto& state = *static_cast<decltype(link)*>(user);
                if (event->type == CALC_EVENT_TYPE_AFTER_SEND_DBUS_PKT
                    && event->data.dbus_pkt.cmd == 0x06 /* VAR */) {
                    state.waiting_for_var_ack = event->retval == 0;
                }
                if (event->type == CALC_EVENT_TYPE_AFTER_RECV_DBUS_PKT_HEADER) {
                    // After VAR is acknowledged the calculator can prompt about
                    // overwriting this variable before returning CTS or SKP.
                    if (state.waiting_for_var_ack) {
                        const bool waiting = event->retval == 0 && event->data.dbus_pkt.cmd == 0x56 /* ACK */;
                        EM_ASM({ Module.__manualLinkWaiting = !!$0; }, (int)waiting);
                    } else if (event->retval != TICABLES_ERR_READ_TIMEOUT || event->data.dbus_pkt.id != 0) {
                        // Buffered replies may not trigger a fresh USB read.
                        // Empty serial timeouts allow the user more time to answer.
                        EM_ASM({ Module.__manualLinkWaiting = false; });
                    }
                    state.waiting_for_var_ack = false;
                }
                return state.hook ? state.hook(handle, count, event, state.user) : event->retval;
            });
        const int result = ticalcs_calc_send_var_ns(g_calc_handle, mode, content);
        EM_ASM({ Module.__manualLinkWaiting = false; });
        ticalcs_calc_set_event_hook(g_calc_handle, link.hook);
        ticalcs_calc_set_event_user_pointer(g_calc_handle, link.user);
        return result;
    }
    if (!ticonv_model_is_tievo(g_calc_model)) {
        return ticalcs_calc_send_var(g_calc_handle, mode, content);
    }
    for (unsigned int i = 0; i < content->num_entries; i++) {
        // Keep completed entries out of retries, including whole group files.
        FileContent single = *content;
        single.num_entries = 1;
        single.entries = &content->entries[i];
        gint64 deadline = 0;
        unsigned int defrag_replies = 0;
        for (;;) {
            const int result = ticalcs_calc_send_var(g_calc_handle, mode, &single);
            if (!result) break;
            if (evo_result_is(result, EVO_RESULT_DEFRAG)) {
                g_calc_ready = 0;
                if (++defrag_replies > 2) return result;
                if (defrag_replies == 1) {
                    deadline = g_get_monotonic_time() + 180 * G_TIME_SPAN_SECOND;
                }
                printf("Calculator initiated defragmentation; waiting before resending %s\n", single.entries[0]->name);
            } else if (!defrag_replies || !evo_result_is(result, EVO_RESULT_BUSY)) {
                return result;
            }
            // The system-attributes probe can succeed while the upload still
            // returns BZ. Keep polling and retrying within the same deadline.
            const int ready = wait_after_defrag(deadline);
            if (ready) return ready;
        }
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE
int send_file_custom(CableHandle* cable_handle, const char* filename, const char* folder, int location, int defer_eot) {
    if (!filename || !*filename) {
        printf("ERROR: No filename provided\n");
        return ERR_WEB_INVALID_ARGUMENT;
    }

    printf("=== Sending File: %s ===\n", filename);
    if (!tifiles_file_is_ti(filename)) {
        printf("ERROR: Not a recognized TI file\n");
        return ERR_WEB_NOT_TI_FILE;
    }

    int result = 0;
    const FileClass fclass = tifiles_file_get_class(filename);
    int ready_result = 0;

    if (tifiles_file_is_os(filename)) {
        // OS receive/boot mode does not support the standard ready check.
        ready_result = ensure_calc_handle_attached(cable_handle);
    } else {
        ready_result = ensure_calc_ready(cable_handle, 0);
    }
    if (ready_result != 0) {
        return ready_result;
    }

    if (tifiles_file_is_os(filename)) {
        result = ticalcs_calc_send_os2(g_calc_handle, filename);
    } else if (tifiles_file_is_app(filename)) {
        result = ticalcs_calc_send_app2(g_calc_handle, filename);
    } else if (tifiles_file_is_tigroup(filename)) {
        result = ticalcs_calc_send_tigroup2(g_calc_handle, filename, (TigMode)(TIG_ALL | TIG_BACKUP));
    } else if (fclass == TIFILE_BACKUP) {
        // TI-82/85/86 ACK the backup VAR, then wait for Continue on the
        // calculator. Only that confirmation read may exceed the packet
        // deadline. JS restores the deadline as soon as reply bytes arrive.
        const bool manual = g_calc_handle->model == CALC_TI82
            || g_calc_handle->model == CALC_TI85 || g_calc_handle->model == CALC_TI86;
        struct RestoreState {
            bool initial_ack_seen = false;
            ticalcs_event_hook_type previous_hook;
            void* previous_user;
        } restore_state{false, ticalcs_calc_get_event_hook(g_calc_handle),
            ticalcs_calc_get_event_user_pointer(g_calc_handle)};
        if (manual) {
            ticalcs_calc_set_event_user_pointer(g_calc_handle, &restore_state);
            ticalcs_calc_set_event_hook(g_calc_handle,
                [](CalcHandle* handle, uint32_t count, const CalcEventData* event, void* user) {
                    auto* state = static_cast<RestoreState*>(user);
                    if (state->initial_ack_seen
                        && event->type == CALC_EVENT_TYPE_AFTER_RECV_DBUS_PKT_HEADER) {
                        // CTS can already be in libticables' buffered USB read,
                        // so clear the wait even without another JS transferIn.
                        EM_ASM({ Module.__manualBackupWaiting = false; });
                    }
                    if (!state->initial_ack_seen && event->retval == 0
                        && event->type == CALC_EVENT_TYPE_AFTER_RECV_DBUS_PKT_HEADER
                        && event->data.dbus_pkt.cmd == 0x56 /* ACK */) {
                        state->initial_ack_seen = true;
                        EM_ASM({ Module.__manualBackupWaiting = true; });
                    }
                    return state->previous_hook
                        ? state->previous_hook(handle, count, event, state->previous_user) : event->retval;
                });
        }
        result = ticalcs_calc_send_backup2(g_calc_handle, filename);
        if (manual) {
            EM_ASM({ Module.__manualBackupWaiting = false; });
            ticalcs_calc_set_event_hook(g_calc_handle, restore_state.previous_hook);
            ticalcs_calc_set_event_user_pointer(g_calc_handle, restore_state.previous_user);
        }
    } else {
        FileContent* content = tifiles_content_create_regular(g_calc_model);
        if (!content) {
            return ERR_WEB_OUT_OF_MEMORY;
        }
        result = tifiles_file_read_regular(filename, content);
        if (result != 0) {
            return result;
        }

        for (unsigned int i = 0; i < content->num_entries; i++) {
            VarEntry* ve = content->entries[i];
            if (!ve) {
                continue;
            }
            apply_var_entry_overrides(ve, folder, location);
        }

        result = send_vars_with_gc_retry(var_send_mode(defer_eot), content);
        tifiles_content_delete_regular(content);
    }

    printf("Send result: %d\n", result);
    return result;
}

EMSCRIPTEN_KEEPALIVE
int send_file_entry_custom(CableHandle* cable_handle, const char* filename, int entry_index, int container_kind, const char* folder, int location, int defer_eot) {
    if (!filename || !*filename) {
        printf("ERROR: No filename provided\n");
        return ERR_WEB_INVALID_ARGUMENT;
    }
    if (entry_index < 0) {
        printf("ERROR: Invalid entry index %d\n", entry_index);
        return ERR_WEB_INVALID_ENTRY_INDEX;
    }

    printf("=== Sending File Entry: %s [index=%d kind=%d] ===\n", filename, entry_index, container_kind);
    if (!tifiles_file_is_ti(filename)) {
        printf("ERROR: Not a recognized TI file\n");
        return ERR_WEB_NOT_TI_FILE;
    }

    int result = 0;
    const FileClass fclass = tifiles_file_get_class(filename);
    if (fclass == TIFILE_FLASH || fclass == TIFILE_APP || fclass == TIFILE_OS) {
        CalcModel parse_model = tifiles_file_get_model(filename);
        if (parse_model == CALC_NONE) {
            parse_model = g_calc_model;
        }
        FlashContent* content = tifiles_content_create_flash(parse_model);
        if (!content) {
            return ERR_WEB_OUT_OF_MEMORY;
        }
        result = tifiles_file_read_flash(filename, content);
        if (result != 0) {
            // tifiles_file_read_flash owns and frees content on failure.
            return result;
        }
        FlashContent* member = content;
        for (int i = 0; member && i < entry_index; i++) {
            member = member->next;
        }
        if (!member) {
            tifiles_content_delete_flash(content);
            return ERR_WEB_INVALID_ENTRY_INDEX;
        }

        const FileClass member_class = get_flash_content_class(member, fclass);
        const int ready_result = member_class == TIFILE_OS
            ? ensure_calc_handle_attached(cable_handle)
            : ensure_calc_ready(cable_handle, 0);
        if (ready_result != 0) {
            tifiles_content_delete_flash(content);
            return ready_result;
        }

        // The selected row represents one TIFL member. Do not let a backend
        // which walks FlashContent::next send the remaining container members.
        FlashContent* next = member->next;
        member->next = nullptr;
        result = member_class == TIFILE_OS
            ? ticalcs_calc_send_os(g_calc_handle, member)
            : ticalcs_calc_send_app(g_calc_handle, member);
        member->next = next;
        tifiles_content_delete_flash(content);
    } else {
        const int ready_result = ensure_calc_ready(cable_handle, 0);
        if (ready_result != 0) {
            return ready_result;
        }
    }

    if (fclass == TIFILE_TIGROUP) {
        TigContent* content = tifiles_content_create_tigroup(g_calc_model, 0);
        if (!content) {
            return ERR_WEB_OUT_OF_MEMORY;
        }
        result = tifiles_file_read_tigroup(filename, content);
        if (result != 0) {
            tifiles_content_delete_tigroup(content);
            return result;
        }

        if (container_kind == 2) {
            if ((unsigned int)entry_index >= content->n_apps || !content->app_entries[entry_index] || !content->app_entries[entry_index]->content.flash) {
                tifiles_content_delete_tigroup(content);
                return ERR_WEB_INVALID_ENTRY_INDEX;
            }
            result = ticalcs_calc_send_app(g_calc_handle, content->app_entries[entry_index]->content.flash);
        } else {
            if ((unsigned int)entry_index >= content->n_vars || !content->var_entries[entry_index] || !content->var_entries[entry_index]->content.regular) {
                tifiles_content_delete_tigroup(content);
                return ERR_WEB_INVALID_ENTRY_INDEX;
            }
            FileContent* regular = content->var_entries[entry_index]->content.regular;
            if (!regular || regular->num_entries == 0 || !regular->entries[0]) {
                tifiles_content_delete_tigroup(content);
                return ERR_WEB_INVALID_ENTRY_INDEX;
            }
            FileContent* single = create_single_entry_content(regular, regular->entries[0]);
            if (!single) {
                tifiles_content_delete_tigroup(content);
                return ERR_WEB_OUT_OF_MEMORY;
            }
            apply_var_entry_overrides(single->entries[0], folder, location);
            result = send_vars_with_gc_retry(var_send_mode(defer_eot), single);
            tifiles_content_delete_regular(single);
        }

        tifiles_content_delete_tigroup(content);
    } else if (fclass != TIFILE_FLASH && fclass != TIFILE_APP && fclass != TIFILE_OS) {
        FileContent* content = tifiles_content_create_regular(g_calc_model);
        if (!content) {
            return ERR_WEB_OUT_OF_MEMORY;
        }
        result = tifiles_file_read_regular(filename, content);
        if (result != 0) {
            return result;
        }
        if ((unsigned int)entry_index >= content->num_entries || !content->entries[entry_index]) {
            tifiles_content_delete_regular(content);
            return ERR_WEB_INVALID_ENTRY_INDEX;
        }

        FileContent* single = create_single_entry_content(content, content->entries[entry_index]);
        if (!single) {
            tifiles_content_delete_regular(content);
            return ERR_WEB_OUT_OF_MEMORY;
        }

        apply_var_entry_overrides(single->entries[0], folder, location);
        result = send_vars_with_gc_retry(var_send_mode(defer_eot), single);
        tifiles_content_delete_regular(single);
        tifiles_content_delete_regular(content);
    }

    printf("Send entry result: %d\n", result);
    return result;
}

} // extern "C"

int main() {
    //g_setenv("G_MESSAGES_DEBUG", "all", TRUE);
    return 0;
}

#endif // WEBTILP_BACKUP_VAT_TEST
