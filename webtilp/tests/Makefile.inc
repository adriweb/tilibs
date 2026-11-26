NODE_TESTS := $(wildcard tests/frontend/test_*.js tests/frontend/test_*.cjs \
                         tests/protocol/test_*.js tests/runtime/test_*.js)
WASM_TESTS := tests/wasm
BROWSER_TESTS := tests/browser

test: test-native test-js test-locales

test-native:
	@set -e; test_dir=$$(mktemp -d); trap 'rm -rf "$$test_dir"' EXIT; \
	for suite in hp_prime_app ti_backup_vat webtilp_json; do \
		$(CXX) -std=c++17 -Wall -Wextra -Werror "$$suite.cpp" "tests/native/test_$$suite.cpp" -o "$$test_dir/$$suite"; \
		"$$test_dir/$$suite"; \
	done

test-js:
	$(NODE) --check < sw.js.in
	@set -e; for file in $(APP_JS_SRC) evo_webusb_serial.js sharp_backend.js tools/sharp_native.cjs \
		sharp_legacy_backend.js sharp_usb.js sharp_files.js rm_loader_backend.js rm_loader_ui.js \
		$(HP_LEGACY_JS_SRC) $(NUMWORKS_JS_SRC) $(NUMWORKS_JS_MODULES) $(NUMWORKS_JS_ENTRY) \
		$(wildcard $(BROWSER_TESTS)/fixtures/*.js); do $(NODE) --check "$$file"; done
	@set -e; for suite in $(NODE_TESTS); do echo "$$suite"; $(NODE) "$$suite"; done

test-locales:
	python3 i18n/check.py

test-wasm: $(TARGET) test-ti-catalog-wasm test-var-send-wasm test-var-names-wasm \
           test-ti86-os-wasm test-flash-gc-wasm test-accessory-flash-wasm \
           test-receive-bounds-wasm test-ti-link-wasm
	$(NODE) $(WASM_TESTS)/test_wasm_startup.cjs
	$(NODE) $(WASM_TESTS)/test_backup_vat_wasm.cjs
	$(NODE) $(WASM_TESTS)/test_debug_log_wasm.cjs $(TARGET)
	$(NODE) tests/runtime/test_evo_webusb_serial.js $(TARGET)
	$(NODE) tests/frontend/test_file_picker.js $(TARGET)

test-converters-wasm: test-python-bytecode-wasm test-preview-wasm

test-python-bytecode-wasm:
	$(NODE) tests/frontend/test_python_bytecode.cjs --wasm

test-preview-wasm:
	$(NODE) $(WASM_TESTS)/test_preview_wasm.cjs

# Each harness supplies its own main, either directly or through wasm_test_main.cpp.
define run_wasm_harness
	@set -e; test_dir=$$(mktemp -d); trap 'rm -rf "$$test_dir"' EXIT; \
	$(EMCC) $(CXXFLAGS) -DWEBTILP_NO_MAIN $(addprefix $(WASM_TESTS)/,$(2)) $(SRC) $(INCLUDES) $(LIBS) \
		-o "$$test_dir/harness.js" $(EMCCFLAGS) $(3); \
	$(NODE) $(WASM_TESTS)/$(1).cjs "$$test_dir/harness.js"
endef

READER_ALLOC_WRAPPERS := -Wl,--wrap=g_free -Wl,--wrap=tifiles_content_create_regular -Wl,--wrap=tifiles_content_create_flash

test-ti-catalog-wasm:
	$(call run_wasm_harness,test_ti_file_catalog_wasm,wasm_test_main.cpp test_ti_file_catalog_wasm.cpp)

test-var-send-wasm:
	$(call run_wasm_harness,test_var_send_wasm,wasm_test_main.cpp test_var_send_wasm.cpp test_ti_reader_failures_wasm.cpp,$(READER_ALLOC_WRAPPERS))

test-flash-gc-wasm:
	$(call run_wasm_harness,test_flash_gc_wasm,test_flash_gc_wasm.cpp)

test-var-names-wasm:
	$(call run_wasm_harness,test_var_names_wasm,test_var_names_wasm.cpp)

test-ti86-os-wasm:
	$(call run_wasm_harness,test_ti86_os_wasm,test_ti86_os_wasm.cpp)

test-accessory-flash-wasm:
	$(call run_wasm_harness,test_accessory_flash_wasm,test_accessory_flash_wasm.cpp)

test-receive-bounds-wasm:
	@set -e; test_dir=$$(mktemp -d); trap 'rm -rf "$$test_dir"' EXIT; \
	$(EMCC) $(CXXFLAGS) $(LIBTICALCS_DIR)/tests/test_receive_bounds.cc $(INCLUDES) $(LIBS) \
		-o "$$test_dir/receive_bounds.js" --bind -sASYNCIFY=1 -sALLOW_MEMORY_GROWTH=1 \
		-sSTACK_SIZE=5242880 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=2 -sPROXY_TO_PTHREAD=1; \
	$(NODE) "$$test_dir/receive_bounds.js"

test-ti-link-wasm: $(TARGET)
	$(NODE) $(WASM_TESTS)/test_ti_link_wasm.cjs $(TARGET)

test-silverlink-wasm: test-ti-link-wasm

bundle-test:
	$(NODE) $(BROWSER_TESTS)/build_frontend_test_bundle.cjs "$(BUN)"

bundle-test-prod:
	$(NODE) $(BROWSER_TESTS)/build_frontend_test_bundle.cjs "$(BUN)" --minify

test-browser: bundle-dev bundle-test
	$(NODE) $(BROWSER_TESTS)/test_browser_frontend.cjs

test-browser-prod: bundle-prod bundle-test-prod
	$(NODE) $(BROWSER_TESTS)/test_browser_frontend.cjs

.PHONY: test test-native test-js test-locales test-wasm test-converters-wasm \
        test-python-bytecode-wasm test-preview-wasm test-ti-catalog-wasm test-var-send-wasm \
        test-flash-gc-wasm test-var-names-wasm test-ti86-os-wasm test-accessory-flash-wasm \
        test-receive-bounds-wasm \
        test-ti-link-wasm test-silverlink-wasm bundle-test bundle-test-prod test-browser test-browser-prod
