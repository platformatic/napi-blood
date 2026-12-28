#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <windows.h>
static void* get_sym(const char* name) {
    HMODULE h = GetModuleHandleA(NULL);
    void* p = h ? (void*)GetProcAddress((HMODULE)h, name) : 0;
    if (!p) {
        h = GetModuleHandleA("node.dll");
        p = h ? (void*)GetProcAddress((HMODULE)h, name) : 0;
    }
    return p;
}
#else
#include <dlfcn.h>
static void* get_sym(const char* name) {
    return dlsym(RTLD_DEFAULT, name);
}
#endif
typedef void* napi_env;
typedef void* napi_value;
typedef void* napi_callback_info;
typedef int32_t napi_status;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void* (*resolve_fn)(const char*);
#define LOAD(name) static resolve_fn f = 0; if (!f) f = get_sym(name)
napi_status napi_create_int64(napi_env env, int64_t value, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, int64_t, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_create_int64");
    return fn(env, value, result);
}
napi_status napi_get_value_int64(napi_env env, napi_value value, int64_t* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, int64_t*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_value_int64");
    return fn(env, value, result);
}
napi_status napi_get_value_string_utf8(napi_env env, napi_value value, char* buf, size_t bufsize, size_t* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, char*, size_t, size_t*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_value_string_utf8");
    return fn(env, value, buf, bufsize, result);
}
napi_status napi_create_string_utf8(napi_env env, const char* str, size_t length, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, const char*, size_t, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_create_string_utf8");
    return fn(env, str, length, result);
}
napi_status blood_napi_create_string(napi_env env, const char* data, size_t len, napi_value* result) {
    char* tmp = (char*)malloc(len + 1);
    if (!tmp) return 1;
    if (len) memcpy(tmp, data, len);
    tmp[len] = 0;
    napi_status st = napi_create_string_utf8(env, tmp, len, result);
    free(tmp);
    return st;
}
napi_status blood_napi_get_string(napi_env env, napi_value value, char* buf, size_t cap, size_t* out_len) {
    return napi_get_value_string_utf8(env, value, buf, cap, out_len);
}
napi_status napi_create_function(napi_env env, const char* name, size_t length, napi_callback cb, void* data, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, const char*, size_t, napi_callback, void*, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_create_function");
    return fn(env, name, length, cb, data, result);
}
napi_status napi_set_named_property(napi_env env, napi_value object, const char* name, napi_value value) {
    typedef napi_status (*fn_t)(napi_env, napi_value, const char*, napi_value);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_set_named_property");
    return fn(env, object, name, value);
}
napi_status blood_napi_create_function(napi_env env, const char* name, size_t len, napi_callback cb, void* data, napi_value* result) {
    char* tmp = (char*)malloc(len + 1);
    if (!tmp) return 1;
    if (len) memcpy(tmp, name, len);
    tmp[len] = 0;
    napi_status st = napi_create_function(env, tmp, len, cb, data, result);
    free(tmp);
    return st;
}
napi_status blood_napi_set_named_property(napi_env env, napi_value object, const char* name, size_t len, napi_value value) {
    char* tmp = (char*)malloc(len + 1);
    if (!tmp) return 1;
    if (len) memcpy(tmp, name, len);
    tmp[len] = 0;
    napi_status st = napi_set_named_property(env, object, tmp, value);
    free(tmp);
    return st;
}
napi_status blood_napi_get_cb_args(napi_env env, napi_callback_info info, napi_value* argv, size_t cap, size_t* out_argc) {
    typedef napi_status (*fn_t)(napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_cb_info");
    size_t argc = cap;
    napi_status st = fn(env, info, &argc, argv, 0, 0);
    if (out_argc) *out_argc = argc;
    return st;
}
napi_status blood_napi_get_string_len(napi_env env, napi_value value, size_t* out_len) {
    return napi_get_value_string_utf8(env, value, 0, 0, out_len);
}
napi_status blood_napi_get_arg_count(napi_env env, napi_callback_info info, uint32_t* out) {
    typedef napi_status (*fn_t)(napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_cb_info");
    size_t argc = 0;
    napi_status st = fn(env, info, &argc, 0, 0, 0);
    if (st == 0 && out) *out = (uint32_t)argc;
    return st;
}
napi_status blood_napi_get_arg(napi_env env, napi_callback_info info, uint32_t index, napi_value* out) {
    typedef napi_status (*fn_t)(napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_cb_info");
    size_t argc = 0;
    napi_status st = fn(env, info, &argc, 0, 0, 0);
    if (st != 0) return st;
    if (index >= argc) return 1;
    napi_value stack[16];
    napi_value* argv = stack;
    int heap = 0;
    if (argc > 16) { argv = (napi_value*)malloc(argc * sizeof(napi_value)); heap = argv != 0; if (!heap) return 1; }
    size_t n = argc;
    st = fn(env, info, &n, argv, 0, 0);
    if (st == 0 && out && index < n) *out = argv[index];
    if (heap) free(argv);
    return st;
}
napi_status blood_napi_throw_blood_error(napi_env env) {
    typedef napi_status (*fn_t)(napi_env, const char*, const char*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_throw_error");
    return fn ? fn(env, "ERR_BLOOD", "Blood native function failed") : 1;
}
napi_status napi_create_int32(napi_env env, int32_t value, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, int32_t, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_create_int32");
    return fn(env, value, result);
}
napi_status napi_create_uint32(napi_env env, uint32_t value, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, uint32_t, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_create_uint32");
    return fn(env, value, result);
}
napi_status napi_create_double(napi_env env, double value, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, double, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_create_double");
    return fn(env, value, result);
}
napi_status napi_get_boolean(napi_env env, bool value, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, bool, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_boolean");
    return fn(env, value, result);
}
napi_status napi_get_undefined(napi_env env, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_undefined");
    return fn(env, result);
}
napi_status napi_get_value_int32(napi_env env, napi_value value, int32_t* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, int32_t*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_value_int32");
    return fn(env, value, result);
}
napi_status napi_get_value_uint32(napi_env env, napi_value value, uint32_t* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, uint32_t*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_value_uint32");
    return fn(env, value, result);
}
napi_status napi_get_value_double(napi_env env, napi_value value, double* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, double*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_value_double");
    return fn(env, value, result);
}
napi_status napi_get_value_bool(napi_env env, napi_value value, bool* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, bool*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_value_bool");
    return fn(env, value, result);
}
napi_status napi_typeof(napi_env env, napi_value value, int* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, int*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_typeof");
    return fn(env, value, result);
}
napi_status napi_get_array_length(napi_env env, napi_value value, uint32_t* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, uint32_t*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_array_length");
    return fn(env, value, result);
}
napi_status napi_get_element(napi_env env, napi_value object, uint32_t index, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value, uint32_t, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_element");
    return fn(env, object, index, result);
}
napi_status napi_create_array_with_length(napi_env env, size_t length, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, size_t, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_create_array_with_length");
    return fn(env, length, result);
}
napi_status napi_set_element(napi_env env, napi_value object, uint32_t index, napi_value value) {
    typedef napi_status (*fn_t)(napi_env, napi_value, uint32_t, napi_value);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_set_element");
    return fn(env, object, index, value);
}
napi_status napi_get_null(napi_env env, napi_value* result) {
    typedef napi_status (*fn_t)(napi_env, napi_value*);
    static fn_t fn = 0; if (!fn) fn = (fn_t)get_sym("napi_get_null");
    return fn(env, result);
}
