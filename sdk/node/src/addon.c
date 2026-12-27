
#define _GNU_SOURCE
#define NAPI_VERSION 8
#include <node_api.h>

#include <metask/agentcore.h>

#include "platform.h"
#include <stdint.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const metask_agentcore_api_v1 *g_api = NULL;

static napi_value node_field(napi_env env, napi_value object, const char *name) {
    napi_value out;
    return napi_get_named_property(env, object, name, &out) == napi_ok ? out : NULL;
}
static napi_value node_element(napi_env env, napi_value array, uint32_t index) {
    napi_value out;
    return napi_get_element(env, array, index, &out) == napi_ok ? out : NULL;
}
static bool node_set_field(napi_env env, napi_value object, const char *name, napi_value value) {
    return napi_set_named_property(env, object, name, value) == napi_ok;
}
static napi_value node_unsigned(napi_env env, uint64_t x) {
    napi_value out;
    return napi_create_bigint_uint64(env, x, &out) == napi_ok ? out : NULL;
}

/* ---------- small helpers ---------- */

static const char *status_name(uint32_t status) {
    switch (status) {
    case METASK_AGENTCORE_STATUS_OK: return "OK";
    case METASK_AGENTCORE_STATUS_INVALID_ARGUMENT: return "INVALID_ARGUMENT";
    case METASK_AGENTCORE_STATUS_OUT_OF_MEMORY: return "OUT_OF_MEMORY";
    case METASK_AGENTCORE_STATUS_BUSY: return "BUSY";
    case METASK_AGENTCORE_STATUS_STALE_RUN: return "STALE_RUN";
    case METASK_AGENTCORE_STATUS_TOO_LATE: return "TOO_LATE";
    case METASK_AGENTCORE_STATUS_INVALID_STATE: return "INVALID_STATE";
    case METASK_AGENTCORE_STATUS_CORE_ERROR: return "CORE_ERROR";
    case METASK_AGENTCORE_STATUS_CALLBACK_FAILED: return "CALLBACK_FAILED";
    case METASK_AGENTCORE_STATUS_INTERNAL_ERROR: return "INTERNAL_ERROR";
    case METASK_AGENTCORE_STATUS_RESOURCE_LIMIT: return "RESOURCE_LIMIT";
    case METASK_AGENTCORE_STATUS_SKILL_CATALOG_INVALID: return "SKILL_CATALOG_INVALID";
    case METASK_AGENTCORE_STATUS_STALE_CATALOG: return "STALE_CATALOG";
    case METASK_AGENTCORE_STATUS_SKILL_NOT_FOUND: return "SKILL_NOT_FOUND";
    case METASK_AGENTCORE_STATUS_INVALID_SKILL_ARGUMENTS: return "INVALID_SKILL_ARGUMENTS";
    case METASK_AGENTCORE_STATUS_SKILL_POLICY_VIOLATION: return "SKILL_POLICY_VIOLATION";
    case METASK_AGENTCORE_STATUS_SKILL_UNAVAILABLE: return "SKILL_UNAVAILABLE";
    case METASK_AGENTCORE_STATUS_STALE_COMPACT: return "STALE_COMPACT";
    case METASK_AGENTCORE_STATUS_CHECKPOINT_BUDGET_REQUIRED: return "CHECKPOINT_BUDGET_REQUIRED";
    case METASK_AGENTCORE_STATUS_CHECKPOINT_CORRUPT: return "CHECKPOINT_CORRUPT";
    case METASK_AGENTCORE_STATUS_CHECKPOINT_UNSUPPORTED: return "CHECKPOINT_UNSUPPORTED";
    case METASK_AGENTCORE_STATUS_CHECKPOINT_INCOMPATIBLE: return "CHECKPOINT_INCOMPATIBLE";
    case METASK_AGENTCORE_STATUS_CHECKPOINT_IO: return "CHECKPOINT_IO";
    case METASK_AGENTCORE_STATUS_LOGICAL_SESSION_CONFLICT: return "LOGICAL_SESSION_CONFLICT";
    case METASK_AGENTCORE_STATUS_MCP_NOT_REFRESHED: return "MCP_NOT_REFRESHED";
    case METASK_AGENTCORE_STATUS_INVALID_MCP_SELECTION: return "INVALID_MCP_SELECTION";
    case METASK_AGENTCORE_STATUS_SKILL_CATALOG_INCOMPLETE: return "SKILL_CATALOG_INCOMPLETE";
    case METASK_AGENTCORE_STATUS_IMAGE_INPUT_UNSUPPORTED: return "IMAGE_INPUT_UNSUPPORTED";
    case METASK_AGENTCORE_STATUS_IMAGE_INPUT_CAPABILITY_UNKNOWN: return "IMAGE_INPUT_CAPABILITY_UNKNOWN";
    case METASK_AGENTCORE_STATUS_GOAL_CONFLICT: return "GOAL_CONFLICT";
    case METASK_AGENTCORE_STATUS_MESSAGE_POSITION_OUT_OF_RANGE: return "MESSAGE_POSITION_OUT_OF_RANGE";
    case METASK_AGENTCORE_STATUS_NOT_USER_MESSAGE: return "NOT_USER_MESSAGE";
    case METASK_AGENTCORE_STATUS_MESSAGE_POSITION_COMPACTED: return "MESSAGE_POSITION_COMPACTED";
    case METASK_AGENTCORE_STATUS_CONFIG_CONFLICT: return "CONFIG_CONFLICT";
    case METASK_AGENTCORE_STATUS_CHECKPOINT_SUPERSEDED: return "CHECKPOINT_SUPERSEDED";
    case METASK_AGENTCORE_STATUS_TRANSCRIPT_FORMAT_UNSUPPORTED: return "TRANSCRIPT_FORMAT_UNSUPPORTED";
    case METASK_AGENTCORE_STATUS_SESSION_HANDOFF_IN_PROGRESS: return "SESSION_HANDOFF_IN_PROGRESS";
    default: return "STATUS_ERROR";
    }
}

typedef struct {
    uint8_t *ptr;
    size_t len;
} owned_t;

static owned_t copy_bytes(const void *ptr, size_t len) {
    owned_t out = {NULL, 0};
    if (ptr == NULL || len == 0) return out;
    out.ptr = (uint8_t *)malloc(len);
    if (out.ptr == NULL) return out;
    memcpy(out.ptr, ptr, len);
    out.len = len;
    return out;
}

static metask_agentcore_bytes_view_v1 view_of(const owned_t *bytes) {
    metask_agentcore_bytes_view_v1 view = {NULL, 0};
    if (bytes != NULL && bytes->ptr != NULL && bytes->len != 0) {
        view.ptr = bytes->ptr;
        view.len = bytes->len;
    }
    return view;
}

/* Throws a JS Error whose `code` is the status name and whose message carries
 * the library diagnostic, then releases the diagnostic. */
static void throw_status(napi_env env, const char *operation, uint32_t status,
                         metask_agentcore_owned_bytes_v1 *diagnostic) {
    char message[1024];
    int used = snprintf(message, sizeof(message), "%s failed: %s", operation, status_name(status));
    if (diagnostic != NULL && diagnostic->ptr != NULL && diagnostic->len != 0 && used > 0 &&
        (size_t)used < sizeof(message) - 3) {
        size_t room = sizeof(message) - (size_t)used - 3;
        size_t take = diagnostic->len < room ? (size_t)diagnostic->len : room;
        memcpy(message + used, ": ", 2);
        memcpy(message + used + 2, diagnostic->ptr, take);
        message[used + 2 + take] = '\0';
    }
    if (diagnostic != NULL) g_api->buffer_release(diagnostic);
    napi_throw_error(env, status_name(status), message);
}

static int get_string(napi_env env, napi_value value, owned_t *out) {
    size_t len = 0;
    out->ptr = NULL;
    out->len = 0;
    napi_valuetype type;
    if (napi_typeof(env, value, &type) != napi_ok) return 0;
    if (type == napi_undefined || type == napi_null) return 1;
    if (type != napi_string) {
        napi_throw_type_error(env, NULL, "expected a string");
        return 0;
    }
    if (napi_get_value_string_utf8(env, value, NULL, 0, &len) != napi_ok) return 0;
    if (len == 0) return 1;
    out->ptr = (uint8_t *)malloc(len + 1);
    if (out->ptr == NULL) {
        napi_throw_error(env, NULL, "out of memory");
        return 0;
    }
    if (napi_get_value_string_utf8(env, value, (char *)out->ptr, len + 1, &len) != napi_ok) {
        free(out->ptr);
        out->ptr = NULL;
        return 0;
    }
    out->len = len;
    return 1;
}

static int get_property_string(napi_env env, napi_value object, const char *name, owned_t *out) {
    napi_value value;
    if (napi_get_named_property(env, object, name, &value) != napi_ok) return 0;
    return get_string(env, value, out);
}

static int get_uint64(napi_env env, napi_value value, uint64_t *id) {
    bool lossless = false;
    if (napi_get_value_bigint_uint64(env, value, id, &lossless) == napi_ok && lossless) return 1;
    napi_throw_range_error(env, NULL, "expected a uint64 bigint");
    return 0;
}

static int get_id(napi_env env, napi_value value, uint64_t *id) {
    if (!get_uint64(env, value, id)) return 0;
    if (*id) return 1;
    napi_throw_range_error(env, NULL, "expected a nonzero uint64 bigint");
    return 0;
}

static int get_property_u32(napi_env env, napi_value object, const char *name, uint32_t *out) {
    napi_value value;
    napi_valuetype type;
    *out = 0;
    if (napi_get_named_property(env, object, name, &value) != napi_ok) return 0;
    if (napi_typeof(env, value, &type) != napi_ok) return 0;
    if (type == napi_undefined || type == napi_null) return 1;
    return napi_get_value_uint32(env, value, out) == napi_ok;
}

static int get_property_i32(napi_env env, napi_value object, const char *name, int32_t *out) {
    napi_value value;
    return napi_get_named_property(env, object, name, &value) == napi_ok &&
        napi_get_value_int32(env, value, out) == napi_ok;
}

/* A list of strings kept alive together with the views that borrow them. */
typedef struct {
    owned_t *items;
    metask_agentcore_bytes_view_v1 *views;
    uint32_t count;
} string_list_t;

static void free_list(string_list_t *list) {
    for (uint32_t i = 0; i < list->count; i++) free(list->items[i].ptr);
    free(list->items);
    free(list->views);
    memset(list, 0, sizeof(*list));
}

static int get_string_list(napi_env env, napi_value object, const char *name, string_list_t *out) {
    napi_value array;
    napi_valuetype type;
    bool is_array = false;
    memset(out, 0, sizeof(*out));
    if (napi_get_named_property(env, object, name, &array) != napi_ok) return 0;
    if (napi_typeof(env, array, &type) != napi_ok) return 0;
    if (type == napi_undefined || type == napi_null) return 1;
    if (napi_is_array(env, array, &is_array) != napi_ok || !is_array) {
        napi_throw_type_error(env, NULL, "expected an array of strings");
        return 0;
    }
    uint32_t count = 0;
    if (napi_get_array_length(env, array, &count) != napi_ok) return 0;
    if (count == 0) return 1;
    out->items = (owned_t *)calloc(count, sizeof(owned_t));
    out->views = (metask_agentcore_bytes_view_v1 *)calloc(count, sizeof(metask_agentcore_bytes_view_v1));
    if (out->items == NULL || out->views == NULL) {
        free_list(out);
        napi_throw_error(env, NULL, "out of memory");
        return 0;
    }
    for (uint32_t i = 0; i < count; i++) {
        napi_value element;
        if (napi_get_element(env, array, i, &element) != napi_ok ||
            !get_string(env, element, &out->items[i])) {
            out->count = i;
            free_list(out);
            return 0;
        }
        out->views[i] = view_of(&out->items[i]);
        out->count = i + 1;
    }
    return 1;
}

typedef struct {
    metask_agentcore_prompt_profile_v1 value;
    metask_agentcore_prompt_section_v1 *sections;
    owned_t *strings;
    uint32_t count;
} prompt_profile_t;

static void free_prompt_profile(prompt_profile_t *profile) {
    if (profile->strings != NULL) for (uint32_t i = 0; i < profile->count * 2; ++i) free(profile->strings[i].ptr);
    free(profile->strings);
    free(profile->sections);
    memset(profile, 0, sizeof(*profile));
}

static int get_prompt_profile(napi_env env, napi_value array, prompt_profile_t *out) {
    memset(out, 0, sizeof(*out));
    uint32_t count = 0;
    if (napi_get_array_length(env, array, &count) != napi_ok) {
        napi_throw_type_error(env, NULL, "promptProfile must be an array");
        return 0;
    }
    if (count > 0) {
        out->sections = (metask_agentcore_prompt_section_v1 *)calloc(count, sizeof(*out->sections));
        out->strings = (owned_t *)calloc((size_t)count * 2, sizeof(*out->strings));
        if (out->sections == NULL || out->strings == NULL) {
            free_prompt_profile(out);
            napi_throw_error(env, NULL, "out of memory");
            return 0;
        }
        out->count = count;
    }
    for (uint32_t i = 0; i < count; ++i) {
        napi_value section, order;
        metask_agentcore_prompt_section_v1 *entry = &out->sections[i];
        if (napi_get_element(env, array, i, &section) != napi_ok ||
            !get_property_u32(env, section, "opCode", &entry->op_code) ||
            !get_property_string(env, section, "id", &out->strings[i * 2]) ||
            napi_get_named_property(env, section, "order", &order) != napi_ok ||
            napi_get_value_int64(env, order, &entry->order) != napi_ok ||
            !get_property_string(env, section, "text", &out->strings[i * 2 + 1]) ||
            !get_property_u32(env, section, "interpolate", &entry->interpolate)) {
            free_prompt_profile(out);
            return 0;
        }
        entry->struct_size = (uint32_t)sizeof(*entry);
        entry->id = view_of(&out->strings[i * 2]);
        entry->text = view_of(&out->strings[i * 2 + 1]);
    }
    out->value.struct_size = (uint32_t)sizeof(out->value);
    out->value.sections = out->sections;
    out->value.section_count = count;
    return 1;
}

static int get_property_prompt_profile(napi_env env, napi_value object, const char *name, prompt_profile_t *out) {
    napi_value value;
    napi_valuetype type;
    if (napi_get_named_property(env, object, name, &value) != napi_ok) return 0;
    if (napi_typeof(env, value, &type) != napi_ok) return 0;
    if (type == napi_undefined || type == napi_null) return 1;
    return get_prompt_profile(env, value, out);
}

/* ---------- blocking calls into JavaScript (tool calls, UI requests) ---------- */

typedef struct pending_s {
    struct pending_s *next;
    uint64_t id;
    cond_t cond;
    int done;
    uint32_t status;
    owned_t result;
    uint64_t deadline;
    bool streaming;
    bool background; /* a background sub-agent's call: outside every Run */
    bool tool, started;
    bool synchronous; /* JavaScript answers it at once, so an abort leaves it */
    struct message_s *first_write, *last_write;
} pending_t;

static mutex_t gate = MUTEX_INITIALIZER;

enum message_kind { MSG_EVENT = 1, MSG_UI, MSG_DONE, MSG_TOOL, MSG_COMPACT, MSG_TIMEOUT, MSG_WRITE, MSG_REQUEST_GATE, MSG_PENDING_INPUT, MSG_CONSTRAINT_RELEASE, MSG_RUN_THREAD_HOLD };

typedef struct message_s {
    enum message_kind kind;
    owned_t data;           /* event JSON, UI request JSON, tool arguments */
    bool is_run_event;
    uint64_t constraint_id, max_input_tokens, max_output_tokens;
    uint64_t call_id;
    uint64_t deadline;
    bool run_aborted;
    struct message_s *next_write;
    napi_deferred write_promise;
    uint64_t run_id;
    owned_t session_id;
    owned_t job_id;         /* MSG_TOOL: empty on the Run's own path */
    uint32_t tool_index;    /* MSG_TOOL */
    uint32_t status;        /* MSG_DONE; the stage of MSG_RUN_THREAD_HOLD */
    metask_agentcore_compact_result_v1 compact;
    metask_agentcore_run_result_v1 result; /* MSG_DONE */
} message_t;

static void free_message(message_t *message) {
    free(message->data.ptr);
    free(message->session_id.ptr);
    free(message->job_id.ptr);
    free(message);
}

static napi_value make_string(napi_env env, const owned_t *bytes) {
    napi_value value = NULL;
    napi_create_string_utf8(env, bytes->ptr ? (const char *)bytes->ptr : "", bytes->len, &value);
    return value;
}

#include "mcp_bridge.h"

static int buffer_view(napi_env env, napi_value item, const char *key, metask_agentcore_bytes_view_v1 *view);

static int read_identity(napi_env env, napi_value item, const char *key, uint8_t target[32]) {
    metask_agentcore_bytes_view_v1 view;
    if (!buffer_view(env, item, key, &view) || view.len != 32) return 0;
    memcpy(target, view.ptr, 32);
    return 1;
}

typedef struct {
    metask_agentcore_mcp_server_v1 *items;
    metask_agentcore_mcp_protocol_limits_v1 *limits;
    uint32_t count;
} mcp_servers_t;

static void free_servers(mcp_servers_t *servers) {
    for (uint32_t i = 0; i < servers->count; i++) {
        void *ctx = servers->items[i].connector.ctx;
        if (ctx) mcp_release(ctx);
    }
    free(servers->items);
    free(servers->limits);
}

static int read_u64(napi_env env, napi_value object, const char *key, uint64_t *out);

static int read_protocol_limits(napi_env env, napi_value obj, metask_agentcore_mcp_protocol_limits_v1 *limits) {
    limits->struct_size = sizeof(*limits);
    return read_u64(env, obj, "maxFrameBytes", &limits->max_frame_bytes) &&
        read_u64(env, obj, "maxTools", &limits->max_tools) && read_u64(env, obj, "maxToolNameBytes", &limits->max_tool_name_bytes) &&
        read_u64(env, obj, "maxTextBytes", &limits->max_text_bytes) && read_u64(env, obj, "maxSchemaBytes", &limits->max_schema_bytes) &&
        read_u64(env, obj, "maxJsonDepth", &limits->max_json_depth) && read_u64(env, obj, "maxJsonNodes", &limits->max_json_nodes) &&
        read_u64(env, obj, "maxCursorBytes", &limits->max_cursor_bytes) && read_u64(env, obj, "maxVersions", &limits->max_versions);
}

static int read_servers(napi_env env, napi_value array, mcp_servers_t *out) {
    uint32_t count;
    if (napi_get_array_length(env, array, &count) != napi_ok || count > METASK_AGENTCORE_MAX_MCP_SERVERS_V1) return 0;
    if (!count) return 1;
    out->items = calloc(count, sizeof(*out->items));
    out->limits = calloc(count, sizeof(*out->limits));
    if (!out->items || !out->limits) return 0;
    out->count = count;
    for (uint32_t i = 0; i < count; i++) {
        metask_agentcore_mcp_server_v1 *s = &out->items[i];
        napi_value item = node_element(env, array, i);
        s->struct_size = sizeof(*s);
        napi_value limits = node_field(env, item, "limits");
        napi_valuetype type;
        if (napi_typeof(env, limits, &type) != napi_ok) return 0;
        if (type == napi_object) {
            if (!read_protocol_limits(env, limits, &out->limits[i])) return 0;
            s->protocol_limits = &out->limits[i];
        }
        if (!item || !read_identity(env, item, "identity", s->server_binding_identity) ||
            !read_identity(env, item, "fingerprint", s->configuration_fingerprint) ||
            !buffer_view(env, item, "namespace", &s->namespace_) || !buffer_view(env, item, "clientName", &s->client_name) ||
            !buffer_view(env, item, "clientVersion", &s->client_version) ||
            !get_property_u32(env, item, "transport", &s->transport_code) || !get_property_u32(env, item, "timeoutMs", &s->timeout_ms) ||
            !get_property_u32(env, item, "policy", &s->negotiation_policy_code) || !read_connector(env, item, &s->connector)) return 0;
    }
    return 1;
}

static int read_u64(napi_env env, napi_value object, const char *key, uint64_t *out) {
    napi_value value = node_field(env, object, key);
    bool lossless;
    return value && napi_get_value_bigint_uint64(env, value, out, &lossless) == napi_ok && lossless;
}

/* ---------- Runtime ---------- */

struct runtime_s;

typedef struct {
    struct runtime_s *runtime;
    uint32_t index;
    uint32_t media_code;
    uint64_t timeout_ms;
    bool abort_on_timeout;
} tool_ctx_t;

typedef struct runtime_s {
    metask_agentcore_runtime *handle;
    struct session_s *sessions;
    atomic_uint refs;
    tool_ctx_t *tool_contexts;
    owned_t *tool_strings; /* 3 per tool: name, description, schema */
    uint32_t tool_count;
    uint32_t runtime_jobs;
    int destroyed;
} runtime_t;

static uint32_t host_execute(void *ctx, const metask_agentcore_run_context_v1 *run,
                             metask_agentcore_bytes_view_v1 arguments, metask_agentcore_owned_bytes_v1 *out);
static uint32_t host_stream_execute(void *ctx, const metask_agentcore_run_context_v1 *run,
                                    metask_agentcore_bytes_view_v1 arguments, const metask_agentcore_host_result_sink_v1 *sink,
                                    uint32_t *media, metask_agentcore_owned_bytes_v1 *out);

static void host_release(void *ctx, metask_agentcore_owned_bytes_v1 *owned) {
    (void)ctx;
    free(owned->ptr);
    owned->ptr = NULL;
    owned->len = 0;
}

static void release_runtime(runtime_t *runtime) {
    if (atomic_fetch_sub(&runtime->refs, 1) != 1) return;
    if (runtime->handle) {
        metask_agentcore_owned_bytes_v1 diagnostic = {0};
        g_api->runtime->destroy(runtime->handle, &diagnostic);
        g_api->buffer_release(&diagnostic);
    }
    for (uint32_t i = 0; i < runtime->tool_count * 3; i++) free(runtime->tool_strings[i].ptr);
    free(runtime->tool_strings);
    free(runtime->tool_contexts);
    free(runtime);
}

static void runtime_finalize(napi_env env, void *data, void *hint) {
    release_runtime(data);
}

static runtime_t *get_runtime(napi_env env, napi_value value) {
    void *data = NULL;
    if (napi_get_value_external(env, value, &data) != napi_ok || data == NULL) {
        napi_throw_type_error(env, NULL, "expected a runtime handle");
        return NULL;
    }
    runtime_t *runtime = (runtime_t *)data;
    if (runtime->destroyed) {
        napi_throw_error(env, "INVALID_STATE", "runtime is closed");
        return NULL;
    }
    return runtime;
}

static void throw_create_status(napi_env env, napi_value opts, const char *operation, uint32_t status,
                                metask_agentcore_owned_bytes_v1 *diagnostic) {
    napi_value ctor = node_field(env, opts, "AgentCoreError"), args[4], error;
    napi_create_string_utf8(env, operation, NAPI_AUTO_LENGTH, &args[0]);
    napi_create_uint32(env, status, &args[1]);
    napi_create_string_utf8(env, status_name(status), NAPI_AUTO_LENGTH, &args[2]);
    args[3] = make_string(env, &(owned_t){diagnostic->ptr, diagnostic->len});
    if (ctor && napi_new_instance(env, ctor, 4, args, &error) == napi_ok) {
        g_api->buffer_release(diagnostic);
        napi_throw(env, error);
    } else throw_status(env, operation, status, diagnostic);
}

static int read_settings(napi_env env, napi_value value, metask_agentcore_runtime_settings_v1 *settings,
                         metask_agentcore_model_price_v1 **prices) {
    settings->struct_size = sizeof(*settings);
    napi_value array = node_field(env, value, "modelPrices");
    uint32_t count;
    if (napi_get_array_length(env, array, &count) != napi_ok ||
        !get_property_u32(env, value, "logLevel", &settings->log_level_code) ||
        !get_property_u32(env, value, "logStderr", &settings->log_stderr_code) ||
        !get_property_u32(env, value, "installLayout", &settings->install_layout_code) ||
        !get_property_u32(env, value, "signalPolicy", &settings->signal_policy_code) ||
        !get_property_u32(env, value, "telemetry", &settings->telemetry_code) ||
        !buffer_view(env, value, "logModules", &settings->log_modules) ||
        !buffer_view(env, value, "logFile", &settings->log_file) ||
        !buffer_view(env, value, "stateDir", &settings->state_dir) ||
        !buffer_view(env, value, "kgServiceExecutable", &settings->kg_service_executable) ||
        !buffer_view(env, value, "writerProduct", &settings->writer_product) ||
        !buffer_view(env, value, "sessionsDir", &settings->sessions_dir)) return 0;
    if (!count) return 1;
    *prices = calloc(count, sizeof(**prices));
    if (!*prices) return 0;
    for (uint32_t i = 0; i < count; i++) {
        napi_value item = node_element(env, array, i);
        metask_agentcore_model_price_v1 *p = &(*prices)[i];
        p->struct_size = sizeof(*p);
        if (!buffer_view(env, item, "model", &p->model) ||
            napi_get_value_double(env, node_field(env, item, "inputPerMtok"), &p->input_per_mtok) != napi_ok ||
            napi_get_value_double(env, node_field(env, item, "outputPerMtok"), &p->output_per_mtok) != napi_ok ||
            napi_get_value_double(env, node_field(env, item, "cacheReadPerMtok"), &p->cache_read_per_mtok) != napi_ok ||
            napi_get_value_double(env, node_field(env, item, "cacheWritePerMtok"), &p->cache_write_per_mtok) != napi_ok) return 0;
    }
    settings->model_prices = *prices;
    settings->model_price_count = count;
    return 1;
}

static napi_value runtime_create(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    bool preview = false;
    if (argc >= 3 && napi_get_value_bool(env, argv[2], &preview) != napi_ok) {
        napi_throw_type_error(env, NULL, "preview must be a boolean");
        return NULL;
    }
    if (g_api == NULL) {
        napi_throw_error(env, "INVALID_STATE", "load() the AgentCore library first");
        return NULL;
    }
    napi_value holder;
    napi_create_object(env, &holder);
    napi_set_named_property(env, holder, "tools", argv[0]);
    string_list_t builtin;
    if (!get_string_list(env, holder, "tools", &builtin)) return NULL;

    uint32_t host_count = 0;
    napi_get_array_length(env, argv[1], &host_count);
    runtime_t *runtime = (runtime_t *)calloc(1, sizeof(runtime_t));
    metask_agentcore_host_tool_v1 *host_tools = NULL;
    metask_agentcore_host_stream_tool_v1 *stream_tools = NULL;
    uint32_t buffered_count = 0, stream_count = 0;
    mcp_servers_t servers = {0};
    metask_agentcore_runtime_settings_v1 settings = {0};
    metask_agentcore_model_price_v1 *prices = NULL;
    if (runtime == NULL) {
        free_list(&builtin);
        napi_throw_error(env, NULL, "out of memory");
        return NULL;
    }
    if (host_count > 0) {
        runtime->tool_contexts = (tool_ctx_t *)calloc(host_count, sizeof(tool_ctx_t));
        runtime->tool_strings = (owned_t *)calloc((size_t)host_count * 3, sizeof(owned_t));
        host_tools = (metask_agentcore_host_tool_v1 *)calloc(host_count, sizeof(metask_agentcore_host_tool_v1));
        stream_tools = calloc(host_count, sizeof(*stream_tools));
        if (!runtime->tool_contexts || !runtime->tool_strings || !host_tools || !stream_tools) {
            napi_throw_error(env, NULL, "out of memory");
            goto fail;
        }
    }
    for (uint32_t i = 0; i < host_count; i++) {
        napi_value spec;
        napi_get_element(env, argv[1], i, &spec);
        runtime->tool_count = i + 1;
        if (!get_property_string(env, spec, "name", &runtime->tool_strings[i * 3]) ||
            !get_property_string(env, spec, "description", &runtime->tool_strings[i * 3 + 1]) ||
            !get_property_string(env, spec, "schema", &runtime->tool_strings[i * 3 + 2]))
            goto fail;
        tool_ctx_t *ctx = &runtime->tool_contexts[i];
        ctx->runtime = runtime;
        ctx->index = i;
        if (!get_property_u32(env, spec, "mediaCode", &ctx->media_code) ||
            !read_u64(env, spec, "timeoutMs", &ctx->timeout_ms) ||
            napi_get_value_bool(env, node_field(env, spec, "abortOnTimeout"), &ctx->abort_on_timeout) != napi_ok) {
            napi_throw_type_error(env, NULL, "invalid host tool options");
            goto fail;
        }
        metask_agentcore_bytes_view_v1 name = view_of(&runtime->tool_strings[i * 3]);
        metask_agentcore_bytes_view_v1 description = view_of(&runtime->tool_strings[i * 3 + 1]);
        metask_agentcore_bytes_view_v1 schema = view_of(&runtime->tool_strings[i * 3 + 2]);
        if (ctx->media_code) {
            stream_tools[stream_count++] = (metask_agentcore_host_stream_tool_v1){
                .struct_size = sizeof(*stream_tools), .ctx = ctx, .name = name, .description = description,
                .input_schema_json = schema, .execute_stream = host_stream_execute, .release_detail = host_release,
            };
        } else {
            host_tools[buffered_count++] = (metask_agentcore_host_tool_v1){
                .struct_size = sizeof(*host_tools), .ctx = ctx, .name = name, .description = description,
                .input_schema_json = schema, .execute = host_execute, .release_result = host_release,
            };
        }
    }

    atomic_init(&runtime->refs, 1);

    metask_agentcore_runtime_config_v1 config;
    memset(&config, 0, sizeof(config));
    config.struct_size = (uint32_t)sizeof(config);
    config.builtin_tools = builtin.views;
    config.builtin_tool_count = builtin.count;
    config.host_tools = host_tools;
    config.host_tool_count = buffered_count;
    config.preview = preview ? METASK_AGENTCORE_PREVIEW_ALL : 0;
    metask_agentcore_mcp_catalog_limits_v1 limits = {.struct_size = sizeof(limits)};
    metask_agentcore_process_plugin_source_v1 sources[METASK_AGENTCORE_MAX_PROCESS_PLUGIN_SOURCES_V1] = {0};
    metask_agentcore_runtime_plugin_config_v1 plugins = {.struct_size = sizeof(plugins)};
    plugins.host_stream_tools = stream_count ? stream_tools : NULL;
    plugins.host_stream_tool_count = stream_count;
    if (argc == 4) {
        napi_value opts = argv[3], catalog = node_field(env, opts, "limits");
        napi_valuetype type;
        bool teams;
        bool progress_updates;
        if (napi_get_value_bool(env, node_field(env, opts, "progressUpdates"), &progress_updates) != napi_ok) {
            napi_throw_type_error(env, NULL, "progressUpdates must be a boolean");
            goto fail;
        }
        config.progress_updates = progress_updates;
        if (!catalog || napi_typeof(env, catalog, &type) != napi_ok ||
            napi_get_value_bool(env, node_field(env, opts, "enableTeams"), &teams) != napi_ok ||
            !read_servers(env, node_field(env, opts, "servers"), &servers) ||
            (type != napi_null && (!read_u64(env, catalog, "maxServers", &limits.max_servers) ||
             !read_u64(env, catalog, "maxNamespaceBytes", &limits.max_namespace_bytes) || !read_u64(env, catalog, "maxIssues", &limits.max_issues)))) {
            napi_throw_type_error(env, NULL, "invalid runtime MCP or team options");
            goto fail;
        }
        napi_value array = node_field(env, opts, "plugins");
        uint32_t count;
        if (!array || napi_get_array_length(env, array, &count) != napi_ok || count > METASK_AGENTCORE_MAX_PROCESS_PLUGIN_SOURCES_V1) {
            napi_throw_type_error(env, NULL, "invalid process plugin list");
            goto fail;
        }
        for (uint32_t i = 0; i < count; i++) {
            napi_value item;
            sources[i].struct_size = sizeof(sources[i]);
            if (napi_get_element(env, array, i, &item) != napi_ok ||
                !get_property_u32(env, item, "layer", &sources[i].layer_code) ||
                !buffer_view(env, item, "root", &sources[i].root)) {
                napi_throw_type_error(env, NULL, "invalid process plugin source");
                goto fail;
            }
        }
        plugins.process_plugins = count ? sources : NULL;
        plugins.process_plugin_count = count;
        napi_value settings_value = node_field(env, opts, "settings");
        napi_valuetype settings_type;
        if (napi_typeof(env, settings_value, &settings_type) != napi_ok) goto fail;
        if (settings_type == napi_object) {
            if (!read_settings(env, settings_value, &settings, &prices)) {
                napi_throw_error(env, NULL, "cannot marshal runtime settings");
                goto fail;
            }
            config.settings = &settings;
        }
        config.enable_teams = teams;
        config.mcp_catalog_limits = type == napi_null ? NULL : &limits;
        config.mcp_servers = servers.items;
        config.mcp_server_count = servers.count;
    }
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->runtime->create(&config, plugins.process_plugin_count || stream_count ? &plugins : NULL, &runtime->handle, &diagnostic);
    free(prices);
    free_servers(&servers);
    free_list(&builtin);
    free(host_tools);
    free(stream_tools);
    stream_tools = NULL;
    host_tools = NULL;
    if (status != METASK_AGENTCORE_STATUS_OK) {
        if (argc == 4) throw_create_status(env, argv[3], "runtime.create", status, &diagnostic);
        else throw_status(env, "runtime.create", status, &diagnostic);
        goto fail_after_list;
    }
    g_api->buffer_release(&diagnostic);
    napi_value external;
    napi_create_external(env, runtime, runtime_finalize, NULL, &external);
    return external;

fail:
    free(prices);
    free_servers(&servers);
    free_list(&builtin);
fail_after_list:
    free(host_tools);
    free(stream_tools);
    for (uint32_t i = 0; i < runtime->tool_count * 3; i++) free(runtime->tool_strings[i].ptr);
    free(runtime->tool_strings);
    free(runtime->tool_contexts);
    free(runtime);
    return NULL;
}

static void attach_refusal(napi_env env, const metask_agentcore_owned_bytes_v1 *refusal) {
    napi_value error, global, json, parse, text, parsed;
    if (refusal->ptr == NULL || refusal->len == 0) return;
    if (napi_get_and_clear_last_exception(env, &error) != napi_ok) return;
    if (napi_get_global(env, &global) == napi_ok &&
        napi_get_named_property(env, global, "JSON", &json) == napi_ok &&
        napi_get_named_property(env, json, "parse", &parse) == napi_ok &&
        napi_create_string_utf8(env, (const char *)refusal->ptr, (size_t)refusal->len, &text) == napi_ok &&
        napi_call_function(env, json, parse, 1, &text, &parsed) == napi_ok) {
        napi_set_named_property(env, error, "refusal", parsed);
    } else {
        napi_value ignored;
        napi_get_and_clear_last_exception(env, &ignored);
    }
    napi_throw(env, error);
}

static napi_value json_output(napi_env env, const char *operation, uint32_t status,
                              metask_agentcore_owned_bytes_v1 *output,
                              metask_agentcore_owned_bytes_v1 *diagnostic) {
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, operation, status, diagnostic);
        attach_refusal(env, output);
        g_api->buffer_release(output);
        return NULL;
    }
    g_api->buffer_release(diagnostic);
    napi_value value;
    napi_create_string_utf8(env, output->ptr ? (const char *)output->ptr : "", (size_t)output->len, &value);
    g_api->buffer_release(output);
    return value;
}

static napi_value runtime_connect_configured(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc != 2) { napi_throw_type_error(env, NULL, "runtime and request are required"); return NULL; }
    runtime_t *runtime = get_runtime(env, argv[0]);
    if (runtime == NULL) return NULL;
    owned_t request;
    if (!get_string(env, argv[1], &request)) return NULL;
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    uint32_t status = g_api->mcp->connect_configured(runtime->handle, view_of(&request), &output, &diagnostic);
    free(request.ptr);
    return json_output(env, "mcp.connect_configured", status, &output, &diagnostic);
}

static napi_value runtime_describe_mcp(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc != 1) { napi_throw_type_error(env, NULL, "runtime is required"); return NULL; }
    runtime_t *runtime = get_runtime(env, argv[0]);
    if (runtime == NULL) return NULL;
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    uint32_t status = g_api->mcp->describe(runtime->handle, &output, &diagnostic);
    return json_output(env, "mcp.describe", status, &output, &diagnostic);
}

static napi_value runtime_destroy(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    runtime_t *runtime = get_runtime(env, argv[0]);
    if (runtime == NULL) return NULL;
    if (runtime->runtime_jobs) {
        napi_throw_error(env, "BUSY", "runtime operation in progress");
        return NULL;
    }
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->runtime->destroy(runtime->handle, &diagnostic);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "runtime.destroy", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    runtime->destroyed = 1;
    runtime->handle = NULL;
    return NULL;
}

/* ---------- Session ---------- */

typedef struct {
    metask_agentcore_run_input_part_v1 *parts;
    owned_t *payloads;
    uint32_t count;
} input_parts_t;

static void free_input_parts(input_parts_t *input) {
    if (input->payloads != NULL) for (uint32_t i = 0; i < input->count * 3; ++i) free(input->payloads[i].ptr);
    free(input->payloads);
    free(input->parts);
    memset(input, 0, sizeof(*input));
}

static int get_input_parts(napi_env env, napi_value value, input_parts_t *out) {
    memset(out, 0, sizeof(*out));
    bool is_array = false;
    uint32_t count = 0;
    if (napi_is_array(env, value, &is_array) != napi_ok || !is_array ||
        napi_get_array_length(env, value, &count) != napi_ok || count == 0 ||
        count > METASK_AGENTCORE_MAX_RUN_INPUT_PARTS_V1) {
        napi_throw_type_error(env, NULL, "input must be text or 1..64 ordered parts");
        return 0;
    }
    out->parts = (metask_agentcore_run_input_part_v1 *)calloc(count, sizeof(*out->parts));
    out->payloads = (owned_t *)calloc(count * 3, sizeof(*out->payloads));
    out->count = count;
    if (out->parts == NULL || out->payloads == NULL) {
        napi_throw_error(env, NULL, "out of memory");
        free_input_parts(out);
        return 0;
    }
    for (uint32_t i = 0; i < count; ++i) {
        napi_value part;
        if (napi_get_element(env, value, i, &part) != napi_ok ||
            !get_property_u32(env, part, "kindCode", &out->parts[i].kind_code) ||
            !get_property_string(env, part, "text", &out->payloads[i * 3]) ||
            !get_property_string(env, part, "mediaType", &out->payloads[i * 3 + 1]) ||
            !get_property_string(env, part, "data", &out->payloads[i * 3 + 2])) {
            free_input_parts(out);
            return 0;
        }
        out->parts[i].struct_size = (uint32_t)sizeof(*out->parts);
        out->parts[i].text = view_of(&out->payloads[i * 3]);
        out->parts[i].media_type = view_of(&out->payloads[i * 3 + 1]);
        out->parts[i].data = view_of(&out->payloads[i * 3 + 2]);
    }
    return 1;
}

typedef struct {
    metask_agentcore_context_block_v1 *blocks;
    owned_t *strings;
    uint32_t count;
} context_blocks_t;

static void free_context_blocks(context_blocks_t *context) {
    if (context->strings != NULL) for (uint32_t i = 0; i < context->count * 2; ++i) free(context->strings[i].ptr);
    free(context->strings);
    free(context->blocks);
    memset(context, 0, sizeof(*context));
}

static int get_context_blocks(napi_env env, napi_value value, context_blocks_t *out) {
    memset(out, 0, sizeof(*out));
    uint32_t count = 0;
    if (napi_get_array_length(env, value, &count) != napi_ok || count > METASK_AGENTCORE_MAX_CONTEXT_BLOCKS_V1) {
        napi_throw_range_error(env, NULL, "contextBlocks must be an array of at most 32 blocks");
        return 0;
    }
    if (count == 0) return 1;
    out->blocks = (metask_agentcore_context_block_v1 *)calloc(count, sizeof(*out->blocks));
    out->strings = (owned_t *)calloc(count * 2, sizeof(*out->strings));
    out->count = count;
    if (out->blocks == NULL || out->strings == NULL) {
        napi_throw_error(env, NULL, "out of memory");
        free_context_blocks(out);
        return 0;
    }
    for (uint32_t i = 0; i < count; ++i) {
        napi_value block;
        if (napi_get_element(env, value, i, &block) != napi_ok ||
            !get_property_string(env, block, "label", &out->strings[i * 2]) ||
            !get_property_string(env, block, "text", &out->strings[i * 2 + 1])) {
            free_context_blocks(out);
            return 0;
        }
        out->blocks[i].struct_size = (uint32_t)sizeof(*out->blocks);
        out->blocks[i].label = view_of(&out->strings[i * 2]);
        out->blocks[i].text = view_of(&out->strings[i * 2 + 1]);
    }
    return 1;
}

typedef struct {
    owned_t text;
    input_parts_t parts;
    context_blocks_t context;
} run_payload_t;

static void free_run_payload(run_payload_t *payload) {
    free(payload->text.ptr);
    payload->text.ptr = NULL;
    payload->text.len = 0;
    free_input_parts(&payload->parts);
    free_context_blocks(&payload->context);
}

enum runtime_operation { MCP_REFRESH, MCP_APPLY, LIST_SESSIONS, READ_MESSAGES, RESOLVE_SESSION_ID, IMPORT_SESSION, DELETE_SESSION, EXPORT_SESSION,
    RENAME_SESSION, SET_ARCHIVED, MIGRATE_SESSIONS, SESSION_OCCUPANCY, REQUEST_HANDOFF, IMPORT_PROGRESS, DESCRIBE_DIRECTORIES };
typedef struct {
    runtime_t *runtime;
    enum runtime_operation operation;
    napi_threadsafe_function completion;
    mcp_environment_t *owner;
    mutex_t lock;
    cond_t wake;
    bool started, finished, stopping;
    napi_deferred promise;
    napi_ref inputs;
    mcp_servers_t servers;
    owned_t request;
    metask_agentcore_mcp_configuration_v1 config;
    metask_agentcore_mcp_apply_report_v1 report;
    uint64_t generation;
    uint32_t status;
    metask_agentcore_owned_bytes_v1 diagnostic, document;
} runtime_job_t;

static THREAD_RESULT execute_runtime_job(void *data) {
    runtime_job_t *job = data;
    metask_agentcore_runtime *r = job->runtime->handle;
    metask_agentcore_bytes_view_v1 request = view_of(&job->request);
    switch (job->operation) {
    case LIST_SESSIONS: job->status = g_api->transcript->list_sessions(r, request, &job->document, &job->diagnostic); break;
    case READ_MESSAGES: job->status = g_api->transcript->read_messages(r, request, &job->document, &job->diagnostic); break;
    case RESOLVE_SESSION_ID: job->status = g_api->transcript->resolve_session_id(r, request, &job->document, &job->diagnostic); break;
    case IMPORT_SESSION: job->status = g_api->transcript->import_session(r, request, &job->document, &job->diagnostic); break;
    case DELETE_SESSION: job->status = g_api->transcript->delete_session(r, request, &job->document, &job->diagnostic); break;
    case EXPORT_SESSION: job->status = g_api->transcript->export_session(r, request, &job->document, &job->diagnostic); break;
    case RENAME_SESSION: job->status = g_api->transcript->rename_session(r, request, &job->document, &job->diagnostic); break;
    case SET_ARCHIVED: job->status = g_api->transcript->set_archived(r, request, &job->document, &job->diagnostic); break;
    case MIGRATE_SESSIONS: job->status = g_api->transcript->migrate_sessions(r, request, &job->document, &job->diagnostic); break;
    case SESSION_OCCUPANCY: job->status = g_api->transcript->session_occupancy(r, request, &job->document, &job->diagnostic); break;
    case REQUEST_HANDOFF: job->status = g_api->transcript->request_handoff(r, request, &job->document, &job->diagnostic); break;
    case IMPORT_PROGRESS: job->status = g_api->transcript->import_progress(r, request, &job->document, &job->diagnostic); break;
    case DESCRIBE_DIRECTORIES: job->status = g_api->runtime->describe_directories(r, request, &job->document, &job->diagnostic); break;
    case MCP_REFRESH: job->status = g_api->mcp->refresh(r, &job->generation, &job->diagnostic); break;
    case MCP_APPLY: job->status = g_api->mcp->apply_configuration(r, &job->config, &job->report, &job->diagnostic); break;
    }
    mutex_lock(&job->lock);
    job->finished = true;
    if (!job->stopping) {
        napi_status sent = napi_call_threadsafe_function(job->completion, NULL, napi_tsfn_nonblocking);
        if (sent != napi_closing) napi_release_threadsafe_function(job->completion, napi_tsfn_release);
    }
    cond_signal(&job->wake);
    mutex_unlock(&job->lock);
    return THREAD_DONE;
}

static void free_runtime_job(napi_env env, runtime_job_t *job) {
    free(job->request.ptr);
    free_servers(&job->servers);
    if (job->inputs) napi_delete_reference(env, job->inputs);
    cond_destroy(&job->wake);
    mutex_destroy(&job->lock);
    if (job->owner) release_mcp_environment(NULL, job->owner, NULL);
    release_runtime(job->runtime);
    free(job);
}

static void finalize_runtime_job(napi_env env, void *data, void *hint) {
    runtime_job_t *job = data;
    mutex_lock(&job->lock);
    if (job->started && !job->finished) {
        job->stopping = true;
        if (job->owner) stop_mcp_environment(job->owner);
        while (!job->finished) cond_wait(&job->wake, &job->lock);
    }
    mutex_unlock(&job->lock);
    g_api->buffer_release(&job->diagnostic);
    g_api->buffer_release(&job->document);
    free_runtime_job(env, job);
}

static void complete_runtime_job(napi_env env, napi_value callback, void *ctx, void *data) {
    runtime_job_t *job = ctx;
    if (!env) return;
    job->runtime->runtime_jobs--;
    napi_value value;
    if (job->operation >= LIST_SESSIONS) {
        napi_create_object(env, &value);
        napi_value status, name;
        napi_create_uint32(env, job->status, &status);
        napi_create_string_utf8(env, status_name(job->status), NAPI_AUTO_LENGTH, &name);
        node_set_field(env, value, "status", status);
        node_set_field(env, value, "statusName", name);
        node_set_field(env, value, "diagnostic", make_string(env, &(owned_t){job->diagnostic.ptr, job->diagnostic.len}));
        node_set_field(env, value, "document", make_string(env, &(owned_t){job->document.ptr, job->document.len}));
        napi_resolve_deferred(env, job->promise, value);
    } else if (job->status) {
        const char *code = status_name(job->status);
        napi_value label, message;
        napi_create_string_utf8(env, code, NAPI_AUTO_LENGTH, &label);
        message = job->diagnostic.len ? make_string(env, &(owned_t){job->diagnostic.ptr, job->diagnostic.len}) : label;
        napi_create_error(env, label, message, &value);
        napi_reject_deferred(env, job->promise, value);
    } else {
        if (job->operation == MCP_APPLY) {
            napi_value disposition;
            napi_create_object(env, &value);
            const char *names[] = {"", "applied", "superseded", "rejected"};
            napi_create_string_utf8(env, names[job->report.disposition_code], NAPI_AUTO_LENGTH, &disposition);
            node_set_field(env, value, "disposition", disposition);
            node_set_field(env, value, "activeRevision", node_unsigned(env, job->report.active_revision));
            node_set_field(env, value, "desiredRevision", node_unsigned(env, job->report.desired_revision));
            node_set_field(env, value, "catalogGeneration", node_unsigned(env, job->report.catalog_generation));
        } else value = node_unsigned(env, job->generation);
        napi_resolve_deferred(env, job->promise, value);
    }
}

static napi_value queue_runtime_job(napi_env env, napi_callback_info info, enum runtime_operation op) {
    size_t argc = 2;
    napi_value argv[2], name, promise;
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    runtime_t *runtime = get_runtime(env, argv[0]);
    if (!runtime) return NULL;
    runtime_job_t *job = calloc(1, sizeof(*job));
    if (!job) { napi_throw_error(env, NULL, "out of memory"); return NULL; }
    atomic_fetch_add(&runtime->refs, 1);
    mutex_init(&job->lock);
    cond_init(&job->wake);
    job->operation = op;
    job->runtime = runtime;
    if (op >= LIST_SESSIONS) {
        if (argc != 2 || !get_string(env, argv[1], &job->request)) {
            free_runtime_job(env, job);
            return NULL;
        }
    } else {
        if (napi_get_instance_data(env, (void **)&job->owner) != napi_ok) {
            free_runtime_job(env, job);
            return NULL;
        }
        atomic_fetch_add(&job->owner->refs, 1);
    }
    if (op == MCP_APPLY) {
        if (argc != 2 || !read_u64(env, argv[1], "desiredRevision", &job->config.desired_revision) ||
            napi_create_reference(env, argv[1], 1, &job->inputs) != napi_ok ||
            !read_servers(env, node_field(env, argv[1], "servers"), &job->servers)) {
            napi_throw_type_error(env, NULL, "invalid MCP configuration");
            free_runtime_job(env, job);
            return NULL;
        }
        job->config.struct_size = sizeof(job->config);
        job->config.servers = job->servers.items;
        job->config.server_count = job->servers.count;
    }
    if (napi_create_string_utf8(env, "metacodes.runtime.control", NAPI_AUTO_LENGTH, &name) == napi_ok &&
        napi_create_promise(env, &job->promise, &promise) == napi_ok &&
        napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, job, finalize_runtime_job,
                                       job, complete_runtime_job, &job->completion) == napi_ok) {
        if (spawn_detached_thread(execute_runtime_job, job, 8 * 1024 * 1024) == 0) {
            job->started = true;
            runtime->runtime_jobs++;
            return promise;
        }
        napi_release_threadsafe_function(job->completion, napi_tsfn_abort);
    } else free_runtime_job(env, job);
    napi_throw_error(env, NULL, "cannot queue runtime operation");
    return NULL;
}

static napi_value refresh_mcp(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, MCP_REFRESH); }
static napi_value apply_mcp(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, MCP_APPLY); }
static napi_value list_sessions(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, LIST_SESSIONS); }
static napi_value read_messages(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, READ_MESSAGES); }
static napi_value resolve_session_id(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, RESOLVE_SESSION_ID); }
static napi_value import_session(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, IMPORT_SESSION); }
static napi_value delete_session(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, DELETE_SESSION); }
static napi_value export_session(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, EXPORT_SESSION); }
static napi_value rename_saved_session(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, RENAME_SESSION); }
static napi_value set_archived(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, SET_ARCHIVED); }
static napi_value migrate_sessions(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, MIGRATE_SESSIONS); }
static napi_value session_occupancy(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, SESSION_OCCUPANCY); }
static napi_value request_handoff(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, REQUEST_HANDOFF); }
static napi_value import_progress(napi_env env, napi_callback_info info) {
    if (!metask_agentcore_table_covers(g_api->transcript->struct_size, offsetof(metask_agentcore_transcript_api_v1, import_progress)) ||
        g_api->transcript->import_progress == NULL) {
        napi_throw_error(env, "UNSUPPORTED", "transcript.import_progress is unavailable in this library");
        return NULL;
    }
    return queue_runtime_job(env, info, IMPORT_PROGRESS);
}
static napi_value describe_directories(napi_env env, napi_callback_info info) { return queue_runtime_job(env, info, DESCRIBE_DIRECTORIES); }

typedef struct session_s {
    struct session_s *next;
    runtime_t *runtime;
    atomic_uint refs;
    pending_t *pending;
    uint64_t next_call;
    uint32_t cancel_reason;
    uint64_t ui_timeout_ms;
    int detached;
    int native_running;
    message_t *completion;
    metask_agentcore_session *handle;
    napi_threadsafe_function tsfn;
    int destroyed;
    int running;
    uint64_t run_id;
    metask_agentcore_run_input_v1 input;
    run_payload_t payload;
    owned_t skill_id, catalog_revision, arguments_json;
    uint64_t compact_id;
    metask_agentcore_run_options_v1 options;
    metask_agentcore_run_constraints_v1 *constraints;
    atomic_uint constraint_owners;
    int lifecycle_active;
    int in_tool_handler;    /* JavaScript thread only */
    const char *closing;    /* why background calls are refused, or NULL */
    bool hold_run_thread, held_admission; /* tests only */
} session_t;

typedef struct {
    session_t *session;
    uint64_t id;
    atomic_uint refs;
    message_t *release_message;
} constraint_context_t;

static uint32_t constraint_retain(void *raw) {
    constraint_context_t *ctx = (constraint_context_t *)raw;
    atomic_fetch_add(&ctx->refs, 1);
    atomic_fetch_add(&ctx->session->constraint_owners, 1);
    return METASK_AGENTCORE_STATUS_OK;
}

static void constraint_drop(constraint_context_t *ctx) {
    if (atomic_fetch_sub(&ctx->refs, 1) != 1) return;
    message_t *message = ctx->release_message;
    if (message) {
        message->kind = MSG_CONSTRAINT_RELEASE;
        message->constraint_id = ctx->id;
        if (napi_call_threadsafe_function(ctx->session->tsfn, message, napi_tsfn_blocking) != napi_ok) free(message);
    }
    free(ctx);
}

static void constraint_release(void *raw) {
    constraint_context_t *ctx = (constraint_context_t *)raw;
    atomic_fetch_sub(&ctx->session->constraint_owners, 1);
    constraint_drop(ctx);
}

static void release_constraints(session_t *session) {
    if (!session->constraints) return;
    if (session->constraints->ctx) constraint_drop(session->constraints->ctx);
    free((void *)session->constraints->policy_json.ptr);
    free(session->constraints);
    session->constraints = NULL;
}

static void release_input(session_t *session) {
    release_constraints(session);
    free_run_payload(&session->payload);
    owned_t *skill[] = {&session->skill_id, &session->catalog_revision, &session->arguments_json};
    for (size_t i = 0; i < 3; i++) {
        free(skill[i]->ptr);
        *skill[i] = (owned_t){0};
    }
    session->input = (metask_agentcore_run_input_v1){0};
}

static int get_run_input(napi_env env, napi_value value, session_t *session) {
    metask_agentcore_run_input_v1 *input = &session->input;
    run_payload_t *payload = &session->payload;
    input->struct_size = sizeof(*input);
    if (!get_property_u32(env, value, "kind", &input->kind_code)) return 0;
    if (input->kind_code == METASK_AGENTCORE_RUN_INPUT_TEXT) {
        if (!get_property_string(env, value, "text", &payload->text)) return 0;
        input->text = view_of(&payload->text);
    } else if (input->kind_code == METASK_AGENTCORE_RUN_INPUT_MULTIMODAL) {
        if (!get_input_parts(env, node_field(env, value, "parts"), &payload->parts)) return 0;
        input->parts = payload->parts.parts;
        input->part_count = payload->parts.count;
    } else if (input->kind_code == METASK_AGENTCORE_RUN_INPUT_SKILL) {
        if (!get_property_string(env, value, "skillId", &session->skill_id) ||
            !get_property_string(env, value, "catalogRevision", &session->catalog_revision) ||
            !get_property_string(env, value, "argumentsJson", &session->arguments_json)) return 0;
        input->skill_id = view_of(&session->skill_id);
        input->catalog_revision = view_of(&session->catalog_revision);
        input->arguments_json = view_of(&session->arguments_json);
    }
    return 1;
}

static const char TOOL_NOT_STARTED[] = "the Run was aborted before this tool started";
static const char TOOL_OUTCOME_UNKNOWN[] = "the Run was aborted while this tool was running; its outcome is unknown and its effects may have happened";

static void wake_pending(session_t *session, bool background) {
    for (pending_t *p = session->pending; p; p = p->next) {
        if (!p->done && p->background == background && (!p->synchronous || session->detached)) {
            const char *text = background ? session->closing : !p->tool ? NULL : p->started ? TOOL_OUTCOME_UNKNOWN : TOOL_NOT_STARTED;
            if (text) p->result = copy_bytes(text, strlen(text));
            p->done = 1;
            cond_signal(&p->cond);
        }
    }
}

/* The library waits for its background jobs' threads after this notice, so their calls are answered here. */
static const char *closing_notice(metask_agentcore_bytes_view_v1 event) {
    static const char destroy[] = "{\"background_host_calls_closing\":{\"reason\":\"destroy\"}}";
    static const char stop[] = "{\"background_host_calls_closing\":{\"reason\":\"stop_background\"}}";
    if (event.len == sizeof(destroy) - 1 && !memcmp(event.ptr, destroy, sizeof(destroy) - 1)) return "session closing";
    if (event.len == sizeof(stop) - 1 && !memcmp(event.ptr, stop, sizeof(stop) - 1)) return "background jobs stopped";
    return NULL;
}

static void end_closing(session_t *session) {
    mutex_lock(&gate);
    session->closing = NULL;
    mutex_unlock(&gate);
}

static int refuse_in_handler(napi_env env, session_t *session) {
    if (!session->in_tool_handler) return 0;
    napi_throw_error(env, "BUSY", "a Host tool handler of this session cannot close it or stop its background jobs");
    return 1;
}

/* Ends the Run's waiting calls whatever the library answers; the first reason stays. */
static uint32_t request_abort(session_t *session, uint32_t reason, metask_agentcore_owned_bytes_v1 *diagnostic) {
    if (!session->cancel_reason) session->cancel_reason = reason;
    uint32_t status = g_api->session->abort(session->handle, session->run_id, session->cancel_reason, diagnostic);
    wake_pending(session, false);
    return status;
}

static int enqueue(session_t *session, message_t *message) {
    if (!session->detached && napi_call_threadsafe_function(session->tsfn, message, napi_tsfn_nonblocking) == napi_ok) return 1;
    free_message(message);
    return 0;
}

static uint32_t boolean_callback(session_t *session, const metask_agentcore_run_context_v1 *run,
                                 constraint_context_t *constraint, const metask_agentcore_request_bound_v1 *bound) {
    if (!run || (constraint && !bound)) return 2;
    message_t *message = calloc(1, sizeof(*message));
    if (!message) return 2;
    message->kind = constraint ? MSG_REQUEST_GATE : MSG_PENDING_INPUT;
    message->data = copy_bytes(run->session_id.ptr, run->session_id.len);
    message->run_id = run->run_id;
    if (constraint) {
        message->constraint_id = constraint->id;
        message->max_input_tokens = bound->max_input_tokens;
        message->max_output_tokens = bound->max_output_tokens;
    }
    mutex_lock(&gate);
    if (session->detached || session->next_call == UINT64_MAX) {
        mutex_unlock(&gate);
        free_message(message);
        return 2;
    }
    pending_t pending = {.id = ++session->next_call, .status = 2, .next = session->pending, .synchronous = true};
    message->call_id = pending.id;
    if (enqueue(session, message)) {
        cond_init(&pending.cond);
        session->pending = &pending;
        while (!pending.done) cond_wait(&pending.cond, &gate);
        pending_t **link = &session->pending;
        while (*link != &pending) link = &(*link)->next;
        *link = pending.next;
        cond_destroy(&pending.cond);
    }
    mutex_unlock(&gate);
    free(pending.result.ptr);
    return pending.status;
}

/* Tests hold the Run thread before (1) and after (2) it looks for an abort and once the Run is admitted (3). */
static void run_thread_hold(session_t *session, uint32_t stage) {
    message_t *message = calloc(1, sizeof(*message));
    if (!message) return;
    message->kind = MSG_RUN_THREAD_HOLD;
    message->status = stage;
    mutex_lock(&gate);
    pending_t pending = {.id = ++session->next_call, .next = session->pending, .synchronous = true};
    message->call_id = pending.id;
    if (enqueue(session, message)) {
        cond_init(&pending.cond);
        session->pending = &pending;
        while (!pending.done) cond_wait(&pending.cond, &gate);
        pending_t **link = &session->pending;
        while (*link != &pending) link = &(*link)->next;
        *link = pending.next;
        cond_destroy(&pending.cond);
    }
    mutex_unlock(&gate);
    free(pending.result.ptr);
}

static uint32_t constraint_request(void *raw, const metask_agentcore_run_context_v1 *run, const metask_agentcore_request_bound_v1 *bound) {
    constraint_context_t *ctx = raw;
    return boolean_callback(ctx->session, run, ctx, bound);
}

static uint32_t session_pending_input(void *raw, const metask_agentcore_run_context_v1 *run) {
    return boolean_callback(raw, run, NULL, NULL);
}

static uint32_t session_on_event(void *ctx, const metask_agentcore_run_context_v1 *run,
                                 metask_agentcore_bytes_view_v1 event_json) {
    session_t *session = ctx;
    const char *closing = run ? NULL : closing_notice(event_json);
    if (session->hold_run_thread && run && run->run_id == session->run_id && !session->held_admission) {
        session->held_admission = true;
        run_thread_hold(session, 3);
    }
    mutex_lock(&gate);
    if (closing) {
        session->closing = closing;
        wake_pending(session, true);
        mutex_unlock(&gate);
        return METASK_AGENTCORE_EVENT_CONTINUE;
    }
    if (session->cancel_reason) {
        metask_agentcore_owned_bytes_v1 diagnostic = {0};
        request_abort(session, session->cancel_reason, &diagnostic);
        g_api->buffer_release(&diagnostic);
    }
    message_t *message = calloc(1, sizeof(*message));
    if (message) {
        message->kind = MSG_EVENT;
        message->is_run_event = run != NULL;
        message->data = copy_bytes(event_json.ptr, event_json.len);
        enqueue(session, message);
    }
    mutex_unlock(&gate);
    return METASK_AGENTCORE_EVENT_CONTINUE;
}

static owned_t timeout_detail(const tool_ctx_t *tool) {
    const owned_t *name = &tool->runtime->tool_strings[tool->index * 3];
    const char suffix[] = " timed out";
    size_t len = name->len + sizeof(suffix) - 1;
    uint8_t *ptr = malloc(len);
    if (!ptr) return (owned_t){0};
    memcpy(ptr, name->ptr, name->len);
    memcpy(ptr + name->len, suffix, sizeof(suffix) - 1);
    return (owned_t){ptr, len};
}

static void process_write(session_t *session, pending_t *pending, const metask_agentcore_host_result_sink_v1 *sink) {
    message_t *write = pending->first_write;
    pending->first_write = write->next_write;
    if (!pending->first_write) pending->last_write = NULL;
    if (session->cancel_reason && !pending->background) {
        write->status = METASK_AGENTCORE_HOST_SINK_ABORTED;
    } else if (pending->done && pending->status != METASK_AGENTCORE_HOST_OK) {
        write->status = METASK_AGENTCORE_HOST_SINK_CLOSED;
    } else {
        mutex_unlock(&gate);
        write->status = sink->write(sink->ctx, view_of(&write->data));
        mutex_lock(&gate);
    }
    free(write->data.ptr);
    write->data = (owned_t){0};
    enqueue(session, write);
}

static uint32_t dispatch_request(session_t *session, const metask_agentcore_run_context_v1 *run,
                                 tool_ctx_t *tool, const metask_agentcore_host_result_sink_v1 *sink, metask_agentcore_bytes_view_v1 input,
                                 metask_agentcore_owned_bytes_v1 *out) {
    uint32_t unavailable = tool ? METASK_AGENTCORE_HOST_FAILED : METASK_AGENTCORE_UI_UNAVAILABLE;
    *out = (metask_agentcore_owned_bytes_v1){0};
    uint32_t cancelled = tool ? METASK_AGENTCORE_HOST_FAILED : METASK_AGENTCORE_UI_CANCELLED;
    if (!session || session->next_call == UINT64_MAX) return unavailable;
    bool background = run->job_id.len != 0;
    if (background && session->closing) {
        owned_t text = copy_bytes(session->closing, strlen(session->closing));
        *out = (metask_agentcore_owned_bytes_v1){text.ptr, text.len};
        return cancelled;
    }
    if (session->detached || (session->cancel_reason && !background)) {
        owned_t text = tool ? copy_bytes(TOOL_NOT_STARTED, sizeof(TOOL_NOT_STARTED) - 1) : (owned_t){0};
        *out = (metask_agentcore_owned_bytes_v1){text.ptr, text.len};
        return cancelled;
    }
    message_t *message = calloc(1, sizeof(*message));
    if (!message) return unavailable;
    message->job_id = copy_bytes(run->job_id.ptr, run->job_id.len);
    if (background && !message->job_id.ptr) { free_message(message); return unavailable; }
    pending_t pending = {.id = ++session->next_call, .status = cancelled, .background = background, .tool = tool != NULL};
    pending.streaming = sink != NULL;
    message_t *timeout = NULL;
    uint64_t timeout_ms = tool ? tool->timeout_ms : session->ui_timeout_ms;
    if (timeout_ms) {
        timeout = calloc(1, sizeof(*timeout));
        if (!timeout) { free_message(message); return unavailable; }
        timeout->kind = MSG_TIMEOUT;
        timeout->call_id = pending.id;
        message->deadline = pending.deadline = monotonic_ms() + timeout_ms;
    }
    message->kind = tool ? MSG_TOOL : MSG_UI;
    message->tool_index = tool ? tool->index : 0;
    message->run_id = run->run_id;
    message->call_id = pending.id;
    message->session_id = copy_bytes(run->session_id.ptr, run->session_id.len);
    message->data = copy_bytes(input.ptr, input.len);
    if (!enqueue(session, message)) { free(timeout); return unavailable; }
    pending.next = session->pending;
    session->pending = &pending;
    cond_init(&pending.cond);
    for (;;) {
        uint64_t now = pending.deadline ? monotonic_ms() : 0;
        if (!pending.done && pending.deadline && now >= pending.deadline) {
            pending.done = 1;
            if (tool) pending.result = timeout_detail(tool);
            if (tool && tool->abort_on_timeout && !background) {
                metask_agentcore_owned_bytes_v1 diagnostic = {0};
                timeout->run_aborted = request_abort(session, METASK_AGENTCORE_ABORT_TIMEOUT, &diagnostic) == METASK_AGENTCORE_STATUS_OK;
                g_api->buffer_release(&diagnostic);
            }
            enqueue(session, timeout);
            timeout = NULL;
        }
        if (pending.first_write) {
            process_write(session, &pending, sink);
        } else if (pending.done) break;
        else if (pending.deadline) {
            uint64_t remaining = pending.deadline - now;
            cond_wait_ms(&pending.cond, &gate, remaining > INT32_MAX ? INT32_MAX : (unsigned)remaining);
        } else cond_wait(&pending.cond, &gate);
    }
    free(timeout);
    pending_t **link = &session->pending;
    while (*link != &pending) link = &(*link)->next;
    *link = pending.next;
    cond_destroy(&pending.cond);
    out->ptr = pending.result.ptr;
    out->len = pending.result.len;
    return pending.status;
}

static uint32_t host_stream_execute(void *ctx, const metask_agentcore_run_context_v1 *run,
                                    metask_agentcore_bytes_view_v1 arguments, const metask_agentcore_host_result_sink_v1 *sink,
                                    uint32_t *media, metask_agentcore_owned_bytes_v1 *out) {
    tool_ctx_t *tool = ctx;
    mutex_lock(&gate);
    session_t *session = tool->runtime->sessions;
    while (session && session->handle != run->session) session = session->next;
    uint32_t status = dispatch_request(session, run, tool, sink, arguments, out);
    mutex_unlock(&gate);
    if (media) *media = status == METASK_AGENTCORE_HOST_OK ? tool->media_code : 0;
    return status;
}

static uint32_t host_execute(void *ctx, const metask_agentcore_run_context_v1 *run,
                             metask_agentcore_bytes_view_v1 arguments, metask_agentcore_owned_bytes_v1 *out) {
    return host_stream_execute(ctx, run, arguments, NULL, NULL, out);
}

static uint32_t session_on_ui_request(void *ctx, const metask_agentcore_run_context_v1 *run,
                                      metask_agentcore_bytes_view_v1 request_json, metask_agentcore_owned_bytes_v1 *out) {
    mutex_lock(&gate);
    uint32_t status = dispatch_request(ctx, run, NULL, NULL, request_json, out);
    mutex_unlock(&gate);
    return status;
}

static bool answer(session_t *session, uint64_t id, uint32_t status, owned_t text) {
    bool accepted = false;
    mutex_lock(&gate);
    for (pending_t *p = session->pending; p; p = p->next) {
        if (p->id == id && !p->done && (!p->deadline || monotonic_ms() < p->deadline)) {
            accepted = true;
            p->result = text;
            text.ptr = NULL;
            p->status = status;
            p->done = 1;
            cond_signal(&p->cond);
            break;
        }
    }
    mutex_unlock(&gate);
    free(text.ptr);
    return accepted;
}

static void session_release_response(void *ctx, metask_agentcore_owned_bytes_v1 *owned) {
    (void)ctx;
    free(owned->ptr);
    owned->ptr = NULL;
    owned->len = 0;
}

static void compact_fields(napi_env env, napi_value result, const metask_agentcore_compact_result_v1 *compact) {
    napi_value outcome, usage;
    napi_create_uint32(env, compact->outcome_code, &outcome);
    node_set_field(env, result, "outcomeCode", outcome);
    node_set_field(env, result, "beforeContextTokens", node_unsigned(env, compact->before_context_tokens));
    node_set_field(env, result, "afterContextTokens", node_unsigned(env, compact->after_context_tokens));
    napi_create_object(env, &usage);
    node_set_field(env, usage, "input_tokens", node_unsigned(env, compact->input_tokens));
    node_set_field(env, usage, "output_tokens", node_unsigned(env, compact->output_tokens));
    node_set_field(env, usage, "cache_read_input_tokens", node_unsigned(env, compact->cache_read_input_tokens));
    node_set_field(env, usage, "cache_creation_input_tokens", node_unsigned(env, compact->cache_creation_input_tokens));
    node_set_field(env, result, "usage", usage);
}

static bool start_call(session_t *session, uint64_t id) {
    for (pending_t *p = session->pending; p; p = p->next)
        if (p->id == id) return p->started = !p->done;
    return false;
}

static void session_call_js(napi_env env, napi_value callback, void *context, void *data) {
    session_t *session = (session_t *)context;
    message_t *message = (message_t *)data;
    if (env == NULL) {
        free_message(message);
        return;
    }
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    napi_value argv[8];
    size_t argc = 0;
    if (message->kind == MSG_WRITE) {
        napi_value status;
        napi_create_uint32(env, message->status, &status);
        napi_resolve_deferred(env, message->write_promise, status);
        free_message(message);
        return;
    } else if (message->kind == MSG_TIMEOUT) {
        napi_create_string_utf8(env, "timeout", NAPI_AUTO_LENGTH, &argv[0]);
        argv[1] = node_unsigned(env, message->call_id);
        napi_get_boolean(env, message->run_aborted, &argv[2]);
        argc = 3;
    } else if (message->kind == MSG_EVENT) {
        napi_create_string_utf8(env, "event", NAPI_AUTO_LENGTH, &argv[0]);
        argv[1] = make_string(env, &message->data);
        napi_get_boolean(env, message->is_run_event, &argv[2]);
        argc = 3;
    } else if (message->kind == MSG_CONSTRAINT_RELEASE) {
        napi_create_string_utf8(env, "constraint_release", NAPI_AUTO_LENGTH, &argv[0]);
        napi_create_double(env, (double)message->constraint_id, &argv[1]);
        argc = 2;
    } else if (message->kind == MSG_REQUEST_GATE) {
        napi_create_string_utf8(env, "request_gate", NAPI_AUTO_LENGTH, &argv[0]);
        argv[1] = node_unsigned(env, message->call_id);
        napi_create_object(env, &argv[2]);
        napi_value value;
        napi_create_double(env, (double)message->constraint_id, &value);
        napi_set_named_property(env, argv[2], "constraintId", value);
        napi_create_bigint_uint64(env, message->run_id, &value);
        napi_set_named_property(env, argv[2], "runId", value);
        napi_set_named_property(env, argv[2], "sessionId", make_string(env, &message->data));
        napi_create_bigint_uint64(env, message->max_input_tokens, &value);
        napi_set_named_property(env, argv[2], "maxInputTokens", value);
        napi_create_bigint_uint64(env, message->max_output_tokens, &value);
        napi_set_named_property(env, argv[2], "maxOutputTokens", value);
        argc = 3;
    } else if (message->kind == MSG_PENDING_INPUT) {
        napi_create_string_utf8(env, "pending_input", NAPI_AUTO_LENGTH, &argv[0]);
        argv[1] = node_unsigned(env, message->call_id);
        napi_create_object(env, &argv[2]);
        napi_value value;
        napi_set_named_property(env, argv[2], "sessionId", make_string(env, &message->data));
        napi_create_bigint_uint64(env, message->run_id, &value);
        napi_set_named_property(env, argv[2], "runId", value);
        argc = 3;
    } else if (message->kind == MSG_RUN_THREAD_HOLD) {
        napi_create_string_utf8(env, "run_thread_hold", NAPI_AUTO_LENGTH, &argv[0]);
        argv[1] = node_unsigned(env, message->call_id);
        napi_create_uint32(env, message->status, &argv[2]);
        argc = 3;
    } else if (message->kind == MSG_UI || message->kind == MSG_TOOL) {
        napi_create_string_utf8(env, message->kind == MSG_UI ? "ui" : "tool", NAPI_AUTO_LENGTH, &argv[0]);
        argv[1] = node_unsigned(env, message->call_id);
        argv[2] = make_string(env, &message->data);
        napi_create_uint32(env, message->tool_index, &argv[3]);
        argv[4] = node_unsigned(env, message->run_id);
        argv[5] = make_string(env, &message->session_id);
        mutex_lock(&gate);
        bool cancelled = !start_call(session, message->call_id);
        mutex_unlock(&gate);
        if (cancelled || (message->deadline && monotonic_ms() >= message->deadline)) {
            free_message(message);
            return;
        }
        napi_get_boolean(env, message->deadline != 0, &argv[6]);
        argv[7] = make_string(env, &message->job_id);
        argc = 8;
    } else {
        session->running = 0;
        napi_unref_threadsafe_function(env, session->tsfn);
        release_input(session);
        napi_value result, value;
        napi_create_object(env, &result);
        napi_create_uint32(env, message->status, &value);
        napi_set_named_property(env, result, "status", value);
        napi_create_string_utf8(env, status_name(message->status), NAPI_AUTO_LENGTH, &value);
        napi_set_named_property(env, result, "statusName", value);
        if (message->kind == MSG_COMPACT) {
            session->compact_id = 0;
            compact_fields(env, result, &message->compact);
        } else {
            napi_create_uint32(env, message->result.stop_reason_code, &value);
            napi_set_named_property(env, result, "stopReasonCode", value);
            napi_create_uint32(env, message->result.checkpoint_outcome_code, &value);
            node_set_field(env, result, "checkpointOutcomeCode", value);
            napi_get_boolean(env, (message->result.result_flags & METASK_AGENTCORE_RUN_RESULT_COMPACTION_RECOMMENDED) != 0, &value);
            node_set_field(env, result, "compactionRecommended", value);
            node_set_field(env, result, "durableUsageBytes", node_unsigned(env, message->result.durable_usage_bytes));
            node_set_field(env, result, "requiredCheckpointBytes", node_unsigned(env, message->result.required_checkpoint_bytes));
            napi_create_uint32(env, message->result.turns, &value);
            napi_set_named_property(env, result, "turns", value);
            napi_create_uint32(env, message->result.tool_calls, &value);
            napi_set_named_property(env, result, "toolCalls", value);
            napi_create_uint32(env, message->result.input_accepted_count, &value);
            napi_set_named_property(env, result, "inputAccepted", value);
            napi_create_uint32(env, message->result.input_adopted_count, &value);
            napi_set_named_property(env, result, "inputAdopted", value);
            napi_create_uint32(env, message->result.transcript_outcome_code, &value);
            napi_set_named_property(env, result, "transcriptOutcomeCode", value);
            napi_create_uint32(env, message->result.transcript_error_code, &value);
            napi_set_named_property(env, result, "transcriptErrorCode", value);
        }
        napi_set_named_property(env, result, "diagnostic", make_string(env, &message->data));
        napi_create_string_utf8(env, message->kind == MSG_COMPACT ? "compact" : "done", NAPI_AUTO_LENGTH, &argv[0]);
        argv[1] = result;
        argc = 2;
    }
    session->in_tool_handler = message->kind == MSG_TOOL;
    napi_status called = napi_call_function(env, undefined, callback, argc, argv, NULL);
    session->in_tool_handler = 0;
    if (called != napi_ok) {
        napi_value ignored;
        napi_get_and_clear_last_exception(env, &ignored);
        if (message->call_id) answer(session, message->call_id,
            message->kind == MSG_UI ? METASK_AGENTCORE_UI_UNAVAILABLE : METASK_AGENTCORE_HOST_FAILED, (owned_t){0});
    }
    free_message(message);
}

static void release_session(session_t *session) {
    if (atomic_fetch_sub(&session->refs, 1) == 1) free(session);
}

static void session_finalize(napi_env env, void *data, void *hint) {
    release_session(data);
}

static void unlink_session(session_t *session) {
    runtime_t *runtime = session->runtime;
    mutex_lock(&gate);
    session_t **link = &runtime->sessions;
    while (*link != session) link = &(*link)->next;
    *link = session->next;
    mutex_unlock(&gate);
    release_input(session);
    release_runtime(runtime);
    release_session(session);
}

static void destroy_detached(session_t *session) {
    metask_agentcore_owned_bytes_v1 diagnostic = {0};
    g_api->session->destroy(session->handle, &diagnostic);
    g_api->buffer_release(&diagnostic);
    unlink_session(session);
}

static void cleanup_session(void *data) {
    session_t *session = data;
    mutex_lock(&gate);
    session->detached = 1;
    wake_pending(session, false);
    wake_pending(session, true);
    int running = session->native_running;
    if (running) {
        metask_agentcore_owned_bytes_v1 diagnostic = {0};
        if (session->completion->kind == MSG_COMPACT) g_api->session_control->abort_compact(session->handle, session->compact_id, &diagnostic);
        else request_abort(session, METASK_AGENTCORE_ABORT_USER_REQUEST, &diagnostic);
        g_api->buffer_release(&diagnostic);
    }
    napi_release_threadsafe_function(session->tsfn, napi_tsfn_abort);
    mutex_unlock(&gate);
    if (!running) destroy_detached(session);
}

static session_t *session_handle(napi_env env, napi_value value) {
    void *data = NULL;
    if (napi_get_value_external(env, value, &data) != napi_ok || data == NULL) {
        napi_throw_type_error(env, NULL, "expected a session handle");
        return NULL;
    }
    session_t *session = (session_t *)data;
    if (session->destroyed) {
        napi_throw_error(env, "INVALID_STATE", "session is closed");
        return NULL;
    }
    return session;
}

static int session_has_run_input_constrained(const metask_agentcore_session_api_v1 *table) {
    return metask_agentcore_table_covers(table->struct_size, offsetof(metask_agentcore_session_api_v1, run_input_constrained)) &&
           table->run_input_constrained != NULL;
}

static int session_has_abort_shell(const metask_agentcore_session_api_v1 *table) {
    return metask_agentcore_table_covers(table->struct_size, offsetof(metask_agentcore_session_api_v1, abort_shell)) &&
           table->abort_shell != NULL;
}

static session_t *get_session(napi_env env, napi_value value) {
    session_t *session = session_handle(env, value);
    if (session && session->lifecycle_active) {
        napi_throw_error(env, "BUSY", "a Session lifecycle operation is active");
        return NULL;
    }
    return session;
}

static int read_checkpoint_limits(napi_env env, napi_value value, metask_agentcore_checkpoint_limits_v1 *limits) {
    return read_u64(env, value, "hardBytes", &limits->hard_bytes) &&
        read_u64(env, value, "maxSectionBytes", &limits->max_section_bytes) &&
        read_u64(env, value, "maxStringBytes", &limits->max_string_bytes) &&
        read_u64(env, value, "maxMessages", &limits->max_messages) &&
        read_u64(env, value, "maxBlocksPerMessage", &limits->max_blocks_per_message) &&
        get_property_u32(env, value, "chunkBytes", &limits->chunk_bytes);
}

typedef struct {
    const uint8_t *ptr;
    size_t len;
    size_t offset;
} checkpoint_input_t;

static uint32_t checkpoint_read(void *ctx, uint8_t *destination, uint64_t capacity, uint64_t *read_len) {
    checkpoint_input_t *input = (checkpoint_input_t *)ctx;
    size_t take = input->len - input->offset;
    if (take > capacity) take = (size_t)capacity;
    if (take != 0) memcpy(destination, input->ptr + input->offset, take);
    input->offset += take;
    *read_len = take;
    return METASK_AGENTCORE_CHECKPOINT_IO_OK;
}

static int get_property_checkpoint(napi_env env, napi_value object, const char *name, checkpoint_input_t *out) {
    napi_value value;
    napi_valuetype type;
    napi_typedarray_type element;
    void *data = NULL;
    size_t len = 0;
    if (napi_get_named_property(env, object, name, &value) != napi_ok) return 0;
    if (napi_typeof(env, value, &type) != napi_ok) return 0;
    if (type == napi_undefined || type == napi_null) return 1;
    if (napi_get_typedarray_info(env, value, &element, &len, &data, NULL, NULL) != napi_ok ||
        element != napi_uint8_array || data == NULL || len == 0) {
        napi_throw_type_error(env, NULL, "checkpoint must be a non-empty Uint8Array");
        return 0;
    }
    out->ptr = (const uint8_t *)data;
    out->len = len;
    return 1;
}

static int buffer_view(napi_env env, napi_value item, const char *key, metask_agentcore_bytes_view_v1 *view) {
    napi_value value;
    void *bytes;
    size_t length;
    if (napi_get_named_property(env, item, key, &value) != napi_ok ||
        napi_get_buffer_info(env, value, &bytes, &length) != napi_ok) return 0;
    view->ptr = length ? bytes : NULL;
    view->len = length;
    return 1;
}

typedef struct {
    runtime_t *runtime;
    metask_agentcore_skill_catalog *handle;
} catalog_t;

static void catalog_finalize(napi_env env, void *data, void *hint) {
    catalog_t *catalog = data;
    if (catalog->handle) {
        metask_agentcore_owned_bytes_v1 diagnostic = {0};
        g_api->skill->release_catalog(catalog->handle, &diagnostic);
        g_api->buffer_release(&diagnostic);
    }
    release_runtime(catalog->runtime);
    free(catalog);
}

static int read_catalog_query(napi_env env, napi_value cfg, metask_agentcore_skill_catalog_query_v1 *query,
                              metask_agentcore_skill_source_v1 *sources) {
    napi_value array;
    uint32_t count;
    if (!buffer_view(env, cfg, "workspace", &query->workspace_root) ||
        !buffer_view(env, cfg, "workspaceHome", &query->workspace_home) ||
        !buffer_view(env, cfg, "workspaceEpoch", &query->workspace_epoch) ||
        !get_property_i32(env, cfg, "defaultUserSourcePriority", &query->default_user_source_priority) ||
        !get_property_i32(env, cfg, "defaultWorkspaceSourcePriority", &query->default_workspace_source_priority) ||
        napi_get_named_property(env, cfg, "sources", &array) != napi_ok ||
        napi_get_array_length(env, array, &count) != napi_ok || count > METASK_AGENTCORE_MAX_SKILL_SOURCES_V1) return 0;
    for (uint32_t i = 0; i < count; i++) {
        napi_value item;
        sources[i].struct_size = sizeof(sources[i]);
        if (napi_get_element(env, array, i, &item) != napi_ok ||
            !get_property_u32(env, item, "scope", &sources[i].scope_code) ||
            !buffer_view(env, item, "root", &sources[i].root) ||
            !buffer_view(env, item, "id", &sources[i].source_instance_id) ||
            !get_property_i32(env, item, "priority", &sources[i].priority)) return 0;
    }
    query->additional_sources = count ? sources : NULL;
    query->additional_source_count = count;
    return 1;
}

static napi_value resolve_catalog(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], result, external, json;
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    runtime_t *runtime = get_runtime(env, argv[0]);
    if (!runtime) return NULL;
    metask_agentcore_skill_source_v1 sources[METASK_AGENTCORE_MAX_SKILL_SOURCES_V1] = {0};
    metask_agentcore_skill_catalog_query_v1 query = {.struct_size = sizeof(query)};
    if (argc != 2 || !read_catalog_query(env, argv[1], &query, sources)) {
        napi_throw_type_error(env, NULL, "invalid catalog query");
        return NULL;
    }
    catalog_t *catalog = calloc(1, sizeof(*catalog));
    if (!catalog) {
        napi_throw_error(env, NULL, "out of memory");
        return NULL;
    }
    metask_agentcore_owned_bytes_v1 descriptor = {0}, diagnostic = {0};
    uint32_t status = g_api->skill->resolve_catalog(runtime->handle, &query, &catalog->handle, &descriptor, &diagnostic);
    if (status) {
        free(catalog);
        g_api->buffer_release(&descriptor);
        throw_status(env, "skill.resolve_catalog", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    catalog->runtime = runtime;
    atomic_fetch_add(&runtime->refs, 1);
    napi_status created = napi_create_string_utf8(env, (const char *)descriptor.ptr, descriptor.len, &json);
    g_api->buffer_release(&descriptor);
    if (created != napi_ok || napi_create_object(env, &result) != napi_ok ||
        napi_create_external(env, catalog, catalog_finalize, NULL, &external) != napi_ok) {
        catalog_finalize(env, catalog, NULL);
        napi_throw_error(env, NULL, "cannot create skill catalog");
        return NULL;
    }
    if (!node_set_field(env, result, "handle", external) || !node_set_field(env, result, "json", json)) {
        napi_throw_error(env, NULL, "cannot return skill catalog");
        return NULL;
    }
    return result;
}

static catalog_t *get_catalog(napi_env env, napi_value value) {
    void *data = NULL;
    if (napi_get_value_external(env, value, &data) != napi_ok || !data || !((catalog_t *)data)->handle) {
        napi_throw_type_error(env, NULL, "expected a live skill catalog");
        return NULL;
    }
    return data;
}

static napi_value release_catalog(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    catalog_t *catalog = get_catalog(env, argv[0]);
    if (!catalog) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {0};
    uint32_t status = g_api->skill->release_catalog(catalog->handle, &diagnostic);
    if (status) throw_status(env, "skill.release_catalog", status, &diagnostic);
    else {
        g_api->buffer_release(&diagnostic);
        catalog->handle = NULL;
    }
    return NULL;
}

static int read_skill_binding(napi_env env, napi_value cfg, string_list_t *grants,
                              metask_agentcore_skill_policy_v1 *policy, metask_agentcore_skill_catalog **handle) {
    napi_value value;
    napi_valuetype type;
    if (napi_get_named_property(env, cfg, "catalog", &value) != napi_ok || napi_typeof(env, value, &type) != napi_ok) return 0;
    if (!get_string_list(env, cfg, "grants", grants)) return 0;
    policy->struct_size = sizeof(*policy);
    policy->granted_skill_ids = grants->views;
    policy->granted_skill_id_count = grants->count;
    if (type != napi_null) {
        catalog_t *catalog = get_catalog(env, value);
        if (!catalog) return 0;
        *handle = catalog->handle;
    }
    return 1;
}

static napi_value bind_policy(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (!session) return NULL;
    string_list_t grants = {0};
    metask_agentcore_skill_policy_v1 policy = {0};
    metask_agentcore_skill_catalog *catalog = NULL;
    if (read_skill_binding(env, argv[1], &grants, &policy, &catalog)) {
        metask_agentcore_owned_bytes_v1 diagnostic = {0};
        uint32_t status = g_api->skill->bind_policy(session->handle, catalog, &policy, &diagnostic);
        if (status) throw_status(env, "skill.bind_policy", status, &diagnostic);
        else g_api->buffer_release(&diagnostic);
    }
    free_list(&grants);
    return NULL;
}

typedef struct {
    metask_agentcore_model_capability_v1 models[METASK_AGENTCORE_MAX_MODEL_CAPABILITIES_V1];
    metask_agentcore_model_profile_v1 profiles[METASK_AGENTCORE_MAX_MODEL_CAPABILITIES_V1];
    metask_agentcore_durable_budget_profile_v1 budget;
    metask_agentcore_team_config_v1 team;
    metask_agentcore_mcp_selection_v1 selection;
} host_options_t;

static int read_selection(napi_env env, napi_value array, metask_agentcore_mcp_selection_v1 *selection) {
    uint32_t count;
    if (napi_get_array_length(env, array, &count) != napi_ok || count > METASK_AGENTCORE_MAX_MCP_TOOLS_V1) return 0;
    selection->struct_size = sizeof(*selection);
    if (!count) return 1;
    metask_agentcore_mcp_selector_v1 *selectors = calloc(count, sizeof(*selectors));
    if (!selectors) return 0;
    selection->selectors = selectors;
    selection->selector_count = count;
    for (uint32_t i = 0; i < count; i++) {
        napi_value item = node_element(env, array, i);
        selectors[i].struct_size = sizeof(*selectors);
        if (!read_identity(env, item, "identity", selectors[i].server_binding_identity) ||
            !buffer_view(env, item, "name", &selectors[i].tool_name)) return 0;
    }
    return 1;
}

static int read_host_options(napi_env env, napi_value cfg, host_options_t *storage, metask_agentcore_session_host_config_v1 *host) {
    napi_value array, budget;
    napi_valuetype type;
    uint32_t count;
    napi_value team = node_field(env, cfg, "team"), selection = node_field(env, cfg, "mcpSelection");
    if (napi_typeof(env, team, &type) != napi_ok) return 0;
    if (type == napi_object) {
        metask_agentcore_team_config_v1 *t = &storage->team;
        t->struct_size = sizeof(*t);
        if (!get_property_u32(env, team, "role", &t->role_code) || !buffer_view(env, team, "teamName", &t->team_name) ||
            !buffer_view(env, team, "memberName", &t->member_name) || !buffer_view(env, team, "leadSessionId", &t->lead_session_id) ||
            !buffer_view(env, team, "memberLease", &t->member_lease)) return 0;
        host->team = t;
    }
    if (napi_typeof(env, selection, &type) != napi_ok) return 0;
    if (type == napi_object) {
        if (!read_selection(env, selection, &storage->selection)) return 0;
        host->mcp_selection = &storage->selection;
    }
    if (!get_property_u32(env, cfg, "runJournalMode", &host->run_journal_mode_code) ||
        napi_get_named_property(env, cfg, "modelCapabilities", &array) != napi_ok ||
        napi_get_array_length(env, array, &count) != napi_ok || count > METASK_AGENTCORE_MAX_MODEL_CAPABILITIES_V1) return 0;
    for (uint32_t i = 0; i < count; i++) {
        napi_value item;
        metask_agentcore_model_capability_v1 *model = &storage->models[i];
        uint32_t input, output;
        model->struct_size = sizeof(*model);
        if (napi_get_element(env, array, i, &item) != napi_ok || !buffer_view(env, item, "model", &model->model) ||
            !get_property_u32(env, item, "imageInput", &model->image_input_code) ||
            !get_property_u32(env, item, "maxInputTokens", &input) ||
            !get_property_u32(env, item, "maxTokens", &output)) return 0;
        if (input || output) {
            metask_agentcore_model_profile_v1 *profile = &storage->profiles[i];
            profile->struct_size = sizeof(*profile);
            profile->max_input_tokens = input;
            profile->max_tokens = output;
            model->profile = profile;
        }
    }
    host->model_capabilities = count ? storage->models : NULL;
    host->model_capability_count = count;
    if (napi_get_named_property(env, cfg, "durableBudget", &budget) != napi_ok || napi_typeof(env, budget, &type) != napi_ok) return 0;
    if (type == napi_null) return 1;
    metask_agentcore_durable_budget_profile_v1 *b = &storage->budget;
    b->struct_size = sizeof(*b);
    const struct { const char *name; uint64_t *field; } fields[] = {
        {"hardBytes", &b->hard_bytes}, {"softBytes", &b->soft_bytes}, {"inputCapBytes", &b->input_cap_bytes},
        {"providerRequestCapBytes", &b->provider_request_cap_bytes}, {"providerResultCapBytes", &b->provider_result_cap_bytes},
        {"toolResultCapBytes", &b->tool_result_cap_bytes}, {"mcpResultCapBytes", &b->mcp_result_cap_bytes},
        {"auditReserveBytes", &b->audit_reserve_bytes}, {"terminalReserveBytes", &b->terminal_reserve_bytes},
    };
    for (size_t i = 0; i < sizeof(fields)/sizeof(fields[0]); i++) {
        napi_value value;
        bool lossless;
        if (napi_get_named_property(env, budget, fields[i].name, &value) != napi_ok ||
            napi_get_value_bigint_uint64(env, value, fields[i].field, &lossless) != napi_ok || !lossless) return 0;
    }
    host->durable_budget = b;
    return 1;
}

typedef struct {
    string_list_t allow, ask, deny;
    metask_agentcore_permission_rule_set_v1 rules;
} permission_rules_t;

static int read_rules(napi_env env, napi_value value, permission_rules_t *out) {
    if (!get_string_list(env, value, "allow", &out->allow) ||
        !get_string_list(env, value, "ask", &out->ask) || !get_string_list(env, value, "deny", &out->deny)) return 0;
    out->rules = (metask_agentcore_permission_rule_set_v1){
        .struct_size = sizeof(out->rules),
        .allow = out->allow.views, .allow_count = out->allow.count,
        .ask = out->ask.views, .ask_count = out->ask.count,
        .deny = out->deny.views, .deny_count = out->deny.count,
    };
    return 1;
}

static void free_rules(permission_rules_t *rules) {
    free_list(&rules->allow);
    free_list(&rules->ask);
    free_list(&rules->deny);
}

static napi_value session_create(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    runtime_t *runtime = get_runtime(env, argv[0]);
    if (runtime == NULL) return NULL;
    napi_value cfg = argv[1];

    owned_t api_key = {0}, base_url = {0}, workspace_root = {0}, workspace_home = {0}, model = {0};
    owned_t new_session_id = {0}, saved_session_id = {0}, initial_goal = {0};
    uint32_t callback_flags = 0, pending_input_enabled = 0;
    string_list_t tools = {0};
    permission_rules_t rules = {0};
    prompt_profile_t profile = {0};
    checkpoint_input_t checkpoint = {0};
    host_options_t host_options = {0};
    metask_agentcore_checkpoint_limits_v1 limits = {.struct_size = sizeof(limits)};
    metask_agentcore_skill_policy_v1 skill_policy = {0};
    string_list_t grants = {0};
    metask_agentcore_session_host_config_v1 host;
    memset(&host, 0, sizeof(host));
    host.struct_size = (uint32_t)sizeof(host);
    session_t *session = NULL;
    napi_value external = NULL;
    uint64_t ui_timeout_ms;
    bool has_ui;

    if (!read_u64(env, cfg, "uiTimeoutMs", &ui_timeout_ms) ||
        napi_get_value_bool(env, node_field(env, cfg, "hasUiHandler"), &has_ui) != napi_ok) {
        napi_throw_type_error(env, NULL, "invalid UI options");
        goto done;
    }
    if (!get_property_u32(env, cfg, "provider", &host.provider_kind_code) ||
        !get_property_u32(env, cfg, "protocol", &host.protocol_kind_code) ||
        !get_property_u32(env, cfg, "permissionMode", &host.permission_mode_code) ||
        !get_property_u32(env, cfg, "shell", &host.shell_policy_code) ||
        !get_property_string(env, cfg, "apiKey", &api_key) ||
        !get_property_string(env, cfg, "baseUrl", &base_url) ||
        !get_property_string(env, cfg, "workspaceRoot", &workspace_root) ||
        !get_property_string(env, cfg, "workspaceHome", &workspace_home) ||
        !get_property_string(env, cfg, "newSessionId", &new_session_id) ||
        !get_property_string(env, cfg, "savedSessionId", &saved_session_id) ||
        !get_property_string(env, cfg, "initialGoalJson", &initial_goal) ||
        !get_property_u32(env, cfg, "callbackFlags", &callback_flags) ||
        !get_property_u32(env, cfg, "pendingInputEnabled", &pending_input_enabled) ||
        !get_property_string(env, cfg, "model", &model) ||
        !get_string_list(env, cfg, "tools", &tools) ||
        !read_rules(env, cfg, &rules) ||
        !get_property_prompt_profile(env, cfg, "promptProfile", &profile) ||
        !get_property_checkpoint(env, cfg, "checkpoint", &checkpoint))
        goto done;

    host.api_key = view_of(&api_key);
    host.base_url = view_of(&base_url);
    host.workspace_root = view_of(&workspace_root);
    host.workspace_home = view_of(&workspace_home);
    host.allowed_tools = tools.views;
    host.allowed_tool_count = tools.count;
    if ((checkpoint.ptr && !read_checkpoint_limits(env, node_field(env, cfg, "limits"), &limits)) ||
        !read_host_options(env, cfg, &host_options, &host)) {
        napi_throw_type_error(env, NULL, "invalid session options");
        goto done;
    }
    if (!read_skill_binding(env, cfg, &grants, &skill_policy, &host.skill_catalog)) goto done;
    if (host.skill_catalog) host.skill_policy = &skill_policy;
    if (rules.allow.count || rules.ask.count || rules.deny.count) host.permission_rules = &rules.rules;
    metask_agentcore_session_create_config_v1 config;
    memset(&config, 0, sizeof(config));
    config.struct_size = (uint32_t)sizeof(config);
    config.host = &host;
    config.model = view_of(&model);
    config.new_session_id = view_of(&new_session_id);
    config.saved_session_id = view_of(&saved_session_id);
    if (!get_property_u32(env, cfg, "persistTranscript", &config.persist_transcript) ||
        !get_property_u32(env, cfg, "autoTitleCode", &config.auto_title_code) ||
        !get_property_u32(env, cfg, "syncGateCode", &config.sync_gate_code)) {
        napi_throw_type_error(env, NULL, "invalid saved session options");
        goto done;
    }
    config.prompt_profile = profile.value.struct_size ? &profile.value : NULL;

    session = (session_t *)calloc(1, sizeof(session_t));
    if (session == NULL) {
        napi_throw_error(env, NULL, "out of memory");
        goto done;
    }
    atomic_init(&session->constraint_owners, 0);
    session->ui_timeout_ms = ui_timeout_ms;
    napi_value resource_name;
    napi_create_string_utf8(env, "metacodes.session", NAPI_AUTO_LENGTH, &resource_name);
    if (napi_create_threadsafe_function(env, argv[2], NULL, resource_name, 0, 1, NULL, NULL,
                                        session, session_call_js, &session->tsfn) != napi_ok) {
        napi_throw_error(env, NULL, "cannot create the event dispatcher");
        free(session);
        session = NULL;
        goto done;
    }
    napi_unref_threadsafe_function(env, session->tsfn);

    metask_agentcore_session_callbacks_v1 callbacks;
    memset(&callbacks, 0, sizeof(callbacks));
    callbacks.struct_size = (uint32_t)sizeof(callbacks);
    callbacks.ctx = session;
    callbacks.on_event = session_on_event;
    callbacks.on_ui_request = has_ui ? session_on_ui_request : NULL;
    callbacks.release_response = session_release_response;
    callbacks.flags = callback_flags;
    callbacks.on_pending_input = pending_input_enabled ? session_pending_input : NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status;
    if (checkpoint.ptr) {
        metask_agentcore_checkpoint_source_v1 source = {.struct_size = sizeof(source), .ctx = &checkpoint, .read = checkpoint_read};
        metask_agentcore_session_restore_config_v1 restore = {.struct_size = sizeof(restore), .host = &host, .source = &source, .limits = &limits};
        metask_agentcore_owned_bytes_v1 report = {0};
        status = g_api->session_control->restore(runtime->handle, &restore, &callbacks, &session->handle, &report, &diagnostic);
        if (!status) {
            owned_t bytes = {report.ptr, report.len};
            napi_set_named_property(env, cfg, "restoreReport", make_string(env, &bytes));
        }
        g_api->buffer_release(&report);
    } else if (initial_goal.len != 0) {
        const metask_agentcore_session_control_api_v1 *control = g_api->session_control;
        if (!metask_agentcore_table_covers(control->struct_size, offsetof(metask_agentcore_session_control_api_v1, initialize)) ||
        control->initialize == NULL) {
            napi_release_threadsafe_function(session->tsfn, napi_tsfn_abort);
            free(session);
            session = NULL;
            napi_throw_error(env, NULL, "Session initialization is unavailable in this library");
            goto done;
        }
        metask_agentcore_session_initialize_config_v1 initialize;
        memset(&initialize, 0, sizeof(initialize));
        initialize.struct_size = sizeof(initialize);
        initialize.create_config = &config;
        initialize.initial_goal_json = view_of(&initial_goal);
        status = g_api->session_control->initialize(runtime->handle, &initialize, &callbacks, &session->handle, NULL, &diagnostic);
    } else {
        status = g_api->session->create(runtime->handle, &config, &callbacks, &session->handle, &diagnostic);
    }
    if (status != METASK_AGENTCORE_STATUS_OK) {
        napi_release_threadsafe_function(session->tsfn, napi_tsfn_abort);
        free(session);
        session = NULL;
        if (checkpoint.ptr) throw_status(env, "session.restore", status, &diagnostic);
        else throw_create_status(env, cfg, "session.create", status, &diagnostic);
        goto done;
    }
    g_api->buffer_release(&diagnostic);
    session->runtime = runtime;
    atomic_init(&session->refs, 1);
    atomic_fetch_add(&runtime->refs, 1);
    mutex_lock(&gate);
    session->next = runtime->sessions;
    runtime->sessions = session;
    mutex_unlock(&gate);
    if (napi_add_env_cleanup_hook(env, cleanup_session, session) != napi_ok) {
        cleanup_session(session);
        napi_throw_error(env, NULL, "cannot register session cleanup");
        goto done;
    }
    if (napi_create_external(env, session, session_finalize, NULL, &external) != napi_ok) {
        napi_remove_env_cleanup_hook(env, cleanup_session, session);
        cleanup_session(session);
        goto done;
    }
    atomic_fetch_add(&session->refs, 1);

done:
    free((void *)host_options.selection.selectors);
    free(api_key.ptr);
    free(base_url.ptr);
    free(workspace_root.ptr);
    free(workspace_home.ptr);
    free(model.ptr);
    free(new_session_id.ptr);
    free(saved_session_id.ptr);
    free(initial_goal.ptr);
    free_prompt_profile(&profile);
    free_list(&tools);
    free_rules(&rules);
    free_list(&grants);
    return external;
}

static THREAD_RESULT session_thread(void *arg) {
    session_t *session = arg;
    message_t *message = session->completion;
    metask_agentcore_owned_bytes_v1 diagnostic = {0};
    if (message->kind == MSG_COMPACT) {
        message->compact.struct_size = sizeof(message->compact);
        message->status = g_api->session_control->compact(session->handle, session->compact_id, &message->compact, &diagnostic);
    } else {
        message->result.struct_size = sizeof(message->result);
        if (session->hold_run_thread) run_thread_hold(session, 1);
        mutex_lock(&gate);
        bool aborted = session->cancel_reason != 0;
        mutex_unlock(&gate);
        if (!aborted && session->hold_run_thread) run_thread_hold(session, 2);
        if (aborted) {
            message->result.stop_reason_code = METASK_AGENTCORE_STOP_ABORTED;
        } else if (session->constraints) {
            message->status = g_api->session->run_input_constrained(session->handle, session->run_id, &session->input,
                &session->options, session->constraints, &message->result, &diagnostic);
            release_constraints(session);
        } else message->status = g_api->session->run_input(session->handle, session->run_id, &session->input,
            &session->options, &message->result, &diagnostic);
    }
    message->data = copy_bytes(diagnostic.ptr, (size_t)diagnostic.len);
    g_api->buffer_release(&diagnostic);
    mutex_lock(&gate);
    session->native_running = 0;
    int detached = session->detached;
    enqueue(session, message);
    mutex_unlock(&gate);
    if (detached) destroy_detached(session);
    return THREAD_DONE;
}

static napi_value start_thread(napi_env env, session_t *session, enum message_kind kind) {
    session->completion = calloc(1, sizeof(*session->completion));
    if (!session->completion) {
        release_input(session);
        napi_throw_error(env, NULL, "out of memory");
        return NULL;
    }
    session->completion->kind = kind;
    session->cancel_reason = 0;
    session->native_running = 1;
    session->running = 1;
    napi_ref_threadsafe_function(env, session->tsfn);
    int failed = spawn_detached_thread(session_thread, session, 8 * 1024 * 1024);
    if (failed) {
        free(session->completion);
        session->native_running = 0;
        session->running = 0;
        napi_unref_threadsafe_function(env, session->tsfn);
        release_input(session);
        napi_throw_error(env, NULL, "cannot start the session thread");
    }
    return NULL;
}

static bool read_time_context(napi_env env, napi_value cfg, metask_agentcore_run_options_v1 *options) {
    napi_value value;
    double offset;
    if (!get_property_u32(env, cfg, "timeCode", &options->time_context_code) ||
        napi_get_named_property(env, cfg, "utcOffsetMinutes", &value) != napi_ok ||
        napi_get_value_double(env, value, &offset) != napi_ok ||
        !(offset >= METASK_AGENTCORE_MIN_UTC_OFFSET_MINUTES_V1 && offset <= METASK_AGENTCORE_MAX_UTC_OFFSET_MINUTES_V1) ||
        (int32_t)offset != offset || (offset != 0 && options->time_context_code != METASK_AGENTCORE_TIME_CONTEXT_UTC_OFFSET)) {
        napi_throw_range_error(env, NULL, "invalid utcOffsetMinutes for timeContext");
        return false;
    }
    options->utc_offset_minutes = (int32_t)offset;
    return true;
}

static napi_value session_run(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;

    if (session->running) {
        napi_throw_error(env, "BUSY", "a Run is already active on this session");
        return NULL;
    }
    uint64_t run_id = 0;
    metask_agentcore_run_options_v1 options = {.struct_size = sizeof(options)};
    if (argc != 4 || !get_id(env, argv[1], &run_id) ||
        !get_property_u32(env, argv[3], "turns", &options.max_turns) ||
        !get_property_u32(env, argv[3], "budget", &options.stream_retry_budget) ||
        !read_time_context(env, argv[3], &options)) {
        bool pending = false;
        napi_is_exception_pending(env, &pending);
        if (!pending) napi_throw_type_error(env, NULL, "invalid Run arguments");
        return NULL;
    }
    session->compact_id = 0;
    session->run_id = (uint64_t)run_id;
    uint32_t hold = 0;
    if (!get_run_input(env, argv[2], session) || !get_context_blocks(env, node_field(env, argv[3], "blocks"), &session->payload.context) ||
        !get_property_u32(env, argv[3], "hold", &hold)) {
        release_input(session);
        bool pending = false;
        napi_is_exception_pending(env, &pending);
        if (!pending) napi_throw_type_error(env, NULL, "invalid Run input");
        return NULL;
    }
    session->hold_run_thread = hold != 0;
    session->held_admission = false;
    options.context_blocks = session->payload.context.blocks;
    options.context_block_count = session->payload.context.count;
    session->options = options;
    napi_value policy = node_field(env, argv[3], "constraints");
    napi_valuetype type;
    napi_typeof(env, policy, &type);
    if (type == napi_string) {
        if (!session_has_run_input_constrained(g_api->session)) {
            release_input(session);
            napi_throw_error(env, "UNSUPPORTED", "the library has no per-Run constraints extension");
            return NULL;
        }
        owned_t json;
        if (!get_string(env, policy, &json)) { release_input(session); return NULL; }
        session->constraints = calloc(1, sizeof(*session->constraints));
        if (!session->constraints) { free(json.ptr); goto no_memory; }
        session->constraints->struct_size = sizeof(*session->constraints);
        session->constraints->policy_json = view_of(&json);
        int64_t token;
        if (napi_get_value_int64(env, node_field(env, argv[3], "constraintId"), &token) != napi_ok) {
            release_input(session);
            napi_throw_type_error(env, NULL, "invalid constraint ID");
            return NULL;
        }
        if (token) {
            constraint_context_t *ctx = calloc(1, sizeof(*ctx));
            if (!ctx) goto no_memory;
            ctx->release_message = calloc(1, sizeof(message_t));
            if (!ctx->release_message) { free(ctx); goto no_memory; }
            ctx->id = token;
            ctx->session = session;
            atomic_init(&ctx->refs, 1);
            session->constraints->ctx = ctx;
            session->constraints->on_request = constraint_request;
            session->constraints->retain = constraint_retain;
            session->constraints->release = constraint_release;
        }
    }
    return start_thread(env, session, MSG_DONE);
no_memory:
    release_input(session);
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
}

static napi_value session_compact(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (!session) return NULL;
    if (session->running) {
        napi_throw_error(env, "BUSY", "session is busy");
        return NULL;
    }
    if (!get_uint64(env, argv[1], &session->compact_id)) return NULL;
    return start_thread(env, session, MSG_COMPACT);
}

static napi_value session_abort_compact(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    uint64_t id;
    if (!session || !get_uint64(env, argv[1], &id)) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {0};
    uint32_t status = g_api->session_control->abort_compact(session->handle, id, &diagnostic);
    if (status) throw_status(env, "session.abort_compact", status, &diagnostic);
    else g_api->buffer_release(&diagnostic);
    return NULL;
}

/* sessionAbort(session, runId, reason, answered?) -> the library's status; `answered` receives the ids of the calls the abort ended. */
static napi_value session_abort(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    uint64_t run_id = 0;
    uint32_t reason;
    if (!get_id(env, argv[1], &run_id)) return NULL;
    if (argc < 3 || napi_get_value_uint32(env, argv[2], &reason) != napi_ok) {
        napi_throw_type_error(env, NULL, "expected an abort reason code");
        return NULL;
    }
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status, count = 0;
    mutex_lock(&gate);
    if (session->native_running && !session->compact_id && session->run_id == run_id) {
        for (pending_t *p = argc == 4 ? session->pending : NULL; p; p = p->next)
            if (!p->done && !p->background && !p->synchronous) napi_set_element(env, argv[3], count++, node_unsigned(env, p->id));
        status = request_abort(session, reason, &diagnostic);
    } else status = g_api->session->abort(session->handle, run_id, reason, &diagnostic);
    mutex_unlock(&gate);
    g_api->buffer_release(&diagnostic);
    napi_value value;
    napi_create_string_utf8(env, status_name(status), NAPI_AUTO_LENGTH, &value);
    return value;
}

static napi_value session_abort_shell(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    int64_t operation_id = 0;
    if (argc < 2 || napi_get_value_int64(env, argv[1], &operation_id) != napi_ok || operation_id < 0) {
        napi_throw_type_error(env, NULL, "operationId must be a non-negative integer");
        return NULL;
    }
    if (!session_has_abort_shell(g_api->session)) {
        napi_throw_error(env, "UNSUPPORTED", "the library has no shell abort extension");
        return NULL;
    }
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session->abort_shell(session->handle, (uint64_t)operation_id, &diagnostic);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.abort_shell", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    return NULL;
}

static napi_value session_table_tails(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (g_api == NULL) {
        napi_throw_error(env, "NOT_LOADED", "the AgentCore library is not loaded");
        return NULL;
    }
    uint32_t struct_size = 0;
    bool abort_shell = false;
    if (argc < 2 || napi_get_value_uint32(env, argv[0], &struct_size) != napi_ok ||
        napi_get_value_bool(env, argv[1], &abort_shell) != napi_ok) {
        napi_throw_type_error(env, NULL, "expected (structSize, abortShell)");
        return NULL;
    }
    metask_agentcore_session_api_v1 table = *g_api->session;
    table.struct_size = struct_size;
    if (!abort_shell) table.abort_shell = NULL;
    napi_value result, constrained, shell;
    napi_create_object(env, &result);
    napi_get_boolean(env, session_has_run_input_constrained(&table), &constrained);
    napi_get_boolean(env, session_has_abort_shell(&table), &shell);
    napi_set_named_property(env, result, "runInputConstrained", constrained);
    napi_set_named_property(env, result, "abortShell", shell);
    return result;
}

static napi_value transcript_table_has_import_progress(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (g_api == NULL) {
        napi_throw_error(env, "NOT_LOADED", "the AgentCore library is not loaded");
        return NULL;
    }
    uint32_t struct_size = 0;
    if (argc < 1 || napi_get_value_uint32(env, argv[0], &struct_size) != napi_ok) {
        napi_throw_type_error(env, NULL, "expected (structSize)");
        return NULL;
    }
    if (struct_size > g_api->transcript->struct_size) struct_size = g_api->transcript->struct_size;
    napi_value result;
    napi_get_boolean(env, metask_agentcore_table_covers(struct_size, offsetof(metask_agentcore_transcript_api_v1, import_progress)) &&
                               g_api->transcript->import_progress != NULL, &result);
    return result;
}

/* sessionSubmit(session, runId, inputId, text) -> receipt sequence */
static napi_value session_submit(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    uint64_t run_id = 0, input_id = 0;
    owned_t text;
    if (!get_id(env, argv[1], &run_id) || !get_uint64(env, argv[2], &input_id)) return NULL;
    if (!get_string(env, argv[3], &text)) return NULL;
    metask_agentcore_submitted_input_v1 input;
    memset(&input, 0, sizeof(input));
    input.struct_size = (uint32_t)sizeof(input);
    input.input_id = (uint64_t)input_id;
    input.text = view_of(&text);
    metask_agentcore_input_receipt_v1 receipt;
    memset(&receipt, 0, sizeof(receipt));
    receipt.struct_size = (uint32_t)sizeof(receipt);
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session->submit_input(session->handle, (uint64_t)run_id, &input, &receipt, &diagnostic);
    free(text.ptr);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.submit_input", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    napi_value value;
    napi_create_uint32(env, receipt.sequence, &value);
    return value;
}

/* Zero a secret copy through volatile stores, which the compiler may not
 * drop as dead before free, then release it. */
static void erase_and_free(owned_t *bytes) {
    volatile uint8_t *cursor = bytes->ptr;
    for (size_t i = 0; cursor != NULL && i < bytes->len; i++) cursor[i] = 0;
    free(bytes->ptr);
    bytes->ptr = NULL;
    bytes->len = 0;
}

/* sessionUpdateCredential(session, apiKey): Revision 25. Runs on the JS
 * thread, which also owns destroy, so an update never races the release. */
static napi_value session_update_credential(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    owned_t credential;
    if (!get_string(env, argv[1], &credential)) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session->update_credential(session->handle, view_of(&credential), &diagnostic);
    erase_and_free(&credential);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.update_credential", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    return NULL;
}

enum session_doc { DOC_SESSION, DOC_GOAL, DOC_TEAM, DOC_INBOX };
static napi_value session_document(napi_env env, napi_callback_info info, enum session_doc kind) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    uint32_t status;
    const char *op;
    switch (kind) {
    case DOC_GOAL: op = "goal.get"; status = g_api->goal->get(session->handle, &output, &diagnostic); break;
    case DOC_TEAM: op = "team.describe"; status = g_api->team->describe(session->handle, &output, &diagnostic); break;
    case DOC_INBOX: op = "team.poll"; status = g_api->team->poll(session->handle, &output, &diagnostic); break;
    default: op = "session.describe"; status = g_api->session_control->describe(session->handle, &output, &diagnostic); break;
    }
    if (status != METASK_AGENTCORE_STATUS_OK) {
        g_api->buffer_release(&output);
        throw_status(env, op, status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    napi_value value;
    napi_create_string_utf8(env, output.ptr ? (const char *)output.ptr : "", (size_t)output.len, &value);
    g_api->buffer_release(&output);
    return value;
}

static napi_value session_rename_session(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc != 2) { napi_throw_type_error(env, NULL, "session and request are required"); return NULL; }
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    const metask_agentcore_session_control_api_v1 *control = g_api->session_control;
    if (!metask_agentcore_table_covers(control->struct_size, offsetof(metask_agentcore_session_control_api_v1, rename_session)) ||
        control->rename_session == NULL) {
        napi_throw_error(env, "UNSUPPORTED", "session.rename_session is unavailable in this library");
        return NULL;
    }
    owned_t request;
    if (!get_string(env, argv[1], &request)) return NULL;
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    uint32_t status = control->rename_session(session->handle, view_of(&request), &output, &diagnostic);
    free(request.ptr);
    return json_output(env, "session.rename_session", status, &output, &diagnostic);
}

static napi_value session_handoff(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc != 2) { napi_throw_type_error(env, NULL, "session and request are required"); return NULL; }
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    const metask_agentcore_session_control_api_v1 *control = g_api->session_control;
    if (!metask_agentcore_table_covers(control->struct_size, offsetof(metask_agentcore_session_control_api_v1, handoff)) ||
        control->handoff == NULL) {
        napi_throw_error(env, "UNSUPPORTED", "session.handoff is unavailable in this library");
        return NULL;
    }
    owned_t request;
    if (!get_string(env, argv[1], &request)) return NULL;
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    uint32_t status = control->handoff(session->handle, view_of(&request), &output, &diagnostic);
    free(request.ptr);
    return json_output(env, "session.handoff", status, &output, &diagnostic);
}

static napi_value session_set_run_policy(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc != 2) { napi_throw_type_error(env, NULL, "session and policy are required"); return NULL; }
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    owned_t request;
    if (!get_string(env, argv[1], &request)) return NULL;
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    uint32_t status = g_api->session_control->set_run_policy(session->handle, view_of(&request), &output, &diagnostic);
    free(request.ptr);
    return json_output(env, "session.set_run_policy", status, &output, &diagnostic);
}

static napi_value session_set_route(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc != 2) { napi_throw_type_error(env, NULL, "session and route are required"); return NULL; }
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    owned_t request;
    if (!get_string(env, argv[1], &request)) return NULL;
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    uint32_t status = g_api->session_control->set_route(session->handle, view_of(&request), &output, &diagnostic);
    erase_and_free(&request);
    return json_output(env, "session.set_route", status, &output, &diagnostic);
}

static napi_value session_describe(napi_env env, napi_callback_info info) {
    return session_document(env, info, DOC_SESSION);
}

static napi_value get_goal(napi_env env, napi_callback_info info) {
    return session_document(env, info, DOC_GOAL);
}

static napi_value describe_team(napi_env env, napi_callback_info info) { return session_document(env, info, DOC_TEAM); }
static napi_value poll_team(napi_env env, napi_callback_info info) { return session_document(env, info, DOC_INBOX); }

static napi_value update_mcp_selection(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (!session) return NULL;
    metask_agentcore_mcp_selection_v1 selection = {0};
    if (argc != 2 || !read_selection(env, argv[1], &selection)) {
        free((void *)selection.selectors);
        napi_throw_type_error(env, NULL, "invalid MCP selection");
        return NULL;
    }
    metask_agentcore_owned_bytes_v1 diagnostic = {0};
    uint32_t status = g_api->mcp->update_selection(session->handle, &selection, &diagnostic);
    free((void *)selection.selectors);
    if (status) throw_status(env, "mcp.update_selection", status, &diagnostic);
    else g_api->buffer_release(&diagnostic);
    return NULL;
}

static bool read_goal_values(napi_env env, napi_value cfg, metask_agentcore_bytes_view_v1 *objective, uint64_t *budget) {
    napi_value value;
    bool lossless;
    if (buffer_view(env, cfg, "objective", objective) &&
        napi_get_named_property(env, cfg, "tokenBudget", &value) == napi_ok &&
        napi_get_value_bigint_uint64(env, value, budget, &lossless) == napi_ok && lossless) return true;
    napi_throw_type_error(env, NULL, "invalid goal fields");
    return false;
}

static napi_value set_goal(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    metask_agentcore_goal_set_v1 goal = {.struct_size = sizeof(goal)};
    if (!session || !read_goal_values(env, argv[1], &goal.objective, &goal.token_budget)) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {0};
    uint32_t status = g_api->goal->set(session->handle, &goal, &diagnostic);
    if (status) throw_status(env, "goal.set", status, &diagnostic);
    else g_api->buffer_release(&diagnostic);
    return NULL;
}

static napi_value update_goal(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    metask_agentcore_goal_update_v1 update = {.struct_size = sizeof(update)};
    if (!session || !read_goal_values(env, argv[1], &update.objective, &update.token_budget) ||
        !get_property_u32(env, argv[1], "fields", &update.fields) ||
        !get_property_u32(env, argv[1], "action", &update.action_code)) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {0};
    uint32_t status = g_api->goal->update(session->handle, &update, &diagnostic);
    if (status) throw_status(env, "goal.update", status, &diagnostic);
    else g_api->buffer_release(&diagnostic);
    return NULL;
}

static napi_value clear_goal(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (!session) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {0};
    uint32_t status = g_api->goal->clear(session->handle, &diagnostic);
    if (status) throw_status(env, "goal.clear", status, &diagnostic);
    else g_api->buffer_release(&diagnostic);
    return NULL;
}

static napi_value session_set_prompt_profile(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    napi_valuetype type;
    prompt_profile_t profile = {0};
    if (napi_typeof(env, argv[1], &type) != napi_ok) return NULL;
    if (type != napi_null && !get_prompt_profile(env, argv[1], &profile)) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session_control->set_prompt_profile(
        session->handle, type == napi_null ? NULL : &profile.value, &diagnostic);
    free_prompt_profile(&profile);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.set_prompt_profile", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    return NULL;
}

static napi_value session_update_rules(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (!session) return NULL;
    permission_rules_t rules = {0};
    if (read_rules(env, argv[1], &rules)) {
        metask_agentcore_owned_bytes_v1 diagnostic = {0};
        uint32_t status = g_api->session_control->update_permission_rules(session->handle, &rules.rules, &diagnostic);
        if (status) throw_status(env, "session.update_permission_rules", status, &diagnostic);
        else g_api->buffer_release(&diagnostic);
    }
    free_rules(&rules);
    return NULL;
}

static napi_value session_append_input(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    metask_agentcore_run_input_v1 input;
    memset(&input, 0, sizeof(input));
    input.struct_size = (uint32_t)sizeof(input);
    run_payload_t payload = {0};
    napi_valuetype type;
    if (argc < 2 || napi_typeof(env, argv[1], &type) != napi_ok) return NULL;
    if (type == napi_string) {
        if (!get_string(env, argv[1], &payload.text)) return NULL;
        input.kind_code = METASK_AGENTCORE_RUN_INPUT_TEXT;
        input.text = view_of(&payload.text);
    } else {
        if (!get_input_parts(env, argv[1], &payload.parts)) return NULL;
        input.kind_code = METASK_AGENTCORE_RUN_INPUT_MULTIMODAL;
        input.parts = payload.parts.parts;
        input.part_count = payload.parts.count;
    }
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session_control->append_input(session->handle, &input, &diagnostic);
    if (status != METASK_AGENTCORE_STATUS_OK) throw_status(env, "session.append_input", status, &diagnostic);
    else g_api->buffer_release(&diagnostic);
    free_run_payload(&payload);
    return NULL;
}

typedef struct {
    uint8_t *ptr;
    size_t len;
    size_t capacity;
} checkpoint_output_t;

static uint32_t checkpoint_write(void *ctx, metask_agentcore_bytes_view_v1 bytes) {
    checkpoint_output_t *output = (checkpoint_output_t *)ctx;
    size_t len = (size_t)bytes.len;
    if (len > output->capacity - output->len) {
        size_t capacity = output->capacity == 0 ? 65536 : output->capacity;
        while (capacity - output->len < len) capacity *= 2;
        uint8_t *grown = (uint8_t *)realloc(output->ptr, capacity);
        if (grown == NULL) return METASK_AGENTCORE_CHECKPOINT_IO_FAILED;
        output->ptr = grown;
        output->capacity = capacity;
    }
    if (len != 0) memcpy(output->ptr + output->len, bytes.ptr, len);
    output->len += len;
    return METASK_AGENTCORE_CHECKPOINT_IO_OK;
}

static napi_value session_export(napi_env env, napi_callback_info info, const char *operation,
                                 metask_agentcore_session_export_checkpoint_fn_v1 fn) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    checkpoint_output_t output = {0};
    metask_agentcore_checkpoint_limits_v1 limits = {.struct_size = sizeof(limits)};
    if (argc != 2 || !read_checkpoint_limits(env, argv[1], &limits)) {
        napi_throw_type_error(env, NULL, "invalid checkpoint limits");
        return NULL;
    }
    metask_agentcore_checkpoint_sink_v1 sink;
    memset(&sink, 0, sizeof(sink));
    sink.struct_size = (uint32_t)sizeof(sink);
    sink.ctx = &output;
    sink.write = checkpoint_write;
    metask_agentcore_checkpoint_export_config_v1 config;
    memset(&config, 0, sizeof(config));
    config.struct_size = (uint32_t)sizeof(config);
    config.limits = &limits;
    config.sink = &sink;
    metask_agentcore_checkpoint_export_result_v1 exported;
    memset(&exported, 0, sizeof(exported));
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = fn(session->handle, &config, &exported, &diagnostic);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        free(output.ptr);
        throw_status(env, operation, status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    char digest[sizeof(exported.digest) * 2 + 1];
    for (size_t i = 0; i < sizeof(exported.digest); ++i) snprintf(digest + i * 2, 3, "%02x", exported.digest[i]);
    napi_value result = NULL, data, value;
    if (napi_create_buffer_copy(env, output.len, output.ptr, NULL, &data) == napi_ok) {
        napi_create_object(env, &result);
        napi_set_named_property(env, result, "data", data);
        napi_create_bigint_uint64(env, exported.checkpoint_generation, &value);
        napi_set_named_property(env, result, "checkpointGeneration", value);
        napi_create_string_utf8(env, digest, NAPI_AUTO_LENGTH, &value);
        napi_set_named_property(env, result, "digest", value);
    }
    free(output.ptr);
    return result;
}

static napi_value session_export_checkpoint(napi_env env, napi_callback_info info) {
    return session_export(env, info, "session.export_checkpoint", g_api->session_control->export_checkpoint);
}

static napi_value session_export_state(napi_env env, napi_callback_info info) {
    const metask_agentcore_session_control_api_v1 *control = g_api->session_control;
    if (!metask_agentcore_table_covers(control->struct_size, offsetof(metask_agentcore_session_control_api_v1, export_state)) ||
        control->export_state == NULL) {
        napi_throw_error(env, NULL, "full-state export is unavailable in this library");
        return NULL;
    }
    return session_export(env, info, "session.export_state", control->export_state);
}

static napi_value session_poll_events(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session_control->poll_events(session->handle, &diagnostic);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.poll_events", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    napi_value result;
    napi_get_undefined(env, &result);
    return result;
}

static napi_value session_stop_background(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    if (atomic_load(&session->constraint_owners) != 0) {
        napi_throw_error(env, "BUSY", "leased request callbacks require the async lifecycle method"); return NULL;
    }
    if (session->running) {
        napi_throw_error(env, "BUSY", "cannot stop background jobs while a Session operation is active");
        return NULL;
    }
    if (refuse_in_handler(env, session)) return NULL;

    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->jobs->stop_all(session->handle, &diagnostic);
    end_closing(session);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "jobs.stop_all", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    napi_value result;
    napi_get_undefined(env, &result);
    return result;
}

static napi_value session_list(napi_env env, napi_callback_info info, bool tasks) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    const uint8_t request[] = "{}";
    metask_agentcore_bytes_view_v1 view = {request, 2};
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    metask_agentcore_session_json_request_fn_v1 slot = tasks ? g_api->jobs->list_tasks : g_api->jobs->list;
    uint32_t status = slot(session->handle, view, &output, &diagnostic);
    return json_output(env, tasks ? "jobs.list_tasks" : "jobs.list", status, &output, &diagnostic);
}

static napi_value session_list_tasks(napi_env env, napi_callback_info info) {
    return session_list(env, info, true);
}

static napi_value session_list_jobs(napi_env env, napi_callback_info info) {
    return session_list(env, info, false);
}

static napi_value session_abort_teamwork_interview(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    if (argc != 2) { napi_throw_type_error(env, NULL, "session and request are required"); return NULL; }
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    owned_t request;
    if (!get_string(env, argv[1], &request)) return NULL;
    metask_agentcore_owned_bytes_v1 output = {NULL, 0}, diagnostic = {NULL, 0};
    uint32_t status = g_api->teamwork->abort_interview(session->handle, view_of(&request), &output, &diagnostic);
    free(request.ptr);
    return json_output(env, "teamwork.abort_interview", status, &output, &diagnostic);
}

static napi_value session_set_model(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    owned_t model;
    if (!get_string(env, argv[1], &model)) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session_control->set_model(session->handle, view_of(&model), &diagnostic);
    free(model.ptr);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.set_model", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    return NULL;
}

static napi_value session_set_permission_mode(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    uint32_t mode = 0;
    napi_get_value_uint32(env, argv[1], &mode);
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session_control->update_permission_mode(session->handle, mode, &diagnostic);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.update_permission_mode", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    return NULL;
}

static napi_value session_rewind_to_user_message(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    uint64_t position;
    if (!get_id(env, argv[1], &position)) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session_control->rewind_to_user_message(session->handle, (uint64_t)position, &diagnostic);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.rewind_to_user_message", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    return NULL;
}

static napi_value session_destroy(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (session == NULL) return NULL;
    if (atomic_load(&session->constraint_owners) != 0) {
        napi_throw_error(env, "BUSY", "leased request callbacks require the async lifecycle method"); return NULL;
    }
    if (session->running) {
        napi_throw_error(env, "BUSY", "cannot close a session while a Run or compaction is active");
        return NULL;
    }
    if (refuse_in_handler(env, session)) return NULL;
    metask_agentcore_owned_bytes_v1 diagnostic = {NULL, 0};
    uint32_t status = g_api->session->destroy(session->handle, &diagnostic);
    if (status != METASK_AGENTCORE_STATUS_OK) {
        throw_status(env, "session.destroy", status, &diagnostic);
        return NULL;
    }
    g_api->buffer_release(&diagnostic);
    session->destroyed = 1;
    napi_remove_env_cleanup_hook(env, cleanup_session, session);
    napi_release_threadsafe_function(session->tsfn, napi_tsfn_release);
    unlink_session(session);
    return NULL;
}

typedef struct {
    session_t *session;
    int destroy;
    uint32_t status;
    metask_agentcore_owned_bytes_v1 diagnostic;
    napi_deferred deferred;
    napi_async_work work;
    napi_ref owner;
} lifecycle_work_t;

static void lifecycle_execute(napi_env env, void *raw) {
    (void)env;
    lifecycle_work_t *work = (lifecycle_work_t *)raw;
    work->status = work->destroy
        ? g_api->session->destroy(work->session->handle, &work->diagnostic)
        : g_api->jobs->stop_all(work->session->handle, &work->diagnostic);
}

static void lifecycle_complete(napi_env env, napi_status completion, void *raw) {
    lifecycle_work_t *work = (lifecycle_work_t *)raw;
    if (!work->destroy) end_closing(work->session);
    work->session->running = 0;
    work->session->lifecycle_active = 0;
    if (completion == napi_ok && work->status == METASK_AGENTCORE_STATUS_OK) {
        if (work->destroy) {
            work->session->destroyed = 1;
            work->session->handle = NULL;
            napi_remove_env_cleanup_hook(env, cleanup_session, work->session);
            napi_release_threadsafe_function(work->session->tsfn, napi_tsfn_release);
            unlink_session(work->session);
        }
        napi_value value;
        napi_get_undefined(env, &value);
        napi_resolve_deferred(env, work->deferred, value);
        g_api->buffer_release(&work->diagnostic);
    } else {
        if (completion != napi_ok) work->status = METASK_AGENTCORE_STATUS_INTERNAL_ERROR;
        throw_status(env, work->destroy ? "session.destroy" : "jobs.stop_all", work->status, &work->diagnostic);
        napi_value error;
        napi_get_and_clear_last_exception(env, &error);
        napi_reject_deferred(env, work->deferred, error);
    }
    napi_delete_reference(env, work->owner);
    napi_delete_async_work(env, work->work);
    free(work);
}

static napi_value session_lifecycle_async(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    void *mode = NULL;
    napi_get_cb_info(env, info, &argc, argv, NULL, &mode);
    session_t *session = get_session(env, argv[0]);
    if (!session) return NULL;
    if (session->running) { napi_throw_error(env,"BUSY","a Session operation is already active"); return NULL; }
    if (refuse_in_handler(env, session)) return NULL;
    lifecycle_work_t *work = calloc(1,sizeof(*work));
    if (!work) { napi_throw_error(env,NULL,"out of memory"); return NULL; }
    work->session = session;
    work->destroy = mode != NULL;
    work->status = METASK_AGENTCORE_STATUS_INTERNAL_ERROR;
    napi_value promise, name;
    napi_create_string_utf8(env,"AgentCore lifecycle",NAPI_AUTO_LENGTH,&name);
    napi_create_promise(env,&work->deferred,&promise);
    napi_create_reference(env,argv[0],1,&work->owner);
    if (napi_create_async_work(env,NULL,name,lifecycle_execute,lifecycle_complete,work,&work->work) != napi_ok || napi_queue_async_work(env,work->work) != napi_ok) {
        if (work->work) napi_delete_async_work(env,work->work);
        napi_delete_reference(env,work->owner);
        free(work); napi_throw_error(env,NULL,"cannot queue Session lifecycle work"); return NULL;
    }
    session->running = 1;
    session->lifecycle_active = 1;
    return promise;
}

static napi_value complete_call(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = session_handle(env, argv[0]);
    uint64_t id;
    uint32_t status;
    owned_t text;
    if (!session || !get_id(env, argv[1], &id) ||
        napi_get_value_uint32(env, argv[2], &status) != napi_ok || !get_string(env, argv[3], &text)) return NULL;
    napi_value accepted;
    napi_get_boolean(env, answer(session, id, status, text), &accepted);
    return accepted;
}

static napi_value write_chunk(napi_env env, napi_callback_info info) {
    size_t argc = 3, len;
    napi_value argv[3], promise;
    void *bytes;
    uint64_t id;
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    session_t *session = get_session(env, argv[0]);
    if (!session || !get_id(env, argv[1], &id) || napi_get_buffer_info(env, argv[2], &bytes, &len) != napi_ok) return NULL;
    message_t *write = calloc(1, sizeof(*write));
    if (!write || (len && !(write->data = copy_bytes(bytes, len)).ptr)) {
        free(write);
        napi_throw_error(env, NULL, "out of memory");
        return NULL;
    }
    write->kind = MSG_WRITE;
    if (napi_create_promise(env, &write->write_promise, &promise) != napi_ok) {
        free_message(write);
        return NULL;
    }
    mutex_lock(&gate);
    for (pending_t *p = session->pending; p; p = p->next) {
        if (p->id == id && p->streaming && !p->done) {
            if (p->last_write) p->last_write->next_write = write;
            else p->first_write = write;
            p->last_write = write;
            cond_signal(&p->cond);
            mutex_unlock(&gate);
            return promise;
        }
    }
    mutex_unlock(&gate);
    napi_value closed;
    napi_create_uint32(env, METASK_AGENTCORE_HOST_SINK_CLOSED, &closed);
    napi_resolve_deferred(env, write->write_promise, closed);
    free_message(write);
    return promise;
}

static napi_value load_locked(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    owned_t path;
    if (!get_string(env, argv[0], &path)) return NULL;
    if (path.ptr == NULL) {
        napi_throw_type_error(env, NULL, "library path required");
        return NULL;
    }
    char error[512];
    library_t library = open_library((const char *)path.ptr, error, sizeof error);
    free(path.ptr);
    if (library == NULL) {
        napi_throw_error(env, "LOAD_FAILED", error);
        return NULL;
    }
    const void *(*get_api)(uint32_t) = (const void *(*)(uint32_t))library_symbol(library, "metask_agentcore_get_api");
    if (get_api == NULL) {
        close_library(library);
        napi_throw_error(env, "LOAD_FAILED", "metask_agentcore_get_api not exported");
        return NULL;
    }
    const metask_agentcore_api_v1 *api = (const metask_agentcore_api_v1 *)get_api(METASK_AGENTCORE_ABI_V1_EXTENSIONS);
    if (!api) api = (const metask_agentcore_api_v1 *)get_api(METASK_AGENTCORE_ABI_V1);
    if (!metask_agentcore_api_v1_is_compatible(api)) {
        close_library(library);
        napi_throw_error(env, "ABI_MISMATCH",
                         "library does not provide the expected AgentCore ABI revision and layout");
        return NULL;
    }
    if (g_api == NULL) {
        g_api = api;
    } else {
        int different = g_api != api;
        close_library(library);
        if (different) {
            napi_throw_error(env, "ABI_MISMATCH", "another AgentCore library is already loaded in this process");
            return NULL;
        }
    }
    napi_value value;
    napi_create_uint32(env, g_api->abi_revision, &value);
    return value;
}

static napi_value load_library(napi_env env, napi_callback_info info) {
    mutex_lock(&gate);
    napi_value revision = load_locked(env, info);
    mutex_unlock(&gate);
    return revision;
}

#define EXPORT(name, function)                                              \
    do {                                                                    \
        napi_value fn;                                                      \
        napi_create_function(env, name, NAPI_AUTO_LENGTH, function, NULL, &fn); \
        napi_set_named_property(env, exports, name, fn);                    \
    } while (0)

NAPI_MODULE_INIT() {
#ifdef _WIN32
    if (!load_host_api()) return NULL;
#endif
    mutex_lock(&gate);
    static int pinned;
    if (!pinned) pinned = pin_addon((void *)&load_library);
    mutex_unlock(&gate);
    if (!pinned) {
        napi_throw_error(env, "LOAD_FAILED", "cannot pin Node addon");
        return NULL;
    }
    mcp_environment_t *owner = calloc(1, sizeof(*owner));
    if (!owner) { napi_throw_error(env, NULL, "out of memory"); return NULL; }
    atomic_init(&owner->refs, 1);
    atomic_init(&owner->stopping, false);
    if (napi_set_instance_data(env, owner, release_mcp_environment, NULL) != napi_ok) { free(owner); return NULL; }
    if (napi_add_env_cleanup_hook(env, stop_mcp_environment, owner) != napi_ok) return NULL;
    EXPORT("load", load_library);
    EXPORT("runtimeCreate", runtime_create);
    EXPORT("runtimeDestroy", runtime_destroy);
    EXPORT("mcpReply", mcp_reply);
    EXPORT("applyMcp", apply_mcp);
    EXPORT("listSessions", list_sessions);
    EXPORT("readMessages", read_messages);
    EXPORT("resolveSessionId", resolve_session_id);
    EXPORT("importSession", import_session);
    EXPORT("deleteSession", delete_session);
    EXPORT("exportSession", export_session);
    EXPORT("renameSession", rename_saved_session);
    EXPORT("setArchived", set_archived);
    EXPORT("migrateSessions", migrate_sessions);
    EXPORT("sessionOccupancy", session_occupancy);
    EXPORT("requestHandoff", request_handoff);
    EXPORT("importProgress", import_progress);
    EXPORT("describeDirectories", describe_directories);
    EXPORT("refreshMcp", refresh_mcp);
    EXPORT("updateMcpSelection", update_mcp_selection);
    EXPORT("describeTeam", describe_team);
    EXPORT("pollTeam", poll_team);
    EXPORT("resolveCatalog", resolve_catalog);
    EXPORT("releaseCatalog", release_catalog);
    EXPORT("bindPolicy", bind_policy);
    EXPORT("sessionCreate", session_create);
    EXPORT("sessionExportCheckpoint", session_export_checkpoint);
    EXPORT("sessionExportState", session_export_state);
    EXPORT("sessionRun", session_run);
    EXPORT("sessionCompact", session_compact);
    EXPORT("sessionAbortCompact", session_abort_compact);
    EXPORT("sessionAbort", session_abort);
    EXPORT("sessionAbortShell", session_abort_shell);
    EXPORT("sessionTableTails", session_table_tails);
    EXPORT("transcriptTableHasImportProgress", transcript_table_has_import_progress);
    EXPORT("sessionSubmit", session_submit);
    EXPORT("sessionUpdateCredential", session_update_credential);
    EXPORT("sessionDescribe", session_describe);
    EXPORT("getGoal", get_goal);
    EXPORT("setGoal", set_goal);
    EXPORT("updateGoal", update_goal);
    EXPORT("clearGoal", clear_goal);
    EXPORT("sessionSetPromptProfile", session_set_prompt_profile);
    EXPORT("sessionUpdatePermissionRules", session_update_rules);
    EXPORT("sessionSetModel", session_set_model);
    EXPORT("sessionSetPermissionMode", session_set_permission_mode);
    EXPORT("sessionRewindToUserMessage", session_rewind_to_user_message);
    EXPORT("sessionDestroy", session_destroy);
    EXPORT("runtimeConnectConfigured", runtime_connect_configured);
    EXPORT("runtimeDescribeMcp", runtime_describe_mcp);
    EXPORT("sessionRenameSession", session_rename_session);
    EXPORT("sessionHandoff", session_handoff);
    EXPORT("sessionSetRunPolicy", session_set_run_policy);
    EXPORT("sessionSetRoute", session_set_route);
    EXPORT("sessionAbortTeamworkInterview", session_abort_teamwork_interview);
    EXPORT("sessionListJobs", session_list_jobs);
    EXPORT("sessionListTasks", session_list_tasks);
    EXPORT("sessionStopBackground", session_stop_background);
    EXPORT("sessionPollEvents", session_poll_events);
    EXPORT("sessionAppendInput", session_append_input);
    napi_value lifecycle;
    napi_create_function(env,"sessionDestroyAsync",NAPI_AUTO_LENGTH,session_lifecycle_async,(void *)1,&lifecycle);
    napi_set_named_property(env,exports,"sessionDestroyAsync",lifecycle);
    napi_create_function(env,"sessionStopBackgroundAsync",NAPI_AUTO_LENGTH,session_lifecycle_async,NULL,&lifecycle);
    napi_set_named_property(env,exports,"sessionStopBackgroundAsync",lifecycle);

    EXPORT("completeCall", complete_call);
    EXPORT("writeChunk", write_chunk);
    napi_value revision;
    napi_create_uint32(env, METASK_AGENTCORE_ABI_REVISION, &revision);
    napi_set_named_property(env, exports, "abiRevision", revision);
    return exports;
}
