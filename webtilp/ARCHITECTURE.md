# WebTILP architecture

WebTILP keeps calculator protocols in their existing libraries and browser
backends. The C++ and JavaScript entry points compose those implementations.

## Native bridge

| Module | Owns |
| --- | --- |
| `webtilp.cpp`, `webtilp.h` | Exported C ABI and argument forwarding. Existing export names and signatures remain stable. |
| `ti_session` | Cable/calculator handles, attachment, readiness, settings, model changes, diagnostics, and progress. |
| `ti_operations` | Calculator operations, directory traversal and streaming, receive paths, clock, screenshot, Nspire Live View, and backup operations. |
| `ti_file_catalog` | Typed file/entry descriptions and serialization for file inspection, extracted bundles, and directory entries. |
| `ti_file_io` | Owning file-reader adapters and selected-entry construction. |
| `ti_transfers` | Transfer dispatch, shared preparation, folder/location overrides, TI-82/85 batch completion, and Evo flash garbage-collection retries. |
| `ti_backup_vat` | Dependency-free TI-82/85 backup parsing. |
| `webtilp_json` | Bounded JSON escaping shared by the TI, HP Prime, and Casio bridges. |

File metadata distinguishes the source model that defines a variable's type,
the representation into which its name was converted by the reader, and the
destination model that determines transfer policy. These are separate concerns
even when they happen to have the same model value. Directory responses also
carry the exact wire name and folder bytes for later receive, rename, and delete
requests.

The public regular/flash reader API consumes its content allocation on parsing
failure. Owning adapters relinquish that allocation on an error; callers must
not delete it a second time. The Evo dispatcher follows the same ownership
contract as the legacy readers.

Exported strings are borrowed native buffers. JavaScript copies them through
`ccall` before using their contents. Binary results continue to use MEMFS.
Live View copies changed frames from WASM memory within the frame operation.

## Browser application

`app_entry.mjs` imports `app.js` for side effects. Both development and production
builds bundle this entry as an IIFE. `app.js` creates state, DOM references,
runtime/session owners, and the application dependency context, then starts
bootstrap. `frontend.js` composes the feature and view factories without
starting the application.

Factories receive live dependencies instead of importing the browser entry
point. This lets tests import production methods with controlled transports,
dialogs, clocks, and rendering callbacks. `runtime/context.js` wires those
dependencies and binds browser methods that require a Window receiver.

| Directory/module | Responsibility |
| --- | --- |
| `catalog/` | Calculator/device definitions, keymaps, file policies, locales, and themes. |
| `transport/browser-devices.js` | Browser device discovery and permission requests. |
| `session.js`, `features/connections.js` | Connection identity, initialization, authorization, and recovery. |
| `runtime/` | Asyncify entry, retirement, browser transport cleanup, diagnostics, and downloads. |
| `backends/` | TI native commands, shared file-action adapters, entry identities, and capabilities. |
| `features/` | Transfer planning/execution, conversion, file actions, previews, screenshots, settings, and other workflows. |
| `ui/` | DOM rendering, controls, dialogs, selection, progress, themes, and event binding. |
| `offline.js` | Service-worker startup, cache controls, and build information. |

NumWorks, legacy HP, Sharp, and Zero implement their protocols in JavaScript.
TI, HP Prime, and Casio use the shared WASM module. Casio mass-storage models
use the browser File System Access API. OS transfers, HP app resources, and
raw storage backups have dedicated workflows.

`backends/index.js` creates the adapters used by `features/file-actions.js` to
receive selected entries and delete batches. Each adapter translates the shared
entry model to the family's native API. `backends/ti.js` also exposes TI's native
command API for directory listing, transfers, backups, ROM dumps, OS reception,
screenshots, Live View, keys, clock, readiness, and device information. It owns
the WASM signatures and wire arguments. Workflows choose when to run commands
and handle authorization, session sequencing, progress, and UI updates.

`backends/capabilities.js` describes support and entry permissions. Native
directory listing, manual backup listing, and cached listing remain distinct.
`features/capability-ui.js` renders control availability and preserves loading
state. Family-specific labels and keymap presentation stay in the views.

`features/file-model.js` owns entry identity and selection. Checkboxes carry an
entry ID rather than a second copy of variable metadata. Batch actions use the
checked visible rows; a filtered-out selection is not silently downloaded or
deleted. Backend references preserve family-specific identities such as HP
cache indices and application children.

## Lifecycle rules

- Each WASM module has a FIFO. Only one Asyncify-capable native call may be
  active in that module.
- A JavaScript timeout does not cancel native execution. Its slot stays occupied
  until the underlying native call settles, or the module is retired.
- Use `runWasmOperation` when a native call and consumption of its MEMFS result
  must be atomic. TI receive and preview paths hold their slot through reading
  the result marker and copying the bytes. Directory operations hold the slot
  through reading the file, including scoped Nspire folder listings.
- SilverLink and DirectLink recovery hold the native slot while pending browser
  transfers settle and buffers are drained. DirectLink can report a failed
  command before cleanup finishes.
- Nspire Live View yields its native session before foreground commands and
  resumes once the foreground operation releases the slot.
- Synchronous progress readers can poll while native work is suspended. They
  must not become Asyncify-capable operations.
- Session generations fence delayed permission, initialization, conversion,
  file-reading, and dialog results. An abandoned result cannot publish into a
  replacement connection.
- Emergency reset invalidates immediately. Browser transport cleanup is bounded
  and does not enter a retired WASM module.
- Permission choosers that require transient user activation start from the
  click handler before module initialization awaits.
- TI-82/85 EOT completion, HP snapshot generations, and expected Nspire reset
  behavior remain explicit protocol/lifecycle policies.

## Validation

```sh
./deps/wasm/test-tilibs.sh
make -C webtilp test
make -C webtilp test-wasm
make -C webtilp test-converters-wasm
make -C webtilp test-browser
make -C webtilp test-browser-prod
```

The library smoke script verifies Evo file formats and grouping cleanup,
including malformed inputs after successful reads. WebTILP suite targets are
defined in `tests/Makefile.inc`.

| Target | Coverage |
| --- | --- |
| `test` | Host C++ tests in `tests/native/`, Node tests in `tests/frontend/`, `tests/runtime/`, and `tests/protocol/`, plus locale checks. |
| `test-wasm` | Emscripten integration tests in `tests/wasm/` for packet sequencing, reader ownership, metadata, sessions, startup, and backup parsing, plus WASM-backed serial and file-picker checks. Requires the WASM dependencies and library builds. |
| `test-converters-wasm` | Conversion and preview with the built TIVarsLib and Luna modules. |
| `test-browser`, `test-browser-prod` | Playwright checks for the desktop and mobile application and mocked family workflows in development and minified production builds. Requires Bun, Playwright, Chromium, and built site assets. Browser tests and fixtures live in `tests/browser/`. |

`tests/support/` holds shared test helpers. Hardware procedures and optional
capture-driven checks live in `tests/manual/`.
