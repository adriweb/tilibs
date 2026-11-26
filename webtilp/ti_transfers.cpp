#include "ti_transfers.h"
#include "ti_file_io.h"
#include "ti_file_catalog.h"
#include "ti_session.h"
#include "ti_operations.h"
#include <emscripten.h>
#include <cstring>
#include <string>
#include <cstdio>
#include <glib.h>
#include <ticonv.h>

namespace ti {
static void apply_var_entry_overrides(VarEntry* ve, const char* folder, int location) {
    if (!ve) {
        return;
    }

    if (folder && *folder) {
        char* raw_folder = ticonv_varname_tokenize(current_model(), folder, ve->type);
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
    if (ticonv_model_is_tievo(current_model()) && evo_python_type()
        && ve->type != evo_python_type() && tifiles_evo_is_python_module(ve->data, ve->size)) {
        uint8_t* converted = nullptr;
        uint32_t converted_size = 0;
        if (!tifiles_evo_repack_python_module(ve->data, ve->size, &converted, &converted_size)) {
            printf("Repackaging %s as %s for the connected Evo OS\n", ve->name, evo_python_type() == 18 ? "8mp2" : "8xpy2");
            tifiles_ve_free_data(ve->data);
            ve->data = converted;
            ve->size = converted_size;
            ve->type = (uint8_t)evo_python_type();
            ve->attr = ATTRB_ARCHIVED;
        }
    }
}

static RegularContent create_single_entry_content(const FileContent* source, VarEntry* source_entry) {
    if (!source || !source_entry) {
        return {};
    }

    RegularContent single(tifiles_content_create_regular(source->model));
    if (!single) {
        return {};
    }

    single->model = source->model;
    single->model_dst = source->model_dst;
    single->checksum = source->checksum;
    single->stored_checksum = source->stored_checksum;
    strncpy(single->default_folder, source->default_folder, sizeof(single->default_folder) - 1);
    single->default_folder[sizeof(single->default_folder) - 1] = '\0';
    strncpy(single->comment, source->comment, sizeof(single->comment) - 1);
    single->comment[sizeof(single->comment) - 1] = '\0';
    single->entries = tifiles_ve_create_array(1);
    if (!single->entries) {
        return {};
    }
    single->entries[0] = tifiles_ve_dup(source_entry);
    if (!single->entries[0]) {
        return {};
    }
    single->num_entries = 1;

    return single;
}

static CalcMode var_send_mode(int defer_eot) {
    // TI-82/85 keep receiving until the caller explicitly ends the batch.
    return !defer_eot && (current_model() == CALC_TI82 || current_model() == CALC_TI85)
        ? MODE_SEND_LAST_VAR : MODE_NORMAL;
}


static constexpr uint16_t EVO_RESULT_BUSY = 0x425a; // BZ
static constexpr uint16_t EVO_RESULT_DEFRAG = 0x4452; // DR

static bool evo_result_is(int result, uint16_t raw)
{
    return result == TICALCS_ERR_EVO && get_raw_protocol_code(result) == raw;
}

int wait_after_defrag(gint64 deadline)
{
    set_calculator_ready(false);
    struct RestoreState {
        unsigned int timeout = ticables_get_timeout(calculator()->cable);
        std::string label = transfer_progress().text;
        ~RestoreState() {
            ticables_options_set_timeout(calculator()->cable, timeout);
            snprintf(transfer_progress().text, sizeof(transfer_progress().text), "%s", label.c_str());
            update_progress_tick();
        }
    } restore;
    // Probe with a short packet timeout while GC owns the link. The caller's
    // transfer timeout is restored before resending the rejected variable.
    ticables_options_set_timeout(calculator()->cable, 10);
    snprintf(transfer_progress().text, sizeof(transfer_progress().text), "Waiting for garbage collection...");
    while (g_get_monotonic_time() < deadline) {
        if (transfer_progress().cancel) return TICALCS_ERR_ABORT;
        update_progress_tick();
        emscripten_sleep(2000);
        if (transfer_progress().cancel) return TICALCS_ERR_ABORT;
        if (g_get_monotonic_time() >= deadline) break;
        const int result = ticalcs_calc_isready(calculator());
        if (transfer_progress().cancel) return TICALCS_ERR_ABORT;
        if (!result) {
            if (g_get_monotonic_time() >= deadline) break;
            set_calculator_ready(true);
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
    if (current_model() == CALC_TI82 || current_model() == CALC_TI85) {
        struct {
            ticalcs_event_hook_type hook;
            void* user;
            bool waiting_for_var_ack;
        } link{ticalcs_calc_get_event_hook(calculator()),
               ticalcs_calc_get_event_user_pointer(calculator()), false};
        ticalcs_calc_set_event_user_pointer(calculator(), &link);
        ticalcs_calc_set_event_hook(calculator(),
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
        const int result = ticalcs_calc_send_var_ns(calculator(), mode, content);
        EM_ASM({ Module.__manualLinkWaiting = false; });
        ticalcs_calc_set_event_hook(calculator(), link.hook);
        ticalcs_calc_set_event_user_pointer(calculator(), link.user);
        return result;
    }
    if (!ticonv_model_is_tievo(current_model())) {
        return ticalcs_calc_send_var(calculator(), mode, content);
    }
    for (unsigned int i = 0; i < content->num_entries; i++) {
        // Keep completed entries out of retries, including whole group files.
        FileContent single = *content;
        single.num_entries = 1;
        single.entries = &content->entries[i];
        gint64 deadline = 0;
        unsigned int defrag_replies = 0;
        for (;;) {
            const int result = ticalcs_calc_send_var(calculator(), mode, &single);
            if (!result) break;
            if (evo_result_is(result, EVO_RESULT_DEFRAG)) {
                set_calculator_ready(false);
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

static int send_regular_content(RegularContent content, const char* folder, int location, int defer_eot) {
    for (unsigned i = 0; i < content->num_entries; ++i)
        apply_var_entry_overrides(content->entries[i], folder, location);
    return send_vars_with_gc_retry(var_send_mode(defer_eot), content.get());
}

static int send_selected_regular(const FileContent& content, unsigned index,
                                  const char* folder, int location, int defer_eot) {
    if (index >= content.num_entries || !content.entries[index]) return ERR_WEB_INVALID_ENTRY_INDEX;
    auto single = create_single_entry_content(&content, content.entries[index]);
    if (!single) return ERR_WEB_OUT_OF_MEMORY;
    return send_regular_content(std::move(single), folder, location, defer_eot);
}

static int validate_transfer_file(const char* filename) {
    if (!filename || !*filename) return ERR_WEB_INVALID_ARGUMENT;
    if (!tifiles_file_is_ti(filename)) return ERR_WEB_NOT_TI_FILE;
    return 0;
}

int finish_var_send(CableHandle* cable_handle) {
    if (current_model() != CALC_TI82 && current_model() != CALC_TI85) return 0;
    if (!is_attached_owned_cable(cable_handle)) return ERR_WEB_INVALID_ARGUMENT;
    // End an empty or completed batch without sending another VAR.
    FileContent content{};
    content.model = content.model_dst = current_model();
    return ticalcs_calc_send_var_ns(calculator(), MODE_SEND_LAST_VAR, &content);
}

static int send_backup(const char* filename) {
    // TI-82/85/86 ACK the backup VAR, then wait for Continue on the
    // calculator. Only that confirmation read may exceed the packet
    // deadline. JS restores the deadline as soon as reply bytes arrive.
    const bool manual = calculator()->model == CALC_TI82
        || calculator()->model == CALC_TI85 || calculator()->model == CALC_TI86;
    struct RestoreState {
        bool initial_ack_seen = false;
        ticalcs_event_hook_type previous_hook;
        void* previous_user;
    } restore_state{false, ticalcs_calc_get_event_hook(calculator()),
        ticalcs_calc_get_event_user_pointer(calculator())};
    if (manual) {
        ticalcs_calc_set_event_user_pointer(calculator(), &restore_state);
        ticalcs_calc_set_event_hook(calculator(),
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
    const int result = ticalcs_calc_send_backup2(calculator(), filename);
    if (manual) {
        EM_ASM({ Module.__manualBackupWaiting = false; });
        ticalcs_calc_set_event_hook(calculator(), restore_state.previous_hook);
        ticalcs_calc_set_event_user_pointer(calculator(), restore_state.previous_user);
    }
    return result;
}

int send_file_custom(CableHandle* cable_handle, const char* filename, const char* folder, int location, int defer_eot) {
    int result = validate_transfer_file(filename);
    if (result) return result;
    printf("=== Sending File: %s ===\n", filename);
    const bool is_os = tifiles_file_is_os(filename);
    // OS boot/receive mode cannot answer the normal ready query.
    result = is_os ? ensure_calc_handle_attached(cable_handle) : ensure_calc_ready(cable_handle, 0);
    if (result) return result;
    if (is_os) {
        result = ticalcs_calc_send_os2(calculator(), filename);
    } else if (tifiles_file_is_app(filename)) {
        result = ticalcs_calc_send_app2(calculator(), filename);
    } else if (tifiles_file_is_tigroup(filename)) {
        result = ticalcs_calc_send_tigroup2(calculator(), filename, (TigMode)(TIG_ALL | TIG_BACKUP));
    } else if (tifiles_file_get_class(filename) == TIFILE_BACKUP) {
        result = send_backup(filename);
    } else {
        auto content = load_regular(filename, current_model(), result);
        if (content) result = send_regular_content(std::move(content), folder, location, defer_eot);
    }
    printf("Send result: %d\n", result);
    return result;
}

int send_file_entry_custom(CableHandle* cable_handle, const char* filename, int entry_index, int container_kind,
                           const char* folder, int location, int defer_eot) {
    if (!filename || !*filename) return ERR_WEB_INVALID_ARGUMENT;
    if (entry_index < 0) return ERR_WEB_INVALID_ENTRY_INDEX;
    int result = validate_transfer_file(filename);
    if (result) return result;
    printf("=== Sending File Entry: %s [index=%d kind=%d] ===\n", filename, entry_index, container_kind);
    const FileClass file_class = tifiles_file_get_class(filename);
    if (file_class == TIFILE_FLASH || file_class == TIFILE_APP || file_class == TIFILE_OS) {
        CalcModel parse_model = tifiles_file_get_model(filename);
        if (parse_model == CALC_NONE) parse_model = current_model();
        auto content = load_flash(filename, parse_model, result);
        if (!content) return result;
        FlashContent* member = content.get();
        for (int i = 0; member && i < entry_index; ++i) member = member->next;
        if (!member) return ERR_WEB_INVALID_ENTRY_INDEX;

        const FileClass member_class = classify_flash_content(*member, file_class, parse_model);
        result = member_class == TIFILE_OS
            ? ensure_calc_handle_attached(cable_handle)
            : ensure_calc_ready(cable_handle, 0);
        if (result) return result;

        // Backends may walk FlashContent::next. The selected catalog row must
        // dispatch exactly one member from a combined TIFL container.
        FlashContent* next = member->next;
        member->next = nullptr;
        result = member_class == TIFILE_OS
            ? ticalcs_calc_send_os(calculator(), member)
            : ticalcs_calc_send_app(calculator(), member);
        member->next = next;
    } else {
        result = ensure_calc_ready(cable_handle, 0);
        if (result) return result;
    }

    if (file_class == TIFILE_TIGROUP) {
        auto content = load_tigroup(filename, current_model(), result);
        if (!content) return result;
        if (container_kind == 2) {
            if ((unsigned)entry_index >= content->n_apps || !content->app_entries[entry_index]
                || !content->app_entries[entry_index]->content.flash) return ERR_WEB_INVALID_ENTRY_INDEX;
            result = ticalcs_calc_send_app(calculator(), content->app_entries[entry_index]->content.flash);
        } else {
            if ((unsigned)entry_index >= content->n_vars || !content->var_entries[entry_index]
                || !content->var_entries[entry_index]->content.regular) return ERR_WEB_INVALID_ENTRY_INDEX;
            result = send_selected_regular(*content->var_entries[entry_index]->content.regular, 0, folder, location, defer_eot);
        }
    } else if (file_class != TIFILE_FLASH && file_class != TIFILE_APP && file_class != TIFILE_OS) {
        auto content = load_regular(filename, current_model(), result);
        if (!content) return result;
        result = send_selected_regular(*content, entry_index, folder, location, defer_eot);
    }
    printf("Send entry result: %d\n", result);
    return result;
}
} // namespace ti
