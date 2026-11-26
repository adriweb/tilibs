#include "ti_operations.h"
#include "ti_session.h"
#include "ti_file_catalog.h"
#include "ti_backup_vat.h"
#include <cstdio>
#include <emscripten.h>
#include <cstring>
#include <string>
#include <vector>
#include <unistd.h>
#include <glib.h>
#include <ticonv.h>
#include <nsp_cmd.h>

namespace ti {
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

static int tilp_calc_check_version(const char *ti9x_ver)
{
    if (tifiles_is_flash(current_model()) && ticonv_model_is_ti68k(current_model()))
    {
        CalcInfos infos;
        usleep(100000);
        if (ticalcs_calc_get_version(calculator(), &infos) != 0)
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

const char* get_backup_ext(void) {
    if (!calculator()) {
        return nullptr;
    }
    // Match the native-backup / grouped-variables choice in recv_backup2.
    return (ticalcs_calc_features(calculator()) & FTS_BACKUP)
        ? tifiles_fext_of_backup(calculator()->model)
        : tifiles_fext_of_group(calculator()->model);
}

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

uint16_t get_raw_protocol_code(int number) {
    uint16_t raw = 0;
    if (ticalcs_error_get_raw_protocol_code(number, &raw) != 0) {
        return 0;
    }
    return raw;
}

int calc_screenshot(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }

    printf("=== Testing Calculator Screenshot ===\n");
    // Like TiLP's screen_capture(), only Nspire screenshots require a
    // readiness check; other models may capture screens while reporting busy.
    int ready_result = ensure_calc_handle_attached(cable_handle);
    if (ready_result == 0 && ticonv_model_is_tinspire(current_model())) {
        ready_result = ensure_calc_ready(cable_handle, 0);
    }
    if (ready_result != 0) {
        return ready_result;
    }

    CalcScreenCoord sc = { SCREEN_FULL, 0, 0, 0, 0, CALC_PIXFMT_MONO };
    uint8_t* bitmap = nullptr;

    printf("Receiving screenshot from calculator...\n");
    const int result = ticalcs_calc_recv_screen_rgb888(calculator(), &sc, &bitmap);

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

static NspPresenterFrame nspire_live_frame;

int nspire_live_screen_start(CableHandle* cable_handle) {
    int ret = ensure_calc_handle_attached(cable_handle);
    if (ret == 0 && !ticonv_model_is_tinspire(current_model())) {
        return TICALCS_ERR_UNSUPPORTED;
    }
    if (ret == 0) ret = ensure_calc_ready(cable_handle, 0);
    return ret ? ret : nsp_presenter_start(calculator(), &nspire_live_frame);
}

int nspire_live_screen_next(CableHandle* cable_handle) {
    if (!is_attached_owned_cable(cable_handle)) {
        return TICALCS_ERR_NOT_READY;
    }
    return nsp_presenter_next(calculator(), &nspire_live_frame);
}

const uint8_t* nspire_live_screen_bitmap() {
    return nspire_live_frame.changed ? nspire_live_frame.bitmap : nullptr;
}

int nspire_live_screen_stop(CableHandle* cable_handle) {
    if (is_attached_owned_cable(cable_handle)) {
        return nsp_presenter_stop(calculator());
    }
    return 0;
}

uint32_t calc_features(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return 0;
    }
    const int attach_result = ensure_calc_handle_attached(cable_handle);
    if (attach_result != 0) {
        return 0;
    }
    return (uint32_t)ticalcs_calc_features(calculator());
}

int calc_send_key(CableHandle* cable_handle, uint32_t key) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }
    return ticalcs_calc_send_key(calculator(), key);
}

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

    const int result = ticalcs_calc_get_clock(calculator(), &clock);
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

    return ticalcs_calc_set_clock(calculator(), &clock);
}

int calc_sync_clock(CableHandle* cable_handle, int offset_minutes) {
    if (!cable_handle || offset_minutes < -120 || offset_minutes > 120) {
        return ERR_WEB_INVALID_ARGUMENT;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result) return ready_result;
    if (tilp_calc_check_version("2.06") < 0) return -1;
    return ticalcs_calc_sync_clock(calculator(), offset_minutes * 60);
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
            write_var_entry_json(fp, event->data.dirlist_entry, "var", current_model());
            const bool written = !ferror(fp);
            if (fclose(fp) == 0 && written) {
                nspire_dirlist_update_js(json, nullptr);
            }
            free(json);
        }
    }
}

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
    } event_state{ticalcs_calc_get_event_hook(calculator()),
        ticalcs_calc_get_event_user_pointer(calculator())};
    const bool stream_nspire = stream_entries && ticonv_model_is_tinspire(current_model());
    if (stream_nspire) {
        ticalcs_calc_set_event_user_pointer(calculator(), &event_state);
        ticalcs_calc_set_event_hook(calculator(),
            [](CalcHandle* handle, uint32_t count, const CalcEventData* event, void* user) {
                publish_nspire_dirlist_event(event);
                auto* state = static_cast<DirlistEventState*>(user);
                return state->previous_hook
                    ? state->previous_hook(handle, count, event, state->previous_user) : event->retval;
            });
    }
    GNode* vars = nullptr;
    GNode* apps = nullptr;
    const int result = ticalcs_calc_get_dirlist(calculator(), &vars, &apps);
    if (stream_nspire) {
        ticalcs_calc_set_event_hook(calculator(), event_state.previous_hook);
        ticalcs_calc_set_event_user_pointer(calculator(), event_state.previous_user);
    }
    if (result != 0) {
        ticalcs_dirlist_destroy(&vars);
        ticalcs_dirlist_destroy(&apps);
        return result;
    }

    int mem_ok = 0;
    uint32_t ram_free = 0, flash_free = 0;
    if(ticalcs_calc_features(calculator()) & FTS_MEMFREE) {
        usleep(150000);
        mem_ok = (ticalcs_calc_get_memfree(calculator(), &ram_free, &flash_free) == 0);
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
    write_dirlist_json(fp, vars, "var", &first, current_model());
    fprintf(fp, "],\"apps\":[");
    first = 1;
    write_dirlist_json(fp, apps, "app", &first, current_model());
    fprintf(fp, "]}");
    fclose(fp);

    ticalcs_dirlist_destroy(&vars);
    ticalcs_dirlist_destroy(&apps);

    return 0;
}

int calc_backup_dirlist_json(const char* backup_path, const char* output_path) {
    if (!backup_path || !output_path || !*output_path) return -1;
    const int model = current_model() == CALC_TI82 ? 82 : current_model() == CALC_TI85 ? 85 : 0;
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
        write_var_entry_json(fp, &ve, "backup-var", current_model());
    }
    fprintf(fp, "],\"apps\":[]}");
    const bool failed = ferror(fp) != 0;
    const int close_result = fclose(fp);
    return failed || close_result != 0 ? -5 : 0;
}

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
    const bool manual = calculator()->model == CALC_TI82
        || calculator()->model == CALC_TI85 || calculator()->model == CALC_TI86;
    struct ReceiveState {
        bool started = false;
        ticalcs_event_hook_type previous_hook;
        void* previous_user;
    } receive_state{false, ticalcs_calc_get_event_hook(calculator()),
        ticalcs_calc_get_event_user_pointer(calculator())};
    if (manual) {
        // Only the first SilverLink read may wait for a human. Its JS transport
        // restores the packet deadline as soon as any bytes arrive.
        EM_ASM({ Module.__manualBackupWaiting = true; });
        ticalcs_calc_set_event_user_pointer(calculator(), &receive_state);
        ticalcs_calc_set_event_hook(calculator(),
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
        result = ticalcs_calc_recv_backup2(calculator(), path);
        if (!manual || receive_state.started || result != TICABLES_ERR_READ_TIMEOUT) break;
        if (transfer_progress().cancel) { result = TICALCS_ERR_ABORT; break; }
        update_progress_tick();
        emscripten_sleep(100);
    } while (true);
    if (manual) {
        EM_ASM({ Module.__manualBackupWaiting = false; });
        ticalcs_calc_set_event_hook(calculator(), receive_state.previous_hook);
        ticalcs_calc_set_event_user_pointer(calculator(), receive_state.previous_user);
    }
    if (result == 0) {
        write_last_path(path);
    }
    return result;
}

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

    const int result = ticalcs_calc_recv_tigroup2(calculator(), path, (TigMode)mode);
    if (result == 0) {
        write_last_path(path);
    }
    return result;
}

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

    const int result = ticalcs_calc_recv_os2(calculator(), path);
    if (result == 0) {
        write_last_path(path);
    }
    return result;
}

int calc_dump_rom_1(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    return ticalcs_calc_dump_rom_1(calculator());
}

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

    const int result = ticalcs_calc_dump_rom_2(calculator(), (CalcDumpSize)size, path);
    if (result == 0) {
        write_last_path(path);
    }
    return result;
}

int calc_leave_exam_mode(CableHandle* cable_handle) {
    if (!cable_handle) {
        printf("ERROR: NULL cable handle provided\n");
        return -1;
    }
    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) {
        return ready_result;
    }

    if (model_supports_rclwindw_leave_exam(current_model())) {
        VarRequest vr{};
        VarEntry ve{};

        strncpy(vr.name, "RclWindw", sizeof(vr.name));
        vr.type = rclwindw_type_for_model(current_model());
        strncpy(ve.name, vr.name, sizeof(ve.name));
        ve.type = vr.type;

        char* base = tifiles_build_filename(current_model(), &ve);
        if (!base) {
            return 512; // ERR_MALLOC
        }
        char* path = g_build_filename("/tmp", base, nullptr);
        tifiles_filename_free(base);
        if (!path) {
            return 512; // ERR_MALLOC
        }

        int ret = ticalcs_calc_recv_var2(calculator(), MODE_NORMAL, path, &vr);
        if (!ret) {
            ret = ticalcs_calc_send_var2(calculator(), MODE_NORMAL, path);
        }
        remove(path);
        g_free(path);
        return ret;
    }
    if (ticonv_model_is_tinspire(current_model())) {
        int ret = 0;
        if (!ret) {
            // Leave PTT packet
            const uint8_t data[9] = { 0x00, 0x00, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00 };
            ret = nsp_cmd_s_generic_data(calculator(), sizeof(data) / sizeof(data[0]), data, NSP_SID_REMOTE_MGMT, 0x00);
            if (!ret || ret == 266 /*ERR_INVALID_PACKET*/) {
                ret = nsp_cmd_r_generic_data(calculator(), nullptr, nullptr);
            }
        }
        if (!ret) {
            // Reset packet
            const uint8_t data[9] = { 0x00, 0x00, 0x06, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00 };
            ret = nsp_cmd_s_generic_data(calculator(), sizeof(data) / sizeof(data[0]), data, NSP_SID_REMOTE_MGMT, 0x00);
            if (!ret || ret == 266 /*ERR_INVALID_PACKET*/) {
                (void)nsp_cmd_r_generic_data(calculator(), nullptr, nullptr);
            }
        }
        return ret;
    }

    printf("ERROR: Leave exam mode is only supported on TI-Nspire, CE or Evo models\n");
    return -2;
}

int calc_leave_exam_mode_supported(void) {
    if (ticonv_model_is_tinspire(current_model())) {
        return 1;
    }
    return model_supports_rclwindw_leave_exam(current_model()) ? 1 : 0;
}

int string_to_calc_model(const char* value) {
    if (!value || !*value) {
        return -1;
    }
    return ticonv_string_to_model(value);
}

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
    char* ti = ticonv_charset_utf16_to_ti(current_model(), utf16);
    ticonv_utf16_free(utf16);
    if (!ti) return false;
    // Do not silently rename to '?' when the model cannot encode a character.
    unsigned short* check_utf16 = ticonv_charset_ti_to_utf16(current_model(), ti);
    char* check_utf8 = check_utf16 ? ticonv_utf16_to_utf8(check_utf16) : nullptr;
    ticonv_utf16_free(check_utf16);
    const bool representable = check_utf8 && strcmp(utf8, check_utf8) == 0;
    ticonv_utf8_free(check_utf8);
    if (!representable) {
        ticonv_ti_free(ti);
        return false;
    }
    const bool tokenized = current_model() == CALC_TI73 || current_model() == CALC_TI82
        || current_model() == CALC_TI83 || current_model() == CALC_TI83P
        || current_model() == CALC_TI84P || current_model() == CALC_TI84PC;
    char* name = variable && tokenized ? ticonv_varname_tokenize(current_model(), ti, type) : g_strdup(ti);
    ticonv_ti_free(ti);
    if (!name) return false;
    const size_t length = strlen(name);
    const bool valid = length < capacity && (!*utf8 || length != 0);
    if (valid) memcpy(dst, name, length);
    ticonv_varname_free(name);
    return valid;
}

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
    const int result = nsp_get_folder_dirlist(calculator(), path, &vars);
    if (result) return result;

    FILE* fp = fopen("/dirlist.json", "wb");
    if (!fp) {
        ticalcs_dirlist_destroy(&vars);
        return -2;
    }
    int first = 1;
    fputs("{\"vars\":[", fp);
    write_dirlist_json(fp, vars, "var", &first, current_model());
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
    if (tifiles_calc_is_tinspire(current_model()) && type == NSP_TNS && name_hex) {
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

int calc_recv_var_ns(CableHandle* cable_handle, const char* out_dir) {
    if (!cable_handle || !out_dir || !*out_dir) return ERR_WEB_INVALID_ARGUMENT;

    const int ready_result = ensure_calc_ready(cable_handle, 0);
    if (ready_result != 0) return ready_result;
    if (current_model() != CALC_TI82 && current_model() != CALC_TI85) return ERR_WEB_INVALID_ARGUMENT;

    FileContent* content = tifiles_content_create_regular(current_model());
    if (!content) return ERR_WEB_OUT_OF_MEMORY;

    VarEntry* single = nullptr;
    // SilverLink's first USB read can wait while the user selects variables.
    // The browser restores the ordinary packet deadline once bytes arrive.
    EM_ASM({ Module.__manualLinkWaiting = true; });
    int result = ticalcs_calc_recv_var_ns(calculator(), MODE_NORMAL, content, &single);
    EM_ASM({ Module.__manualLinkWaiting = false; });
    if (result == 0) {
        char* base = single ? tifiles_build_filename(current_model(), single)
            : g_strdup_printf("variables.%s", tifiles_fext_of_group(current_model()));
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

static int receive_entry(const VarEntry& request, const char* directory, bool application) {
    VarEntry mutable_request = request;
    char* base = tifiles_build_filename(current_model(), &mutable_request);
    if (!base) return -3;
    const size_t length = strlen(directory) + strlen(base) + 2;
    char* path = static_cast<char*>(malloc(length));
    if (!path) {
        g_free(base);
        return -4;
    }
    snprintf(path, length, "%s/%s", directory, base);
    g_free(base);
    const int result = application
        ? ticalcs_calc_recv_app2(calculator(), path, &mutable_request)
        : ticalcs_calc_recv_var2(calculator(), MODE_NORMAL, path, &mutable_request);
    if (!result) write_last_path(path);
    free(path);
    return result;
}

int calc_recv_var(CableHandle* cable_handle, const char* folder, const char* name, uint8_t type, const char* out_dir,
                  const char* folder_hex, const char* name_hex) {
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

    return receive_entry(req, dir, false);
}

int calc_recv_app(CableHandle* cable_handle, const char* name, uint8_t type, const char* out_dir,
                  const char* name_hex) {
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

    return receive_entry(req, dir, true);
}

int calc_del_var(CableHandle* cable_handle, const char* folder, const char* name, uint8_t type,
                 const char* folder_hex, const char* name_hex) {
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

    return ticalcs_calc_del_var(calculator(), &req);
}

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

    return ticalcs_calc_new_fld(calculator(), &req);
}

int calc_del_folder(CableHandle* cable_handle, const char* folder_path, const char* folder_hex) {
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

    return ticalcs_calc_del_fld(calculator(), &req);
}

int calc_rename_var(CableHandle* cable_handle,
                    const char* old_folder,
                    const char* old_name,
                    uint8_t old_type,
                    const char* new_folder,
                    const char* new_name,
                    uint8_t new_type,
                    const char* old_folder_hex,
                    const char* old_name_hex) {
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
    return ticalcs_calc_rename_var(calculator(), &old_req, &new_req);
}

int calc_change_attr(CableHandle* cable_handle, const char* folder, const char* name, uint8_t type, int attr,
                     const char* folder_hex, const char* name_hex) {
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

    return ticalcs_calc_change_attr(calculator(), &req, (FileAttr)attr);
}
} // namespace ti
